import { io } from "socket.io-client";
import { api, API_BASE } from "./api";

let socket = null;
let pending = null;
let generation = 0;

/**
 * In the background (a hidden tab, or the Android app behind another app). The server
 * pushes to phones only while every session someone has open is in the background.
 */
let away = typeof document !== "undefined" && document.visibilityState === "hidden";
let known = false; // the server has heard it
let opened = false; // what the last connection said as it opened
const reasons = new Set();
function tell() {
  known = false;
  const said = away;
  if (socket?.connected) socket.emit("away", said, () => (known = said === away));
}
export function setAway(reason, on) {
  if (on) reasons.add(reason);
  else reasons.delete(reason);
  const now = reasons.size > 0;
  if (now === away) return;
  away = now;
  tell();
}
/** In the background, and the server knows it (so it pushes to this person's phones). */
export const awayKnown = () => away && known;
if (typeof document !== "undefined") {
  if (document.visibilityState === "hidden") reasons.add("hidden");
  document.addEventListener("visibilitychange", () => setAway("hidden", document.visibilityState === "hidden"));
}

/**
 * A short-lived ticket from the API, plus the address to connect to. When the app is
 * served from one host and the API from another (Vercel → Render), WebSockets can't go
 * through the proxy, so the socket connects to the API host directly with the ticket.
 */
const getTicket = () => api("/auth/socket-token");

/** One shared connection. Resolves to null if the user signed out meanwhile. */
export function connectSocket() {
  if (socket) return Promise.resolve(socket);
  if (pending) return pending;
  const gen = generation;
  pending = getTicket()
    .then(({ url, token }) => {
      if (gen !== generation) return null;
      let first = token;
      socket = io(API_BASE || url || undefined, {
        // Start with plain HTTP and upgrade if possible: some hosts (e.g. Hostinger's web
        // plans) refuse WebSockets, and a socket that starts with one would never connect.
        transports: ["polling", "websocket"],
        // Each (re)connect asks for a fresh ticket; the first one is already in hand.
        auth: (cb) => {
          if (first) {
            cb({ token: first, away: (opened = away) });
            first = null;
            return;
          }
          getTicket().then(
            (t) => cb({ token: t.token, away: (opened = away) }),
            () => cb({ away: (opened = away) })
          );
        },
      });
      // A (re)connection says whether it's in the background as it opens.
      socket.on("connect", () => (opened === away ? (known = true) : tell()));
      socket.on("disconnect", () => (known = false));
      return socket;
    })
    .finally(() => {
      pending = null;
    });
  return pending;
}

export const getSocket = () => socket;

export function disconnectSocket() {
  generation++;
  socket?.disconnect();
  socket = null;
}

export function emit(event, payload) {
  if (socket?.connected) socket.emit(event, payload);
}
