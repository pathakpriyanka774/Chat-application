import mongoose from "mongoose";
import { z } from "zod";
import { UPLOAD_URL_RE } from "../middleware/upload.js";
import { Conversation, directKeyFor } from "../models/Conversation.js";
import { ConversationKey } from "../models/ConversationKey.js";
import { Message } from "../models/Message.js";
import { Pad } from "../models/Pad.js";
import { PUBLIC_USER_FIELDS, User } from "../models/User.js";
import { SIDES, assertCanWrite, reachableIn, sideOf } from "../services/access.js";
import {
  broadcastConversation,
  createSystemMessage,
  getConversationDTO,
  listConversationDTOs,
  loadConversationForMember,
} from "../services/chat.service.js";
import { MESSAGE_POPULATE, toMessageDTO } from "../services/serialize.js";
import { removeUnusedFiles } from "../services/files.js";
import { notify } from "../services/notifications.js";
import { deletePads } from "../services/pads.js";
import { emitToUser, joinConversation, leaveConversation, leavePads } from "../socket/index.js";
import { badRequest, forbidden, isObjectId, notFound } from "../utils/http.js";

const oid = (v) => new mongoose.Types.ObjectId(String(v));
const objectId = z.string().refine(isObjectId, "Invalid id");
const uidOf = (p) => String(p.user?._id ?? p.user);

// The side to use: "public", or "org" for the user's organization. Default: the only one they have.
const side = z.enum(SIDES).optional();
export const directSchema = z.object({ userId: objectId, side });
export const groupSchema = z.object({
  name: z.string().trim().min(1, "Group name is required").max(60),
  description: z.string().trim().max(300).optional().default(""),
  memberIds: z.array(objectId).min(1, "Add at least one member").max(256),
  avatar: z.string().refine((v) => v === "" || UPLOAD_URL_RE.test(v)).optional().default(""),
  side,
});
export const updateGroupSchema = z.object({
  name: z.string().trim().min(1).max(60).optional(),
  description: z.string().trim().max(300).optional(),
  avatar: z.string().refine((v) => v === "" || UPLOAD_URL_RE.test(v), "Invalid avatar").optional(),
});
export const addMembersSchema = z.object({ userIds: z.array(objectId).min(1).max(256) });
export const roleSchema = z.object({ role: z.enum(["admin", "member"]) });
export const deleteSchema = z.object({ scope: z.enum(["me", "everyone"]).optional().default("me") });
export const prefsSchema = z.object({ pinned: z.boolean().optional(), muted: z.boolean().optional() });
export const mediaSchema = z.object({
  kind: z.enum(["image", "file", "audio", "link"]),
  before: z.iso.datetime().optional(),
  limit: z.coerce.number().int().min(1).max(60).optional().default(30),
});

function requireGroupAdmin(conv, me) {
  if (conv.type !== "group") throw badRequest("Only group conversations have members to manage");
  if (me.role !== "admin") throw forbidden("Only group admins can do that");
}

/** People an admin put in a group hear about it, also when they're away. */
const tellAdded = (conv, actorId, userIds) =>
  Promise.all(userIds.map((u) => notify(u, { type: "group.added", actor: actorId, conversation: conv })));

async function notifyNewConversation(conv, userIds) {
  joinConversation(userIds, String(conv._id));
  await Promise.all(
    userIds.map(async (u) => emitToUser(u, "conversation:new", await getConversationDTO(conv._id, u)))
  );
}

export async function list(req, res) {
  res.json({ conversations: await listConversationDTOs(req.userId) });
}

export async function get(req, res) {
  await loadConversationForMember(req.params.id, req.userId);
  res.json({ conversation: await getConversationDTO(req.params.id, req.userId) });
}

/** Find or create the one-to-one conversation with another user. */
export async function openDirect(req, res) {
  const { userId } = req.body;
  if (userId === req.userId) throw badRequest("You can't start a chat with yourself");

  const organization = await sideOf(req.userId, req.body.side);
  const directKey = directKeyFor(req.userId, userId, organization);
  let conv = await Conversation.findOne({ directKey });
  let created = false;
  // A private account, or one that isn't on this side, looks like no account.
  if (!conv && !(await User.exists({ $and: [{ _id: userId }, await reachableIn(req.userId, organization)] }))) throw notFound("You can't message this person");
  if (!conv) {
    try {
      conv = await Conversation.create({
        type: "direct",
        directKey,
        organization,
        createdBy: req.userId,
        participants: [{ user: req.userId }, { user: userId }],
      });
      created = true;
    } catch (err) {
      if (err?.code !== 11000) throw err; // lost a race with the other user — use theirs
      conv = await Conversation.findOne({ directKey });
    }
  }
  if (created) await notifyNewConversation(conv, [req.userId, userId]);
  else await setHidden(conv._id, req.userId, null); // reopening a chat I deleted brings it back
  res.status(created ? 201 : 200).json({ conversation: await getConversationDTO(conv._id, req.userId) });
}

export async function createGroup(req, res) {
  const { name, description, memberIds, avatar } = req.body;
  const organization = await sideOf(req.userId, req.body.side);
  const ids = [...new Set(memberIds.filter((id) => id !== req.userId))];
  const found = await User.countDocuments({ $and: [{ _id: { $in: ids } }, await reachableIn(req.userId, organization)] });
  if (found !== ids.length) throw badRequest("Some members could not be found");

  const conv = await Conversation.create({
    type: "group",
    name,
    description,
    avatar,
    createdBy: req.userId,
    organization,
    participants: [{ user: req.userId, role: "admin" }, ...ids.map((user) => ({ user }))],
  });
  await notifyNewConversation(conv, [req.userId, ...ids]);
  await createSystemMessage(conv, req.userId, `created the group "${name}"`);
  await tellAdded(conv, req.userId, ids);
  res.status(201).json({ conversation: await getConversationDTO(conv._id, req.userId) });
}

export async function updateGroup(req, res) {
  const { conv, me } = await loadConversationForMember(req.params.id, req.userId);
  requireGroupAdmin(conv, me);
  await assertCanWrite(conv, req.userId);
  const { name, description, avatar } = req.body;
  if (name !== undefined && name !== conv.name) {
    conv.name = name;
    await createSystemMessage(conv, req.userId, `renamed the group to "${name}"`);
  }
  if (description !== undefined) conv.description = description;
  if (avatar !== undefined) conv.avatar = avatar;
  await conv.save();
  await broadcastConversation(conv._id);
  res.json({ conversation: await getConversationDTO(conv._id, req.userId) });
}

export async function addMembers(req, res) {
  const { conv, me } = await loadConversationForMember(req.params.id, req.userId);
  requireGroupAdmin(conv, me);
  await assertCanWrite(conv, req.userId);
  const existing = new Set(conv.participants.map(uidOf));
  const ids = [...new Set(req.body.userIds)].filter((id) => !existing.has(id));
  if (!ids.length) throw badRequest("Those users are already members");
  const users = await User.find({ $and: [{ _id: { $in: ids } }, await reachableIn(req.userId, conv.organization)] }, { displayName: 1, username: 1 }).lean();
  if (users.length !== ids.length) throw badRequest("Some users could not be found");

  // New members start from now: earlier messages were encrypted before they joined.
  const now = new Date();
  conv.participants.push(...ids.map((user) => ({ user, joinedAt: now, lastReadAt: now, clearedAt: now })));
  await conv.save();
  await notifyNewConversation(conv, ids);
  await broadcastConversation(conv._id);
  const names = users.map((u) => u.displayName || u.username).join(", ");
  await createSystemMessage(conv, req.userId, `added ${names}`);
  await tellAdded(conv, req.userId, ids);
  res.json({ conversation: await getConversationDTO(conv._id, req.userId) });
}

/** Admins remove others; anyone can remove themselves (leave the group). */
export async function removeMember(req, res) {
  const { conv, me } = await loadConversationForMember(req.params.id, req.userId);
  const targetId = req.params.userId;
  const leaving = targetId === req.userId;
  if (!leaving) requireGroupAdmin(conv, me);
  if (conv.type !== "group") throw badRequest("You can't leave a direct conversation");

  if (!conv.participantOf(targetId)) throw notFound("That user is not a member");
  await removeFromGroup(conv, targetId, req.userId);
  res.status(204).end();
}

export async function removeFromGroup(conv, targetId, actorId) {
  const leaving = targetId === actorId;
  const targetUser = await User.findById(targetId, { displayName: 1, username: 1 }).lean();
  conv.participants = conv.participants.filter((p) => uidOf(p) !== targetId);
  // Never leave a group without an admin: promote the longest-standing member.
  if (conv.participants.length && !conv.participants.some((p) => p.role === "admin")) {
    conv.participants.sort((a, b) => a.joinedAt - b.joinedAt)[0].role = "admin";
  }
  // The last member out: nobody can read it any more, so remove it entirely.
  if (!conv.participants.length) return destroyConversation(conv, [targetId], { reason: "left" });

  await conv.save();
  leaveConversation([targetId], String(conv._id));
  const pads = await Pad.find({ conversation: conv._id }, { _id: 1 }).lean();
  await leavePads(targetId, pads.map((p) => String(p._id)));
  emitToUser(targetId, "conversation:removed", { conversationId: String(conv._id), reason: leaving ? "left" : "removed" });
  await createSystemMessage(conv, actorId, leaving ? "left the group" : `removed ${targetUser?.displayName || targetUser?.username || "a member"}`);
  await broadcastConversation(conv._id);
  if (!leaving) await notify(targetId, { type: "group.removed", actor: actorId, conversation: conv });
}

/** Show or hide a chat in one member's list. */
async function setHidden(conversationId, userId, hiddenAt) {
  const me = oid(userId);
  const $set = { "participants.$[me].hiddenAt": hiddenAt };
  // Deleting also clears my history, so if it comes back it starts empty.
  if (hiddenAt) Object.assign($set, { "participants.$[me].clearedAt": hiddenAt, "participants.$[me].lastReadAt": hiddenAt, "participants.$[me].pinned": false });
  return Conversation.updateOne({ _id: conversationId, "participants.user": me }, { $set }, { arrayFilters: [{ "me.user": me }] });
}

/** Remove a conversation with all of its messages, notepads, keys and files, and tell its members. */
async function destroyConversation(conv, memberIds, event) {
  const id = String(conv._id);
  const withFiles = await Message.find({ conversation: conv._id, "attachments.0": { $exists: true } }, { "attachments.url": 1 }).lean();
  const urls = withFiles.flatMap((m) => m.attachments.map((a) => a.url));
  if (conv.avatar) urls.push(conv.avatar);

  // The conversation goes first, so nothing new can be posted while the rest is removed.
  await Conversation.deleteOne({ _id: conv._id });
  await Promise.all([Message.deleteMany({ conversation: conv._id }), ConversationKey.deleteMany({ conversation: conv._id }), deletePads({ conversation: conv._id })]);
  await removeUnusedFiles(urls); // files someone kept in Saved, or sent to another chat, stay

  for (const u of memberIds) emitToUser(u, "conversation:removed", { conversationId: id, ...event });
  leaveConversation(memberIds, id);
}

/**
 * DELETE /conversations/:id?scope=me|everyone
 * - me, direct chat: hide it and clear my history; it returns if the other person writes again.
 * - me, group: leave the group (it disappears from my list).
 * - everyone: remove it for all members. Either person in a direct chat, admins in a group.
 */
export async function remove(req, res) {
  const { conv, me } = await loadConversationForMember(req.params.id, req.userId);
  const { scope } = req.validQuery;

  if (scope === "everyone") {
    if (conv.type === "group" && me.role !== "admin") throw forbidden("Only group admins can delete the group for everyone");
    const actor = await User.findById(req.userId, { displayName: 1, username: 1 }).lean();
    const memberIds = conv.participants.map(uidOf);
    await destroyConversation(conv, memberIds, {
      reason: "deleted",
      by: { _id: req.userId, displayName: actor?.displayName || actor?.username || "Someone" },
    });
    // An empty direct chat wasn't in the other person's list: nothing to tell them.
    if (conv.type === "group" || conv.lastMessage) {
      const type = conv.type === "group" ? "group.deleted" : "chat.deleted";
      await Promise.all(memberIds.map((u) => notify(u, { type, actor: req.userId, conversation: conv })));
    }
  } else if (conv.type === "group") {
    await removeFromGroup(conv, req.userId, req.userId);
  } else {
    await setHidden(conv._id, req.userId, new Date());
    emitToUser(req.userId, "conversation:removed", { conversationId: String(conv._id), reason: "hidden" }); // my other tabs
  }
  res.status(204).end();
}

export async function updateMemberRole(req, res) {
  const { conv, me } = await loadConversationForMember(req.params.id, req.userId);
  requireGroupAdmin(conv, me);
  const target = conv.participantOf(req.params.userId);
  if (!target) throw notFound("That user is not a member");
  if (req.body.role === "member" && conv.participants.filter((p) => p.role === "admin").length === 1 && target.role === "admin") {
    throw badRequest("A group needs at least one admin");
  }
  const promoted = req.body.role === "admin" && target.role !== "admin";
  target.role = req.body.role;
  await conv.save();
  await broadcastConversation(conv._id);
  if (promoted) await notify(req.params.userId, { type: "group.admin", actor: req.userId, conversation: conv });
  res.json({ conversation: await getConversationDTO(conv._id, req.userId) });
}

/** Personal settings: pin the chat to the top of my list, mute notifications. */
export async function updatePrefs(req, res) {
  const $set = {};
  for (const key of ["pinned", "muted"]) {
    if (req.body[key] !== undefined) $set[`participants.$[me].${key}`] = req.body[key];
  }
  const me = oid(req.userId);
  const result = await Conversation.updateOne(
    { _id: req.params.id, "participants.user": me },
    { $set },
    { arrayFilters: [{ "me.user": me }] }
  );
  if (!result.matchedCount) throw notFound("Conversation not found");
  res.json({ conversation: await getConversationDTO(req.params.id, req.userId) });
}

/** Hide the history for me only — the other side keeps theirs. */
export async function clearHistory(req, res) {
  const me = oid(req.userId);
  const now = new Date();
  const result = await Conversation.updateOne(
    { _id: req.params.id, "participants.user": me },
    { $set: { "participants.$[me].clearedAt": now, "participants.$[me].lastReadAt": now } },
    { arrayFilters: [{ "me.user": me }] }
  );
  if (!result.matchedCount) throw notFound("Conversation not found");
  res.json({ conversation: await getConversationDTO(req.params.id, req.userId) });
}

function visibleFilter(conv, me) {
  return { conversation: conv._id, deletedAt: null, createdAt: { $gt: me.clearedAt || new Date(0) } };
}

/** Counts for the info panel: "265 photos · 13 videos · 378 files...". */
export async function mediaSummary(req, res) {
  const { conv, me } = await loadConversationForMember(req.params.id, req.userId);
  const base = visibleFilter(conv, me);
  const [byKind, links] = await Promise.all([
    Message.aggregate([
      { $match: { ...base, "attachments.0": { $exists: true } } },
      { $unwind: "$attachments" },
      { $group: { _id: "$attachments.kind", count: { $sum: 1 } } },
    ]),
    Message.aggregate([
      { $match: { ...base, $or: [{ hasLinks: true }, { "links.0": { $exists: true } }] } },
      { $count: "count" },
    ]),
  ]);
  const counts = { image: 0, video: 0, audio: 0, voice: 0, file: 0, link: links[0]?.count || 0 };
  for (const k of byKind) counts[k._id] = k.count;
  res.json({ counts });
}

export async function media(req, res) {
  const { conv, me } = await loadConversationForMember(req.params.id, req.userId);
  const { kind, before, limit } = req.validQuery;
  const filter = visibleFilter(conv, me);
  if (before) filter.createdAt.$lt = new Date(before);
  if (kind === "link") filter.$or = [{ hasLinks: true }, { "links.0": { $exists: true } }];
  else if (kind === "image") filter["attachments.kind"] = { $in: ["image", "video"] };
  else if (kind === "audio") filter["attachments.kind"] = { $in: ["audio", "voice"] };
  else filter["attachments.kind"] = "file";

  const items = await Message.find(filter)
    .sort({ createdAt: -1 })
    .limit(limit + 1)
    .populate({ path: "sender", select: PUBLIC_USER_FIELDS })
    .lean();
  const hasMore = items.length > limit;
  res.json({ items: items.slice(0, limit).map((m) => toMessageDTO(m)), hasMore });
}

export async function pins(req, res) {
  const { conv } = await loadConversationForMember(req.params.id, req.userId);
  const messages = await Message.find({ _id: { $in: conv.pinnedMessages }, deletedAt: null })
    .populate(MESSAGE_POPULATE)
    .lean();
  const order = new Map(conv.pinnedMessages.map((id, i) => [String(id), i]));
  messages.sort((a, b) => order.get(String(b._id)) - order.get(String(a._id))); // newest pin first
  res.json({ items: messages.map((m) => toMessageDTO(m)) });
}
