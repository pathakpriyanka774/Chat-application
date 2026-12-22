/**
 * Push notifications to the Android app through Firebase Cloud Messaging.
 *
 * Only people with no ChitChat in front of them are pushed: no socket at all, or only
 * sockets that said they're in the background. Off until FIREBASE_SERVICE_ACCOUNT is set.
 */
import fs from "node:fs";
import { env } from "../config/env.js";
import { PushToken } from "../models/PushToken.js";
import { isWatching } from "../socket/index.js";

const KEEP = 10; // phones per person
const STALE = new Set(["messaging/registration-token-not-registered", "messaging/invalid-registration-token"]);

/** (messages) => [{ success, error? }] in the same order. */
let transport;
let starting;

function readServiceAccount(raw) {
  const text = raw.trim().startsWith("{")
    ? raw
    : fs.existsSync(raw.trim())
      ? fs.readFileSync(raw.trim(), "utf8")
      : Buffer.from(raw, "base64").toString("utf8");
  const account = JSON.parse(text);
  // Hosting panels often store the key's line breaks as the two characters \n.
  if (typeof account.private_key === "string") account.private_key = account.private_key.replace(/\\n/g, "\n");
  if (!account.project_id || !account.client_email || !account.private_key) throw new Error("it isn't a service account key");
  return account;
}

async function start() {
  if (!env.firebaseServiceAccount) return;
  try {
    const account = readServiceAccount(env.firebaseServiceAccount);
    const { cert, getApps, initializeApp } = await import("firebase-admin/app");
    const { getMessaging } = await import("firebase-admin/messaging");
    const app = getApps().find((a) => a.name === "chitchat") || initializeApp({ credential: cert(account) }, "chitchat");
    const messaging = getMessaging(app);
    transport = async (messages) => {
      const out = [];
      for (let i = 0; i < messages.length; i += 500) out.push(...(await messaging.sendEach(messages.slice(i, i + 500))).responses);
      return out;
    };
    console.log(`[push] on, through Firebase project ${account.project_id}`);
  } catch (err) {
    console.error(`[push] off: FIREBASE_SERVICE_ACCOUNT can't be used (${err.message})`);
  }
}

const ready = () => (starting ??= start());

/** Whether phones will be pushed, so the app knows to leave notifications to the push. */
export async function pushEnabled() {
  await ready();
  return Boolean(transport);
}

/** For tests: deliver somewhere else instead of Firebase (null turns push off). */
export function useTransport(fn) {
  starting = Promise.resolve();
  transport = fn;
}

export async function savePushToken(userId, token, sound = true) {
  await PushToken.updateOne({ token }, { $set: { user: userId, sound } }, { upsert: true });
  const old = await PushToken.find({ user: userId }, { _id: 1 }).sort({ updatedAt: -1 }).skip(KEEP).lean();
  if (old.length) await PushToken.deleteMany({ _id: { $in: old.map((t) => t._id) } });
}

/** userId: only if it's theirs. Without one, signing out on that phone. */
export function dropPushToken(token, userId) {
  return PushToken.deleteOne(userId ? { token, user: userId } : { token });
}

/**
 * Push to whichever of these people aren't looking at ChitChat right now.
 * note: { title, body?, tag, data? }, or (userId) => that (or null to skip them).
 */
export async function pushTo(userIds, note) {
  if (!(await pushEnabled())) return 0;
  const away = [...new Set(userIds.map(String))].filter((u) => !isWatching(u));
  if (!away.length) return 0;
  const tokens = await PushToken.find({ user: { $in: away } }).lean();
  if (!tokens.length) return 0;

  const notes = new Map();
  for (const u of new Set(tokens.map((t) => String(t.user)))) notes.set(u, await (typeof note === "function" ? note(u) : note));
  const list = tokens.filter((t) => notes.get(String(t.user)));
  if (!list.length) return 0;

  const messages = list.map((t) => {
    const { title, body, tag, data = {} } = notes.get(String(t.user));
    return {
      token: t.token,
      notification: { title, ...(body && { body }) },
      data: Object.fromEntries(Object.entries(data).map(([k, v]) => [k, String(v)])),
      android: {
        priority: "high",
        ttl: 24 * 3600 * 1000, // a day late is too late
        collapseKey: tag,
        // One per chat: a newer message replaces the one before it.
        notification: { tag, channelId: t.sound === false ? "messages-quiet" : "messages", icon: "ic_stat_chat", color: "#5B4CF0" },
      },
    };
  });

  const results = await transport(messages);
  const stale = list.filter((_, i) => !results[i]?.success && STALE.has(results[i]?.error?.code)).map((t) => t._id);
  if (stale.length) await PushToken.deleteMany({ _id: { $in: stale } });
  const failed = results.filter((r) => !r?.success && !STALE.has(r?.error?.code));
  if (failed.length) console.error(`[push] ${failed.length} not sent:`, failed[0]?.error?.code || failed[0]?.error?.message);
  return results.filter((r) => r?.success).length;
}

/** Never let a push get in the way of what caused it. */
export function pushLater(userIds, note) {
  pushTo(userIds, note).catch((err) => console.error("[push]", err.message));
}
