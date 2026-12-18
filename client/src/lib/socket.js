import { io } from "socket.io-client";
import { api, API_BASE } from "./api";

let socket = null;
let pending = null;
let generation = 0;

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
            cb({ token: first });
            first = null;
            return;
          }
          getTicket().then(
            (t) => cb({ token: t.token }),
            () => cb({})
          );
        },
      });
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
