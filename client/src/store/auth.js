import { create } from "zustand";
import { api } from "../lib/api";
import { disconnectSocket } from "../lib/socket";

export const useAuth = create((set) => ({
  user: null,
  status: "loading", // loading | authed | guest

  async bootstrap() {
    try {
      const { user } = await api("/auth/session");
      set({ user, status: user ? "authed" : "guest" });
    } catch {
      set({ user: null, status: "guest" });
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
