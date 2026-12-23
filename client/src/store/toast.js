import { create } from "zustand";

let seq = 0;

const SHOWN = 4200; // how long a banner stays, unless it says otherwise
const AFTER_TOUCH = 1500; // at least this long after a finger lets go of it
const LEAVE_MS = 200; // its way out (see .toast.is-leaving)

/** id -> { handle, ends, left }: each banner's countdown, which pauses while it's held. */
const timers = new Map();

export const useToasts = create((set, get) => {
  const arm = (id, ms) => {
    clearTimeout(timers.get(id)?.handle);
    timers.set(id, { handle: setTimeout(() => get().dismiss(id), ms), ends: Date.now() + ms, left: 0 });
  };
  const remove = (id) => {
    clearTimeout(timers.get(id)?.handle);
    timers.delete(id);
    set({ toasts: get().toasts.filter((t) => t.id !== id) });
  };

  return {
    toasts: [],
    push(toast) {
      const id = ++seq;
      const kept = get().toasts.slice(-3);
      for (const t of get().toasts) if (!kept.includes(t)) timers.delete(t.id);
      set({ toasts: [...kept, { id, ...toast }] });
      arm(id, Math.max(2000, toast.duration ?? SHOWN));
      return id;
    },
    /** Time's up, or closed with ×: it slides away, then goes. */
    dismiss(id) {
      const t = get().toasts.find((x) => x.id === id);
      if (!t || t.leaving) return;
      clearTimeout(timers.get(id)?.handle);
      set({ toasts: get().toasts.map((x) => (x.id === id ? { ...x, leaving: true } : x)) });
      setTimeout(() => remove(id), LEAVE_MS);
    },
    /** Swiped away: it has already flown off the screen. */
    remove,
    /** A finger (or the mouse) is on it: the countdown waits. */
    hold(id) {
      const t = timers.get(id);
      if (!t?.handle) return;
      clearTimeout(t.handle);
      t.handle = null;
      t.left = Math.max(0, t.ends - Date.now());
    },
    /** Let go: the rest of its time, and never less than a moment to read it. */
    release(id) {
      const t = timers.get(id);
      if (!t || t.handle) return;
      arm(id, Math.max(AFTER_TOUCH, t.left));
    },
  };
});

export const toast = {
  info: (title, body, opts) => useToasts.getState().push({ type: "info", title, body, ...opts }),
  /** Advice to read in full: wraps instead of trailing off, and stays longer. */
  advice: (title, body) => useToasts.getState().push({ type: "info", title, body, long: true, duration: 10_000 }),
  success: (title, body) => useToasts.getState().push({ type: "success", title, body }),
  error: (title, body) => useToasts.getState().push({ type: "error", title, body, duration: 6000 }),
  message: (opts) => useToasts.getState().push({ type: "message", ...opts }),
};
