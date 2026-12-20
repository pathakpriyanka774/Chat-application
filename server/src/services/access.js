/**
 * Who can reach whom.
 *
 * Every account is either in one organization or in none. People only find and message
 * others on the same side: members of an organization each other, everyone else each other.
 * An account without an organization can also be private: then only people who already have
 * a direct chat with it find it, while it can still start chats itself.
 *
 * Groups belong to the side they were created on. When someone joins or leaves an
 * organization, chats that now cross the border stay readable but are closed for writing.
 */
import { Conversation } from "../models/Conversation.js";
import { User } from "../models/User.js";
import { forbidden } from "../utils/http.js";

const same = (a, b) => String(a || "") === String(b || "");

export async function organizationOf(userId) {
  return (await User.findById(userId, { organization: 1 }).lean())?.organization || null;
}

/** Mongo filter for the users this user can find, message and add to groups. */
export async function reachableBy(userId) {
  const organization = await organizationOf(userId);
  if (organization) return { organization };
  const chats = await Conversation.find({ type: "direct", "participants.user": userId }, { "participants.user": 1 }).lean();
  const known = chats.flatMap((c) => c.participants.map((p) => p.user));
  return { organization: null, $or: [{ isPrivate: { $ne: true } }, { _id: { $in: known } }] };
}

export async function assertCanWrite(conv, userId) {
  const ids = conv.type === "direct" ? conv.participants.map((p) => p.user) : [userId];
  const users = await User.find({ _id: { $in: ids } }, { organization: 1 }).lean();
  const side = conv.type === "direct" ? users[0]?.organization : conv.organization;
  if (users.some((u) => !same(u.organization, side))) {
    throw forbidden("This chat crosses an organization's border, so it can only be read now");
  }
}
