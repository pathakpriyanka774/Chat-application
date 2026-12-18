import { io } from "socket.io-client";

let socket = null;

/** One shared connection; the server authenticates it from the session cookie. */
export function connectSocket() {
  if (!socket) socket = io({ withCredentials: true, transports: ["websocket", "polling"] });
  return socket;
}

export const getSocket = () => socket;

export function disconnectSocket() {
  socket?.disconnect();
  socket = null;
}

export function emit(event, payload) {
  if (socket?.connected) socket.emit(event, payload);
}
