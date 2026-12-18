import { create } from "zustand";

let seq = 0;

export const useToasts = create((set, get) => ({
  toasts: [],
  push(toast) {
    const id = ++seq;
    set({ toasts: [...get().toasts.slice(-3), { id, ...toast }] });
    setTimeout(() => get().dismiss(id), toast.duration ?? 4200);
    return id;
  },
  dismiss(id) {
    set({ toasts: get().toasts.filter((t) => t.id !== id) });
  },
}));

export const toast = {
  info: (title, body) => useToasts.getState().push({ type: "info", title, body }),
  success: (title, body) => useToasts.getState().push({ type: "success", title, body }),
  error: (title, body) => useToasts.getState().push({ type: "error", title, body, duration: 6000 }),
  message: (opts) => useToasts.getState().push({ type: "message", ...opts }),
};
