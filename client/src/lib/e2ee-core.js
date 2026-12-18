/**
 * ChitChat end-to-end encryption primitives (WebCrypto only, no dependencies).
 *
 * THIS FILE EXISTS TWICE: client/src/lib/e2ee-core.js and server/src/shared/e2ee-core.js.
 * The server copy is used by the seed script and the tests. Keep them identical
 * (a test fails if they differ).
 *
 * Scheme (version 1)
 *  - Password → PBKDF2-SHA256 (600k) → HKDF → two independent secrets:
 *      authSecret  sent to the server instead of the password (the server bcrypts it)
 *      vaultKey    AES-GCM key that encrypts the user's private keys ("vault");
 *                  it never leaves the browser, so the server can't open the vault.
 *  - Identity: X25519 (key agreement) + Ed25519 (signatures) per user.
 *  - Each conversation has a random AES-256-GCM key per "epoch". It is wrapped for every
 *    member with ephemeral X25519 + HKDF + AES-GCM, and each wrapped copy is signed by
 *    the member who created the epoch. A new epoch is created whenever membership changes.
 *  - Messages: AES-GCM under the epoch key, bound to (conversation, sender, epoch), and
 *    signed with the sender's Ed25519 key.
 *  - Files: a fresh AES-GCM key per file; key and IV travel inside the encrypted message.
 */

const subtle = globalThis.crypto.subtle;
const te = new TextEncoder();
const td = new TextDecoder();

export const VERSION = 1;
export const KDF_ITERATIONS = 600_000;
const AES = { name: "AES-GCM", length: 256 };
const NO_SALT = new Uint8Array(32);

/* ------------------------------------------------------------- encoding */

export function b64(data) {
  const bytes = data instanceof Uint8Array ? data : new Uint8Array(data);
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function unb64(str) {
  const s = String(str).replace(/-/g, "+").replace(/_/g, "/");
  const bin = atob(s + "===".slice((s.length + 3) % 4));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export const randomBytes = (n) => globalThis.crypto.getRandomValues(new Uint8Array(n));
const concat = (...parts) => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
};

/** True when this runtime supports everything the scheme needs. */
export async function isSupported() {
  try {
    if (!subtle) return false;
    await subtle.generateKey({ name: "X25519" }, false, ["deriveBits"]);
    await subtle.generateKey({ name: "Ed25519" }, false, ["sign", "verify"]);
    return true;
  } catch {
    return false;
  }
}

/* ------------------------------------------------------- account secrets */

export const newKdfParams = () => ({ salt: b64(randomBytes(16)), iterations: KDF_ITERATIONS });

/** Password → { authSecret (string for the server), vaultKey (CryptoKey, stays local) }. */
export async function deriveAccountKeys(password, { salt, iterations }) {
  const base = await subtle.importKey("raw", te.encode(String(password).normalize("NFKC")), "PBKDF2", false, ["deriveBits"]);
  const master = await subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt: unb64(salt), iterations }, base, 256);
  const hkdf = await subtle.importKey("raw", master, "HKDF", false, ["deriveBits", "deriveKey"]);
  const auth = await subtle.deriveBits({ name: "HKDF", hash: "SHA-256", salt: NO_SALT, info: te.encode("chitchat/v1/auth") }, hkdf, 256);
  const vaultKey = await subtle.deriveKey(
    { name: "HKDF", hash: "SHA-256", salt: NO_SALT, info: te.encode("chitchat/v1/vault") },
    hkdf,
    AES,
    false,
    ["encrypt", "decrypt"]
  );
  return { authSecret: b64(auth), vaultKey };
}

/* -------------------------------------------------------------- identity */

/** New identity. `secret` holds the private keys (PKCS#8, base64url) and must only ever be stored sealed. */
export async function generateIdentity() {
  const dh = await subtle.generateKey({ name: "X25519" }, true, ["deriveBits"]);
  const sign = await subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"]);
  return {
    publicKeys: {
      dh: b64(await subtle.exportKey("raw", dh.publicKey)),
      sign: b64(await subtle.exportKey("raw", sign.publicKey)),
    },
    secret: {
      dh: b64(await subtle.exportKey("pkcs8", dh.privateKey)),
      sign: b64(await subtle.exportKey("pkcs8", sign.privateKey)),
    },
  };
}

const VAULT_AAD = te.encode("chitchat/v1/vault");

export async function sealVault(vaultKey, secret) {
  const iv = randomBytes(12);
  const ct = await subtle.encrypt({ name: "AES-GCM", iv, additionalData: VAULT_AAD }, vaultKey, te.encode(JSON.stringify(secret)));
  return { iv: b64(iv), ct: b64(ct) };
}

/** Throws if the password (vaultKey) is wrong or the vault was tampered with. */
export async function openVault(vaultKey, vault) {
  const pt = await subtle.decrypt({ name: "AES-GCM", iv: unb64(vault.iv), additionalData: VAULT_AAD }, vaultKey, unb64(vault.ct));
  return JSON.parse(td.decode(pt));
}

/** Private keys as non-extractable CryptoKeys (safe to keep in IndexedDB). */
export async function importIdentity(secret) {
  const [dh, sign] = await Promise.all([
    subtle.importKey("pkcs8", unb64(secret.dh), { name: "X25519" }, false, ["deriveBits"]),
    subtle.importKey("pkcs8", unb64(secret.sign), { name: "Ed25519" }, false, ["sign"]),
  ]);
  return { dh, sign };
}

const importDhPublic = (pub) => subtle.importKey("raw", unb64(pub), { name: "X25519" }, false, []);
const importSignPublic = (pub) => subtle.importKey("raw", unb64(pub), { name: "Ed25519" }, false, ["verify"]);

async function sign(signKey, text) {
  return b64(await subtle.sign({ name: "Ed25519" }, signKey, te.encode(text)));
}

async function verify(signPub, sigB64, text) {
  try {
    return await subtle.verify({ name: "Ed25519" }, await importSignPublic(signPub), unb64(sigB64), te.encode(text));
  } catch {
    return false;
  }
}

/* ------------------------------------------------------ conversation keys */

export const newConversationKey = () => randomBytes(32);
export const importConversationKey = (raw) => subtle.importKey("raw", raw, AES, false, ["encrypt", "decrypt"]);

const wrapInfo = (convId, epoch, recipientId) => `chitchat/v1/wrap|${convId}|${epoch}|${recipientId}`;
const epochSigText = (convId, epoch, recipientId, e) => `chitchat/v1/epoch|${convId}|${epoch}|${recipientId}|${e.epk}|${e.iv}|${e.ct}`;

async function kek(sharedBits, salt, info) {
  const base = await subtle.importKey("raw", sharedBits, "HKDF", false, ["deriveKey"]);
  return subtle.deriveKey({ name: "HKDF", hash: "SHA-256", salt, info: te.encode(info) }, base, AES, false, ["encrypt", "decrypt"]);
}

/** Encrypt a conversation key for one member, signed by the creator. */
export async function wrapConversationKey({ raw, convId, epoch, recipientId, recipientDhPub, signKey }) {
  const eph = await subtle.generateKey({ name: "X25519" }, true, ["deriveBits"]);
  const epk = new Uint8Array(await subtle.exportKey("raw", eph.publicKey));
  const shared = await subtle.deriveBits({ name: "X25519", public: await importDhPublic(recipientDhPub) }, eph.privateKey, 256);
  const info = wrapInfo(convId, epoch, recipientId);
  const key = await kek(shared, concat(epk, unb64(recipientDhPub)), info);
  const iv = randomBytes(12);
  const ct = await subtle.encrypt({ name: "AES-GCM", iv, additionalData: te.encode(info) }, key, raw);
  const entry = { recipient: String(recipientId), epk: b64(epk), iv: b64(iv), ct: b64(ct) };
  entry.sig = await sign(signKey, epochSigText(convId, epoch, recipientId, entry));
  return entry;
}

/** Verify the creator's signature, then decrypt my copy of the conversation key. */
export async function unwrapConversationKey({ entry, convId, epoch, myId, myDhKey, myDhPub, creatorSignPub }) {
  if (!(await verify(creatorSignPub, entry.sig, epochSigText(convId, epoch, myId, entry)))) {
    throw new Error("Conversation key signature is invalid");
  }
  const shared = await subtle.deriveBits({ name: "X25519", public: await importDhPublic(entry.epk) }, myDhKey, 256);
  const info = wrapInfo(convId, epoch, myId);
  const key = await kek(shared, concat(unb64(entry.epk), unb64(myDhPub)), info);
  const raw = await subtle.decrypt({ name: "AES-GCM", iv: unb64(entry.iv), additionalData: te.encode(info) }, key, unb64(entry.ct));
  return importConversationKey(raw);
}

/* -------------------------------------------------------------- messages */

const msgAad = (convId, senderId, epoch) => te.encode(`chitchat/v1/msg|${convId}|${senderId}|${epoch}`);
const msgSigText = (convId, senderId, e) => `chitchat/v1/sig|${convId}|${senderId}|${e.epoch}|${e.iv}|${e.ct}`;

/** payload: any JSON (text, private attachment metadata, …). Returns the stored envelope. */
export async function encryptMessage({ key, convId, senderId, epoch, payload, signKey }) {
  const iv = randomBytes(12);
  const ct = await subtle.encrypt(
    { name: "AES-GCM", iv, additionalData: msgAad(convId, senderId, epoch) },
    key,
    te.encode(JSON.stringify(payload))
  );
  const e2ee = { v: VERSION, epoch, iv: b64(iv), ct: b64(ct) };
  e2ee.sig = await sign(signKey, msgSigText(convId, senderId, e2ee));
  return e2ee;
}

/** Returns { payload, verified }. Throws if the ciphertext doesn't decrypt with this key. */
export async function decryptMessage({ key, convId, senderId, e2ee, senderSignPub }) {
  const pt = await subtle.decrypt(
    { name: "AES-GCM", iv: unb64(e2ee.iv), additionalData: msgAad(convId, senderId, e2ee.epoch) },
    key,
    unb64(e2ee.ct)
  );
  const verified = Boolean(senderSignPub) && (await verify(senderSignPub, e2ee.sig, msgSigText(convId, senderId, e2ee)));
  return { payload: JSON.parse(td.decode(pt)), verified };
}

/* ----------------------------------------------------------------- files */

export async function encryptFile(bytes) {
  const raw = randomBytes(32);
  const iv = randomBytes(12);
  const key = await subtle.importKey("raw", raw, AES, false, ["encrypt"]);
  const data = new Uint8Array(await subtle.encrypt({ name: "AES-GCM", iv }, key, bytes));
  return { data, key: b64(raw), iv: b64(iv) };
}

export async function decryptFile(bytes, keyB64, ivB64) {
  const key = await subtle.importKey("raw", unb64(keyB64), AES, false, ["decrypt"]);
  return subtle.decrypt({ name: "AES-GCM", iv: unb64(ivB64) }, key, bytes);
}

/* --------------------------------------------------------- safety number */

async function fingerprint(userId, publicKeys) {
  let hash = te.encode(`chitchat/v1/fingerprint|${userId}|${publicKeys.sign}|${publicKeys.dh}`);
  for (let i = 0; i < 1024; i++) hash = new Uint8Array(await subtle.digest("SHA-512", hash));
  let digits = "";
  for (let i = 0; i < 30; i += 5) {
    const n = hash[i] * 2 ** 32 + hash[i + 1] * 2 ** 24 + hash[i + 2] * 2 ** 16 + hash[i + 3] * 2 ** 8 + hash[i + 4];
    digits += String(n % 100000).padStart(5, "0");
  }
  return digits;
}

/** 60-digit code both people see identically; compare it in person to rule out a man-in-the-middle. */
export async function safetyNumber(a, b) {
  const [x, y] = [a, b].sort((p, q) => (String(p.id) < String(q.id) ? -1 : 1));
  return (await fingerprint(x.id, x.publicKeys)) + (await fingerprint(y.id, y.publicKeys));
}
