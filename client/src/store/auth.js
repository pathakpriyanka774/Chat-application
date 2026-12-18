import { create } from "zustand";
import { api } from "../lib/api";
import { disconnectSocket } from "../lib/socket";

export const useAuth = create((set) => ({
  user: null,
  status: "loading", // loading | authed | guest
  waking: false, // the API is unreachable or starting up (free hosts sleep when idle)

  async bootstrap() {
    const started = Date.now();
    for (let attempt = 0; ; attempt++) {
      try {
        const { user } = await api("/auth/session");
        set({ user, status: user ? "authed" : "guest", waking: false });
        return;
      } catch (err) {
        const transient = err?.status === 0 || err?.status >= 500;
        if (!transient || Date.now() - started > 120_000) {
          set({ user: null, status: "guest", waking: false });
          return;
        }
        set({ waking: true });
        await new Promise((r) => setTimeout(r, Math.min(5_000, 1_000 * 2 ** attempt)));
      }
    }
  },
  async login(identifier, password) {
    const { user } = await api("/auth/login", { method: "POST", body: { identifier, password } });
    set({ user, status: "authed" });
  },
  async register(values) {
    const { user } = await api("/auth/register", { method: "POST", body: values });
    set({ user, status: "authed" });
  },
  async logout() {
    await api("/auth/logout", { method: "POST" }).catch(() => {});
    disconnectSocket();
    set({ user: null, status: "guest" });
  },
  async updateProfile(patch) {
    const { user } = await api("/users/me", { method: "PATCH", body: patch });
    set({ user });
    return user;
  },
  expire() {
    disconnectSocket();
    set({ user: null, status: "guest" });
  },
}));
