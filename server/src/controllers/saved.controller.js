import { z } from "zod";
import { SavedItem } from "../models/SavedItem.js";
import { User } from "../models/User.js";
import { assertAttachmentsExist } from "../services/chat.service.js";
import { removeUnusedFiles } from "../services/files.js";
import { emitToUser } from "../socket/index.js";
import { badRequest, isObjectId, notFound } from "../utils/http.js";
import { e2eeSchema } from "./message.controller.js";

const MAX_ITEMS = 2000;
const TEXT_KINDS = ["note", "link"];
const b64url = (max) => z.string().min(1).max(max).regex(/^[A-Za-z0-9_-]+$/, "Invalid encoding");

export const keySchema = z.object({ epk: b64url(64), iv: b64url(32), ct: b64url(128), sig: b64url(128) });
export const createSchema = z
  .object({
    kind: z.enum(["image", "video", "audio", "voice", "file", "note", "link"]),
    file: z.object({ url: z.string().max(200), size: z.number().int().min(0).max(1024 ** 3).optional() }).optional(),
    e2ee: e2eeSchema,
  })
  .refine((v) => TEXT_KINDS.includes(v.kind) === !v.file, "Files need a file; notes and links can't have one");
export const updateSchema = z
  .object({ e2ee: e2eeSchema.optional(), pinned: z.boolean().optional() })
  .refine((v) => v.e2ee || v.pinned !== undefined, "Nothing to change");

const toDTO = (i) => ({
  _id: String(i._id),
  kind: i.kind,
  file: i.file ? { url: i.file.url, size: i.file.size } : null,
  e2ee: { v: i.e2ee.v, epoch: i.e2ee.epoch, iv: i.e2ee.iv, ct: i.e2ee.ct, sig: i.e2ee.sig },
  pinned: i.pinned,
  createdAt: i.createdAt,
  updatedAt: i.updatedAt,
});
const keyDTO = (k) => (k?.ct ? { epk: k.epk, iv: k.iv, ct: k.ct, sig: k.sig } : null);

/** GET /saved — everything I saved, plus the key to it (encrypted to me). */
export async function list(req, res) {
  const [user, items] = await Promise.all([
    User.findById(req.userId, { savedKey: 1 }).lean(),
    SavedItem.find({ owner: req.userId }).sort({ createdAt: -1 }).limit(MAX_ITEMS).lean(),
  ]);
  res.json({ key: keyDTO(user?.savedKey), items: items.map(toDTO) });
}

/** PUT /saved/key — set once. If another tab was first, its key is returned and wins. */
export async function putKey(req, res) {
  await User.updateOne({ _id: req.userId, "savedKey.ct": { $exists: false } }, { $set: { savedKey: req.body } });
  const user = await User.findById(req.userId, { savedKey: 1 }).lean();
  res.json({ key: keyDTO(user.savedKey) });
}

export async function create(req, res) {
  const { kind, file, e2ee } = req.body;
  if (file) await assertAttachmentsExist([file]);
  if ((await SavedItem.countDocuments({ owner: req.userId })) >= MAX_ITEMS) {
    throw badRequest(`Saved is full (${MAX_ITEMS} items). Delete something you no longer need.`);
  }
  const item = toDTO(await SavedItem.create({ owner: req.userId, kind, file, e2ee }));
  emitToUser(req.userId, "saved:changed", { item });
  res.status(201).json({ item });
}

export async function update(req, res) {
  if (!isObjectId(req.params.id)) throw notFound("Saved item not found");
  const doc = await SavedItem.findOneAndUpdate({ _id: req.params.id, owner: req.userId }, { $set: req.body }, { returnDocument: "after" });
  if (!doc) throw notFound("Saved item not found");
  const item = toDTO(doc);
  emitToUser(req.userId, "saved:changed", { item });
  res.json({ item });
}

export async function remove(req, res) {
  if (!isObjectId(req.params.id)) throw notFound("Saved item not found");
  const doc = await SavedItem.findOneAndDelete({ _id: req.params.id, owner: req.userId });
  if (!doc) throw notFound("Saved item not found");
  if (doc.file) await removeUnusedFiles([doc.file.url]);
  emitToUser(req.userId, "saved:changed", { removedId: String(doc._id) });
  res.status(204).end();
}
