/**
 * Push notifications to the Android app through Firebase Cloud Messaging.
 *
 * Every phone is pushed, as other chat apps do: Android shows the notification only while
 * ChitChat isn't on screen (on screen, the app gets it quietly and shows its own banner).
 * Off until FIREBASE_SERVICE_ACCOUNT is set; /api/health says whether it works.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { env } from "../config/env.js";
import { PushToken } from "../models/PushToken.js";

const KEEP = 10; // phones per person
const STALE = new Set(["messaging/registration-token-not-registered", "messaging/invalid-registration-token"]);
// What Firebase says about a made-up address once it has accepted the key.
const KEY_WORKS = new Set([...STALE, "messaging/invalid-argument"]);
const GET_KEY = "Use the JSON file from the Firebase console: Project settings, Service accounts, Generate new private key.";

/** (messages) => [{ success, error? }] in the same order. */
let transport;
let starting;
let status = { on: false, problem: "FIREBASE_SERVICE_ACCOUNT isn't set on the server." };

const SERVER_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

/** The key's JSON, also when only its closing } was lost in copying (the most common slip). */
function parseKey(text) {
  for (const t of [text, `${text.trimEnd()}\n}`]) {
    try {
      return JSON.parse(t);
    } catch {
      // try the next
    }
  }
  return null;
}

/** What's wrong with a pasted base64 value, in facts that give none of it away. */
function base64Facts(value, decoded) {
  const facts = [`it has ${value.length} characters`];
  if (value.length % 4) facts.push("that count can't be whole base64, so characters were left out or added when copying");
  const odd = [
    [/\s/, "spaces or line breaks"],
    [/["'`]/, "quotes"],
    [/\\/, "backslashes"],
    [/[^A-Za-z0-9+/=_\-\s"'`\\]/, "other characters that aren't base64"],
  ].filter(([re]) => re.test(value));
  if (odd.length) facts.push(`it contains ${odd.map(([, name]) => name).join(", ")}`);
  const json = decoded.trimStart().startsWith("{");
  facts.push(json ? "it decodes to JSON that's cut short or damaged" : "it doesn't decode to JSON at all");
  return facts.join("; ");
}

/** Why a value isn't a usable key, in words that point at the fix. Never quotes the value: it's a secret. */
class KeyProblem extends Error {}

function readServiceAccount(raw) {
  const value = raw.trim();
  const size = `(${value.length} characters; a service account key file is about 2,300)`;
  if (/^AIza[\w-]{20,}$/.test(value)) throw new KeyProblem(`FIREBASE_SERVICE_ACCOUNT holds an API key. The server needs the service account key instead. ${GET_KEY}`);
  const file = value.length < 300 && [value, path.resolve(SERVER_ROOT, value)].find((f) => fs.existsSync(f) && fs.statSync(f).isFile());
  let text;
  if (value.startsWith("{")) text = value;
  else if (file) text = fs.readFileSync(file, "utf8");
  else text = Buffer.from(value.replace(/^["'`]+|["'`]+$/g, ""), "base64").toString("utf8");
  text = text.replace(/^\uFEFF/, ""); // some editors mark the start of a file
  let account = parseKey(text);
  if (!account) {
    if (value.startsWith("{") && value.length < 200) {
      throw new KeyProblem(`FIREBASE_SERVICE_ACCOUNT looks cut off at the end of the file's first line ${size}. The hosting panel probably kept only one line: paste the key as base64 instead (base64 -w0 key.json).`);
    }
    if (value.startsWith("{")) {
      throw new KeyProblem(`FIREBASE_SERVICE_ACCOUNT isn't valid JSON ${size}: the hosting panel may have changed its quotes or line breaks. Paste the key as base64 instead (base64 -w0 key.json).`);
    }
    if (file) throw new KeyProblem(`The file FIREBASE_SERVICE_ACCOUNT points to isn't valid JSON. ${GET_KEY}`);
    throw new KeyProblem(`FIREBASE_SERVICE_ACCOUNT should be base64 of the key file, but ${base64Facts(value, text)}. Copy the whole base64 text again (it's one long line with nothing after it), or put the key file on the server and set its path instead.`);
  }
  if (account?.project_info || account?.client?.[0]?.client_info) {
    throw new KeyProblem(`FIREBASE_SERVICE_ACCOUNT holds google-services.json, which belongs in the Android app. The server needs the service account key instead. ${GET_KEY}`);
  }
  if (account?.type !== "service_account" || !account.project_id || !account.client_email || typeof account.private_key !== "string") {
    throw new KeyProblem(`FIREBASE_SERVICE_ACCOUNT is JSON, but not a service account key. ${GET_KEY}`);
  }
  // Hosting panels often store the key's line breaks as the two characters \n.
  account.private_key = account.private_key.replace(/\\n/g, "\n");
  return account;
}

function off(problem) {
  status = { on: false, problem };
  console.error(`[push] off: ${problem}`);
}

async function start() {
  if (!env.firebaseServiceAccount) return console.log("[push] off: FIREBASE_SERVICE_ACCOUNT isn't set");
  let account;
  try {
    account = readServiceAccount(env.firebaseServiceAccount);
  } catch (err) {
    // Only our own words: a parser's message would quote part of the value, which is a secret.
    return off(err instanceof KeyProblem ? err.message : `FIREBASE_SERVICE_ACCOUNT can't be read. ${GET_KEY}`);
  }
  let admin;
  try {
    admin = { ...(await import("firebase-admin/app")), ...(await import("firebase-admin/messaging")) };
  } catch {
    return off("The firebase-admin package isn't installed. Run npm install in the server folder, then restart.");
  }
  let messaging;
  try {
    const app = admin.getApps().find((a) => a.name === "chitchat") || admin.initializeApp({ credential: admin.cert(account) }, "chitchat");
    messaging = admin.getMessaging(app);
  } catch {
    return off(`Firebase didn't accept the key in FIREBASE_SERVICE_ACCOUNT. ${GET_KEY}`);
  }
  transport = async (messages) => {
    const out = [];
    for (let i = 0; i < messages.length; i += 500) out.push(...(await messaging.sendEach(messages.slice(i, i + 500))).responses);
    return out;
  };
  status = { on: true, project: account.project_id };

  // Prove the key works: a trial send (nothing is delivered) to an address that doesn't exist.
  try {
    await messaging.send({ token: "chitchat-key-check", notification: { title: "check" } }, true);
  } catch (err) {
    if (!KEY_WORKS.has(err.code)) {
      // Still tries each time (it may have been the network), but says it isn't working.
      status = { on: false, project: account.project_id, problem: `Firebase refused to send: ${err.code || "error"}. ${String(err.message).slice(0, 300)}` };
      return console.error(`[push] Firebase project ${account.project_id} refuses to send: ${err.code} ${err.message}`);
    }
  }
  console.log(`[push] on, through Firebase project ${account.project_id}`);
}

const ready = () => (starting ??= start().catch((err) => off(`Couldn't start: ${err.code || err.name}`)));

/** Whether phones will be pushed, so the app knows to leave notifications to the push. */
export async function pushEnabled() {
  await ready();
  return Boolean(transport);
}

/** For /api/health: on or off, and what's wrong if anything. No secrets. */
export async function pushStatus() {
  await ready();
  return status;
}

/** For tests: deliver somewhere else instead of Firebase (null turns push off). */
export function useTransport(fn) {
  starting = Promise.resolve();
  transport = fn;
  status = fn ? { on: true, project: "test" } : { on: false, problem: "off for this test" };
}

export async function savePushToken(userId, token, sound = true, format = "notification") {
  await PushToken.updateOne({ token }, { $set: { user: userId, sound, format } }, { upsert: true });
  const old = await PushToken.find({ user: userId }, { _id: 1 }).sort({ updatedAt: -1 }).skip(KEEP).lean();
  if (old.length) await PushToken.deleteMany({ _id: { $in: old.map((t) => t._id) } });
}

/** userId: only if it's theirs. Without one, signing out on that phone. */
export function dropPushToken(token, userId) {
  return PushToken.deleteOne(userId ? { token, user: userId } : { token });
}

/* ------------------------------------------------ delivery receipts */

const ackKey = () => crypto.createHash("sha256").update(`push-delivered:${env.jwtSecret}`).digest();
const ackSign = (text) => crypto.createHmac("sha256", ackKey()).update(text).digest("base64url");
const ACK = /^([a-f\d]{24})\.([a-f\d]{24})\.(\d{10,15})\.([\w-]{43})$/;
const ACK_DAYS = 3; // pushes live a day; a phone that was off a little longer may still confirm

/** A receipt the phone sends back when the push arrives: "this person has this chat up to `at`". */
export function deliveryAck(userId, conversationId, at) {
  const text = `${userId}.${conversationId}.${new Date(at).getTime()}`;
  return `${text}.${ackSign(text)}`;
}

/** { userId, conversationId, at } if this server signed it and it's recent, else null. */
export function readDeliveryAck(ack) {
  const m = ACK.exec(String(ack || ""));
  if (!m) return null;
  const expected = Buffer.from(ackSign(`${m[1]}.${m[2]}.${m[3]}`));
  const given = Buffer.from(m[4]);
  if (given.length !== expected.length || !crypto.timingSafeEqual(given, expected)) return null;
  const at = Number(m[3]);
  if (at > Date.now() + 5 * 60_000 || at < Date.now() - ACK_DAYS * 86_400_000) return null;
  return { userId: m[1], conversationId: m[2], at: new Date(at) };
}

/* ----------------------------------------------------------- sending */

function messageFor(t, note) {
  const { title, body, tag, data = {}, silent, ttl = 24 * 3600 * 1000 } = note;
  const strings = (o) => Object.fromEntries(Object.entries(o).filter(([, v]) => v != null).map(([k, v]) => [k, String(v)]));
  const channel = note.channel || (t.sound === false ? "messages-quiet" : "messages");
  if (t.format === "data") {
    // Wakes the app even when it's closed: it shows the notification and confirms delivery.
    // Silent ones (muted chats, thread replies) only confirm, so they needn't wake it at once.
    return {
      token: t.token,
      data: strings({ ...data, tag, ...(silent ? { silent: 1 } : { title, body, channel }) }),
      android: { priority: silent && !note.urgent ? "normal" : "high", ttl },
    };
  }
  return {
    token: t.token,
    notification: { title, ...(body && { body }) },
    data: strings(data),
    android: {
      priority: "high", // delivered at once, even while the phone sleeps
      ttl, // a day late is too late
      // One per chat: a newer message replaces the one before it.
      notification: { tag, channelId: channel, icon: "ic_stat_chat", color: "#5B4CF0" },
    },
  };
}

/**
 * Push to these people's phones.
 * note: { title, body?, tag, data?, silent?, channel?, ttl?, urgent?, appOnly? }, or (userId) => that
 * (or null to skip them). urgent: a silent note that still wakes the phone at once (a call stopped ringing).
 * Silent notes reach only apps that can take them (they confirm delivery and show nothing).
 */
export async function pushTo(userIds, note) {
  if (!(await pushEnabled())) return 0;
  const people = [...new Set(userIds.map(String))];
  if (!people.length) return 0;
  const tokens = await PushToken.find({ user: { $in: people } }).lean();
  if (!tokens.length) return 0;

  const notes = new Map();
  for (const u of new Set(tokens.map((t) => String(t.user)))) notes.set(u, await (typeof note === "function" ? note(u) : note));
  const list = tokens.filter((t) => {
    const note = notes.get(String(t.user));
    // Silent notes and calls (which only the app can ring and stop) go to the app's own tokens.
    return note && ((!note.silent && !note.appOnly) || t.format === "data");
  });
  if (!list.length) return 0;
  const messages = list.map((t) => messageFor(t, notes.get(String(t.user))));

  const results = await transport(messages);
  const stale = list.filter((_, i) => !results[i]?.success && STALE.has(results[i]?.error?.code)).map((t) => t._id);
  if (stale.length) await PushToken.deleteMany({ _id: { $in: stale } });
  const failed = results.filter((r) => !r?.success && !STALE.has(r?.error?.code));
  if (failed.length) console.error(`[push] ${failed.length} not sent:`, failed[0]?.error?.code, failed[0]?.error?.message);
  return results.filter((r) => r?.success).length;
}

/** Never let a push get in the way of what caused it. */
export function pushLater(userIds, note) {
  pushTo(userIds, note).catch((err) => console.error("[push]", err.message));
}
