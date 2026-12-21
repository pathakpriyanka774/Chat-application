import mongoose from "mongoose";
import { z } from "zod";
import { UPLOAD_URL_RE } from "../middleware/upload.js";
import { Conversation } from "../models/Conversation.js";
import { PUBLIC_USER_FIELDS, User, toPublicUser } from "../models/User.js";
import { SIDES, reachableAnywhere, reachableBy } from "../services/access.js";
import { selfDTO } from "../services/organizations.js";
import { emitToConversations } from "../socket/index.js";
import { assertObjectId, escapeRegex, notFound } from "../utils/http.js";

export const listUsersSchema = z.object({
  search: z.string().trim().max(40).optional().default(""),
  limit: z.coerce.number().int().min(1).max(100).optional().default(50),
  side: z.enum(SIDES).optional(),
});

export const updateMeSchema = z.object({
  displayName: z.string().trim().min(1, "Name can't be empty").max(40).optional(),
  bio: z.string().trim().max(160).optional(),
  avatar: z
    .string()
    .refine((v) => v === "" || UPLOAD_URL_RE.test(v), "Invalid avatar")
    .optional(),
  isPrivate: z.boolean().optional(),
});

/** Directory of the people I can reach on one side, for "Contacts" and "New chat / group". */
export async function listUsers(req, res) {
  const { search, limit, side } = req.validQuery;
  const and = [{ _id: { $ne: new mongoose.Types.ObjectId(req.userId) } }, await reachableBy(req.userId, side)];
  if (search) {
    const re = new RegExp(escapeRegex(search), "i");
    and.push({ $or: [{ username: re }, { displayName: re }] });
  }
  const users = await User.find({ $and: and })
    .select(PUBLIC_USER_FIELDS)
    .sort({ displayName: 1, username: 1 })
    .collation({ locale: "en", strength: 2 })
    .limit(limit)
    .lean();
  res.json({ users: users.map(toPublicUser) });
}

export async function getUser(req, res) {
  assertObjectId(req.params.id, "user id");
  const _id = new mongoose.Types.ObjectId(req.params.id);
  // Besides the people I can reach, those I share a chat with.
  const known = req.params.id === req.userId || (await Conversation.exists({ "participants.user": { $all: [new mongoose.Types.ObjectId(req.userId), _id] } }));
  const user = await User.findOne(known ? { _id } : { $and: [{ _id }, await reachableAnywhere(req.userId)] }).select(PUBLIC_USER_FIELDS).lean();
  if (!user) throw notFound("User not found");
  res.json({ user: toPublicUser(user) });
}

export async function updateMe(req, res) {
  const user = await User.findByIdAndUpdate(req.userId, { $set: req.body }, { returnDocument: "after", runValidators: true }).lean();
  if (!user) throw notFound("User not found");

  // Let everyone who shares a conversation with me see the new name/avatar live.
  const convs = await Conversation.find({ "participants.user": user._id }, { _id: 1 }).lean();
  emitToConversations(convs.map((c) => String(c._id)), "user:updated", toPublicUser(user));

  res.json({ user: await selfDTO(user) });
}
