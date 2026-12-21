/**
 * Who can reach whom.
 *
 * ChitChat has a public side and organizations. An account made for an organization (signed up
 * with its invite code, or by creating it) lives only there. Any other account is public, and can
 * also be in one organization: then it has two sides and the app switches between them.
 * Joining with a code is a request, which the organization's owner accepts or declines.
 *
 * On the public side people find everyone public, except private accounts: those are found
 * only by people who already have a direct chat with them, while they can still start chats.
 * Inside an organization people find its members.
 *
 * Every chat and group belongs to one side (`organization`, null for public). When someone
 * leaves that side, the chat stays readable but is closed for writing.
 */
import { Conversation } from "../models/Conversation.js";
import { User } from "../models/User.js";
import { forbidden, notFound } from "../utils/http.js";

const same = (a, b) => String(a || "") === String(b || "");
export const SIDES = ["public", "org"];

const accountOf = async (userId) => {
  const user = await User.findById(userId, { organization: 1, orgOnly: 1 }).lean();
  if (!user) throw notFound("Account not found");
  return user;
};

/**
 * The organization a side stands for (null: public), after checking the user is on it.
 * Without a side: an organization's own accounts are in it, everyone else is public.
 */
export async function sideOf(userId, side) {
  const user = await accountOf(userId);
  if (side === "org" || (!side && user.orgOnly)) {
    if (!user.organization) throw forbidden(user.orgOnly ? "Your organization's admin hasn't let you in yet" : "You're not in an organization");
    return user.organization;
  }
  if (user.orgOnly) throw forbidden("This account is only for its organization");
  return null;
}

/** Mongo filter for the users this user can find, message and add to groups on a side. */
export async function reachableIn(userId, organization) {
  if (organization) return { organization };
  const chats = await Conversation.find({ type: "direct", organization: null, "participants.user": userId }, { "participants.user": 1 }).lean();
  const known = chats.flatMap((c) => c.participants.map((p) => p.user));
  return { orgOnly: { $ne: true }, $or: [{ isPrivate: { $ne: true } }, { _id: { $in: known } }] };
}

export const reachableBy = async (userId, side) => reachableIn(userId, await sideOf(userId, side));

/** On any of the user's sides. */
export async function reachableAnywhere(userId) {
  const user = await accountOf(userId);
  const sides = [...(user.orgOnly ? [] : [null]), ...(user.organization ? [user.organization] : [])];
  if (!sides.length) return { _id: null }; // waiting to be let in: no one
  return { $or: await Promise.all(sides.map((org) => reachableIn(userId, org))) };
}

/** Writing needs everyone involved to still be on the chat's side: both people, or the writer in a group. */
export async function assertCanWrite(conv, userId) {
  const ids = conv.type === "direct" ? conv.participants.map((p) => p.user?._id ?? p.user) : [userId];
  const users = await User.find({ _id: { $in: ids } }, { organization: 1, orgOnly: 1 }).lean();
  const side = conv.organization?._id ?? conv.organization ?? null;
  const onSide = (u) => (side ? same(u.organization, side) : !u.orgOnly);
  if (users.length < ids.length || !users.every(onSide)) {
    throw forbidden("This chat crosses an organization's border, so it can only be read now");
  }
}
