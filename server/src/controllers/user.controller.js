import mongoose from "mongoose";
import { z } from "zod";
import { UPLOAD_URL_RE } from "../middleware/upload.js";
import { Conversation } from "../models/Conversation.js";
import { MAX_ALLOWED, PUBLIC_USER_FIELDS, User, VISIBILITY, contactFor, toPublicUser } from "../models/User.js";
import { SIDES, reachableAnywhere, reachableBy } from "../services/access.js";
import { selfDTO } from "../services/organizations.js";
import { emitToConversations } from "../socket/index.js";
import { assertObjectId, escapeRegex, isObjectId, notFound } from "../utils/http.js";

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
  // Spaces, dashes, dots and brackets are dropped: "+91 98765-43210" is kept as +919876543210.
  phone: z
    .string()
    .transform((v) => v.replace(/[\s().-]/g, ""))
    .refine((v) => v === "" || /^\+[1-9]\d{6,14}$/.test(v), "Start with + and the country code, like +91 98765 43210")
    .optional(),
  email: z.string().trim().toLowerCase().max(100).pipe(z.email("That email doesn't look right")).optional(),
  privacy: z
    .object({
      phone: z.enum(VISIBILITY).optional(),
      phoneAllow: z.array(z.string().refine(isObjectId, "Invalid person")).max(MAX_ALLOWED).optional(),
      email: z.enum(VISIBILITY).optional(),
      emailAllow: z.array(z.string().refine(isObjectId, "Invalid person")).max(MAX_ALLOWED).optional(),
    })
    .optional(),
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
  const user = await User.findOne(known ? { _id } : { $and: [{ _id }, await reachableAnywhere(req.userId)] })
    .select(`${PUBLIC_USER_FIELDS} phone email privacy`)
    .lean();
  if (!user) throw notFound("User not found");
  // Phone and email only as their owner allows (Settings, Privacy).
  res.json({ user: { ...toPublicUser(user), contact: contactFor(user, req.userId) } });
}

export async function updateMe(req, res) {
  const { privacy, ...fields } = req.body;
  const $set = { ...fields };
  for (const [k, v] of Object.entries(privacy || {})) {
    $set[`privacy.${k}`] = Array.isArray(v) ? [...new Set(v)].filter((id) => id !== req.userId) : v;
  }
  const user = await User.findByIdAndUpdate(req.userId, { $set }, { returnDocument: "after", runValidators: true }).lean();
  if (!user) throw notFound("User not found");

  // Let everyone who shares a conversation with me see the new name/avatar live.
  const convs = await Conversation.find({ "participants.user": user._id }, { _id: 1 }).lean();
  emitToConversations(convs.map((c) => String(c._id)), "user:updated", toPublicUser(user));

  res.json({ user: await selfDTO(user) });
}
