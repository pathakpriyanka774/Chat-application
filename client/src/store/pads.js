import { create } from "zustand";
import { api } from "../lib/api";
import * as e2ee from "../lib/e2ee";
import { useAuth } from "./auth";
import { useChat } from "./chat";

const SEEN = "chitchat-pads-seen";
const myId = () => useAuth.getState().user?._id;
const keys = new Map(); // pad id -> Promise<CryptoKey>
const secrets = new Map(); // pad id -> raw key (base64url), to share my notepads with others
const loadedWith = new Map(); // conversation id -> member count its notepads were last loaded with (loadOnce)

export const padKey = (id) => keys.get(id) ?? Promise.reject(new Error("This notepad's key isn't available"));
export const padTitle = (p) => p.title || "Untitled notepad";
export const isOwner = (p, userId) => p.owner._id === userId;
export const canEdit = (p, userId) => isOwner(p, userId) || (p.shared && p.editors.includes(userId));
/** Shared by someone else, and I haven't opened or dismissed it since. */
export const isNew = (p, seen, userId) => p.shared && !isOwner(p, userId) && seen[p._id] !== p.sharedAt;

const loadSeen = () => {
  try {
    return JSON.parse(localStorage.getItem(SEEN)) || {};
  } catch {
    return {};
  }
};

async function open(dto) {
  if (!keys.has(dto._id) && dto.key) keys.set(dto._id, e2ee.openPadKey(dto));
  try {
    const head = await e2ee.openPadEnvelope(dto.ref, await padKey(dto._id), "head", { by: dto.owner._id, signPub: dto.owner.publicKeys.sign, e2ee: dto.head });
    secrets.set(dto._id, head.s);
    return { ...dto, title: head.title || "" };
  } catch {
    keys.delete(dto._id); // the owner may still be about to share the key with me
    return { ...dto, title: "", locked: true };
  }
}

export const usePads = create((set, get) => {
  const put = (pad) => set((s) => ({ byId: { ...s.byId, [pad._id]: pad } }));
  const patch = async (id, body) => {
    const pad = await open((await api(`/pads/${id}`, { method: "PATCH", body })).pad);
    put(pad);
    return pad;
  };
  // The key travels inside the encrypted title too: everyone who can read it has the key
  // already, and it lets the owner wrap it for more people from any device.
  const sealHead = (ref, key, title, s) => e2ee.sealPad(ref, key, { k: "head", title, s });

  /** People in the chat who don't have this notepad's key yet. */
  const keysFor = (pad) => {
    const conv = useChat.getState().conversations[pad.conversation];
    const missing = (conv?.participants || []).map((p) => p.user).filter((u) => u.publicKeys?.dh && !pad.keyed.includes(u._id));
    return missing.length ? e2ee.wrapPadKey(pad.ref, secrets.get(pad._id), missing) : [];
  };

  return {
    byId: {},
    status: {}, // conversation id -> loading | ready | error
    last: {}, // conversation id -> notepad opened last
    asks: {}, // pad id -> ids of people who asked to edit
    seen: loadSeen(),

    reset() {
      loadedWith.clear();
      keys.clear();
      secrets.clear();
      set({ byId: {}, status: {}, last: {}, asks: {} });
    },

    /**
     * Opening a chat: load its notepads unless they're here already. Changes arrive live
     * (pad:changed, pad:removed); a new member means keys to share, so that loads again,
     * and after a reconnect everything does (stale()).
     */
    loadOnce(convId, members) {
      if (loadedWith.get(convId) === members) return Promise.resolve(); // loaded, or loading now
      loadedWith.set(convId, members);
      return get().load(convId).catch((err) => {
        loadedWith.delete(convId);
        throw err;
      });
    },
    stale() {
      loadedWith.clear();
    },

    async load(convId) {
      set((s) => ({ status: { ...s.status, [convId]: s.status[convId] === "ready" ? "ready" : "loading" } }));
      try {
        const { pads } = await api(`/conversations/${convId}/pads`);
        const opened = await Promise.all(pads.map(open));
        set((s) => ({
          byId: { ...Object.fromEntries(Object.entries(s.byId).filter(([, p]) => p.conversation !== convId)), ...Object.fromEntries(opened.map((p) => [p._id, p])) },
          status: { ...s.status, [convId]: "ready" },
        }));
        // Someone joined the chat since I shared: give them the key.
        for (const p of opened) {
          if (!p.shared || !isOwner(p, myId()) || p.locked) continue;
          const fresh = await keysFor(p);
          if (fresh.length) await patch(p._id, { keys: fresh });
        }
      } catch (err) {
        set((s) => ({ status: { ...s.status, [convId]: s.status[convId] === "ready" ? "ready" : "error" } }));
        throw err;
      }
    },

    async create(convId, title = "") {
      const { ref, raw, entry, key } = await e2ee.createPadKey();
      const { pad } = await api(`/conversations/${convId}/pads`, { method: "POST", body: { ref, head: await sealHead(ref, key, title, raw), key: entry } });
      keys.set(pad._id, Promise.resolve(key));
      const opened = await open(pad);
      put(opened);
      return opened;
    },

    async rename(id, title) {
      const pad = get().byId[id];
      return patch(id, { head: await sealHead(pad.ref, await padKey(id), title, secrets.get(id)) });
    },

    /** Show it to the chat (or stop), and choose who can write in it. */
    async share(id, { shared, editors }) {
      const pad = get().byId[id];
      const fresh = (shared ?? pad.shared) ? await keysFor(pad) : [];
      if (editors) set((s) => ({ asks: { ...s.asks, [id]: (s.asks[id] || []).filter((u) => !editors.includes(u)) } }));
      return patch(id, { ...(shared !== undefined && { shared }), ...(editors && { editors }), ...(fresh.length && { keys: fresh }) });
    },

    /** Let someone who asked write in my notepad, even if its chat isn't open. */
    async allowEdit(id, convId, userId) {
      if (!get().byId[id]) await get().load(convId);
      const pad = get().byId[id];
      if (!pad) throw new Error("That notepad was deleted");
      return get().share(id, { editors: [...new Set([...pad.editors, userId])] });
    },

    async remove(id) {
      await api(`/pads/${id}`, { method: "DELETE" });
      get().drop(id);
    },
    drop(id) {
      set((s) => {
        const { [id]: _gone, ...byId } = s.byId;
        return { byId };
      });
    },

    /** From the server. Returns the notepad if it has just been shown to me. */
    async applyChanged(dto) {
      const pad = await open(dto);
      const before = get().byId[pad._id];
      put(pad);
      return pad.shared && !isOwner(pad, myId()) && before?.sharedAt !== pad.sharedAt ? pad : null;
    },
    addAsk: (id, userId) => set((s) => ({ asks: { ...s.asks, [id]: [...new Set([...(s.asks[id] || []), userId])] } })),

    markSeen(id) {
      const pad = get().byId[id];
      if (!pad?.sharedAt || get().seen[id] === pad.sharedAt) return;
      const seen = { ...get().seen, [id]: pad.sharedAt };
      set({ seen });
      localStorage.setItem(SEEN, JSON.stringify(seen));
    },
    setLast: (convId, id) => set((s) => ({ last: { ...s.last, [convId]: id } })),
  };
});
