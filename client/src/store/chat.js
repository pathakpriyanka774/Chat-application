import { create } from "zustand";
import { api } from "../lib/api";
import * as e2ee from "../lib/e2ee";
import { ANDROID } from "../lib/platform";
import { emit } from "../lib/socket";
import { useAuth } from "./auth";
import { useTrust } from "./trust";

const PAGE = 40;
const TYPING_TTL = 6000;

const myId = () => useAuth.getState().user?._id;
const ts = (v) => (v ? Date.parse(v) : 0);
const later = (a, b) => (ts(a) >= ts(b) ? a : b);
const uid = () =>
  globalThis.crypto?.randomUUID?.() ?? `c-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;

/** Replace by id / clientId, otherwise insert keeping createdAt order (new messages almost always go last). */
function upsertSorted(list, msg) {
  const i = list.findIndex((m) => m._id === msg._id || (msg.clientId && m.clientId === msg.clientId));
  if (i >= 0) {
    const next = list.slice();
    next[i] = { ...msg, clientId: list[i].clientId ?? msg.clientId };
    return next;
  }
  let at = list.length;
  while (at > 0 && ts(list[at - 1].createdAt) > ts(msg.createdAt)) at--;
  return [...list.slice(0, at), msg, ...list.slice(at)];
}

function dedupeConcat(older, current) {
  const ids = new Set(current.map((m) => m._id));
  return [...older.filter((m) => !ids.has(m._id)), ...current];
}

export const toReplyPreview = (m) => ({
  _id: m._id,
  sender: m.sender ? { _id: m.sender._id, displayName: m.sender.displayName, publicKeys: m.sender.publicKeys } : null,
  text: (m.text || "").slice(0, 200),
  attachment: m.attachments?.[0] ?? null,
  deleted: m.deleted,
  locked: m.locked,
  createdAt: m.createdAt,
});

/** Remember everyone's public keys (trust on first use) whenever conversations load. */
const observe = (convs) => useTrust.getState().observe(convs.flatMap((c) => c.participants?.map((p) => p.user) || []));

/** Decrypt a conversation DTO (its last message) and note its members' keys. */
async function openConv(c) {
  observe([c]);
  return e2ee.openConversation(c);
}

/** Sealing can race with a key change (someone joined, left, or rotated first): refresh and retry. */
async function withKeyRetry(convId, get, fn) {
  for (let attempt = 0; ; attempt++) {
    try {
      return await fn(get().conversations[convId]);
    } catch (err) {
      if (!e2ee.isKeyConflict(err) || attempt >= 2) throw err;
      await get().fetchConversation(convId);
    }
  }
}

const inFlight = new Map(); // conversation id -> pending fetchConversation
const removed = new Set(); // chats deleted or left in this session (not "missing", just gone)

/** True when this chat was deleted/left here, so its URL should go back to the list quietly. */
export const wasRemoved = (id) => removed.has(id);

/* ----------------------------------------------------------- selectors */

export function peerOf(conv, me = myId()) {
  if (!conv || conv.type !== "direct") return null;
  return conv.participants.find((p) => p.user._id !== me)?.user ?? conv.participants[0]?.user ?? null;
}

export function conversationTitle(conv, me = myId()) {
  if (!conv) return "";
  if (conv.type === "group") return conv.name || "Untitled group";
  return peerOf(conv, me)?.displayName || "Unknown user";
}

/** In the chat list: groups, and direct chats someone has written in (opening one isn't enough). */
export const isStarted = (c) => c.type === "group" || Boolean(c.started || c.lastMessage);

export function sortConversations(map) {
  return Object.values(map).sort(
    (a, b) => Number(b.pinned) - Number(a.pinned) || ts(b.lastMessage?.createdAt ?? b.lastMessageAt) - ts(a.lastMessage?.createdAt ?? a.lastMessageAt)
  );
}

/* --------------------------------------------------------------- store */

const initial = {
  conversations: {},
  loaded: false,
  activeId: null,
  messages: {}, // convId -> { items, hasMore, loading, loaded }
  threads: {}, // rootId -> { root, items, loading, loaded }
  pins: {}, // convId -> messages
  typing: {}, // convId -> { userId: expiresAt }
  online: {}, // userId -> true
  lastSeen: {}, // userId -> iso date
  composer: {}, // key -> { replyTo, editing }   key = convId | "t:<rootId>"
  jumpTo: null, // { id, nonce }
};

export const useChat = create((set, get) => {
  const patchConv = (id, fn) =>
    set((s) => (s.conversations[id] ? { conversations: { ...s.conversations, [id]: fn(s.conversations[id]) } } : {}));
  const patchBucket = (id, fn) =>
    set((s) => (s.messages[id] ? { messages: { ...s.messages, [id]: fn(s.messages[id]) } } : {}));
  const patchThread = (id, fn) =>
    set((s) => (s.threads[id] ? { threads: { ...s.threads, [id]: fn(s.threads[id]) } } : {}));

  /** Apply a message change everywhere it is shown. */
  function replaceEverywhere(id, fn) {
    set((s) => {
      const messages = { ...s.messages };
      for (const [cid, b] of Object.entries(messages)) {
        if (b.items.some((m) => m._id === id || m.replyTo?._id === id)) {
          messages[cid] = { ...b, items: b.items.map(fn) };
        }
      }
      const threads = { ...s.threads };
      for (const [rid, t] of Object.entries(threads)) {
        if (t.root?._id === id || t.items.some((m) => m._id === id)) {
          threads[rid] = { ...t, root: t.root && fn(t.root), items: t.items.map(fn) };
        }
      }
      const pins = { ...s.pins };
      for (const [cid, list] of Object.entries(pins)) {
        if (list.some((m) => m._id === id)) pins[cid] = list.map(fn).filter((m) => !m.deleted);
      }
      return { messages, threads, pins };
    });
  }

  return {
    ...initial,
    reset: () => set(initial),

    /* ---------------- conversations ---------------- */

    async loadConversations() {
      await e2ee.preloadKeys().catch(() => {});
      const { conversations } = await api("/conversations");
      const opened = await Promise.all(conversations.map(openConv));
      const map = Object.fromEntries(opened.map((c) => [c._id, c]));
      set({ conversations: map, loaded: true });
      return map;
    },

    /** Concurrent calls for the same chat share one request. */
    fetchConversation(id) {
      if (!inFlight.has(id)) {
        const p = (async () => {
          const conversation = await openConv((await api(`/conversations/${id}`)).conversation);
          get().upsertConversation(conversation);
          return conversation;
        })().finally(() => inFlight.delete(id));
        inFlight.set(id, p);
      }
      return inFlight.get(id);
    },

    upsertConversation(dto) {
      removed.delete(dto._id); // e.g. a chat I deleted for me, back because they wrote again
      set((s) => ({ conversations: { ...s.conversations, [dto._id]: { ...s.conversations[dto._id], ...dto } } }));
    },

    /** conversation:updated carries shared fields only; personal state is kept. */
    mergeShared(dto) {
      const prev = get().conversations[dto._id];
      if (!prev) return;
      observe([dto]);
      get().upsertConversation(dto);
      if (prev.pinnedMessages.join() !== dto.pinnedMessages.join()) {
        if (get().activeId === dto._id) get().fetchPins(dto._id);
        else set((s) => ({ pins: { ...s.pins, [dto._id]: undefined } })); // fetched again when it's opened
      }
    },

    removeConversation(id) {
      removed.add(id);
      set((s) => {
        const { [id]: _c, ...conversations } = s.conversations;
        const { [id]: _m, ...messages } = s.messages;
        return { conversations, messages, activeId: s.activeId === id ? null : s.activeId };
      });
    },

    openConversation(id) {
      if (!id) return set({ activeId: null });
      set({ activeId: id }); // the "New messages" line is the message list's own (MessageList)
      const bucket = get().messages[id];
      if (!bucket?.loaded && !bucket?.loading) get().loadMessages(id);
      get().markRead(id);
      // Pins load once; changes arrive with conversation:updated (mergeShared) and after a reconnect (resync).
      if (get().conversations[id]?.pinnedMessages?.length && !get().pins[id]) get().fetchPins(id).catch(() => {});
    },

    /** A finger is on a chat (Android): start fetching its messages before the tap completes. */
    prefetch(id) {
      if (!get().messages[id] && get().conversations[id]) get().loadMessages(id);
    },

    markRead(id) {
      const conv = get().conversations[id];
      if (!conv) return;
      const me = myId();
      const mine = conv.participants.find((p) => p.user._id === me);
      const last = conv.lastMessage;
      const behind = last && last.sender?._id !== me && ts(last.createdAt) > ts(mine?.lastReadAt);
      if (!conv.unreadCount && !behind) return;
      emit("read", { conversationId: id });
      patchConv(id, (c) => ({
        ...c,
        unreadCount: 0,
        participants: c.participants.map((p) => (p.user._id === me ? { ...p, lastReadAt: new Date().toISOString() } : p)),
      }));
    },

    /** side: "public" or "org" (see lib/access.js). */
    async openDirect(userId, side) {
      const conversation = await openConv((await api("/conversations/direct", { method: "POST", body: { userId, side } })).conversation);
      get().upsertConversation(conversation);
      return conversation._id;
    },

    async createGroup(body) {
      const conversation = await openConv((await api("/conversations/group", { method: "POST", body })).conversation);
      get().upsertConversation(conversation);
      return conversation._id;
    },

    async updateGroup(id, body) {
      get().upsertConversation(await openConv((await api(`/conversations/${id}`, { method: "PATCH", body })).conversation));
    },

    async updatePrefs(id, body) {
      patchConv(id, (c) => ({ ...c, ...body }));
      get().upsertConversation(await openConv((await api(`/conversations/${id}/prefs`, { method: "PATCH", body })).conversation));
    },

    async clearHistory(id) {
      get().upsertConversation(await openConv((await api(`/conversations/${id}/clear`, { method: "POST" })).conversation));
      set((s) => ({ messages: { ...s.messages, [id]: { items: [], hasMore: false, loading: false, loaded: true } }, pins: { ...s.pins, [id]: [] } }));
    },

    async addMembers(id, userIds) {
      get().upsertConversation(await openConv((await api(`/conversations/${id}/members`, { method: "POST", body: { userIds } })).conversation));
    },

    /** scope "me": hide it for me (leave, for a group); "everyone": delete it for all members. */
    async deleteConversation(id, scope = "me") {
      await api(`/conversations/${id}${api.qs({ scope })}`, { method: "DELETE" });
      get().removeConversation(id);
    },

    async removeMember(id, userId) {
      await api(`/conversations/${id}/members/${userId}`, { method: "DELETE" });
      if (userId === myId()) get().removeConversation(id);
    },

    async setMemberRole(id, userId, role) {
      get().upsertConversation(await openConv((await api(`/conversations/${id}/members/${userId}`, { method: "PATCH", body: { role } })).conversation));
    },

    /* ---------------- messages ---------------- */

    async loadMessages(id) {
      // What's already on screen stays there until the new page is ready.
      const before = get().messages[id];
      set((s) => ({ messages: { ...s.messages, [id]: { items: before?.items || [], hasMore: Boolean(before?.hasMore), loading: true, loaded: Boolean(before?.loaded) } } }));
      try {
        const res = await api(`/conversations/${id}/messages${api.qs({ limit: PAGE })}`);
        const items = await e2ee.openMessages(res.items);
        const hasMore = res.hasMore;
        if (!get().messages[id]) return; // signed out, or the chat was removed meanwhile
        // Not sent yet, or arrived while this page was loading.
        const known = new Set(before?.items.map((m) => m._id));
        const extra = (get().messages[id]?.items || []).filter((m) => m.pending || m.failed || !known.has(m._id));
        set((s) => ({
          messages: { ...s.messages, [id]: { items: extra.reduce(upsertSorted, items), hasMore, loading: false, loaded: true } },
        }));
      } catch (err) {
        patchBucket(id, (b) => ({ ...b, loading: false, error: err.message }));
      }
    },

    /** Have the chats someone is likely to open next ready, so they open without a wait. */
    async preloadRecent() {
      const me = myId();
      // The phone app opens chats one at a time over a slower line: have more of them ready.
      for (const { _id, pinnedMessages } of sortConversations(get().conversations).filter(isStarted).slice(0, ANDROID ? 12 : 6)) {
        if (myId() !== me) return; // signed out meanwhile
        if (!get().conversations[_id]) continue;
        if (!get().messages[_id]) await get().loadMessages(_id);
        if (pinnedMessages?.length && !get().pins[_id]) await get().fetchPins(_id).catch(() => {});
      }
    },

    async loadOlder(id) {
      const b = get().messages[id];
      if (!b?.loaded || b.loading || !b.hasMore || !b.items.length) return;
      patchBucket(id, (x) => ({ ...x, loading: true }));
      try {
        const before = b.items.find((m) => !m.pending)?.createdAt;
        const res = await api(`/conversations/${id}/messages${api.qs({ limit: PAGE, before })}`);
        const [items, hasMore] = [await e2ee.openMessages(res.items), res.hasMore];
        patchBucket(id, (x) => ({ ...x, items: dedupeConcat(items, x.items), hasMore, loading: false }));
      } catch {
        patchBucket(id, (x) => ({ ...x, loading: false }));
      }
    },

    /** Scroll target may be older than what's loaded: fetch the gap first. */
    async jumpToMessage(convId, message) {
      if (message.threadRoot) return { thread: message.threadRoot };
      const b = get().messages[convId];
      const loaded = b?.items.some((m) => m._id === message._id);
      if (!loaded && b?.items.length) {
        const items = await e2ee.openMessages(
          (await api(`/conversations/${convId}/messages${api.qs({ after: message.createdAt, before: b.items[0].createdAt })}`)).items
        );
        patchBucket(convId, (x) => ({ ...x, items: dedupeConcat(items, x.items) }));
      }
      set({ jumpTo: { id: message._id, nonce: Date.now() } });
      return {};
    },

    async sendMessage(convId, { text = "", attachments = [], replyTo = null, threadRoot = null }) {
      const user = useAuth.getState().user;
      const clientId = uid();
      const optimistic = {
        _id: clientId,
        clientId,
        conversation: convId,
        sender: user,
        kind: "user",
        text,
        attachments,
        links: [],
        replyTo: replyTo ? toReplyPreview(replyTo) : null,
        threadRoot,
        threadCount: 0,
        threadParticipants: [],
        reactions: [],
        createdAt: new Date().toISOString(),
        pending: true,
        retry: { text, attachments, replyTo, threadRoot },
      };
      if (threadRoot) patchThread(threadRoot, (t) => ({ ...t, items: upsertSorted(t.items, optimistic) }));
      else {
        patchBucket(convId, (b) => ({ ...b, items: upsertSorted(b.items, optimistic) }));
        patchConv(convId, (c) => ({ ...c, started: true, lastMessage: optimistic, lastMessageAt: optimistic.createdAt }));
      }
      try {
        const { message } = await withKeyRetry(convId, get, async (conv) => {
          const { rotated, ...sealed } = await e2ee.seal(conv, { text, attachments });
          if (rotated) patchConv(convId, (c) => ({ ...c, ...rotated }));
          return api(`/conversations/${convId}/messages`, {
            method: "POST",
            body: { ...sealed, replyTo: replyTo?._id ?? null, threadRoot, clientId },
          });
        });
        get().receiveMessage(await e2ee.openMessage(message));
      } catch (err) {
        const fail = (m) => (m.clientId === clientId && m.pending ? { ...m, pending: false, failed: true, error: err.message } : m);
        if (threadRoot) patchThread(threadRoot, (t) => ({ ...t, items: t.items.map(fail) }));
        else patchBucket(convId, (b) => ({ ...b, items: b.items.map(fail) }));
        throw err;
      }
    },

    retryMessage(convId, msg) {
      const drop = (list) => list.filter((m) => m.clientId !== msg.clientId);
      if (msg.threadRoot) patchThread(msg.threadRoot, (t) => ({ ...t, items: drop(t.items) }));
      else patchBucket(convId, (b) => ({ ...b, items: drop(b.items) }));
      return get().sendMessage(convId, msg.retry);
    },

    discardMessage(convId, msg) {
      const drop = (list) => list.filter((m) => m.clientId !== msg.clientId);
      if (msg.threadRoot) patchThread(msg.threadRoot, (t) => ({ ...t, items: drop(t.items) }));
      else patchBucket(convId, (b) => ({ ...b, items: drop(b.items) }));
    },

    /**
     * Incoming message (socket) or our own POST response.
     * Returns true when it is a new message from someone else (for notifications).
     */
    receiveMessage(dto) {
      const me = myId();
      const convId = dto.conversation;
      const conv = get().conversations[convId];
      if (!conv) {
        get().fetchConversation(convId).catch(() => {});
        return dto.sender?._id !== me && dto.kind === "user";
      }
      // Whoever just sent a message has stopped typing.
      if (dto.sender?._id && get().typing[convId]?.[dto.sender._id]) get().setTyping({ conversationId: convId, userId: dto.sender._id, typing: false });

      if (dto.threadRoot) {
        patchThread(dto.threadRoot, (t) => ({ ...t, items: upsertSorted(t.items, dto) }));
        return false;
      }

      const already = conv.lastMessage?._id === dto._id || get().messages[convId]?.items.some((m) => m._id === dto._id);
      patchBucket(convId, (b) => (b.loaded || b.items.length ? { ...b, items: upsertSorted(b.items, dto) } : b));

      const fromOther = dto.sender?._id !== me;
      const viewing = get().activeId === convId && document.visibilityState === "visible";
      patchConv(convId, (c) => {
        const newer = !c.lastMessage || c.lastMessage.clientId === dto.clientId || ts(dto.createdAt) >= ts(c.lastMessage.createdAt);
        return {
          ...c,
          started: true,
          lastMessage: newer ? dto : c.lastMessage,
          lastMessageAt: later(c.lastMessageAt, dto.createdAt),
          unreadCount: fromOther && !already && !viewing && dto.kind === "user" ? Math.min(99, (c.unreadCount || 0) + 1) : c.unreadCount,
        };
      });
      if (fromOther && viewing) get().markRead(convId);
      return fromOther && !already && dto.kind === "user";
    },

    updateMessage(dto) {
      replaceEverywhere(dto._id, (m) => {
        if (m._id === dto._id) return { ...dto, clientId: m.clientId };
        if (m.replyTo?._id === dto._id) return { ...m, replyTo: toReplyPreview(dto) };
        return m;
      });
      patchConv(dto.conversation, (c) => (c.lastMessage?._id === dto._id ? { ...c, lastMessage: dto } : c));
    },

    /** Re-encrypts the whole message (text + the attachments' private details). */
    async editMessage(msg, text) {
      const { message } = await withKeyRetry(msg.conversation, get, async (conv) => {
        const { rotated, e2ee: sealed, hasLinks } = await e2ee.seal(conv, { text, attachments: msg.attachments });
        if (rotated) patchConv(msg.conversation, (c) => ({ ...c, ...rotated }));
        return api(`/messages/${msg._id}`, { method: "PATCH", body: { e2ee: sealed, hasLinks } });
      });
      get().updateMessage(await e2ee.openMessage(message));
    },

    async deleteMessage(msg) {
      const { message } = await api(`/messages/${msg._id}`, { method: "DELETE" });
      get().updateMessage(await e2ee.openMessage(message));
    },

    async toggleReaction(msg, emoji) {
      const me = myId();
      const has = msg.reactions.some((r) => r.emoji === emoji && r.user === me);
      const optimistic = {
        ...msg,
        reactions: has ? msg.reactions.filter((r) => !(r.emoji === emoji && r.user === me)) : [...msg.reactions, { emoji, user: me }],
      };
      get().updateMessage(optimistic);
      try {
        const { message } = await api(`/messages/${msg._id}/reactions`, { method: "POST", body: { emoji } });
        get().updateMessage(await e2ee.openMessage(message));
      } catch (err) {
        get().updateMessage(msg);
        throw err;
      }
    },

    async togglePin(msg) {
      const { pinned } = await api(`/messages/${msg._id}/pin`, { method: "POST" });
      await get().fetchPins(msg.conversation);
      return pinned;
    },

    async fetchPins(convId) {
      const items = await e2ee.openMessages((await api(`/conversations/${convId}/pins`)).items);
      set((s) => ({ pins: { ...s.pins, [convId]: items } }));
    },

    /**
     * Search inside a conversation. Messages are encrypted, so the server can't search:
     * we page through history, decrypt, and match here (up to `limit` messages back).
     */
    async searchMessages(convId, query, { signal, limit = 2000, onProgress } = {}) {
      const q = query.toLocaleLowerCase();
      const hits = [];
      let before;
      let scanned = 0;
      while (scanned < limit) {
        const res = await api(`/conversations/${convId}/messages${api.qs({ limit: 100, before })}`, { signal });
        const items = await e2ee.openMessages(res.items);
        scanned += items.length;
        for (const m of items.reverse()) {
          if (m.kind === "user" && !m.deleted && m.text?.toLocaleLowerCase().includes(q)) hits.push(m);
        }
        onProgress?.({ scanned, hits: hits.length });
        if (!res.hasMore || !res.items.length) break;
        before = res.items[0].createdAt;
      }
      return { items: hits.slice(0, 50), scanned, complete: scanned < limit };
    },

    /* ---------------- threads ---------------- */

    async loadThread(convId, rootId) {
      set((s) => ({ threads: { ...s.threads, [rootId]: { root: s.threads[rootId]?.root ?? null, items: s.threads[rootId]?.items ?? [], loading: true, loaded: false } } }));
      try {
        const res = await api(`/conversations/${convId}/messages${api.qs({ thread: rootId })}`);
        const [root, items] = await Promise.all([e2ee.openMessage(res.root), e2ee.openMessages(res.items)]);
        set((s) => ({ threads: { ...s.threads, [rootId]: { root, items, loading: false, loaded: true } } }));
      } catch (err) {
        patchThread(rootId, (t) => ({ ...t, loading: false, error: err.message }));
      }
    },

    /* ---------------- realtime signals ---------------- */

    applyReceipt({ conversationId, userId, lastReadAt, lastDeliveredAt }) {
      const me = myId();
      patchConv(conversationId, (c) => ({
        ...c,
        unreadCount: userId === me && lastReadAt ? 0 : c.unreadCount,
        participants: c.participants.map((p) =>
          p.user._id === userId
            ? {
                ...p,
                lastReadAt: lastReadAt ? later(p.lastReadAt, lastReadAt) : p.lastReadAt,
                lastDeliveredAt: lastDeliveredAt ? later(p.lastDeliveredAt, lastDeliveredAt) : p.lastDeliveredAt,
              }
            : p
        ),
      }));
    },

    applyDeliveredAll({ userId, at }) {
      set((s) => {
        const conversations = { ...s.conversations };
        for (const [id, c] of Object.entries(conversations)) {
          if (!c.participants.some((p) => p.user._id === userId)) continue;
          conversations[id] = {
            ...c,
            participants: c.participants.map((p) => (p.user._id === userId ? { ...p, lastDeliveredAt: later(p.lastDeliveredAt, at) } : p)),
          };
        }
        return { conversations };
      });
    },

    setTyping({ conversationId, userId, typing }) {
      set((s) => {
        const cur = s.typing[conversationId] || {};
        if (!typing && !cur[userId]) return {};
        const next = { ...cur };
        if (typing) next[userId] = Date.now() + TYPING_TTL;
        else delete next[userId];
        return { typing: { ...s.typing, [conversationId]: next } };
      });
    },

    pruneTyping() {
      const now = Date.now();
      const t = get().typing;
      let changed = false;
      const next = {};
      for (const [cid, users] of Object.entries(t)) {
        const kept = Object.fromEntries(Object.entries(users).filter(([, exp]) => exp > now));
        if (Object.keys(kept).length !== Object.keys(users).length) changed = true;
        next[cid] = kept;
      }
      if (changed) set({ typing: next });
    },

    initPresence(ids) {
      set({ online: Object.fromEntries(ids.map((id) => [id, true])) });
    },

    setPresence({ userId, online, lastSeen }) {
      set((s) => {
        const next = { ...s.online };
        if (online) next[userId] = true;
        else delete next[userId];
        return { online: next, lastSeen: lastSeen ? { ...s.lastSeen, [userId]: lastSeen } : s.lastSeen };
      });
    },

    userUpdated(user) {
      set((s) => {
        const conversations = { ...s.conversations };
        for (const [id, c] of Object.entries(conversations)) {
          if (!c.participants.some((p) => p.user._id === user._id)) continue;
          conversations[id] = { ...c, participants: c.participants.map((p) => (p.user._id === user._id ? { ...p, user } : p)) };
        }
        const messages = { ...s.messages };
        for (const [id, b] of Object.entries(messages)) {
          if (b.items.some((m) => m.sender?._id === user._id)) {
            messages[id] = { ...b, items: b.items.map((m) => (m.sender?._id === user._id ? { ...m, sender: user } : m)) };
          }
        }
        return { conversations, messages };
      });
    },

    /** After a reconnect: refresh everything that may have changed while offline. */
    async resync() {
      await get().loadConversations();
      const active = get().activeId;
      set((s) => ({ messages: active && s.messages[active] ? { [active]: s.messages[active] } : {}, threads: {}, pins: active && s.pins[active] ? { [active]: s.pins[active] } : {} }));
      if (active && get().conversations[active]) {
        await get().loadMessages(active);
        get().markRead(active);
        if (get().conversations[active].pinnedMessages?.length) get().fetchPins(active).catch(() => {});
        else set((s) => ({ pins: { ...s.pins, [active]: [] } }));
      } else if (active) set({ activeId: null });
      get().preloadRecent();
    },

    /* ---------------- composer ---------------- */

    setReply(key, message) {
      set((s) => ({ composer: { ...s.composer, [key]: { replyTo: message, editing: null } } }));
    },
    setEditing(key, message) {
      set((s) => ({ composer: { ...s.composer, [key]: { replyTo: null, editing: message } } }));
    },
    clearComposer(key) {
      set((s) => ({ composer: { ...s.composer, [key]: { replyTo: null, editing: null } } }));
    },
  };
});
