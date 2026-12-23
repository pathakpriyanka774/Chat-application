/**
 * End-to-end encryption for the app: account keys, conversation keys, and turning
 * server DTOs (ciphertext) into plaintext DTOs the UI can render. The primitives live in
 * e2ee-core.js; this module holds the session state and talks to the API.
 */
import { api, ApiError, assetUrl, uploadFile } from "./api";
import * as core from "./e2ee-core";
import { deleteIdentity, loadIdentity, saveIdentity } from "./keystore";
import { extractLinks } from "./text";

let me = null; // { id, publicKeys, keys: { dh, sign } }
const convKeys = new Map(); // "convId:epoch" -> Promise<CryptoKey | null>
const opened = new Map(); // "messageId|iv" -> Promise<{ payload, verified } | { locked }>
const fileUrls = new Map(); // upload url -> Promise<object URL>

export const isUnlocked = () => Boolean(me);
export const myIdentity = () => me;

export async function ensureSupported() {
  if (!(await core.isSupported())) {
    throw new ApiError(0, "This browser is too old for ChitChat. Please update it (Chrome 137+, Firefox 130+, Safari 17+).");
  }
}

/* ----------------------------------------------------------- account */

/** New account (or a pre-encryption account being upgraded): keys + sealed vault. */
export async function createAccountMaterial(password) {
  await ensureSupported();
  const kdf = core.newKdfParams();
  const { authSecret, vaultKey } = await core.deriveAccountKeys(password, kdf);
  const identity = await core.generateIdentity();
  return {
    authSecret,
    kdf,
    publicKeys: identity.publicKeys,
    keyVault: await core.sealVault(vaultKey, identity.secret),
    secret: identity.secret,
  };
}

export async function deriveLogin(password, kdf) {
  await ensureSupported();
  return core.deriveAccountKeys(password, kdf);
}

async function activate(user, secret) {
  const keys = await core.importIdentity(secret);
  me = { id: user._id, publicKeys: user.publicKeys, keys };
  await saveIdentity(user._id, { publicKeys: user.publicKeys, keys }).catch(() => {});
}

export const activateFromSecret = activate;

/** Open the vault with a key derived from the password. Throws on a wrong password. */
export async function unlockVault(user, vaultKey) {
  let secret;
  try {
    secret = await core.openVault(vaultKey, user.keyVault);
  } catch {
    throw new ApiError(400, "That password doesn't unlock your messages.");
  }
  await activate(user, secret);
}

/** After a reload: use the keys this browser kept, if they belong to this account. */
export async function restore(user) {
  const rec = await loadIdentity(user._id);
  if (!rec?.keys || rec.publicKeys?.sign !== user.publicKeys?.sign) return false;
  me = { id: user._id, publicKeys: user.publicKeys, keys: rec.keys };
  return true;
}

/** Sign-out: drop every key and decrypted file from this browser. */
export async function forget(userId) {
  me = null;
  convKeys.clear();
  opened.clear();
  for (const p of fileUrls.values()) p.then((u) => URL.revokeObjectURL(u)).catch(() => {});
  fileUrls.clear();
  resolvedUrls.clear();
  if (userId) await deleteIdentity(userId);
}

/** New password: same private keys, re-sealed. Returns the body for POST /auth/password. */
export async function rekey(user, currentPassword, newPassword) {
  const current = await core.deriveAccountKeys(currentPassword, user.kdf);
  let secret;
  try {
    secret = await core.openVault(current.vaultKey, user.keyVault);
  } catch {
    throw new ApiError(400, "Current password is incorrect");
  }
  const kdf = core.newKdfParams();
  const next = await core.deriveAccountKeys(newPassword, kdf);
  return {
    currentPassword: current.authSecret,
    newPassword: next.authSecret,
    kdf,
    keyVault: await core.sealVault(next.vaultKey, secret),
  };
}

/* ------------------------------------------------- conversation keys */

async function unwrap(entry, creators) {
  return core.unwrapConversationKey({
    entry,
    convId: entry.conversation,
    epoch: entry.epoch,
    myId: me.id,
    myDhKey: me.keys.dh,
    myDhPub: me.publicKeys.dh,
    creatorSignPub: creators[entry.createdBy],
  });
}

/** Fetch every key wrapped for me in one request (app start). */
export async function preloadKeys() {
  if (!me) return;
  const { keys, creators } = await api("/keys");
  for (const e of keys) {
    const k = `${e.conversation}:${e.epoch}`;
    if (!convKeys.has(k)) convKeys.set(k, unwrap(e, creators).catch(() => null));
  }
}

async function fetchKey(convId, epoch) {
  const { keys, creators } = await api(`/conversations/${convId}/keys${api.qs({ epoch })}`);
  const entry = keys.find((e) => e.epoch === epoch);
  return entry ? unwrap(entry, creators) : null;
}

/** My key for one epoch, or null if it wasn't shared with me (e.g. sent before I joined). */
export function keyFor(convId, epoch) {
  const k = `${convId}:${epoch}`;
  let p = convKeys.get(k);
  if (!p) {
    p = fetchKey(convId, epoch).catch(() => null);
    convKeys.set(k, p);
    // A missing key may still arrive (another member is mid-rotation): don't cache the miss.
    p.then((v) => v || convKeys.delete(k));
  }
  return p;
}

const keyedMembers = (conv) => conv.participants.map((p) => p.user).filter((u) => u.publicKeys?.dh);

/**
 * The key to send with. If the current epoch doesn't cover exactly the current members
 * (someone joined or left), start a new one: a fresh key wrapped for each member.
 */
async function sendKey(conv) {
  const members = keyedMembers(conv);
  const covered = new Set(conv.keyEpochMembers || []);
  const current = conv.keyEpoch > 0 && members.length === covered.size && members.every((u) => covered.has(u._id));
  if (current) {
    const key = await keyFor(conv._id, conv.keyEpoch);
    if (key) return { epoch: conv.keyEpoch, key, rotated: null };
  }
  const epoch = (conv.keyEpoch || 0) + 1;
  const raw = core.newConversationKey();
  const entries = await Promise.all(
    members.map((u) =>
      core.wrapConversationKey({ raw, convId: conv._id, epoch, recipientId: u._id, recipientDhPub: u.publicKeys.dh, signKey: me.keys.sign })
    )
  );
  await api(`/conversations/${conv._id}/keys`, { method: "POST", body: { epoch, entries } });
  const key = await core.importConversationKey(raw);
  convKeys.set(`${conv._id}:${epoch}`, Promise.resolve(key));
  return { epoch, key, rotated: { keyEpoch: epoch, keyEpochMembers: members.map((u) => u._id) } };
}

export const isKeyConflict = (err) => err?.status === 409 && /^E2EE_/.test(err.details?.code || "");

/* ----------------------------------------------------------- messages */

/**
 * Encrypt a message for a conversation. `attachments` are uploaded encrypted files with
 * their private metadata (key, iv, name, mime, size in pixels, waveform…).
 */
export async function seal(conv, { text = "", attachments = [] }) {
  if (!me) throw new ApiError(0, "Unlock your messages first");
  const { epoch, key, rotated } = await sendKey(conv);
  const payload = {
    t: text,
    a: attachments.map(({ key: k, iv, name, mime, width, height, duration, waveform }) => ({ key: k, iv, name, mime, width, height, duration, waveform })),
  };
  const e2ee = await core.encryptMessage({ key, convId: conv._id, senderId: me.id, epoch, payload, signKey: me.keys.sign });
  return {
    e2ee,
    hasLinks: extractLinks(text).length > 0,
    attachments: attachments.map((a) => ({ kind: a.kind, url: a.url, size: a.size })),
    rotated,
  };
}

function decrypt(id, convId, sender, e2ee) {
  const k = `${id}|${e2ee.iv}`;
  let p = opened.get(k);
  if (!p) {
    p = (async () => {
      const key = me && (await keyFor(convId, e2ee.epoch));
      if (!key) return { locked: "no-key" };
      try {
        return await core.decryptMessage({ key, convId, senderId: sender?._id, e2ee, senderSignPub: sender?.publicKeys?.sign });
      } catch {
        return { locked: "error" };
      }
    })();
    opened.set(k, p);
    p.then((r) => r.locked === "no-key" && opened.delete(k));
  }
  return p;
}

/** Public part (where the file is) + decrypted part (what it is); the decrypted details win. */
const mergeAttachments = (pub = [], priv = []) =>
  pub.map((a, i) => ({ ...a, ...priv[i], kind: a.kind, url: a.url, size: a.size, mime: priv[i]?.mime || a.mime }));

async function openReply(r, convId) {
  if (!r?.e2ee) return r;
  const res = await decrypt(r._id, convId, r.sender, r.e2ee);
  if (res.locked) return { ...r, text: "", attachment: null, locked: res.locked };
  const first = r.attachment ? { ...res.payload.a?.[0], ...r.attachment, mime: res.payload.a?.[0]?.mime } : null;
  return { ...r, text: (res.payload.t || "").slice(0, 200), attachment: first };
}

/** Server DTO → DTO with plaintext fields. Plain (system/legacy) messages pass through. */
export async function openMessage(m) {
  if (!m) return m;
  const replyTo = m.replyTo ? await openReply(m.replyTo, m.conversation) : m.replyTo;
  if (!m.e2ee || m.deleted) {
    return { ...m, replyTo, unencrypted: m.kind === "user" && !m.deleted && !m.e2ee };
  }
  const res = await decrypt(m._id, m.conversation, m.sender, m.e2ee);
  if (res.locked) return { ...m, replyTo, text: "", attachments: [], links: [], locked: res.locked };
  const text = res.payload.t || "";
  return {
    ...m,
    replyTo,
    text,
    attachments: mergeAttachments(m.attachments, res.payload.a),
    links: extractLinks(text),
    verified: res.verified,
  };
}

export const openMessages = (list) => Promise.all((list || []).map(openMessage));

export async function openConversation(c) {
  return c?.lastMessage ? { ...c, lastMessage: await openMessage(c.lastMessage) } : c;
}

/* --------------------------------------------------------------- files */

const resolvedUrls = new Map(); // upload url -> object URL, for instant re-renders

export function kindForMime(mime = "") {
  if (mime.startsWith("image/")) return "image";
  if (mime.startsWith("video/")) return "video";
  if (mime.startsWith("audio/")) return "audio";
  return "file";
}

/**
 * Encrypt a file with a fresh key and upload the ciphertext. Returns the attachment with
 * its private details (key, iv, name, type); those only ever travel inside encrypted messages.
 */
export async function uploadEncrypted(file, { kind = kindForMime(file.type), onProgress, signal } = {}) {
  const { data, key, iv } = await core.encryptFile(new Uint8Array(await file.arrayBuffer()));
  const blob = new Blob([data], { type: "application/octet-stream" });
  const uploaded = await uploadFile(blob, { onProgress, signal, fields: { kind }, filename: "encrypted.bin" });
  const att = { kind, url: uploaded.url, size: uploaded.size, key, iv, name: file.name || "file", mime: file.type || "application/octet-stream" };
  // We already have the plaintext: show it without downloading and decrypting again.
  const local = URL.createObjectURL(file);
  fileUrls.set(att.url, Promise.resolve(local));
  resolvedUrls.set(att.url, local);
  return att;
}

/** Object URL if this file was already decrypted (lets images render without a flash). */
export const cachedFileUrl = (a) => (a?.key ? resolvedUrls.get(a.url) || null : assetUrl(a?.url) || null);

/** A URL the browser can display: decrypted in memory for encrypted files. */
export function fileUrl(a) {
  if (!a?.url) return Promise.resolve("");
  if (!a.key) return Promise.resolve(assetUrl(a.url));
  let p = fileUrls.get(a.url);
  if (!p) {
    p = fetch(assetUrl(a.url), { credentials: "include" })
      .then((r) => {
        if (!r.ok) throw new Error(`File unavailable (${r.status})`);
        return r.arrayBuffer();
      })
      .then((bytes) => core.decryptFile(bytes, a.key, a.iv))
      .then((plain) => {
        const url = URL.createObjectURL(new Blob([plain], { type: a.mime || "application/octet-stream" }));
        resolvedUrls.set(a.url, url);
        return url;
      });
    fileUrls.set(a.url, p);
    p.catch(() => fileUrls.delete(a.url));
  }
  return p;
}

export async function downloadAttachment(a) {
  const href = await fileUrl(a);
  const link = Object.assign(document.createElement("a"), { href, download: a.name || "file" });
  document.body.append(link);
  link.click();
  link.remove();
}

/* -------------------------------------------------------- saved items */

// My private "Saved" space is encrypted like a conversation whose only member is me: one
// random key, wrapped for my own public key and signed by me. A new password doesn't change it.
const savedSpace = () => `saved:${me.id}`;
const SAVED_EPOCH = 1;

export async function createSavedKey() {
  const { recipient: _self, ...entry } = await core.wrapConversationKey({
    raw: core.newConversationKey(),
    convId: savedSpace(),
    epoch: SAVED_EPOCH,
    recipientId: me.id,
    recipientDhPub: me.publicKeys.dh,
    signKey: me.keys.sign,
  });
  return entry;
}

export const openSavedKey = (entry) =>
  core.unwrapConversationKey({
    entry,
    convId: savedSpace(),
    epoch: SAVED_EPOCH,
    myId: me.id,
    myDhKey: me.keys.dh,
    myDhPub: me.publicKeys.dh,
    creatorSignPub: me.publicKeys.sign,
  });

export const sealSaved = (key, payload) =>
  core.encryptMessage({ key, convId: savedSpace(), senderId: me.id, epoch: SAVED_EPOCH, payload, signKey: me.keys.sign });

/** Throws if the item wasn't written by me or was altered. */
export async function openSaved(key, e2ee) {
  const { payload, verified } = await core.decryptMessage({ key, convId: savedSpace(), senderId: me.id, e2ee, senderSignPub: me.publicKeys.sign });
  if (!verified) throw new Error("This item's signature is invalid");
  return payload;
}

/* ----------------------------------------------------------- notepads */

// Each notepad has its own key, created by its owner and wrapped for other people only
// when it's shared with them. Titles, changes and live strokes are signed by whoever
// made them, like messages.
const padSpace = (ref) => `pad:${ref}`;
const PAD_EPOCH = 1;

/** Wrap a notepad's key for these users (owner only). `raw` is base64url. */
export const wrapPadKey = (ref, raw, users) =>
  Promise.all(
    users.map((u) =>
      core.wrapConversationKey({
        raw: core.unb64(raw),
        convId: padSpace(ref),
        epoch: PAD_EPOCH,
        recipientId: u._id,
        recipientDhPub: u.publicKeys.dh,
        signKey: me.keys.sign,
      })
    )
  );

export async function createPadKey() {
  const ref = core.b64(core.randomBytes(16));
  const raw = core.b64(core.newConversationKey());
  const [entry] = await wrapPadKey(ref, raw, [{ _id: me.id, publicKeys: me.publicKeys }]);
  return { ref, raw, entry, key: await core.importConversationKey(core.unb64(raw)) };
}

export const openPadKey = (pad) =>
  core.unwrapConversationKey({
    entry: pad.key,
    convId: padSpace(pad.ref),
    epoch: PAD_EPOCH,
    myId: me.id,
    myDhKey: me.keys.dh,
    myDhPub: me.publicKeys.dh,
    creatorSignPub: pad.owner.publicKeys.sign,
  });

/** `payload.k` says what it is (title, change, live stroke), so one can't be passed off as another. */
export const sealPad = (ref, key, payload) =>
  core.encryptMessage({ key, convId: padSpace(ref), senderId: me.id, epoch: PAD_EPOCH, payload, signKey: me.keys.sign });

/** Throws unless it's intact, signed by `by`, and of the expected kind. */
export async function openPadEnvelope(ref, key, kind, { by, signPub, e2ee }) {
  const { payload, verified } = await core.decryptMessage({ key, convId: padSpace(ref), senderId: by, e2ee, senderSignPub: signPub });
  if (!verified || payload.k !== kind) throw new Error("This notepad entry's signature is invalid");
  return payload;
}

export const toBase64 = core.b64;
export const fromBase64 = core.unb64;

/* ------------------------------------------------------------- moments */
// Each moment has its own key, wrapped for its owner and for each person who may see it.
// The text, caption, colours and the file's key travel inside the owner's signed envelope.
const momentSpace = (ref) => `moment:${ref}`;
const MOMENT_EPOCH = 1;
const openedMoments = new Map(); // moment id -> Promise<{ key, payload }>

/** Encrypt a moment's `payload` for me and `users`. Returns { ref, e2ee, keys } as POST /moments takes them. */
export async function sealMoment(payload, users) {
  const ref = core.b64(core.randomBytes(16));
  const raw = core.newConversationKey();
  const key = await core.importConversationKey(raw);
  const people = [{ _id: me.id, publicKeys: me.publicKeys }, ...users.filter((u) => u._id !== me.id && u.publicKeys?.dh)];
  const keys = await Promise.all(
    people.map(async (u) => {
      const { epk, iv, ct, sig } = await core.wrapConversationKey({
        raw,
        convId: momentSpace(ref),
        epoch: MOMENT_EPOCH,
        recipientId: u._id,
        recipientDhPub: u.publicKeys.dh,
        signKey: me.keys.sign,
      });
      return { recipient: u._id, epk, iv, ct, sig };
    })
  );
  const e2ee = await core.encryptMessage({ key, convId: momentSpace(ref), senderId: me.id, epoch: MOMENT_EPOCH, payload, signKey: me.keys.sign });
  return { ref, e2ee, keys };
}

/** A moment's key and what's in it, once: throws unless my key opens it and its owner signed it. */
function unlockMoment(m) {
  let p = openedMoments.get(m._id);
  if (!p) {
    p = (async () => {
      if (!m.key) throw new Error("This moment wasn't shared with you");
      const key = await core.unwrapConversationKey({
        entry: m.key,
        convId: momentSpace(m.ref),
        epoch: MOMENT_EPOCH,
        myId: me.id,
        myDhKey: me.keys.dh,
        myDhPub: me.publicKeys.dh,
        creatorSignPub: m.owner.publicKeys?.sign,
      });
      const { payload, verified } = await core.decryptMessage({
        key,
        convId: momentSpace(m.ref),
        senderId: m.owner._id,
        e2ee: m.e2ee,
        senderSignPub: m.owner.publicKeys?.sign,
      });
      if (!verified) throw new Error("This moment's signature is invalid");
      return { key, payload };
    })();
    openedMoments.set(m._id, p);
    p.catch(() => openedMoments.delete(m._id));
  }
  return p;
}

export const openMoment = (m) => unlockMoment(m).then((r) => r.payload);

/** A comment for the moment's owner, sealed with the moment's key and signed by me. */
export async function sealMomentComment(m, text) {
  const { key } = await unlockMoment(m);
  return core.encryptMessage({ key, convId: momentSpace(m.ref), senderId: me.id, epoch: MOMENT_EPOCH, payload: { k: "c", t: text }, signKey: me.keys.sign });
}

/** The words of a comment on my moment; throws unless its writer signed it. */
export async function openMomentComment(m, c) {
  const { key } = await unlockMoment(m);
  const { payload, verified } = await core.decryptMessage({ key, convId: momentSpace(m.ref), senderId: c.user._id, e2ee: c.e2ee, senderSignPub: c.user.publicKeys?.sign });
  if (!verified || payload.k !== "c") throw new Error("This comment's signature is invalid");
  return payload.t;
}

/** The moment's photo or video as an attachment fileUrl() can show. */
export const momentFile = (m, payload) =>
  m.media && payload?.f ? { kind: m.kind, url: m.media.url, size: m.media.size, key: payload.f.key, iv: payload.f.iv, mime: payload.f.mime, name: "moment" } : null;

/** The part of a song on a moment (one from the owner's own device), as an attachment fileUrl() can play. */
export const momentMusicFile = (m, payload) =>
  m.music && payload?.m?.f ? { kind: "audio", url: m.music.url, size: m.music.size, key: payload.m.f.key, iv: payload.m.f.iv, mime: payload.m.f.mime, name: "music" } : null;

/** Forget a moment that's gone, and the decrypted copy of its file. */
export function forgetMoment(m) {
  openedMoments.delete(m._id);
  for (const url of [m.media?.url, m.music?.url]) {
    if (!url) continue;
    const local = resolvedUrls.get(url);
    if (local) URL.revokeObjectURL(local);
    resolvedUrls.delete(url);
    fileUrls.delete(url);
  }
}
