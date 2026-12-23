import { z } from "zod";
import { UPLOAD_URL_RE } from "../middleware/upload.js";
import { Moment, MOMENT_TTL_MS } from "../models/Moment.js";
import { PUBLIC_USER_FIELDS, toPublicUser, User } from "../models/User.js";
import { sideOf, SIDES } from "../services/access.js";
import { removeUnusedFiles } from "../services/files.js";
import { pushLater } from "../services/push.js";
import { listMoments, momentAudience, toMomentDTO } from "../services/moments.js";
import { filesExist } from "../services/storage.js";
import { emitToUser } from "../socket/index.js";
import { badRequest, forbidden, isObjectId, notFound } from "../utils/http.js";
import { e2eeSchema } from "./message.controller.js";

const MAX_ACTIVE = 30; // per person at a time
const MAX_AUDIENCE = 1001; // the audience and the owner
const b64url = (max) => z.string().min(1).max(max).regex(/^[A-Za-z0-9_-]+$/, "Invalid encoding");
const objectId = z.string().refine(isObjectId, "Invalid id");
const keyEntry = z.object({ recipient: objectId, epk: b64url(64), iv: b64url(32), ct: b64url(128), sig: b64url(128) });
const side = z.enum(SIDES).optional();

export const listSchema = z.object({ side });
export const commentSchema = z.object({ e2ee: e2eeSchema.extend({ ct: b64url(4000) }) });
const MAX_COMMENTS = 500; // on one moment
export const createSchema = z
  .object({
    side,
    ref: b64url(64),
    kind: z.enum(["image", "video", "text"]),
    media: z.object({ url: z.string().regex(UPLOAD_URL_RE, "Invalid file"), size: z.number().int().min(0).max(1024 ** 3) }).optional(),
    music: z.object({ url: z.string().regex(UPLOAD_URL_RE, "Invalid file"), size: z.number().int().min(0).max(1024 ** 3) }).optional(),
    e2ee: e2eeSchema.extend({ ct: b64url(40_000) }),
    keys: z.array(keyEntry).min(1).max(MAX_AUDIENCE),
  })
  .refine((m) => (m.kind === "text") === !m.media, { message: "Photos and videos need their file; text moments have none" })
  .refine((m) => !m.music || m.kind !== "video", { message: "A video has its own sound" });

const now = () => new Date();

/** GET /moments?side= — what I can see on this side, mine included. */
export async function list(req, res) {
  const organization = await sideOf(req.userId, req.validQuery.side);
  res.json({ moments: await listMoments(req.userId, organization) });
}

/** GET /moments/audience?side= — who a moment posted now would reach, with the keys to wrap it for. */
export async function audience(req, res) {
  const organization = await sideOf(req.userId, req.validQuery.side);
  res.json({ users: await momentAudience(req.userId, organization) });
}

/** POST /moments — share one for a day. Its key must be wrapped for me and only for my audience. */
export async function create(req, res) {
  const me = req.userId;
  const { side: chosen, ref, kind, media, music, e2ee, keys } = req.body;
  const organization = await sideOf(me, chosen);
  if ((await Moment.countDocuments({ owner: me, expiresAt: { $gt: now() } })) >= MAX_ACTIVE) {
    throw badRequest(`You can have up to ${MAX_ACTIVE} moments at a time. Delete one, or wait until one is a day old.`);
  }
  const allowed = new Set([String(me), ...(await momentAudience(me, organization)).map((u) => u._id)]);
  const recipients = keys.map((k) => k.recipient);
  if (new Set(recipients).size !== recipients.length) throw badRequest("Each person needs exactly one key");
  if (!recipients.includes(String(me))) throw badRequest("Your own key is missing");
  if (recipients.some((r) => !allowed.has(r))) throw forbidden("Moments can only be shared with people you chat with");
  const files = [media, music].filter(Boolean).map((f) => f.url.slice("/uploads/".length));
  if (files.length && !(await filesExist(files))) throw badRequest("The file wasn't uploaded");

  const created = await Moment.create({
    owner: me,
    organization,
    ref,
    kind,
    media,
    music,
    e2ee,
    keys: keys.map(({ recipient, ...k }) => ({ user: recipient, ...k })),
    expiresAt: new Date(Date.now() + MOMENT_TTL_MS),
  });
  const owner = await User.findById(me, PUBLIC_USER_FIELDS).lean();
  const doc = { ...created.toObject(), owner };
  for (const r of recipients) if (r !== String(me)) emitToUser(r, "moment:new", toMomentDTO(doc, r));
  emitToUser(String(me), "moment:new", toMomentDTO(doc, me)); // my other devices
  res.status(201).json({ moment: toMomentDTO(doc, me) });
}

/** POST /moments/:id/seen — I watched it. Its owner sees the count go up. */
export async function seen(req, res) {
  const id = req.params.id;
  if (!isObjectId(id)) throw notFound("Moment not found");
  const at = now();
  const m = await Moment.findOneAndUpdate(
    { _id: id, "keys.user": req.userId, owner: { $ne: req.userId }, expiresAt: { $gt: at }, "views.user": { $ne: req.userId } },
    { $push: { views: { user: req.userId, at } } },
    { projection: { owner: 1, views: 1 }, returnDocument: "after" }
  ).lean();
  if (m) {
    const viewer = toPublicUser(await User.findById(req.userId, PUBLIC_USER_FIELDS).lean());
    emitToUser(String(m.owner), "moment:seen", { momentId: id, viewCount: m.views.length, user: viewer, at });
  } else if (!(await Moment.exists({ _id: id, "keys.user": req.userId, expiresAt: { $gt: at } }))) {
    throw notFound("Moment not found");
  }
  res.status(204).end();
}

/** POST /moments/:id/comments — say something to its owner. Only they (and I) ever get it. */
export async function comment(req, res) {
  const id = req.params.id;
  const me = req.userId;
  if (!isObjectId(id)) throw notFound("Moment not found");
  const at = now();
  const entry = { user: me, e2ee: req.body.e2ee, at };
  const m = await Moment.findOneAndUpdate(
    { _id: id, "keys.user": me, owner: { $ne: me }, expiresAt: { $gt: at }, commentCount: { $lt: MAX_COMMENTS } },
    { $push: { comments: entry }, $inc: { commentCount: 1 } },
    { projection: { owner: 1, commentCount: 1, comments: { $slice: -1 } }, returnDocument: "after" }
  ).lean();
  if (!m) {
    const found = await Moment.findOne({ _id: id, "keys.user": me, expiresAt: { $gt: at } }, { owner: 1 }).lean();
    if (!found) throw notFound("Moment not found");
    throw badRequest(String(found.owner) === String(me) ? "You can't comment on your own moment" : "This moment can't take more comments");
  }
  const user = toPublicUser(await User.findById(me, PUBLIC_USER_FIELDS).lean());
  const dto = { _id: String(m.comments[0]._id), user, e2ee: entry.e2ee, at };
  emitToUser(String(m.owner), "moment:comment", { momentId: id, comment: dto, commentCount: m.commentCount });
  // The words stay encrypted: the phone only says who.
  pushLater([m.owner], { title: `${user.displayName} commented on your moment`, tag: `moment:${id}`, data: { open: "moments", momentId: id } });
  res.status(201).json({ comment: dto });
}

/** GET /moments/:id/comments — what people said about my moment, latest first. Only for its owner. */
export async function comments(req, res) {
  const id = req.params.id;
  if (!isObjectId(id)) throw notFound("Moment not found");
  const m = await Moment.findOne({ _id: id, owner: req.userId, expiresAt: { $gt: now() } }, { comments: 1 })
    .populate({ path: "comments.user", select: PUBLIC_USER_FIELDS })
    .lean();
  if (!m) throw notFound("Moment not found");
  const list = m.comments.filter((c) => c.user?._id).sort((a, b) => b.at - a.at);
  res.json({ comments: list.map((c) => ({ _id: String(c._id), user: toPublicUser(c.user), e2ee: c.e2ee, at: c.at })) });
}

/** GET /moments/:id/views — who has seen my moment, latest first. Only for its owner. */
export async function views(req, res) {
  const id = req.params.id;
  if (!isObjectId(id)) throw notFound("Moment not found");
  const m = await Moment.findOne({ _id: id, owner: req.userId, expiresAt: { $gt: now() } }, { views: 1 })
    .populate({ path: "views.user", select: PUBLIC_USER_FIELDS })
    .lean();
  if (!m) throw notFound("Moment not found");
  const list = m.views.filter((v) => v.user?._id).sort((a, b) => b.at - a.at);
  res.json({ views: list.map((v) => ({ user: toPublicUser(v.user), at: v.at })) });
}

/** DELETE /moments/:id — take mine down before its day is over. */
export async function remove(req, res) {
  const id = req.params.id;
  if (!isObjectId(id)) throw notFound("Moment not found");
  const m = await Moment.findOneAndDelete({ _id: id, owner: req.userId }, { projection: { media: 1, music: 1, "keys.user": 1 } }).lean();
  if (!m) throw notFound("Moment not found");
  for (const k of m.keys) emitToUser(String(k.user), "moment:removed", { momentId: id });
  const files = [m.media?.url, m.music?.url].filter(Boolean);
  if (files.length) await removeUnusedFiles(files);
  res.status(204).end();
}
