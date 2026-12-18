import { create } from "zustand";

/**
 * Trust on first use. The first time we see a contact's public keys we remember them.
 * Keys never change for an account (a password change keeps them), so a different key
 * later means the server is handing out someone else's key: we warn until the user
 * accepts it. Users can also mark a contact as verified after comparing safety numbers.
 *
 * Stored per signed-in account in localStorage: { [userId]: { sign, dh, verified, changed? } }
 */
const keyOf = (me) => `chitchat-trust:${me}`;

export const useTrust = create((set, get) => ({
  me: null,
  records: {},

  load(me) {
    let records = {};
    try {
      records = JSON.parse(localStorage.getItem(keyOf(me)) || "{}");
    } catch {
      /* start fresh */
    }
    set({ me, records });
  },

  reset() {
    set({ me: null, records: {} });
  },

  save(records) {
    set({ records });
    if (get().me) localStorage.setItem(keyOf(get().me), JSON.stringify(records));
  },

  /** Record keys seen in API data. */
  observe(users) {
    const { me, records } = get();
    if (!me) return;
    let next = null;
    for (const u of users) {
      if (!u?._id || u._id === me || !u.publicKeys?.sign) continue;
      const r = records[u._id];
      if (!r) {
        next ??= { ...records };
        next[u._id] = { sign: u.publicKeys.sign, dh: u.publicKeys.dh, verified: false };
      } else if ((r.sign !== u.publicKeys.sign || r.dh !== u.publicKeys.dh) && r.changed?.sign !== u.publicKeys.sign) {
        next ??= { ...records };
        next[u._id] = { ...r, changed: { sign: u.publicKeys.sign, dh: u.publicKeys.dh } };
      }
    }
    if (next) get().save(next);
  },

  /** Accept a changed key as the contact's new key (no longer verified). */
  accept(userId) {
    const r = get().records[userId];
    if (!r?.changed) return;
    get().save({ ...get().records, [userId]: { sign: r.changed.sign, dh: r.changed.dh, verified: false } });
  },

  setVerified(user, verified) {
    const r = get().records[user._id] || { sign: user.publicKeys?.sign, dh: user.publicKeys?.dh };
    get().save({ ...get().records, [user._id]: { ...r, verified } });
  },
}));

/** "verified" | "changed" | "unverified" */
export function trustOf(records, user) {
  const r = user && records[user._id];
  if (!r) return "unverified";
  if (r.changed) return "changed";
  return r.verified ? "verified" : "unverified";
}
