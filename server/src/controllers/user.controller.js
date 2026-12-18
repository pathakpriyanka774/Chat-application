import mongoose from "mongoose";
import { z } from "zod";
import { UPLOAD_URL_RE } from "../middleware/upload.js";
import { Conversation } from "../models/Conversation.js";
import { PUBLIC_USER_FIELDS, User, toPublicUser, toSelfUser } from "../models/User.js";
import { emitToConversations } from "../socket/index.js";
import { assertObjectId, escapeRegex, notFound } from "../utils/http.js";

export const listUsersSchema = z.object({
  search: z.string().trim().max(40).optional().default(""),
  limit: z.coerce.number().int().min(1).max(100).optional().default(50),
});

export const updateMeSchema = z.object({
  displayName: z.string().trim().min(1, "Name can't be empty").max(40).optional(),
  bio: z.string().trim().max(160).optional(),
  avatar: z
    .string()
    .refine((v) => v === "" || UPLOAD_URL_RE.test(v), "Invalid avatar")
    .optional(),
});

/** Directory of everyone except me, for "Contacts" and "New chat / group". */
export async function listUsers(req, res) {
  const { search, limit } = req.validQuery;
  const filter = { _id: { $ne: new mongoose.Types.ObjectId(req.userId) } };
  if (search) {
    const re = new RegExp(escapeRegex(search), "i");
    filter.$or = [{ username: re }, { displayName: re }];
  }
  const users = await User.find(filter)
    .select(PUBLIC_USER_FIELDS)
    .sort({ displayName: 1, username: 1 })
    .collation({ locale: "en", strength: 2 })
    .limit(limit)
    .lean();
  res.json({ users: users.map(toPublicUser) });
}

export async function getUser(req, res) {
  assertObjectId(req.params.id, "user id");
  const user = await User.findById(req.params.id).select(PUBLIC_USER_FIELDS).lean();
  if (!user) throw notFound("User not found");
  res.json({ user: toPublicUser(user) });
}

export async function updateMe(req, res) {
  const user = await User.findByIdAndUpdate(req.userId, { $set: req.body }, { returnDocument: "after", runValidators: true }).lean();
  if (!user) throw notFound("User not found");

  // Let everyone who shares a conversation with me see the new name/avatar live.
  const convs = await Conversation.find({ "participants.user": user._id }, { _id: 1 }).lean();
  emitToConversations(convs.map((c) => String(c._id)), "user:updated", toPublicUser(user));

  res.json({ user: toSelfUser(user) });
}
