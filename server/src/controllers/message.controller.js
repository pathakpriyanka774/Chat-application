import { z } from "zod";
import { Conversation } from "../models/Conversation.js";
import { Message } from "../models/Message.js";
import { broadcastConversation, createMessage, loadConversationForMember, loadMessageDTO } from "../services/chat.service.js";
import { MESSAGE_POPULATE, toMessageDTO } from "../services/serialize.js";
import { emitToConversation } from "../socket/index.js";
import { badRequest, escapeRegex, extractLinks, forbidden, isObjectId, notFound } from "../utils/http.js";

const objectId = z.string().refine(isObjectId, "Invalid id");
const MAX_PINS = 20;
const MAX_DISTINCT_REACTIONS = 20;

const attachment = z.object({
  kind: z.enum(["image", "video", "audio", "voice", "file"]),
  url: z.string().max(200),
  name: z.string().trim().max(255).optional(),
  mime: z.string().max(120).optional(),
  size: z.number().int().min(0).max(1024 ** 3).optional(),
  width: z.number().int().min(1).max(20000).optional(),
  height: z.number().int().min(1).max(20000).optional(),
  duration: z.number().min(0).max(3 * 3600).optional(),
  waveform: z.array(z.number().min(0).max(1)).max(128).optional(),
});

export const listSchema = z.object({
  before: z.iso.datetime().optional(),
  after: z.iso.datetime().optional(),
  thread: objectId.optional(),
  limit: z.coerce.number().int().min(1).max(100).optional().default(40),
});

export const searchSchema = z.object({ q: z.string().trim().min(2, "Type at least 2 characters").max(100) });

export const sendSchema = z
  .object({
    text: z.string().max(5000).optional().default(""),
    attachments: z.array(attachment).max(10).optional().default([]),
    replyTo: objectId.nullish(),
    threadRoot: objectId.nullish(),
    clientId: z.string().max(64).optional(),
  })
  .transform((v) => ({ ...v, text: v.text.trim() }))
  .refine((v) => v.text || v.attachments.length, { message: "Message is empty" });

export const editSchema = z.object({ text: z.string().trim().min(1, "Message can't be empty").max(5000) });
export const reactionSchema = z.object({ emoji: z.string().trim().min(1).max(16) });

async function loadOwnedContext(messageId, userId) {
  if (!isObjectId(messageId)) throw notFound("Message not found");
  const msg = await Message.findById(messageId);
  if (!msg) throw notFound("Message not found");
  const { conv, me } = await loadConversationForMember(String(msg.conversation), userId);
  return { msg, conv, me };
}

/**
 * Main timeline: newest page first (cursor = `before`), returned oldest→newest.
 * `after` loads a whole range (used to jump to an older search result).
 * `thread` returns a thread root and all its replies.
 */
export async function list(req, res) {
  const { conv, me } = await loadConversationForMember(req.params.id, req.userId);
  const { before, after, thread, limit } = req.validQuery;
  const visible = { conversation: conv._id, createdAt: { $gt: me.clearedAt || new Date(0) } };

  if (thread) {
    const root = await Message.findOne({ _id: thread, conversation: conv._id }).populate(MESSAGE_POPULATE).lean();
    if (!root) throw notFound("Thread not found");
    const replies = await Message.find({ ...visible, threadRoot: root._id })
      .sort({ createdAt: 1 })
      .limit(500)
      .populate(MESSAGE_POPULATE)
      .lean();
    return res.json({ root: toMessageDTO(root), items: replies.map((m) => toMessageDTO(m)), hasMore: false });
  }

  const filter = { ...visible, threadRoot: null };
  if (before) filter.createdAt.$lt = new Date(before);
  if (after) {
    filter.createdAt.$gte = new Date(after);
    const items = await Message.find(filter).sort({ createdAt: 1 }).limit(500).populate(MESSAGE_POPULATE).lean();
    return res.json({ items: items.map((m) => toMessageDTO(m)), hasMore: true });
  }

  const page = await Message.find(filter)
    .sort({ createdAt: -1 })
    .limit(limit + 1)
    .populate(MESSAGE_POPULATE)
    .lean();
  const hasMore = page.length > limit;
  res.json({ items: page.slice(0, limit).reverse().map((m) => toMessageDTO(m)), hasMore });
}

export async function search(req, res) {
  const { conv, me } = await loadConversationForMember(req.params.id, req.userId);
  const items = await Message.find({
    conversation: conv._id,
    kind: "user",
    deletedAt: null,
    createdAt: { $gt: me.clearedAt || new Date(0) },
    text: new RegExp(escapeRegex(req.validQuery.q), "i"),
  })
    .sort({ createdAt: -1 })
    .limit(50)
    .populate({ path: "sender", select: "username displayName avatar avatarImage" })
    .lean();
  res.json({ items: items.map((m) => toMessageDTO(m)) });
}

export async function send(req, res) {
  const { conv } = await loadConversationForMember(req.params.id, req.userId);
  const { text, attachments, replyTo, threadRoot, clientId } = req.body;
  for (const a of attachments) {
    if (a.kind === "voice" && !String(a.mime || "").startsWith("audio/")) throw badRequest("Voice messages must be audio");
  }
  const message = await createMessage({
    conv,
    senderId: req.userId,
    text,
    attachments,
    replyTo: replyTo || null,
    threadRoot: threadRoot || null,
    clientId,
  });
  res.status(201).json({ message });
}

export async function edit(req, res) {
  const { msg } = await loadOwnedContext(req.params.id, req.userId);
  if (String(msg.sender) !== req.userId || msg.kind !== "user") throw forbidden("You can only edit your own messages");
  if (msg.deletedAt) throw badRequest("This message was deleted");
  msg.text = req.body.text;
  msg.links = extractLinks(req.body.text);
  msg.editedAt = new Date();
  await msg.save();
  const dto = await loadMessageDTO(msg._id);
  emitToConversation(String(msg.conversation), "message:updated", dto);
  res.json({ message: dto });
}

/** Soft delete for everyone. Senders can delete their own; group admins can delete any. */
export async function remove(req, res) {
  const { msg, conv, me } = await loadOwnedContext(req.params.id, req.userId);
  const own = String(msg.sender) === req.userId;
  const admin = conv.type === "group" && me.role === "admin";
  if (!own && !admin) throw forbidden("You can only delete your own messages");
  if (msg.kind === "system") throw badRequest("System messages can't be deleted");
  if (!msg.deletedAt) {
    msg.deletedAt = new Date();
    msg.reactions = [];
    await msg.save();
    if (conv.pinnedMessages.some((id) => String(id) === String(msg._id))) {
      await Conversation.updateOne({ _id: conv._id }, { $pull: { pinnedMessages: msg._id } });
      await broadcastConversation(conv._id);
    }
  }
  const dto = await loadMessageDTO(msg._id);
  emitToConversation(String(msg.conversation), "message:updated", dto);
  res.json({ message: dto });
}

/** Toggle my reaction with this emoji. */
export async function react(req, res) {
  const { msg } = await loadOwnedContext(req.params.id, req.userId);
  if (msg.deletedAt || msg.kind === "system") throw badRequest("You can't react to this message");
  const { emoji } = req.body;
  const mine = msg.reactions.findIndex((r) => r.emoji === emoji && String(r.user) === req.userId);
  if (mine >= 0) {
    msg.reactions.splice(mine, 1);
  } else {
    const distinct = new Set(msg.reactions.map((r) => r.emoji));
    if (!distinct.has(emoji) && distinct.size >= MAX_DISTINCT_REACTIONS) throw badRequest("Too many different reactions");
    msg.reactions.push({ emoji, user: req.userId });
  }
  await msg.save();
  const dto = await loadMessageDTO(msg._id);
  emitToConversation(String(msg.conversation), "message:updated", dto);
  res.json({ message: dto });
}

/** Toggle pin. Anyone in a direct chat; admins only in groups. */
export async function togglePin(req, res) {
  const { msg, conv, me } = await loadOwnedContext(req.params.id, req.userId);
  if (conv.type === "group" && me.role !== "admin") throw forbidden("Only group admins can pin messages");
  if (msg.deletedAt || msg.kind === "system" || msg.threadRoot) throw badRequest("This message can't be pinned");

  const pinned = conv.pinnedMessages.some((id) => String(id) === String(msg._id));
  if (!pinned && conv.pinnedMessages.length >= MAX_PINS) throw badRequest(`You can pin up to ${MAX_PINS} messages`);
  await Conversation.updateOne(
    { _id: conv._id },
    pinned ? { $pull: { pinnedMessages: msg._id } } : { $push: { pinnedMessages: msg._id } }
  );
  await broadcastConversation(conv._id);
  res.json({ pinned: !pinned });
}
