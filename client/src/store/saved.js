import { create } from "zustand";
import { api } from "../lib/api";
import * as e2ee from "../lib/e2ee";
import { formatBytes, hostOf } from "../lib/format";
import { analyseAudio, imageSize, isImageFile } from "../lib/media";
import { extractLinks } from "../lib/text";
import { conversationTitle, useChat } from "./chat";
import { usePads } from "./pads";
import { toast, useToasts } from "./toast";
import { useUI } from "./ui";

const MAX_BYTES = 25 * 1024 * 1024;
export const MAX_BODY = 5000; // same as a message, so any note can be sent

let key = null;
let loading = null;
let uploadSeq = 0;
let generation = 0; // goes up on sign-out, so late responses are ignored

export const isFileItem = (i) => Boolean(i.att);
export const itemTitle = (i) => i.title || i.body?.trim().split("\n")[0] || (i.kind === "link" ? hostOf(i.url) : i.att?.name) || "Untitled note";
/** What a note or link becomes when it's put into a message. */
export const itemText = (i) => (i.kind === "link" ? i.url : [i.title, i.body].filter(Boolean).join("\n"));

/** The file as a message attachment, under the name it has in Saved. */
export function itemAttachment(i) {
  const ext = /\.[^.]+$/.exec(i.att.name || "")?.[0] || "";
  const name = i.title ? (ext && !i.title.toLowerCase().endsWith(ext.toLowerCase()) ? i.title + ext : i.title) : i.att.name;
  return { ...i.att, name };
}

export const sortSaved = (items) =>
  [...items].sort((a, b) => Number(b.pinned) - Number(a.pinned) || Date.parse(b.createdAt) - Date.parse(a.createdAt));

/** Where something came from, so it can be traced back to its message. */
export function sourceOf(m, convId = m.conversation) {
  const conv = useChat.getState().conversations[convId];
  return {
    convId,
    messageId: m._id,
    threadRoot: m.threadRoot || undefined,
    createdAt: m.createdAt,
    sender: m.sender?.displayName || "",
    chat: conv ? conversationTitle(conv) : "",
    group: conv?.type === "group" || undefined,
  };
}

const privatePart = ({ url, key: k, iv, name, mime, width, height, duration, waveform }) => ({ url, key: k, iv, name, mime, width, height, duration, waveform });

async function open(dto) {
  const base = { _id: dto._id, kind: dto.kind, pinned: dto.pinned, createdAt: dto.createdAt, updatedAt: dto.updatedAt };
  try {
    const p = await e2ee.openSaved(key, dto.e2ee);
    if (dto.file && p.a?.url !== dto.file.url) throw new Error("File doesn't match");
    return {
      ...base,
      title: p.title || "",
      body: p.body || "",
      collection: p.collection || "",
      source: p.source || null,
      url: p.url || "",
      att: dto.file ? { ...p.a, kind: dto.kind, url: dto.file.url, size: dto.file.size } : null,
    };
  } catch {
    return { ...base, title: "", body: "", collection: "", source: null, url: "", att: null, locked: true };
  }
}

const seal = (i) =>
  e2ee.sealSaved(key, { title: i.title, body: i.body, collection: i.collection, source: i.source, url: i.url, a: i.att ? privatePart(i.att) : undefined });

const savedToast = (title, body) =>
  useToasts.getState().push({
    type: "success",
    title,
    body,
    // On phones the sidebar isn't visible next to a chat, so there's nothing to open.
    onClick: window.innerWidth >= 768 ? () => useUI.getState().setSection("saved") : undefined,
  });

export const useSaved = create((set, get) => {
  const put = (item) => set((s) => ({ items: [item, ...s.items.filter((x) => x._id !== item._id)] }));

  async function fetchAll() {
    const gen = generation;
    let { key: entry, items } = await api("/saved");
    if (!entry) entry = (await api("/saved/key", { method: "PUT", body: await e2ee.createSavedKey() })).key;
    const k = await e2ee.openSavedKey(entry);
    if (gen !== generation) return;
    key = k;
    const opened = await Promise.all(items.map(open));
    if (gen === generation) set({ items: opened, status: "ready" });
  }

  async function create_(fields) {
    await get().load();
    const draft = { title: "", body: "", collection: "", source: null, url: "", att: null, ...fields };
    const { item } = await api("/saved", {
      method: "POST",
      body: { kind: draft.kind, e2ee: await seal(draft), ...(draft.att && { file: { url: draft.att.url, size: draft.att.size } }) },
    });
    const saved = await open(item);
    put(saved);
    return saved;
  }

  return {
    items: [],
    status: "idle", // idle | loading | ready | error
    uploads: [], // [{ id, name, progress }]
    outbox: {}, // conversation id -> saved items waiting for that chat's composer

    reset() {
      generation++;
      key = null;
      loading = null;
      set({ items: [], status: "idle", uploads: [], outbox: {} });
    },

    /** Load once; later calls share the result. Rejects if it fails, and can be retried. */
    load() {
      if (!loading) {
        set({ status: "loading" });
        const p = fetchAll().catch((err) => {
          if (loading === p) {
            loading = null;
            set({ status: "error" });
          }
          throw err;
        });
        loading = p;
      }
      return loading;
    },

    /** After a reconnect: catch up with changes made in other tabs. */
    refresh() {
      if (get().status === "ready") fetchAll().catch(() => {});
    },

    async applyRemote({ item, removedId }) {
      if (get().status !== "ready") return; // the first load will include it
      if (removedId) return set((s) => ({ items: s.items.filter((x) => x._id !== removedId) }));
      const opened = await open(item);
      const have = get().items.find((x) => x._id === opened._id);
      if (!have || Date.parse(have.updatedAt) < Date.parse(opened.updatedAt)) put(opened);
    },

    createNote: (fields) => create_({ kind: "note", ...fields }),

    /** Keep something from a chat. Files are referenced, not uploaded again. */
    async saveFromChat({ attachments = [], text = "", source }) {
      try {
        await get().load();
        const links = extractLinks(text);
        const made = [];
        let known = 0;
        for (const a of attachments) {
          if (get().items.some((i) => i.att?.url === a.url)) known++;
          else made.push(await create_({ kind: a.kind, title: a.kind === "voice" ? `Voice message from ${source.sender}` : a.name || "", body: text, att: { ...privatePart(a), size: a.size }, source }));
        }
        if (!attachments.length && text) {
          const only = links.length === 1 && links[0] === text.trim();
          const duplicate = get().items.some((i) => i.source?.messageId === source.messageId && !i.att && (only ? i.url === links[0] : i.body === text));
          if (duplicate) known++;
          else made.push(await create_(only ? { kind: "link", title: "", url: links[0], source } : { kind: "note", body: text, source }));
        }
        if (made.length) savedToast(made.length > 1 ? `${made.length} items saved` : "Saved", itemTitle(made[0]));
        else if (known) toast.info("Already in Saved");
      } catch (err) {
        toast.error("Couldn't save that", err.message);
      }
    },

    /** A copy of a notepad: its text, with a picture (or text file) if there's one. */
    async saveCopy({ title, body, file, source }) {
      await get().load();
      let att = null;
      if (file) {
        const [uploaded, dims] = await Promise.all([e2ee.uploadEncrypted(file), isImageFile(file) ? imageSize(file) : {}]);
        att = { ...uploaded, ...dims };
      }
      const item = await create_({ kind: att?.kind || "note", title, body, att, source });
      savedToast("Copy saved", itemTitle(item));
    },

    /** Files from this device: encrypted and uploaded, one at a time. */
    async addFiles(list, collection = "") {
      const files = [...list].filter((f) => {
        if (f.size > MAX_BYTES) toast.error(`${f.name} is too large`, `Files can be up to ${formatBytes(MAX_BYTES)}.`);
        return f.size <= MAX_BYTES;
      });
      const queue = files.map((file) => ({ id: ++uploadSeq, file, name: file.name, progress: 0 }));
      set((s) => ({ uploads: [...s.uploads, ...queue] }));
      const gen = generation;
      for (const u of queue) {
        try {
          await get().load();
          const onProgress = (progress) => set((s) => ({ uploads: s.uploads.map((x) => (x.id === u.id ? { ...x, progress } : x)) }));
          const audio = u.file.type.startsWith("audio/");
          const [att, extra] = await Promise.all([
            e2ee.uploadEncrypted(u.file, { onProgress }),
            isImageFile(u.file) ? imageSize(u.file) : audio ? analyseAudio(u.file) : {},
          ]);
          if (gen !== generation) return;
          await create_({ kind: att.kind, title: att.name, att: { ...att, ...extra }, collection });
        } catch (err) {
          toast.error(`${u.name} wasn't saved`, err.message);
        }
        set((s) => ({ uploads: s.uploads.filter((x) => x.id !== u.id) }));
      }
    },

    async update(id, patch) {
      const current = get().items.find((i) => i._id === id);
      if (!current) throw new Error("This item was deleted");
      const { item } = await api(`/saved/${id}`, { method: "PATCH", body: { e2ee: await seal({ ...current, ...patch }) } });
      const next = await open(item);
      set((s) => ({ items: s.items.map((i) => (i._id === id ? next : i)) }));
    },

    async setPinned(id, pinned) {
      const apply = (v) => set((s) => ({ items: s.items.map((i) => (i._id === id ? { ...i, pinned: v } : i)) }));
      apply(pinned);
      try {
        await api(`/saved/${id}`, { method: "PATCH", body: { pinned } });
      } catch (err) {
        apply(!pinned);
        toast.error("Couldn't change the pin", err.message);
      }
    },

    async remove(id) {
      await api(`/saved/${id}`, { method: "DELETE" });
      set((s) => ({ items: s.items.filter((i) => i._id !== id) }));
    },

    /** Hand items to a chat's composer, where they can still be reviewed before sending. */
    queueForChat(convId, items) {
      set((s) => ({ outbox: { ...s.outbox, [convId]: [...(s.outbox[convId] || []), ...items.filter((i) => !i.locked)] } }));
    },
    takeOutbox(convId) {
      const items = get().outbox[convId] || [];
      set((s) => {
        const { [convId]: _taken, ...outbox } = s.outbox;
        return { outbox };
      });
      return items;
    },
  };
});

/** Open the chat an item came from and scroll to its message. */
export async function goToSource(source, navigate) {
  const chat = useChat.getState;
  const gone = () => toast.info("That message isn't available any more", "Your saved copy is still here.");
  if (!chat().conversations[source.convId]) return gone();
  if (source.padId) {
    await usePads.getState().load(source.convId).catch(() => {});
    if (!usePads.getState().byId[source.padId]) return toast.info("That notepad isn't available any more", "Your saved copy is still here.");
    useUI.getState().openPad(source.padId);
    return void navigate(`/c/${source.convId}`);
  }
  navigate(`/c/${source.convId}`);
  const ready = () => chat().activeId === source.convId && chat().messages[source.convId]?.loaded;
  for (let i = 0; !ready() && i < 100; i++) await new Promise((r) => setTimeout(r, 80));
  if (!ready()) return;
  try {
    const { thread } = await chat().jumpToMessage(source.convId, { _id: source.messageId, createdAt: source.createdAt, threadRoot: source.threadRoot });
    if (thread) return useUI.getState().openThread(thread);
    if (!chat().messages[source.convId].items.some((m) => m._id === source.messageId && !m.deleted)) gone();
  } catch {
    gone();
  }
}
