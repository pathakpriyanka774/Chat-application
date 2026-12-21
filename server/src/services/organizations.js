import crypto from "node:crypto";
import { Conversation, directKeyFor } from "../models/Conversation.js";
import { Organization } from "../models/Organization.js";
import { User, toPublicUser, toSelfUser } from "../models/User.js";
import { emitToUser } from "../socket/index.js";
import { handOverRequests, notify, requestKey, settle } from "./notifications.js";
import { badRequest, conflict } from "../utils/http.js";

const ALPHABET = "23456789ABCDEFGHJKMNPQRSTUVWXYZ"; // nothing that looks like something else
const newCode = () => Array.from({ length: 10 }, () => ALPHABET[crypto.randomInt(ALPHABET.length)]).join("");
export const normalizeCode = (code) => code.toUpperCase().replace(/[^A-Z0-9]/g, "");
const showCode = (code) => `${code.slice(0, 5)}-${code.slice(5)}`;

/** Production doesn't build indexes by itself (see config/db.js); these are needed for correctness. */
export async function ensureOrganizationIndexes() {
  await Organization.createIndexes();
  await User.collection.createIndex({ organization: 1 });
  await User.collection.createIndex({ pendingOrganization: 1 });
  await migrateSides();
}

/**
 * Accounts and chats from before public accounts could also be in an organization. Back then
 * everyone in an organization lived only there, and their chats with each other were inside it.
 * Runs at every start; only touches what hasn't been moved yet.
 */
export async function migrateSides() {
  await User.updateMany({ organization: { $ne: null }, orgOnly: { $exists: false } }, { $set: { orgOnly: true } });
  const insiders = await User.find({ organization: { $ne: null }, orgOnly: true }, { organization: 1 }).lean();
  const orgOf = new Map(insiders.map((u) => [String(u._id), String(u.organization)]));
  const chats = await Conversation.find(
    { type: "direct", organization: null, "participants.user": { $in: insiders.map((u) => u._id) } },
    { participants: 1, directKey: 1 }
  ).lean();
  for (const c of chats) {
    const [a, b] = c.participants.map((p) => String(p.user));
    const org = orgOf.get(a);
    if (!org || org !== orgOf.get(b) || c.directKey?.includes("|")) continue;
    await Conversation.updateOne({ _id: c._id, organization: null }, { $set: { organization: org, directKey: directKeyFor(a, b, org) } });
  }
}

/** The signed-in user's own view of their account, with their organization. */
export async function selfDTO(user) {
  const org = user.organization && (await Organization.findById(user.organization).lean());
  const isOwner = Boolean(org) && String(org.owner) === String(user._id);
  const requests = isOwner ? await User.countDocuments({ pendingOrganization: org._id, organization: null }) : 0;
  const pending = !org && user.pendingOrganization && (await Organization.findById(user.pendingOrganization, { name: 1 }).lean());
  return {
    ...toSelfUser(user),
    organization: org ? { _id: String(org._id), name: org.name, isOwner, ...(isOwner && { code: showCode(org.code), requests }) } : null,
    // Asked to join, waiting for the owner.
    pending: pending ? { _id: String(pending._id), name: pending.name, since: user.pendingSince } : null,
  };
}

/** Ask to join: the owner decides. Replaces an earlier request. */
export async function requestToJoin(userId, org) {
  const user = await User.findOneAndUpdate(
    { _id: userId, organization: null },
    { $set: { pendingOrganization: org._id, pendingSince: new Date() } },
    { returnDocument: "after" }
  ).lean();
  if (user) await askOwner(user, org);
  return user;
}

/** A request reaches the owner: live, and in their notifications for when they're back. */
export async function askOwner(user, org) {
  await tellOwner(org._id, { request: { user: toPublicUser(user), organization: org.name } });
  await notify(org.owner, { type: "org.request", key: requestKey(org._id, user._id), actor: user._id, organization: org, state: "pending" });
}

/** The owner's count of requests changed, maybe because of a new one. */
export async function tellOwner(organizationId, extra) {
  const org = await Organization.findById(organizationId, { owner: 1 }).lean();
  const owner = org && (await User.findById(org.owner).lean());
  if (owner) emitToUser(String(owner._id), "account:updated", { user: await selfDTO(owner), ...extra });
}

// The path tells the form which field the message belongs to.
export async function findByCode(code) {
  const message = "That invite code isn't valid. Ask for the current one.";
  const org = await Organization.findOne({ code: normalizeCode(code) }).lean();
  if (!org) throw badRequest(message, [{ path: "organizationCode", message }]);
  return org;
}

export async function createOrganization(name, owner) {
  const taken = () => {
    const message = `${name} is already on ChitChat. Ask them for an invite code to join.`;
    return conflict(message, [{ path: "organizationName", message }]);
  };
  if (await Organization.findByName(name)) throw taken();
  try {
    return await Organization.create({ name, owner, code: newCode() });
  } catch (err) {
    if (err?.code === 11000) throw taken();
    throw err;
  }
}

export const renewCode = (organizationId) => Organization.updateOne({ _id: organizationId }, { $set: { code: newCode() } });

/** After the owner left: the longest-standing account takes over; an empty organization goes. */
export async function replaceOwner(org, leavingId) {
  if (String(org.owner) !== String(leavingId)) return null;
  const next = await User.findOne({ organization: org._id }, { _id: 1 }).sort({ _id: 1 }).lean();
  if (next) {
    await Organization.updateOne({ _id: org._id }, { $set: { owner: next._id } });
    await handOverRequests(org._id, leavingId, next._id);
    await notify(next._id, { type: "org.owner", actor: leavingId, organization: org });
  } else {
    await Organization.deleteOne({ _id: org._id });
    await User.updateMany({ pendingOrganization: org._id }, { $set: { pendingOrganization: null, pendingSince: null } });
    await settle({ type: "org.request", "organization.id": org._id }, "withdrawn");
  }
  return next ? String(next._id) : null;
}
