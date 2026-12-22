import { create } from "zustand";
import { api } from "../lib/api";
import * as e2ee from "../lib/e2ee";
import { pushToken } from "../lib/push";
import { disconnectSocket } from "../lib/socket";
import { useMoments } from "./moments";
import { useNotifications } from "./notifications";
import { useTrust } from "./trust";
import { useUI } from "./ui";

/** Whoever signs in next starts on their chats, not where the last person left off. */
function freshStart() {
  useUI.getState().resetView();
  useNotifications.getState().reset();
  useMoments.getState().reset();
}

/**
 * Status:
 *   loading  checking the session
 *   guest    signed out
 *   locked   signed in, but this browser doesn't hold the private keys (needs the password)
 *   authed   signed in and able to encrypt/decrypt
 *
 * The real password never goes to the server: it's stretched in the browser into a login
 * secret (sent) and a vault key (kept), which opens the private keys stored on the server.
 */
export const useAuth = create((set, get) => ({
  user: null,
  status: "loading",
  waking: false, // the API is unreachable or starting up (free hosts sleep when idle)

  async bootstrap() {
    const started = Date.now();
    for (let attempt = 0; ; attempt++) {
      try {
        const { user } = await api("/auth/session");
        if (!user) return set({ user: null, status: "guest", waking: false });
        if (!user.kdf) {
          // Signed in before encryption existed: log in again to set up keys.
          await api("/auth/logout", { method: "POST" }).catch(() => {});
          return set({ user: null, status: "guest", waking: false });
        }
        const restored = await e2ee.restore(user);
        if (restored) useTrust.getState().load(user._id);
        set({ user, status: restored ? "authed" : "locked", waking: false });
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
    const pre = await api("/auth/prelogin", { method: "POST", body: { identifier } });
    let user;
    if (pre.legacy) {
      // Account from before encryption: prove the old password once and set up keys.
      const m = await e2ee.createAccountMaterial(password);
      ({ user } = await api("/auth/login", {
        method: "POST",
        body: { identifier, password, upgrade: { password: m.authSecret, kdf: m.kdf, publicKeys: m.publicKeys, keyVault: m.keyVault } },
      }));
      await e2ee.activateFromSecret(user, m.secret);
    } else {
      const { authSecret, vaultKey } = await e2ee.deriveLogin(password, pre.kdf);
      ({ user } = await api("/auth/login", { method: "POST", body: { identifier, password: authSecret } }));
      await e2ee.unlockVault(user, vaultKey);
    }
    useTrust.getState().load(user._id);
    freshStart();
    set({ user, status: "authed" });
  },

  async register({ password, ...values }) {
    const m = await e2ee.createAccountMaterial(password);
    const { user } = await api("/auth/register", {
      method: "POST",
      body: { ...values, password: m.authSecret, kdf: m.kdf, publicKeys: m.publicKeys, keyVault: m.keyVault },
    });
    await e2ee.activateFromSecret(user, m.secret);
    useTrust.getState().load(user._id);
    freshStart();
    set({ user, status: "authed" });
  },

  /** Signed in on a browser that doesn't have the keys yet (or they were cleared). */
  async unlock(password) {
    const user = get().user;
    const { vaultKey } = await e2ee.deriveLogin(password, user.kdf);
    await e2ee.unlockVault(user, vaultKey);
    useTrust.getState().load(user._id);
    set({ status: "authed" });
  },

  async changePassword(currentPassword, newPassword) {
    const user = get().user;
    const body = await e2ee.rekey(user, currentPassword, newPassword);
    await api("/auth/password", { method: "POST", body });
    set({ user: { ...user, kdf: body.kdf, keyVault: body.keyVault } });
  },

  async logout() {
    const id = get().user?._id;
    await api("/auth/logout", { method: "POST", body: pushToken() ? { pushToken: pushToken() } : undefined }).catch(() => {});
    disconnectSocket();
    await e2ee.forget(id);
    useTrust.getState().reset();
    freshStart();
    set({ user: null, status: "guest" });
  },

  async updateProfile(patch) {
    const { user } = await api("/users/me", { method: "PATCH", body: patch });
    set((s) => ({ user: { ...s.user, ...user } }));
    return user;
  },

  createOrganization: async (name) => set({ user: (await api("/organization", { method: "POST", body: { name } })).user }),
  /** Asks to join: the organization's owner lets people in. */
  joinOrganization: async (code) => set({ user: (await api("/organization/join", { method: "POST", body: { code } })).user }),
  /** Withdraws the request. An account made for an organization that isn't in one becomes public. */
  cancelJoinRequest: async () => set({ user: (await api("/organization/request/cancel", { method: "POST" })).user }),
  leaveOrganization: async () => set({ user: (await api("/organization/leave", { method: "POST" })).user }),
  renewInviteCode: async () => set({ user: (await api("/organization/code", { method: "POST" })).user }),

  /** Changed elsewhere: in another tab, or by the organization's owner. */
  accountUpdated: (user) => set((s) => (s.user?._id === user._id ? { user } : s)),

  expire() {
    const id = get().user?._id;
    disconnectSocket();
    e2ee.forget(id);
    useTrust.getState().reset();
    freshStart();
    set({ user: null, status: "guest" });
  },
}));
