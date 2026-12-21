import { z } from "zod";
import { Pad, PadUpdate, updateId, updatesOf } from "../models/Pad.js";
import { PUBLIC_USER_FIELDS, toPublicUser, User } from "../models/User.js";
import { assertCanWrite } from "../services/access.js";
import { loadConversationForMember } from "../services/chat.service.js";
import { notify, padAskKey, settle } from "../services/notifications.js";
import { canEditPad, deletePads, loadPad, ownsPad } from "../services/pads.js";
import { emitToPad, emitToUser, evictFromPad } from "../socket/index.js";
import { badRequest, forbidden, HttpError, isObjectId, notFound } from "../utils/http.js";
import { e2eeSchema } from "./message.controller.js";

const MAX_PADS = 100; // per person and chat
const MAX_BYTES = 6_000_000; // one page
const b64url = (max) => z.string().min(1).max(max).regex(/^[A-Za-z0-9_-]+$/, "Invalid encoding");
const objectId = z.string().refine(isObjectId, "Invalid id");
const keyEntry = z.object({ recipient: objectId, epk: b64url(64), iv: b64url(32), ct: b64url(128), sig: b64url(128) });
// Merged pages are bigger than single messages.
const pageEnvelope = e2eeSchema.extend({ ct: b64url(MAX_BYTES / 2) });

export const createSchema = z.object({ ref: b64url(64), head: e2eeSchema, key: keyEntry });
export const updateSchema = z
  .object({
    head: e2eeSchema.optional(),
    shared: z.boolean().optional(),
    editors: z.array(objectId).max(256).optional(),
    keys: z.array(keyEntry).max(256).optional(),
  })
  .refine((v) => Object.keys(v).length, "Nothing to change");
export const changeSchema = z.object({ e2ee: pageEnvelope });
export const mergeSchema = z.object({ upTo: z.number().int().min(1), e2ee: pageEnvelope });

const toKey = ({ recipient, epk, iv, ct, sig }) => ({ user: recipient, epk, iv, ct, sig });

function toDTO(pad, userId) {
  const mine = pad.keys.find((k) => String(k.user) === String(userId));
  return {
    _id: String(pad._id),
    conversation: String(pad.conversation),
    owner: toPublicUser(pad.owner),
    ref: pad.ref,
    head: pad.head,
    key: mine ? { epk: mine.epk, iv: mine.iv, ct: mine.ct, sig: mine.sig } : null,
    keyed: pad.keys.map((k) => String(k.user)),
    shared: pad.shared,
    sharedAt: pad.sharedAt,
    editors: pad.editors.map(String),
    editedAt: pad.editedAt,
    createdAt: pad.createdAt,
  };
}

/** GET /conversations/:id/pads — mine, and the ones shared in this chat. */
export async function list(req, res) {
  const { conv } = await loadConversationForMember(req.params.id, req.userId);
  const pads = await Pad.find({ conversation: conv._id, $or: [{ owner: req.userId }, { shared: true }] })
    .sort({ editedAt: -1 })
    .populate({ path: "owner", select: PUBLIC_USER_FIELDS })
    .lean();
  res.json({ pads: pads.filter((p) => p.owner).map((p) => toDTO(p, req.userId)) });
}

export async function create(req, res) {
  const { conv } = await loadConversationForMember(req.params.id, req.userId);
  await assertCanWrite(conv, req.userId);
  const { ref, head, key } = req.body;
  if (key.recipient !== req.userId) throw badRequest("Invalid key");
  if ((await Pad.countDocuments({ conversation: conv._id, owner: req.userId })) >= MAX_PADS) {
    throw badRequest(`You have ${MAX_PADS} notepads in this chat. Delete one you no longer need.`);
  }
  const created = await Pad.create({ conversation: conv._id, owner: req.userId, ref, head, keys: [toKey(key)] });
  const { pad } = await loadPad(String(created._id), req.userId);
  emitToUser(req.userId, "pad:changed", { pad: toDTO(pad, req.userId) });
  res.status(201).json({ pad: toDTO(pad, req.userId) });
}

/** GET /pads/:id — the page: every stored change in order, and who signed them. */
export async function get(req, res) {
  const { pad } = await loadPad(req.params.id, req.userId);
  const updates = await PadUpdate.find(updatesOf(pad._id)).sort({ _id: 1 }).lean();
  const authors = await User.find({ _id: { $in: [...new Set(updates.map((u) => String(u.by)))] } }, { "publicKeys.sign": 1 }).lean();
  res.json({
    pad: toDTO(pad, req.userId),
    updates: updates.map((u) => ({ seq: u.seq, by: String(u.by), merged: u.merged, e2ee: u.e2ee })),
    authors: Object.fromEntries(authors.map((a) => [String(a._id), a.publicKeys?.sign])),
  });
}

/** PATCH /pads/:id — owner only: title, who can see it, who can write in it. */
export async function update(req, res) {
  const { pad: before, members, conv } = await loadPad(req.params.id, req.userId);
  if (!ownsPad(before, req.userId)) throw forbidden("Only the owner can change this notepad's settings");
  const { head, shared, editors, keys } = req.body;
  if (shared ?? before.shared) await assertCanWrite(conv, req.userId);

  const $set = {};
  if (head) $set.head = head;
  if (editors) $set.editors = editors.filter((id) => members.includes(id) && id !== req.userId);
  if (shared !== undefined && shared !== before.shared) Object.assign($set, { shared, sharedAt: shared ? new Date() : null });
  if (keys) {
    const fresh = keys.filter((k) => members.includes(k.recipient) && k.recipient !== req.userId);
    const replaced = new Set(fresh.map((k) => k.recipient));
    $set.keys = [...before.keys.filter((k) => !replaced.has(String(k.user))), ...fresh.map(toKey)];
  }
  await Pad.updateOne({ _id: before._id }, { $set });

  const { pad } = await loadPad(req.params.id, req.userId);
  if (before.shared && !pad.shared) await evictFromPad(String(pad._id), req.userId);
  if (pad.shared) {
    const had = new Set(before.editors.map(String));
    const allowed = pad.editors.map(String).filter((u) => !had.has(u));
    if (allowed.length) await settle({ key: { $in: allowed.map((u) => padAskKey(pad._id, u)) } }, "approved");
  }
  for (const u of members) {
    if (pad.shared || u === req.userId) emitToUser(u, "pad:changed", { pad: toDTO(pad, u) });
    else if (before.shared) emitToUser(u, "pad:removed", { padId: String(pad._id), conversationId: String(pad.conversation), reason: "unshared" });
  }
  res.json({ pad: toDTO(pad, req.userId) });
}

export async function remove(req, res) {
  const { pad, members } = await loadPad(req.params.id, req.userId);
  if (!ownsPad(pad, req.userId)) throw forbidden("Only the owner can delete this notepad");
  await deletePads({ _id: pad._id });
  for (const u of pad.shared ? members : [req.userId]) {
    emitToUser(u, "pad:removed", { padId: String(pad._id), conversationId: String(pad.conversation), reason: "deleted" });
  }
  res.status(204).end();
}

/** POST /pads/:id/updates — store one encrypted change and pass it on to everyone watching. */
export async function addUpdate(req, res) {
  const { pad, conv } = await loadPad(req.params.id, req.userId);
  if (!canEditPad(pad, req.userId)) throw forbidden("You can only view this notepad");
  if (pad.shared) await assertCanWrite(conv, req.userId);
  const { e2ee } = req.body;
  const size = e2ee.ct.length;
  // The access check is repeated here so that it can't change between the check and the write.
  const next = await Pad.findOneAndUpdate(
    { _id: pad._id, bytes: { $lt: MAX_BYTES - size }, $or: [{ owner: req.userId }, { shared: true, editors: req.userId }] },
    { $inc: { seq: 1, bytes: size }, $set: { editedAt: new Date() } },
    { returnDocument: "after", projection: { seq: 1 } }
  );
  if (!next) {
    if (pad.bytes >= MAX_BYTES - size) throw new HttpError(413, "This notepad is full. Continue in a new one.");
    throw forbidden("You can only view this notepad");
  }
  const { seq } = next;
  await PadUpdate.create({ _id: updateId(pad._id, seq), seq, by: req.userId, e2ee, size });
  emitToPad(String(pad._id), "pad:update", { padId: String(pad._id), seq, by: req.userId, e2ee });
  res.status(201).json({ seq });
}

/** POST /pads/:id/merge — replace changes 1…upTo with one that contains them all. */
export async function merge(req, res) {
  const { pad } = await loadPad(req.params.id, req.userId);
  if (!canEditPad(pad, req.userId)) throw forbidden("You can only view this notepad");
  const { upTo, e2ee } = req.body;
  // Replace first, then delete: a page read in between still has everything. If someone
  // else already merged past this point, the change is gone and there is nothing to do.
  const r = await PadUpdate.updateOne({ _id: updateId(pad._id, upTo) }, { $set: { by: req.userId, e2ee, size: e2ee.ct.length, merged: true } });
  if (r.matchedCount) {
    await PadUpdate.deleteMany(updatesOf(pad._id, upTo));
    const [sum] = await PadUpdate.aggregate([{ $match: updatesOf(pad._id) }, { $group: { _id: null, bytes: { $sum: "$size" } } }]);
    await Pad.updateOne({ _id: pad._id }, { $set: { bytes: sum?.bytes || 0 } });
  }
  res.status(204).end();
}

/** POST /pads/:id/ask — a viewer would like to write too. */
export async function ask(req, res) {
  const { pad, conv } = await loadPad(req.params.id, req.userId);
  if (canEditPad(pad, req.userId)) throw badRequest("You can already edit this notepad");
  const user = await User.findById(req.userId, PUBLIC_USER_FIELDS).lean();
  if (!user) throw notFound("User not found");
  emitToUser(String(pad.owner._id), "pad:ask", { padId: String(pad._id), conversationId: String(pad.conversation), user: toPublicUser(user) });
  await notify(pad.owner._id, {
    type: "pad.ask",
    key: padAskKey(pad._id, req.userId),
    actor: req.userId,
    conversation: { _id: pad.conversation, name: conv?.type === "group" ? conv.name : "" },
    pad: pad._id,
    state: "pending",
  });
  res.status(204).end();
}
