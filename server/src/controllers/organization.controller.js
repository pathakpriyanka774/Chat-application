import { z } from "zod";
import { Conversation } from "../models/Conversation.js";
import { Organization } from "../models/Organization.js";
import { User, toPublicUser } from "../models/User.js";
import { createOrganization, findByCode, renewCode, replaceOwner, requestToJoin, selfDTO, tellOwner } from "../services/organizations.js";
import { notify, requestKey, settle } from "../services/notifications.js";
import { emitToConversations, emitToUser } from "../socket/index.js";
import { assertObjectId, badRequest, conflict, forbidden, notFound } from "../utils/http.js";
import { removeFromGroup } from "./conversation.controller.js";

export const organizationName = z.string().trim().min(2, "Enter the organization's name").max(60);
export const organizationCode = z.string().trim().min(1, "Enter the invite code").max(40);
export const createSchema = z.object({ name: organizationName });
export const joinSchema = z.object({ code: organizationCode });

const ONE = "You're already in an organization. Leave it first.";

/** Tell the people I chat with which side I'm on now, and my own tabs everything. */
async function announce(user, extra) {
  const convs = await Conversation.find({ "participants.user": user._id }, { _id: 1 }).lean();
  emitToConversations(convs.map((c) => String(c._id)), "user:updated", toPublicUser(user));
  const self = await selfDTO(user);
  emitToUser(String(user._id), "account:updated", { user: self, ...extra });
  return self;
}

/** A request that's off: the owner's count changes and their notification says so. */
async function withdrawn(organizationId, userId) {
  await tellOwner(organizationId);
  await settle({ key: requestKey(organizationId, userId) }, "withdrawn");
}

/** Only from "no organization", so two requests at once can't end up in two. */
const enter = (userId, organization, filter = {}) =>
  User.findOneAndUpdate(
    { _id: userId, organization: null, ...filter },
    { $set: { organization, pendingOrganization: null, pendingSince: null } },
    { returnDocument: "after" }
  ).lean();

export async function create(req, res) {
  const before = await User.findOne({ _id: req.userId, organization: null }, { pendingOrganization: 1 }).lean();
  if (!before) throw conflict(ONE);
  const org = await createOrganization(req.body.name, req.userId);
  const user = await enter(req.userId, org._id);
  if (!user) {
    await Organization.deleteOne({ _id: org._id });
    throw conflict(ONE);
  }
  if (before.pendingOrganization) await withdrawn(before.pendingOrganization, req.userId); // that request is off
  res.status(201).json({ user: await announce(user) });
}

/** With the code, ask to join. The owner lets people in (see approve). */
export async function join(req, res) {
  const org = await findByCode(req.body.code);
  const before = await User.findById(req.userId, { pendingOrganization: 1 }).lean();
  const user = await requestToJoin(req.userId, org);
  if (!user) throw conflict(ONE);
  if (before?.pendingOrganization && String(before.pendingOrganization) !== String(org._id)) await withdrawn(before.pendingOrganization, req.userId);
  const self = await selfDTO(user);
  emitToUser(req.userId, "account:updated", { user: self });
  res.json({ user: self });
}

/** Withdraw a request. Someone whose account was made for an organization and who isn't in one becomes public. */
export async function cancelRequest(req, res) {
  const before = await User.findById(req.userId, { pendingOrganization: 1, organization: 1, orgOnly: 1 }).lean();
  if (!before) throw notFound("Account not found");
  const user = await User.findOneAndUpdate(
    { _id: req.userId, organization: before.organization },
    { $set: { pendingOrganization: null, pendingSince: null, ...(!before.organization && { orgOnly: false }) } },
    { returnDocument: "after" }
  ).lean();
  if (!user) throw conflict("Your organization changed meanwhile. Try again.");
  if (before.pendingOrganization) await withdrawn(before.pendingOrganization, req.userId);
  res.json({ user: await announce(user) });
}

/** Take someone out of their organization, and with it out of its groups. An account made for it becomes public. */
async function takeOut(userId, organization, extra) {
  const user = await User.findOneAndUpdate({ _id: userId, organization }, { $set: { organization: null, orgOnly: false } }, { returnDocument: "after" }).lean();
  if (!user) throw notFound("That person isn't in the organization");
  for (const conv of await Conversation.find({ type: "group", organization, "participants.user": userId })) {
    await removeFromGroup(conv, String(userId), String(userId));
  }
  const org = await Organization.findById(organization).lean();
  const nextOwner = org && (await replaceOwner(org, userId));
  if (nextOwner) emitToUser(nextOwner, "account:updated", { user: await selfDTO(await User.findById(nextOwner).lean()) });
  return announce(user, extra);
}

export async function leave(req, res) {
  const me = await User.findById(req.userId, { organization: 1 }).lean();
  if (!me?.organization) throw badRequest("You're not in an organization");
  res.json({ user: await takeOut(req.userId, me.organization) });
}

async function ownedBy(userId) {
  const org = await Organization.findOne({ owner: userId }).lean();
  if (!org) throw forbidden("Only the organization's owner can do that");
  return org;
}

/** The old code stops working; people who already joined stay. */
export async function newCode(req, res) {
  const org = await ownedBy(req.userId);
  await renewCode(org._id);
  res.json({ user: await selfDTO(await User.findById(req.userId).lean()) });
}

export async function removePerson(req, res) {
  const org = await ownedBy(req.userId);
  const target = assertObjectId(req.params.userId, "user id");
  if (target === req.userId) throw badRequest("To leave your own organization, use Leave");
  await takeOut(target, org._id, { removedFrom: org.name });
  await notify(target, { type: "org.removed", actor: req.userId, organization: org });
  res.status(204).end();
}

/** For the owner: who asked to join, oldest first. */
export async function requests(req, res) {
  const org = await ownedBy(req.userId);
  const users = await User.find({ pendingOrganization: org._id, organization: null }).sort({ pendingSince: 1 }).lean();
  res.json({ requests: users.map((u) => ({ user: toPublicUser(u), since: u.pendingSince, orgOnly: Boolean(u.orgOnly) })) });
}

export async function approve(req, res) {
  const org = await ownedBy(req.userId);
  const target = assertObjectId(req.params.userId, "user id");
  const user = await enter(target, org._id, { pendingOrganization: org._id });
  if (!user) throw notFound("They're no longer waiting to join");
  await announce(user, { joined: org.name });
  await tellOwner(org._id);
  await settle({ key: requestKey(org._id, target) }, "approved");
  await notify(target, { type: "org.joined", actor: req.userId, organization: org });
  res.json({ user: toPublicUser(user) });
}

export async function decline(req, res) {
  const org = await ownedBy(req.userId);
  const target = assertObjectId(req.params.userId, "user id");
  const user = await User.findOneAndUpdate(
    { _id: target, pendingOrganization: org._id },
    { $set: { pendingOrganization: null, pendingSince: null } },
    { returnDocument: "after" }
  ).lean();
  if (!user) throw notFound("They're no longer waiting to join");
  emitToUser(target, "account:updated", { user: await selfDTO(user), declinedBy: org.name });
  await tellOwner(org._id);
  await settle({ key: requestKey(org._id, target) }, "declined");
  await notify(target, { type: "org.declined", actor: req.userId, organization: org });
  res.status(204).end();
}
