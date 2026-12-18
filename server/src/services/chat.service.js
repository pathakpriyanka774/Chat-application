import fs from "node:fs";
import path from "node:path";
import mongoose from "mongoose";
import { env } from "../config/env.js";
import { Conversation } from "../models/Conversation.js";
import { Message } from "../models/Message.js";
import { PUBLIC_USER_FIELDS } from "../models/User.js";
import { UPLOAD_URL_RE } from "../middleware/upload.js";
import { emitToConversation, onlineAmong } from "../socket/index.js";
import { badRequest, extractLinks, isObjectId, notFound } from "../utils/http.js";
import { MESSAGE_POPULATE, toConversationDTO, toMessageDTO, toSharedConversationDTO } from "./serialize.js";

const oid = (v) => new mongoose.Types.ObjectId(String(v));
const uidOf = (p) => String(p.user?._id ?? p.user);
const maxDate = (a, b) => (new Date(a) > new Date(b) ? new Date(a) : new Date(b));

export const CONVERSATION_POPULATE = [
  { path: "participants.user", select: PUBLIC_USER_FIELDS },
  { path: "lastMessage", populate: { path: "sender", select: "username displayName" } },
];

/**
 * Load a conversation and make sure the user is a member.
 * Non-members get 404 so conversation ids can't be probed.
 */
export async function loadConversationForMember(conversationId, userId) {
  if (!isObjectId(conversationId)) throw notFound("Conversation not found");
  const conv = await Conversation.findById(conversationId);
  const me = conv?.participantOf(userId);
  if (!conv || !me) throw notFound("Conversation not found");
  return { conv, me };
}

/** Messages after the member's read mark (or "clear chat" mark), capped at 100. */
export function countUnread(conv, userId) {
  const me = conv.participants.find((p) => uidOf(p) === String(userId));
  if (!me) return 0;
  return Message.countDocuments(
    {
      conversation: conv._id,
      threadRoot: null,
      kind: "user",
      sender: { $ne: oid(userId) },
      deletedAt: null,
      createdAt: { $gt: maxDate(me.lastReadAt, me.clearedAt) },
    },
    { limit: 100 }
  );
}

export async function getConversationDTO(conversationId, userId) {
  const conv = await Conversation.findById(conversationId).populate(CONVERSATION_POPULATE).lean();
  if (!conv) return null;
  return toConversationDTO(conv, userId, { unreadCount: await countUnread(conv, userId) });
}

export async function listConversationDTOs(userId) {
  const convs = await Conversation.find({ "participants.user": oid(userId) })
    .sort({ lastMessageAt: -1 })
    .limit(200)
    .populate(CONVERSATION_POPULATE)
    .lean();
  const unread = await Promise.all(convs.map((c) => countUnread(c, userId)));
  return convs.map((c, i) => toConversationDTO(c, userId, { unreadCount: unread[i] }));
}

/** Broadcast fields every member shares (name, members, pins...). Clients merge it in. */
export async function broadcastConversation(conversationId) {
  const conv = await Conversation.findById(conversationId).populate(CONVERSATION_POPULATE).lean();
  if (conv) emitToConversation(conversationId, "conversation:updated", toSharedConversationDTO(conv));
  return conv;
}

export async function loadMessageDTO(messageId, extra) {
  const m = await Message.findById(messageId).populate(MESSAGE_POPULATE).lean();
  return toMessageDTO(m, extra);
}

function assertAttachmentsExist(attachments) {
  for (const a of attachments) {
    if (!UPLOAD_URL_RE.test(a.url)) throw badRequest("Invalid attachment");
    const file = path.join(env.uploadDir, path.basename(a.url));
    if (!fs.existsSync(file)) throw badRequest("Attachment not found — please upload it again");
  }
}

/**
 * Create a message, update conversation / thread state, mark it delivered for
 * recipients that are online right now, and broadcast everything.
 */
export async function createMessage({
  conv,
  senderId,
  text = "",
  attachments = [],
  replyTo = null,
  threadRoot = null,
  kind = "user",
  clientId,
}) {
  assertAttachmentsExist(attachments);

  if (replyTo && !(await Message.exists({ _id: replyTo, conversation: conv._id }))) {
    throw badRequest("The message you replied to no longer exists");
  }
  if (threadRoot) {
    const root = await Message.findOne({ _id: threadRoot, conversation: conv._id, threadRoot: null })
      .select("_id deletedAt kind")
      .lean();
    if (!root || root.deletedAt || root.kind === "system") throw badRequest("Thread not found");
  }

  const msg = await Message.create({
    conversation: conv._id,
    sender: senderId,
    kind,
    text,
    attachments,
    links: extractLinks(text),
    replyTo,
    threadRoot,
  });
  const at = msg.createdAt;
  const sender = String(senderId);
  const receipts = [];

  if (threadRoot) {
    await Message.updateOne(
      { _id: threadRoot },
      { $inc: { threadCount: 1 }, $set: { threadLastAt: at }, $addToSet: { threadParticipants: oid(sender) } }
    );
  } else {
    const others = conv.participants.map(uidOf).filter((u) => u !== sender);
    const onlineOthers = onlineAmong(others);
    const $set = { lastMessage: msg._id, lastMessageAt: at };
    const arrayFilters = [];
    if (kind === "user") {
      $set["participants.$[s].lastReadAt"] = at;
      $set["participants.$[s].lastDeliveredAt"] = at;
      arrayFilters.push({ "s.user": oid(sender) });
      receipts.push({ userId: sender, lastReadAt: at, lastDeliveredAt: at });
    }
    if (onlineOthers.length) {
      $set["participants.$[o].lastDeliveredAt"] = at;
      arrayFilters.push({ "o.user": { $in: onlineOthers.map(oid) } });
      for (const u of onlineOthers) receipts.push({ userId: u, lastDeliveredAt: at });
    }
    await Conversation.updateOne({ _id: conv._id }, { $set }, arrayFilters.length ? { arrayFilters } : {});
  }

  const dto = await loadMessageDTO(msg._id, clientId ? { clientId } : undefined);
  const conversationId = String(conv._id);
  emitToConversation(conversationId, "message:new", dto);
  for (const r of receipts) emitToConversation(conversationId, "receipt", { conversationId, ...r });
  if (threadRoot) {
    emitToConversation(conversationId, "message:updated", await loadMessageDTO(threadRoot));
  }
  return dto;
}

export function createSystemMessage(conv, actorId, text) {
  return createMessage({ conv, senderId: actorId, text, kind: "system" });
}
