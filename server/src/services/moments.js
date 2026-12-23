import { Conversation } from "../models/Conversation.js";
import { Moment } from "../models/Moment.js";
import { PUBLIC_USER_FIELDS, toPublicUser, User } from "../models/User.js";
import { removeUnusedFiles } from "./files.js";

const AUDIENCE_MAX = 1000;
const SWEEP_EVERY_MS = 5 * 60 * 1000;

/**
 * Who sees a moment posted on a side: everyone the owner has a direct chat with there, once
 * something has been said in it, who is still on that side and has keys to read it with.
 */
export async function momentAudience(userId, organization) {
  const chats = await Conversation.find(
    { type: "direct", organization: organization ?? null, "participants.user": userId, lastMessage: { $ne: null } },
    { "participants.user": 1 }
  ).lean();
  const me = String(userId);
  const ids = [...new Set(chats.flatMap((c) => c.participants.map((p) => String(p.user))).filter((id) => id !== me))];
  if (!ids.length) return [];
  const users = await User.find(
    { _id: { $in: ids }, "publicKeys.dh": { $exists: true }, ...(organization ? { organization } : { orgOnly: { $ne: true } }) },
    PUBLIC_USER_FIELDS
  )
    .limit(AUDIENCE_MAX)
    .lean();
  return users.map(toPublicUser);
}

/** One moment as `viewer` gets it: their own copy of the key, and whether they've seen it (owners: how many have). */
export function toMomentDTO(m, viewer) {
  const me = String(viewer);
  const owner = m.owner?._id ? toPublicUser(m.owner) : { _id: String(m.owner) };
  const mine = owner._id === me;
  const entry = (m.keys || []).find((k) => String(k.user) === me);
  return {
    _id: String(m._id),
    owner,
    orgId: m.organization ? String(m.organization) : null, // its side
    ref: m.ref,
    kind: m.kind,
    media: m.media ? { url: m.media.url, size: m.media.size } : null,
    music: m.music ? { url: m.music.url, size: m.music.size } : null,
    e2ee: m.e2ee,
    key: entry ? { recipient: me, epk: entry.epk, iv: entry.iv, ct: entry.ct, sig: entry.sig } : null,
    seen: mine || (m.views || []).some((v) => String(v.user) === me),
    ...(mine && { viewCount: (m.views || []).length, commentCount: m.commentCount ?? 0 }),
    createdAt: m.createdAt,
    expiresAt: m.expiresAt,
  };
}

/** The moments this user may see on a side, theirs included, oldest first. */
export async function listMoments(userId, organization) {
  const items = await Moment.find(
    { "keys.user": userId, organization: organization ?? null, expiresAt: { $gt: new Date() } },
    { owner: 1, organization: 1, ref: 1, kind: 1, media: 1, music: 1, e2ee: 1, views: 1, commentCount: 1, expiresAt: 1, createdAt: 1, keys: { $elemMatch: { user: userId } } }
  )
    .sort({ createdAt: 1 })
    .populate({ path: "owner", select: PUBLIC_USER_FIELDS })
    .lean();
  return items.map((m) => toMomentDTO(m, userId));
}

/** Delete moments whose day is over, with their files. Returns how many went. */
export async function sweepMoments(now = new Date()) {
  const gone = await Moment.find({ expiresAt: { $lte: now } }, { media: 1, music: 1 }).limit(1000).lean();
  if (!gone.length) return 0;
  await Moment.deleteMany({ _id: { $in: gone.map((m) => m._id) } });
  await removeUnusedFiles(gone.flatMap((m) => [m.media?.url, m.music?.url]).filter(Boolean));
  return gone.length;
}

/** Every few minutes (and once now), on its own: a day-old moment shouldn't wait for traffic. */
export function startMomentSweeper() {
  const run = () =>
    sweepMoments()
      .then((n) => n && console.log(`[moments] removed ${n} that were a day old`))
      .catch((err) => console.error("[moments] sweep failed", err.message));
  run();
  setInterval(run, SWEEP_EVERY_MS).unref();
}
