import mongoose from "mongoose";
import { Server } from "socket.io";
import { parseCookie } from "cookie";
import { env } from "../config/env.js";
import { verifySocketTicket, verifyToken } from "../middleware/auth.js";
import { Conversation } from "../models/Conversation.js";
import { User } from "../models/User.js";
import { loadPad } from "../services/pads.js";
import { isObjectId } from "../utils/http.js";

/** @type {import("socket.io").Server} */
let io;

/** userId -> number of open sockets (a user can have several tabs/devices). */
const connections = new Map();

export const convRoom = (id) => `conv:${id}`;
export const userRoom = (id) => `user:${id}`;
/** Everyone who has a notepad open right now. */
export const padRoom = (id) => `pad:${id}`;

export const isOnline = (userId) => (connections.get(String(userId)) || 0) > 0;
export const onlineAmong = (userIds) => userIds.map(String).filter(isOnline);

/**
 * Whether someone has ChitChat in front of them: a socket that isn't in the background
 * (a hidden browser tab, or the Android app behind another app). Others get a push.
 */
export function isWatching(userId) {
  const ids = io?.sockets.adapter.rooms.get(userRoom(String(userId)));
  if (!ids) return false;
  for (const id of ids) if (io.sockets.sockets.get(id)?.data.away === false) return true;
  return false;
}

export function getIO() {
  if (!io) throw new Error("Socket.IO not initialised");
  return io;
}

/** Emit to every member socket of a conversation. */
export function emitToConversation(conversationId, event, payload) {
  io?.to(convRoom(conversationId)).emit(event, payload);
}

/** Emit once per socket across several conversations (Socket.IO de-duplicates). */
export function emitToConversations(conversationIds, event, payload) {
  if (io && conversationIds.length) io.to(conversationIds.map((c) => convRoom(c))).emit(event, payload);
}

export function emitToUser(userId, event, payload) {
  io?.to(userRoom(userId)).emit(event, payload);
}

/** Subscribe all open sockets of these users to a conversation room. */
export function joinConversation(userIds, conversationId) {
  if (!io || !userIds.length) return;
  io.in(userIds.map((u) => userRoom(u))).socketsJoin(convRoom(conversationId));
}

export function leaveConversation(userIds, conversationId) {
  if (!io || !userIds.length) return;
  io.in(userIds.map((u) => userRoom(u))).socketsLeave(convRoom(conversationId));
}

/* ------------------------------------------------------------ notepads */

export function emitToPad(padId, event, payload) {
  io?.to(padRoom(padId)).emit(event, payload);
}

/** Tell everyone with this notepad open who else has it open. */
async function announceViewers(padId) {
  const open = await io.in(padRoom(padId)).fetchSockets();
  emitToPad(padId, "pad:viewers", { padId, users: [...new Set(open.map((s) => s.data.userId))] });
}

/** The notepad is no longer shared: only its owner's tabs keep receiving it. */
export async function evictFromPad(padId, ownerId) {
  if (!io) return;
  for (const s of await io.in(padRoom(padId)).fetchSockets()) if (s.data.userId !== ownerId) s.leave(padRoom(padId));
  await announceViewers(padId);
}

/** Someone left the chat: close its notepads for them. */
export async function leavePads(userId, padIds) {
  if (!io || !padIds.length) return;
  io.in(userRoom(userId)).socketsLeave(padIds.map(padRoom));
  await Promise.all(padIds.map(announceViewers));
}

function padHandlers(socket) {
  const uid = socket.data.userId;

  socket.on("pad:join", async (payload, ack) => {
    const id = payload?.padId;
    try {
      await loadPad(id, uid);
      socket.join(padRoom(id));
      ack?.({ ok: true });
      await announceViewers(id);
    } catch {
      ack?.({ ok: false });
    }
  });

  socket.on("pad:leave", (payload) => {
    const id = payload?.padId;
    if (!isObjectId(id) || !socket.rooms.has(padRoom(id))) return;
    socket.leave(padRoom(id));
    announceViewers(id).catch(() => {});
  });

  // Carets and strokes while they're being drawn: encrypted, passed on, never stored.
  socket.on("pad:presence", (payload) => {
    const id = payload?.padId;
    const e = payload?.e2ee;
    if (!isObjectId(id) || !socket.rooms.has(padRoom(id)) || typeof e?.ct !== "string") return;
    socket.to(padRoom(id)).volatile.emit("pad:presence", { padId: id, by: uid, e2ee: { v: e.v, epoch: e.epoch, iv: e.iv, ct: e.ct, sig: e.sig } });
  });

  socket.on("disconnecting", () => {
    const ids = [...socket.rooms].filter((r) => r.startsWith("pad:")).map((r) => r.slice(4));
    if (ids.length) setImmediate(() => ids.forEach((id) => announceViewers(id).catch(() => {})));
  });
}

function authenticate(socket, next) {
  const cookies = parseCookie(socket.handshake.headers.cookie || "");
  const cookie = cookies[env.cookieName];
  const ticket = socket.handshake.auth?.token;
  const userId = (cookie && verifyToken(cookie)) || (typeof ticket === "string" && verifySocketTicket(ticket));
  if (!userId) return next(new Error("unauthorized"));
  socket.data.userId = userId;
  next();
}

async function onConnection(socket) {
  const uid = socket.data.userId;
  const uidObj = new mongoose.Types.ObjectId(uid);

  // Register handlers synchronously so no early client event is lost.
  socket.on("typing", (payload) => {
    const id = payload?.conversationId;
    if (!isObjectId(id) || !socket.rooms.has(convRoom(id))) return;
    socket.to(convRoom(id)).emit("typing", {
      conversationId: id,
      userId: uid,
      typing: Boolean(payload.typing),
      threadRoot: isObjectId(payload.threadRoot) ? payload.threadRoot : null,
    });
  });

  padHandlers(socket);

  socket.data.away = socket.handshake.auth?.away === true;
  socket.on("away", (away, ack) => {
    socket.data.away = away === true;
    if (typeof ack === "function") ack(true);
  });

  socket.on("read", async (payload, ack) => {
    const id = payload?.conversationId;
    if (!isObjectId(id)) return ack?.({ ok: false });
    const at = new Date();
    try {
      const res = await Conversation.updateOne(
        { _id: id, "participants.user": uidObj },
        { $set: { "participants.$[me].lastReadAt": at, "participants.$[me].lastDeliveredAt": at } },
        { arrayFilters: [{ "me.user": uidObj }] }
      );
      if (!res.matchedCount) return ack?.({ ok: false });
      emitToConversation(id, "receipt", { conversationId: id, userId: uid, lastReadAt: at, lastDeliveredAt: at });
      ack?.({ ok: true, at });
    } catch (err) {
      console.error("[socket] read failed", err);
      ack?.({ ok: false });
    }
  });

  socket.on("disconnecting", () => {
    const rooms = [...socket.rooms].filter((r) => r.startsWith("conv:"));
    const left = (connections.get(uid) || 1) - 1;
    if (left > 0) {
      connections.set(uid, left);
      return;
    }
    connections.delete(uid);
    const lastSeen = new Date();
    User.updateOne({ _id: uid }, { $set: { lastSeen } }).catch(() => {});
    if (rooms.length) io.to(rooms).emit("presence", { userId: uid, online: false, lastSeen });
  });

  const wasOnline = isOnline(uid);
  connections.set(uid, (connections.get(uid) || 0) + 1);
  socket.join(userRoom(uid));

  try {
    const convs = await Conversation.find({ "participants.user": uidObj }, { _id: 1, "participants.user": 1 }).lean();
    if (!socket.connected) return;
    const rooms = convs.map((c) => convRoom(c._id));
    socket.join(rooms);

    // Initial presence snapshot of everyone this user shares a conversation with.
    const contacts = new Set();
    for (const c of convs) for (const p of c.participants) contacts.add(String(p.user));
    contacts.delete(uid);
    socket.emit("presence:init", { online: onlineAmong([...contacts]) });

    if (!rooms.length) return;
    if (!wasOnline) socket.to(rooms).emit("presence", { userId: uid, online: true });

    // Being connected means everything sent so far has reached this user's device.
    const at = new Date();
    await Conversation.updateMany(
      { "participants.user": uidObj },
      { $set: { "participants.$[me].lastDeliveredAt": at } },
      { arrayFilters: [{ "me.user": uidObj }] }
    );
    io.to(rooms).emit("delivered:all", { userId: uid, at });
  } catch (err) {
    console.error("[socket] connection setup failed", err);
  }
}

export function initSocket(httpServer) {
  io = new Server(httpServer, {
    serveClient: false,
    maxHttpBufferSize: 64 * 1024, // messages go through REST; sockets carry small signals only
    cors: env.clientOrigins.length ? { origin: env.clientOrigins } : undefined,
  });
  io.use(authenticate);
  io.on("connection", onConnection);
  return io;
}
