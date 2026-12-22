import { Notification } from "../models/Notification.js";
import { PUBLIC_USER_FIELDS, toPublicUser } from "../models/User.js";
import { emitToUser } from "../socket/index.js";
import { pushLater } from "./push.js";

const KEEP = 100; // per person; older ones that need nothing from them go
const ACTOR = { path: "actor", select: PUBLIC_USER_FIELDS };

export const requestKey = (organizationId, userId) => `org.request:${organizationId}:${userId}`;
export const padAskKey = (padId, userId) => `pad.ask:${padId}:${userId}`;

const named = (v) => (v ? { id: v._id ?? v.id, name: v.name ?? "" } : null);
const plain = (v) => (v ? { _id: String(v.id), name: v.name || "" } : null);

export function toNotificationDTO(n) {
  return {
    _id: String(n._id),
    type: n.type,
    actor: n.actor?._id ? toPublicUser(n.actor) : null,
    organization: plain(n.organization),
    conversation: plain(n.conversation),
    pad: n.pad ? String(n.pad) : null,
    state: n.state ?? null,
    seen: Boolean(n.seen),
    at: n.at,
  };
}

export async function listNotifications(userId, limit = 60) {
  const [items, unseen] = await Promise.all([
    Notification.find({ user: userId }).sort({ at: -1 }).limit(limit).populate(ACTOR).lean(),
    Notification.countDocuments({ user: userId, seen: false }),
  ]);
  return { notifications: items.map(toNotificationDTO), unseen };
}

async function trim(userId) {
  const old = await Notification.find({ user: userId }, { _id: 1 }).sort({ at: -1 }).skip(KEEP).lean();
  if (old.length) await Notification.deleteMany({ _id: { $in: old.map((o) => o._id) }, state: { $ne: "pending" } });
}

/** The same words as the notifications screen, for a phone's notification. */
export function noticeLine(n) {
  const who = n.actor?.displayName || "Someone";
  const org = n.organization?.name || "the organization";
  const chat = n.conversation?.name || "a group";
  switch (n.type) {
    case "org.request": return `${who} asked to join ${org}`;
    case "org.joined": return `${org} let you in`;
    case "org.declined": return `${org} didn't accept your request to join`;
    case "org.removed": return `${who} removed you from ${org}`;
    case "org.owner": return `You now own ${org}. ${who} left, so join requests come to you.`;
    case "group.added": return `${who} added you to ${chat}`;
    case "group.removed": return `${who} removed you from ${chat}`;
    case "group.admin": return `${who} made you an admin of ${chat}`;
    case "group.deleted": return `${who} deleted the group ${chat}`;
    case "chat.deleted": return `${who} deleted your chat with them`;
    case "pad.ask": return n.conversation?.name ? `${who} wants to edit your notepad in ${chat}` : `${who} wants to edit your notepad`;
    default: return "Something changed in your account";
  }
}

/**
 * Tell someone, live and for later. Nobody is told about what they did themselves.
 * organization / conversation: { _id, name } (a document will do).
 */
export async function notify(userId, { type, key, actor = null, organization, conversation, pad = null, state = null }) {
  if (!userId || (actor && String(actor) === String(userId))) return null;
  const fields = { type, actor, organization: named(organization), conversation: named(conversation), pad, state, seen: false, at: new Date() };
  try {
    const n = key
      ? await Notification.findOneAndUpdate({ user: userId, key }, { $set: fields }, { upsert: true, returnDocument: "after" }).populate(ACTOR).lean()
      : (await (await Notification.create({ user: userId, ...fields })).populate(ACTOR)).toObject();
    emitToUser(String(userId), "notification:new", toNotificationDTO(n));
    pushLater([userId], { title: noticeLine(n), tag: `notice:${n._id}`, data: { open: "notifications" } });
    trim(userId).catch(() => {});
    return n;
  } catch (err) {
    // A notification is never worth failing what happened.
    console.error("[notify]", err.message);
    return null;
  }
}

/** Requests matching the filter were answered (or withdrawn): they say so and stop offering buttons. */
export async function settle(filter, state) {
  const list = await Notification.find({ ...filter, state: "pending" }).populate(ACTOR).lean();
  if (!list.length) return;
  await Notification.updateMany({ _id: { $in: list.map((n) => n._id) } }, { $set: { state } });
  for (const n of list) emitToUser(String(n.user), "notification:updated", toNotificationDTO({ ...n, state }));
}

/** Gone for good (a deleted notepad): nothing left to answer. */
export async function forget(filter) {
  const list = await Notification.find(filter, { user: 1 }).lean();
  if (!list.length) return;
  await Notification.deleteMany({ _id: { $in: list.map((n) => n._id) } });
  for (const n of list) emitToUser(String(n.user), "notification:removed", { _id: String(n._id) });
}

/** A new owner answers the requests still waiting. */
export async function handOverRequests(organizationId, fromId, toId) {
  const filter = { user: fromId, type: "org.request", "organization.id": organizationId, state: "pending" };
  const r = await Notification.updateMany(filter, { $set: { user: toId, seen: false } }).catch(() => ({ modifiedCount: 0 }));
  if (!r.modifiedCount) return;
  emitToUser(String(fromId), "notifications:changed", {});
  emitToUser(String(toId), "notifications:changed", {});
}
