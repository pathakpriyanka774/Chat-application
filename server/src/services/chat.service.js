import mongoose from "mongoose";
import { Conversation } from "../models/Conversation.js";
import { Message } from "../models/Message.js";
import { PUBLIC_USER_FIELDS } from "../models/User.js";
import { UPLOAD_URL_RE } from "../middleware/upload.js";
import { deliveryAck, pushLater, readDeliveryAck } from "./push.js";
import { filesExist } from "./storage.js";
import { emitToConversation, onlineAmong } from "../socket/index.js";
import { badRequest, conflict, extractLinks, isObjectId, notFound } from "../utils/http.js";
import { MESSAGE_POPULATE, toConversationDTO, toMessageDTO, toSharedConversationDTO } from "./serialize.js";

const oid = (v) => new mongoose.Types.ObjectId(String(v));
const uidOf = (p) => String(p.user?._id ?? p.user);
const maxDate = (a, b) => (new Date(a) > new Date(b) ? new Date(a) : new Date(b));

export const CONVERSATION_POPULATE = [
  { path: "participants.user", select: PUBLIC_USER_FIELDS },
  { path: "lastMessage", populate: { path: "sender", select: PUBLIC_USER_FIELDS } },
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
  // Chats I deleted stay out of the list until someone writes in them again.
  const visible = convs.filter((c) => {
    const hiddenAt = c.participants.find((p) => uidOf(p) === String(userId))?.hiddenAt;
    return !hiddenAt || new Date(c.lastMessageAt) > new Date(hiddenAt);
  });
  const unread = await Promise.all(visible.map((c) => countUnread(c, userId)));
  return visible.map((c, i) => toConversationDTO(c, userId, { unreadCount: unread[i] }));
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

export async function assertAttachmentsExist(attachments) {
  if (attachments.some((a) => !UPLOAD_URL_RE.test(a.url))) throw badRequest("Invalid attachment");
  const names = attachments.map((a) => a.url.slice("/uploads/".length));
  if (!(await filesExist(names))) throw badRequest("Attachment not found — please upload it again");
}

/**
 * Create a message, update conversation / thread state, mark it delivered for
 * recipients that are online right now, and broadcast everything.
 */
/**
 * Encrypted messages must use the conversation's current key epoch, and the sender must be
 * one of the members it was created for. Otherwise the client refreshes its keys (rotating
 * if membership changed) and retries.
 */
export function assertCurrentEpoch(conv, userId, e2ee) {
  const covered = (conv.keyEpochMembers || []).some((u) => String(u) === String(userId));
  if (!conv.keyEpoch || e2ee.epoch !== conv.keyEpoch || !covered) {
    throw conflict("The conversation key changed. Retrying with the new key.", { code: "E2EE_STALE_KEY", keyEpoch: conv.keyEpoch || 0 });
  }
}

export async function createMessage({
  conv,
  senderId,
  text = "",
  e2ee = null,
  hasLinks = false,
  attachments = [],
  replyTo = null,
  threadRoot = null,
  kind = "user",
  call,
  clientId,
}) {
  if (e2ee) assertCurrentEpoch(conv, senderId, e2ee);
  await assertAttachmentsExist(attachments);

  if (replyTo && !(await Message.exists({ _id: replyTo, conversation: conv._id }))) {
    throw badRequest("The message you replied to no longer exists");
  }
  if (threadRoot) {
    const root = await Message.findOne({ _id: threadRoot, conversation: conv._id, threadRoot: null })
      .select("_id deletedAt kind")
      .lean();
    if (!root || root.deletedAt || root.kind !== "user") throw badRequest("Thread not found");
  }

  const msg = await Message.create({
    conversation: conv._id,
    sender: senderId,
    kind,
    call,
    text: e2ee ? "" : text,
    e2ee: e2ee || undefined,
    hasLinks: Boolean(e2ee && hasLinks),
    attachments,
    links: e2ee ? [] : extractLinks(text),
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
  if (kind === "user") pushNewMessage(conv, dto);
  return dto;
}

/** What a push can say about a message: only its kind. The words stay encrypted, out of Google's hands too. */
function pushPreview(m) {
  const a = m.attachments?.[0];
  if (!a) return "New message";
  if (a.kind === "image") return m.attachments.length > 1 ? `${m.attachments.length} photos` : "Photo";
  return { video: "Video", voice: "Voice message", audio: "Audio" }[a.kind] || "File";
}

/**
 * Every phone of everyone else in the chat. Each push carries a receipt the phone sends back
 * on arrival, so the sender sees it delivered even while ChitChat is closed there. Muted chats
 * and thread replies only deliver, silently. On screen, Android leaves it to the app.
 */
function pushNewMessage(conv, m) {
  const sender = String(m.sender?._id ?? m.sender);
  const people = conv.participants.filter((p) => uidOf(p) !== sender);
  if (!people.length) return;
  const quiet = new Set(people.filter((p) => p.muted).map(uidOf));
  const name = m.sender?.displayName || "Someone";
  const title = conv.type === "group" ? `${name} in ${conv.name || "a group"}` : name;
  const preview = pushPreview(m);
  const conversationId = String(conv._id);
  pushLater(people.map(uidOf), async (userId) => {
    const data = { conversationId, ack: deliveryAck(userId, conversationId, m.createdAt) };
    if (m.threadRoot || quiet.has(userId)) return { silent: true, tag: conversationId, data };
    const unread = await countUnread(conv, userId);
    return { title, body: unread > 1 ? `${unread} new messages` : preview, tag: conversationId, data };
  });
}

/** A phone got the push for a message: everything in that chat up to it reached that person. */
export async function confirmDelivered(ack) {
  const r = readDeliveryAck(ack);
  if (!r) throw badRequest("This receipt isn't valid");
  const me = oid(r.userId);
  const res = await Conversation.updateOne(
    { _id: oid(r.conversationId), "participants.user": me },
    { $max: { "participants.$[me].lastDeliveredAt": r.at } },
    { arrayFilters: [{ "me.user": me }] }
  );
  if (res.modifiedCount) emitToConversation(r.conversationId, "receipt", { conversationId: r.conversationId, userId: r.userId, lastDeliveredAt: r.at });
}

export function createSystemMessage(conv, actorId, text) {
  return createMessage({ conv, senderId: actorId, text, kind: "system" });
}
