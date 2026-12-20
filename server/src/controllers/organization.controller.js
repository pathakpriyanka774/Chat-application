import { z } from "zod";
import { Conversation } from "../models/Conversation.js";
import { Organization } from "../models/Organization.js";
import { User, toPublicUser } from "../models/User.js";
import { createOrganization, findByCode, renewCode, replaceOwner, selfDTO } from "../services/organizations.js";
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

/** Only from "no organization", so two requests at once can't end up in two. */
const enter = (userId, organization) =>
  User.findOneAndUpdate({ _id: userId, organization: null }, { $set: { organization } }, { returnDocument: "after" }).lean();

export async function create(req, res) {
  if (!(await User.exists({ _id: req.userId, organization: null }))) throw conflict(ONE);
  const org = await createOrganization(req.body.name, req.userId);
  const user = await enter(req.userId, org._id);
  if (!user) {
    await Organization.deleteOne({ _id: org._id });
    throw conflict(ONE);
  }
  res.status(201).json({ user: await announce(user) });
}

export async function join(req, res) {
  const org = await findByCode(req.body.code);
  const user = await enter(req.userId, org._id);
  if (!user) throw conflict(ONE);
  res.json({ user: await announce(user) });
}

/** Take someone out of their organization, and with it out of its groups. */
async function takeOut(userId, organization, extra) {
  const user = await User.findOneAndUpdate({ _id: userId, organization }, { $set: { organization: null } }, { returnDocument: "after" }).lean();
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
  res.status(204).end();
}
