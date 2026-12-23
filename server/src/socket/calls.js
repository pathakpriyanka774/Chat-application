/**
 * One-to-one voice and video calls: the server introduces the two devices and keeps the log.
 *
 * The call itself (sound and picture) goes straight between the devices with WebRTC, which
 * encrypts it end to end (DTLS-SRTP); when they can't reach each other, a TURN relay passes the
 * encrypted packets along (services/ice.js). What passes through here is the setup: who calls
 * whom, "it's ringing", "answered", and the two devices' connection offers (SDP and ICE
 * candidates), sent on to the other side and never stored.
 *
 *   caller                         server                          callee (every device)
 *   call:invite ─────────────────▶ checks, logs, rings ──────────▶ call:incoming (+ a push)
 *              ◀── call:ringing ── a device of theirs got it
 *              ◀── call:accepted ─ ◀──────────────────────────────── call:accept (one device)
 *                                  the others: call:taken
 *   call:signal (offer, ICE) ◀───▶ passed to the other device ◀──▶ call:signal (answer, ICE)
 *   call:end ────────────────────▶ logs, a chat entry ───────────▶ call:ended
 *
 * Live calls are kept in memory: this server runs as one process (as Socket.IO's long-polling
 * needs). After a restart the devices see the other side gone and end the call themselves.
 */
import crypto from "node:crypto";
import mongoose from "mongoose";
import { env } from "../config/env.js";
import { Call } from "../models/Call.js";
import { Conversation } from "../models/Conversation.js";
import { PUBLIC_USER_FIELDS, User, toPublicUser } from "../models/User.js";
import { assertCanWrite } from "../services/access.js";
import { createMessage } from "../services/chat.service.js";
import { iceServers } from "../services/ice.js";
import { pushLater } from "../services/push.js";
import { isObjectId } from "../utils/http.js";
import { getIO, isOnline, userRoom } from "./index.js";

export const timings = {
  ring: 45_000, // unanswered after this: missed
  away: 30_000, // a device lost the server mid-call: time to come back before the call ends
  gap: 2_000, // between one person's calls
};

/** callId → { id, caller, callee, conversation, kind, status, sockets: {caller, callee}, … } */
const live = new Map();
/** userId → callId: a person is on one call at a time. */
const onCall = new Map();
const lastInvite = new Map();

const oid = (v) => new mongoose.Types.ObjectId(String(v));
const sideOf = (call, uid) => (call.caller === uid ? "caller" : call.callee === uid ? "callee" : null);
const otherSide = (side) => (side === "caller" ? "callee" : "caller");
const label = (kind) => (kind === "video" ? "video call" : "voice call");
const socketOf = (id) => (id ? getIO().sockets.sockets.get(id) : null);

export const liveCallCount = () => live.size;

/* -------------------------------------------- decline from a notification */

const tokenKey = () => crypto.createHash("sha256").update(`call-decline:${env.jwtSecret}`).digest();
const tokenSign = (text) => crypto.createHmac("sha256", tokenKey()).update(text).digest("base64url");
const TOKEN = /^([a-f\d]{24})\.([a-f\d]{24})\.([\w-]{43})$/;

/** Lets the phone's "Decline" button work with ChitChat closed (no session needed): this call, this person. */
export function declineToken(callId, userId) {
  const text = `${callId}.${userId}`;
  return `${text}.${tokenSign(text)}`;
}

export function declineByToken(token) {
  const m = TOKEN.exec(String(token || ""));
  if (!m) return false;
  const expected = Buffer.from(tokenSign(`${m[1]}.${m[2]}`));
  const given = Buffer.from(m[3]);
  if (given.length !== expected.length || !crypto.timingSafeEqual(given, expected)) return false;
  return decline(m[1], m[2]);
}

/* -------------------------------------------------------------- lifecycle */

/** Which direct chat: the one given, or (calling back from the list) the latest with that person. */
async function findChat(uid, { conversationId, userId }) {
  if (isObjectId(conversationId)) {
    return Conversation.findOne({ _id: conversationId, type: "direct", "participants.user": oid(uid) }).lean();
  }
  if (isObjectId(userId) && userId !== uid) {
    return Conversation.findOne({ type: "direct", "participants.user": { $all: [oid(uid), oid(userId)] } })
      .sort({ lastMessageAt: -1 })
      .lean();
  }
  return null;
}

async function invite(socket, payload) {
  const uid = socket.data.userId;
  const kind = payload?.kind === "video" ? "video" : "audio";
  if (onCall.has(uid)) return { ok: false, error: "You're already on a call" };
  if (Date.now() - (lastInvite.get(uid) || 0) < timings.gap) return { ok: false, error: "One moment, then try again" };
  lastInvite.set(uid, Date.now());

  const conv = await findChat(uid, payload || {});
  const peer = conv?.participants.map((p) => String(p.user)).find((u) => u !== uid);
  if (!conv || !peer) return { ok: false, error: "You can call people you have a one-to-one chat with" };
  try {
    await assertCanWrite(conv, uid);
  } catch (err) {
    return { ok: false, error: err.message };
  }
  const [caller, callee] = await Promise.all([User.findById(uid).select(PUBLIC_USER_FIELDS).lean(), User.findById(peer).select(PUBLIC_USER_FIELDS).lean()]);
  if (!caller || !callee) return { ok: false, error: "That account no longer exists" };
  if (onCall.has(uid)) return { ok: false, error: "You're already on a call" }; // started on another device meanwhile

  const conversation = String(conv._id);
  const name = callee.displayName || callee.username;
  if (onCall.has(peer)) {
    // On another call: they see it missed afterwards, as in other apps.
    const doc = await Call.create({ caller: uid, callee: peer, conversation, kind, status: "missed", endReason: "busy", endedAt: new Date() });
    await logInChat({ id: String(doc._id), caller: uid, callee: peer, conversation, kind }, "missed", 0);
    return { ok: false, busy: true, error: `${name} is on another call` };
  }

  const doc = await Call.create({ caller: uid, callee: peer, conversation, kind });
  const call = {
    id: String(doc._id),
    caller: uid,
    callee: peer,
    conversation,
    kind,
    status: "ringing",
    sockets: { caller: socket.id, callee: null },
    away: {},
    answeredAt: null,
    done: false,
    // What the callee's devices are shown.
    incoming: { callId: String(doc._id), kind, conversationId: conversation, caller: toPublicUser(caller) },
  };
  live.set(call.id, call);
  onCall.set(uid, call.id);
  onCall.set(peer, call.id);
  call.timer = setTimeout(() => finish(call, "missed", "no-answer"), timings.ring);
  return { ok: true, call, peer: toPublicUser(callee) };
}

/** Ring every device of theirs: the open ones by socket, the closed phones by push. */
function ring(call) {
  const io = getIO();
  io.to(userRoom(call.callee)).emit("call:incoming", call.incoming);
  if (isOnline(call.callee)) socketOf(call.sockets.caller)?.emit("call:ringing", { callId: call.id });
  const who = call.incoming.caller.displayName;
  pushLater([call.callee], {
    title: who,
    body: `Incoming ${label(call.kind)}`,
    tag: `call:${call.id}`,
    channel: "calls",
    ttl: timings.ring,
    appOnly: true,
    data: {
      type: "call",
      callId: call.id,
      kind: call.kind,
      conversationId: call.conversation,
      callerId: call.caller,
      expires: Date.now() + timings.ring,
      decline: declineToken(call.id, call.callee),
    },
  });
}

function accept(socket, callId) {
  const uid = socket.data.userId;
  const call = live.get(callId);
  if (!call || call.callee !== uid) return { ok: false, error: "This call has ended" };
  if (call.status !== "ringing") {
    return call.sockets.callee === socket.id ? { ok: true, call } : { ok: false, error: "You answered on another device" };
  }
  clearTimeout(call.timer);
  call.status = "active";
  call.answeredAt = new Date();
  call.sockets.callee = socket.id;
  Call.updateOne({ _id: call.id }, { $set: { status: "active", answeredAt: call.answeredAt } }).catch(() => {});
  socketOf(call.sockets.caller)?.emit("call:accepted", { callId });
  // The other devices stop ringing, phones included.
  getIO().to(userRoom(uid)).except(socket.id).emit("call:taken", { callId });
  stopRinging(call);
  return { ok: true, call };
}

function decline(callId, uid) {
  const call = live.get(callId);
  if (!call || call.callee !== uid || call.status !== "ringing") return false;
  finish(call, "declined", "declined");
  return true;
}

function stopRinging(call, extra) {
  pushLater([call.callee], { silent: true, urgent: true, appOnly: true, tag: `call:${call.id}`, ttl: 60_000, data: { type: "call-end", callId: call.id, ...extra } });
}

/**
 * The call is over, however it ended: both sides hear of it, the log is written, and the chat
 * gets one entry. Safe to call twice.
 */
async function finish(call, status, reason = "") {
  if (call.done) return;
  call.done = true;
  clearTimeout(call.timer);
  Object.values(call.away).forEach(clearTimeout);
  live.delete(call.id);
  for (const u of [call.caller, call.callee]) if (onCall.get(u) === call.id) onCall.delete(u);

  const endedAt = new Date();
  const duration = call.answeredAt ? Math.round((endedAt - call.answeredAt) / 1000) : 0;
  const io = getIO();
  io.to([userRoom(call.caller), userRoom(call.callee)]).emit("call:ended", { callId: call.id, status, reason, duration });

  if (status === "missed") {
    // Their phones stop ringing and say who called.
    pushLater([call.callee], {
      title: call.incoming.caller.displayName,
      body: `Missed ${label(call.kind)}`,
      tag: `call:${call.id}`,
      data: { type: "call-end", callId: call.id, conversationId: call.conversation, open: "calls" },
    });
  } else if (status === "declined") stopRinging(call);

  try {
    await Call.updateOne({ _id: call.id }, { $set: { status, endReason: reason, endedAt } });
    await logInChat(call, status, duration);
  } catch (err) {
    console.error("[calls] log failed", err.message);
  }
}

async function logInChat(call, status, duration) {
  const conv = await Conversation.findById(call.conversation).lean();
  if (!conv) return; // the chat was deleted meanwhile
  await createMessage({ conv, senderId: call.caller, kind: "call", call: { id: oid(call.id), kind: call.kind, status, duration } });
}

/** Their device dropped off the server: the call goes on (it doesn't pass through here) unless it stays gone. */
function lost(socket) {
  for (const call of live.values()) {
    const side = call.sockets.caller === socket.id ? "caller" : call.sockets.callee === socket.id ? "callee" : null;
    if (!side) continue;
    clearTimeout(call.away[side]);
    call.away[side] = setTimeout(() => {
      if (call.sockets[side] !== socket.id) return; // came back
      if (call.status === "ringing") finish(call, "missed", "caller-gone");
      else finish(call, "ended", "connection");
    }, timings.away);
  }
}

/* --------------------------------------------------------------- sockets */

const reply = (ack, value) => typeof ack === "function" && ack(value);

/** What a device needs to know about its call, with the servers to connect through. */
async function shapeOf(call, uid, ice) {
  return {
    callId: call.id,
    kind: call.kind,
    status: call.status,
    conversationId: call.conversation,
    direction: call.caller === uid ? "out" : "in",
    answeredAt: call.answeredAt,
    iceServers: ice ?? (await iceServers(uid)),
  };
}

/** Why a call never connected, from the device's side: which kinds of address each side found. */
function logFailure(call, side, diag) {
  const types = (v) => (Array.isArray(v) ? [...new Set(v.filter((t) => ["host", "srflx", "prflx", "relay"].includes(t)))].join(",") || "none" : "?");
  console.warn(
    `[calls] ${call.id} never connected (${side}): own addresses ${types(diag?.mine)}; the other side's ${types(diag?.theirs)}; relay offered: ${diag?.relay ? "yes" : "no"}`
  );
}

export function callHandlers(socket) {
  const uid = socket.data.userId;

  socket.on("call:invite", async (payload, ack) => {
    try {
      const r = await invite(socket, payload);
      if (!r.ok) return reply(ack, r);
      // The answer first, so the caller knows the call before anything about it arrives.
      reply(ack, { ok: true, ...(await shapeOf(r.call, uid)), peer: r.peer, ringing: isOnline(r.call.callee) });
      ring(r.call);
    } catch (err) {
      console.error("[calls] invite failed", err);
      reply(ack, { ok: false, error: "The call couldn't start. Try again." });
    }
  });

  socket.on("call:accept", async (payload, ack) => {
    // The servers first: once it's accepted the caller's offer is on its way.
    const ice = await iceServers(uid);
    const r = accept(socket, String(payload?.callId || ""));
    reply(ack, r.ok ? { ok: true, ...(await shapeOf(r.call, uid, ice)), peer: r.call.incoming.caller } : r);
  });

  socket.on("call:decline", (payload) => decline(String(payload?.callId || ""), uid));

  socket.on("call:end", (payload) => {
    const call = live.get(String(payload?.callId || ""));
    const side = call && sideOf(call, uid);
    if (!side) return;
    if (call.status === "ringing") {
      if (side === "callee") return decline(call.id, uid);
      if (call.sockets.caller !== socket.id) return; // only the device that called can cancel it
      return finish(call, "missed", "cancelled");
    }
    if (call.sockets[side] !== socket.id) return;
    if (payload?.diag) logFailure(call, side, payload.diag);
    finish(call, payload?.failed ? "failed" : "ended", payload?.failed ? "connection" : side === "caller" ? "caller" : "callee");
  });

  // Connection offers between the two devices: passed on, never kept.
  socket.on("call:signal", (payload) => {
    const call = live.get(String(payload?.callId || ""));
    const side = call && sideOf(call, uid);
    const data = payload?.data;
    if (!side || call.status !== "active" || call.sockets[side] !== socket.id || !data || typeof data !== "object") return;
    socketOf(call.sockets[otherSide(side)])?.emit("call:signal", { callId: call.id, data });
  });

  // Back after a dropped connection to the server (the call itself may have carried on).
  socket.on("call:rejoin", async (payload, ack) => {
    const call = live.get(String(payload?.callId || ""));
    const side = call && sideOf(call, uid);
    const bound = side && call.sockets[side];
    if (!side || (side === "callee" && !bound) || (bound !== socket.id && socketOf(bound)?.connected)) return reply(ack, { ok: false });
    call.sockets[side] = socket.id;
    clearTimeout(call.away[side]);
    reply(ack, { ok: true, ...(await shapeOf(call, uid)) });
    socketOf(call.sockets[otherSide(side)])?.emit("call:rejoined", { callId: call.id });
  });

  socket.on("disconnect", () => lost(socket));
}

/** A device of theirs came online while they're being called (often: opened from the call's push). */
export function onCallSocket(socket) {
  const uid = socket.data.userId;
  const call = live.get(onCall.get(uid) || "");
  if (!call || call.callee !== uid || call.status !== "ringing") return;
  socket.emit("call:incoming", call.incoming);
  socketOf(call.sockets.caller)?.emit("call:ringing", { callId: call.id });
}

/* ------------------------------------------------------------------ REST */

export { decline as declineCall };

/** For tests: forget every live call. */
export function resetCalls() {
  for (const call of live.values()) {
    call.done = true;
    clearTimeout(call.timer);
    Object.values(call.away).forEach(clearTimeout);
  }
  live.clear();
  onCall.clear();
  lastInvite.clear();
}
