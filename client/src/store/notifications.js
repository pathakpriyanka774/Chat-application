import { create } from "zustand";
import { api } from "../lib/api";

/**
 * What happened outside the chats (join requests, groups, notepads): see the server's
 * models/Notification.js for the kinds. The server keeps them, so nothing is lost while away.
 */
export const useNotifications = create((set, get) => ({
  items: [], // newest first
  unseen: 0,
  loaded: false,
  error: null, // why the last load failed (the list says so instead of loading forever)

  async load() {
    try {
      const { notifications, unseen } = await api("/notifications");
      set({ items: notifications, unseen, loaded: true, error: null });
    } catch (err) {
      set({ error: err.message || "The server didn't answer" });
      throw err;
    }
  },

  /** New, or an earlier one asked again (it moves back to the top). */
  receive(n) {
    set((s) => {
      const was = s.items.find((i) => i._id === n._id);
      const counts = !n.seen && !(was && !was.seen);
      return { items: [n, ...s.items.filter((i) => i._id !== n._id)], unseen: s.unseen + (counts ? 1 : 0) };
    });
  },

  /** A request was answered, here or elsewhere. */
  update(n) {
    set((s) => ({ items: s.items.map((i) => (i._id === n._id ? { ...i, ...n } : i)) }));
  },

  removed(id) {
    set((s) => {
      const gone = s.items.find((i) => i._id === id);
      if (!gone) return s;
      return { items: s.items.filter((i) => i._id !== id), unseen: Math.max(0, s.unseen - (gone.seen ? 0 : 1)) };
    });
  },

  /** Seen here or on another device. */
  seenAll() {
    set((s) => ({ unseen: 0, items: s.items.map((i) => (i.seen ? i : { ...i, seen: true })) }));
  },

  async markSeen() {
    if (!get().unseen) return;
    get().seenAll();
    await api("/notifications/seen", { method: "POST" }).catch(() => {});
  },

  async remove(id) {
    get().removed(id);
    await api(`/notifications/${id}`, { method: "DELETE" });
  },

  /** Keeps what still waits for an answer. */
  async clear() {
    set((s) => ({ items: s.items.filter((i) => i.state === "pending") }));
    await api("/notifications", { method: "DELETE" });
  },

  reset: () => set({ items: [], unseen: 0, loaded: false, error: null }),
}));
