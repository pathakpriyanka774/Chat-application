import { create } from "zustand";
import { api } from "../lib/api";
import { emit } from "../lib/socket";
import { useAuth } from "./auth";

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
  sender: m.sender ? { _id: m.sender._id, displayName: m.sender.displayName } : null,
  text: (m.text || "").slice(0, 200),
  attachment: m.attachments?.[0] ? { kind: m.attachments[0].kind, name: m.attachments[0].name, url: m.attachments[0].url } : null,
  deleted: m.deleted,
  createdAt: m.createdAt,
});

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
  unreadFrom: {}, // convId -> my lastReadAt when the chat was opened (for the "New messages" divider)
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
      const { conversations } = await api("/conversations");
      const map = Object.fromEntries(conversations.map((c) => [c._id, c]));
      set({ conversations: map, loaded: true });
      return map;
    },

    async fetchConversation(id) {
      const { conversation } = await api(`/conversations/${id}`);
      get().upsertConversation(conversation);
      return conversation;
    },

    upsertConversation(dto) {
      set((s) => ({ conversations: { ...s.conversations, [dto._id]: { ...s.conversations[dto._id], ...dto } } }));
    },

    /** conversation:updated carries shared fields only; personal state is kept. */
    mergeShared(dto) {
      const prev = get().conversations[dto._id];
      if (!prev) return;
      get().upsertConversation(dto);
      if (prev.pinnedMessages.join() !== dto.pinnedMessages.join() && get().activeId === dto._id) {
        get().fetchPins(dto._id);
      }
    },

    removeConversation(id) {
      set((s) => {
        const { [id]: _c, ...conversations } = s.conversations;
        const { [id]: _m, ...messages } = s.messages;
        return { conversations, messages, activeId: s.activeId === id ? null : s.activeId };
      });
    },

    openConversation(id) {
      if (!id) return set({ activeId: null });
      const conv = get().conversations[id];
      const mine = conv?.participants.find((p) => p.user._id === myId());
      set((s) => ({
        activeId: id,
        unreadFrom: { ...s.unreadFrom, [id]: conv?.unreadCount ? mine?.lastReadAt : null },
      }));
      const bucket = get().messages[id];
      if (!bucket?.loaded && !bucket?.loading) get().loadMessages(id);
      get().markRead(id);
      if (get().conversations[id]?.pinnedMessages?.length) get().fetchPins(id);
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

    async openDirect(userId) {
      const { conversation } = await api("/conversations/direct", { method: "POST", body: { userId } });
      get().upsertConversation(conversation);
      return conversation._id;
    },

    async createGroup(body) {
      const { conversation } = await api("/conversations/group", { method: "POST", body });
      get().upsertConversation(conversation);
      return conversation._id;
    },

    async updateGroup(id, body) {
      const { conversation } = await api(`/conversations/${id}`, { method: "PATCH", body });
      get().upsertConversation(conversation);
    },

    async updatePrefs(id, body) {
      patchConv(id, (c) => ({ ...c, ...body }));
      const { conversation } = await api(`/conversations/${id}/prefs`, { method: "PATCH", body });
      get().upsertConversation(conversation);
    },

    async clearHistory(id) {
      const { conversation } = await api(`/conversations/${id}/clear`, { method: "POST" });
      get().upsertConversation(conversation);
      set((s) => ({ messages: { ...s.messages, [id]: { items: [], hasMore: false, loading: false, loaded: true } }, pins: { ...s.pins, [id]: [] } }));
    },

    async addMembers(id, userIds) {
      const { conversation } = await api(`/conversations/${id}/members`, { method: "POST", body: { userIds } });
      get().upsertConversation(conversation);
    },

    async removeMember(id, userId) {
      await api(`/conversations/${id}/members/${userId}`, { method: "DELETE" });
      if (userId === myId()) get().removeConversation(id);
    },

    async setMemberRole(id, userId, role) {
      const { conversation } = await api(`/conversations/${id}/members/${userId}`, { method: "PATCH", body: { role } });
      get().upsertConversation(conversation);
    },

    /* ---------------- messages ---------------- */

    async loadMessages(id) {
      const pending = (get().messages[id]?.items || []).filter((m) => m.pending || m.failed);
      set((s) => ({ messages: { ...s.messages, [id]: { items: pending, hasMore: false, loading: true, loaded: false } } }));
      try {
        const { items, hasMore } = await api(`/conversations/${id}/messages${api.qs({ limit: PAGE })}`);
        set((s) => ({
          messages: { ...s.messages, [id]: { items: pending.reduce(upsertSorted, items), hasMore, loading: false, loaded: true } },
        }));
      } catch (err) {
        patchBucket(id, (b) => ({ ...b, loading: false, error: err.message }));
      }
    },

    async loadOlder(id) {
      const b = get().messages[id];
      if (!b?.loaded || b.loading || !b.hasMore || !b.items.length) return;
      patchBucket(id, (x) => ({ ...x, loading: true }));
      try {
        const before = b.items.find((m) => !m.pending)?.createdAt;
        const { items, hasMore } = await api(`/conversations/${id}/messages${api.qs({ limit: PAGE, before })}`);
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
        const { items } = await api(
          `/conversations/${convId}/messages${api.qs({ after: message.createdAt, before: b.items[0].createdAt })}`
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
        patchConv(convId, (c) => ({ ...c, lastMessage: optimistic, lastMessageAt: optimistic.createdAt }));
      }
      try {
        const { message } = await api(`/conversations/${convId}/messages`, {
          method: "POST",
          body: { text, attachments, replyTo: replyTo?._id ?? null, threadRoot, clientId },
        });
        get().receiveMessage(message);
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

    async editMessage(msg, text) {
      const { message } = await api(`/messages/${msg._id}`, { method: "PATCH", body: { text } });
      get().updateMessage(message);
    },

    async deleteMessage(msg) {
      const { message } = await api(`/messages/${msg._id}`, { method: "DELETE" });
      get().updateMessage(message);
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
        get().updateMessage(message);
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
      const { items } = await api(`/conversations/${convId}/pins`);
      set((s) => ({ pins: { ...s.pins, [convId]: items } }));
    },

    /* ---------------- threads ---------------- */

    async loadThread(convId, rootId) {
      set((s) => ({ threads: { ...s.threads, [rootId]: { root: s.threads[rootId]?.root ?? null, items: s.threads[rootId]?.items ?? [], loading: true, loaded: false } } }));
      try {
        const { root, items } = await api(`/conversations/${convId}/messages${api.qs({ thread: rootId })}`);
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
      set((s) => ({ messages: active && s.messages[active] ? { [active]: s.messages[active] } : {}, threads: {} }));
      if (active && get().conversations[active]) {
        await get().loadMessages(active);
        get().markRead(active);
      } else if (active) set({ activeId: null });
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
