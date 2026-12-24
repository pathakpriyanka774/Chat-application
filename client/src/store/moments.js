import { create } from "zustand";
import { api } from "../lib/api";
import * as e2ee from "../lib/e2ee";
import { cutClip } from "../lib/music";

/**
 * How long a moment's photo or text is shown; a video plays to its end. A video longer than
 * MAX_VIDEO_SEC, or larger than MAX_BYTES, is cut to the part chosen (and made smaller) before
 * it's sent: see lib/video-edit.js.
 */
export const SHOW_MS = 5500;
export const MAX_VIDEO_SEC = 60;
export const MAX_BYTES = 25 * 1024 * 1024; // as the server's MAX_UPLOAD_MB
const MAX_SIDE = 1600; // photos are scaled down to this before they're encrypted and sent

/**
 * Moments: photos, videos and a few words people share for a day (see server/src/models/Moment.js).
 * The server sends only moments that are still current; the app also drops each one the
 * minute its day is over, without waiting to be told.
 */
export const useMoments = create((set, get) => ({
  byId: {},
  loaded: false,
  error: null,
  views: {}, // my moment's id -> who saw it, latest first (loaded when asked)
  comments: {}, // my moment's id -> what people said, latest first (loaded when asked)
  // composing: false, or how the composer starts: "text", or "media" (straight to picking a photo or video)
  viewer: null, // what the viewer shows: { ownerIds, ownerId, startId, panel }
  composing: false,

  /** Both of my sides at once, so switching between them needs no wait. */
  async load(user) {
    if (!user) return;
    const sides = [...(user.orgOnly ? [] : ["public"]), ...(user.organization ? ["org"] : [])];
    try {
      const lists = await Promise.all(sides.map((side) => api(`/moments?side=${side}`)));
      const byId = {};
      for (const m of lists.flatMap((l) => l.moments)) byId[m._id] = m;
      for (const m of Object.values(get().byId)) if (!byId[m._id]) e2ee.forgetMoment(m);
      set({ byId, loaded: true, error: null });
    } catch (err) {
      set({ error: err.message || "The server didn't answer", loaded: true });
    }
  },

  /** New here or on another device; or the answer to my own share. */
  receive(m) {
    set((s) => ({ byId: { ...s.byId, [m._id]: { ...s.byId[m._id], ...m } } }));
  },

  drop(id) {
    const m = get().byId[id];
    if (!m) return;
    e2ee.forgetMoment(m);
    set((s) => {
      const { [id]: _gone, ...byId } = s.byId;
      const { [id]: _views, ...views } = s.views;
      const { [id]: _comments, ...comments } = s.comments;
      return { byId, views, comments };
    });
  },

  /** Drop every moment whose day is over. */
  prune(now = Date.now()) {
    for (const m of Object.values(get().byId)) if (new Date(m.expiresAt) <= now) get().drop(m._id);
  },

  /** I watched someone's moment. */
  markSeen(id) {
    const m = get().byId[id];
    if (!m || m.seen) return;
    set((s) => ({ byId: { ...s.byId, [id]: { ...m, seen: true } } }));
    api(`/moments/${id}/seen`, { method: "POST" }).catch(() => {});
  },

  /** Someone watched mine. */
  seenBy({ momentId, viewCount, user, at }) {
    set((s) => {
      const m = s.byId[momentId];
      if (!m) return {};
      const list = s.views[momentId];
      return {
        byId: { ...s.byId, [momentId]: { ...m, viewCount } },
        ...(list && {
          views: {
            ...s.views,
            [momentId]: [{ user, at }, ...list.filter((v) => v.user._id !== user._id)],
          },
        }),
      };
    });
  },

  async loadComments(id) {
    const { comments } = await api(`/moments/${id}/comments`);
    set((s) => ({ comments: { ...s.comments, [id]: comments } }));
    return comments;
  },

  /** Someone commented on mine. */
  receiveComment({ momentId, comment, commentCount }) {
    set((s) => {
      const m = s.byId[momentId];
      const list = s.comments[momentId];
      return {
        ...(m && { byId: { ...s.byId, [momentId]: { ...m, commentCount } } }),
        ...(list && { comments: { ...s.comments, [momentId]: [comment, ...list.filter((c) => c._id !== comment._id)] } }),
      };
    });
  },

  /** Say something to a moment's owner; only they see it. */
  async comment(m, text) {
    const sealed = await e2ee.sealMomentComment(m, text);
    await api(`/moments/${m._id}/comments`, { method: "POST", body: { e2ee: sealed } });
  },

  async loadViews(id) {
    const { views } = await api(`/moments/${id}/views`);
    set((s) => ({ views: { ...s.views, [id]: views } }));
    return views;
  },

  async remove(id) {
    await api(`/moments/${id}`, { method: "DELETE" });
    get().drop(id);
  },

  /**
   * Share for a day with the people I chat with on `side`. The file is encrypted and sent
   * first; everything said about it (caption, colours, its key) is sealed in the moment.
   *
   * `music`: { source: "library", track, start, length } names a song of
   * the library (Apple); { source: "song", buffer, title, start, length } is the person's own
   * song, of which only that part is cut, encrypted and sent. On a video it plays instead of the
   * video's own sound, over and over when the video is longer.
   */
  async share({ side, kind, file, text, bg, caption, music, onProgress, signal }) {
    const { users } = await api(`/moments/audience?side=${side}`);
    let media, payload, tune, musicFile;
    if (music) {
      const length = Math.round(music.length * 10) / 10;
      if (music.source === "song") {
        const clip = await cutClip(music.buffer, music.start, length);
        const att = await e2ee.uploadEncrypted(clip, { kind: "audio", signal });
        musicFile = { url: att.url, size: att.size };
        tune = { s: "song", title: music.title, artist: music.artist || "", dur: length, f: { key: att.key, iv: att.iv, mime: att.mime } };
      } else {
        const t = music.track;
        tune = { s: "apple", id: t.id, title: t.title, artist: t.artist, cover: t.cover, link: t.link, start: Math.round(music.start * 10) / 10, dur: length };
      }
    }
    if (kind === "text") {
      payload = { t: text, bg, ...(tune && { m: tune }) };
    } else {
      const ready = kind === "image" ? await shrinkImage(file) : file;
      const att = await e2ee.uploadEncrypted(ready, {
        kind,
        onProgress,
        signal,
      });
      media = { url: att.url, size: att.size };
      payload = {
        c: caption || "",
        f: { key: att.key, iv: att.iv, mime: att.mime },
        ...(tune && { m: tune }),
      };
    }
    const sealed = await e2ee.sealMoment(payload, users);
    const { moment } = await api("/moments", {
      method: "POST",
      body: { side, kind, media, music: musicFile, ...sealed },
    });
    get().receive(moment);
    return { moment, audience: users.length };
  },

  /** `panel`: "views" or "comments" opens my moment with that list showing. */
  open(ownerIds, ownerId, startId = null, panel = null) {
    set({ viewer: { ownerIds, ownerId, startId, panel } });
  },
  close: () => set({ viewer: null }),
  compose: (composing = "text") => set({ composing }),

  reset() {
    for (const m of Object.values(get().byId)) e2ee.forgetMoment(m);
    set({
      byId: {},
      loaded: false,
      error: null,
      views: {},
      comments: {},
      viewer: null,
      composing: false,
    });
  },
}));

/**
 * The moments to show on a side, by person: mine first, then people with something I haven't
 * seen (the latest first), then the rest. Each person's moments run oldest to newest.
 */
export function momentGroups(byId, me, orgId, now = Date.now()) {
  const groups = new Map();
  for (const m of Object.values(byId)) {
    if ((m.orgId ?? null) !== (orgId ?? null) || new Date(m.expiresAt) <= now) continue;
    const g = groups.get(m.owner._id) ?? {
      owner: m.owner,
      items: [],
      unseen: 0,
      latest: 0,
    };
    g.items.push(m);
    if (!m.seen) g.unseen++;
    g.latest = Math.max(g.latest, new Date(m.createdAt).getTime());
    groups.set(m.owner._id, g);
  }
  for (const g of groups.values()) g.items.sort((a, b) => new Date(a.createdAt) - new Date(b.createdAt));
  const mine = groups.get(me) ?? null;
  groups.delete(me);
  const others = [...groups.values()].sort((a, b) => (b.unseen > 0) - (a.unseen > 0) || b.latest - a.latest);
  return { mine, others };
}

/** Photos from phones are often 4000px and several MB: a moment doesn't need that. */
async function shrinkImage(file) {
  if (!/^image\/(jpeg|png|webp|heic|heif)$/i.test(file.type)) return file; // GIFs keep their motion
  try {
    const bitmap = await createImageBitmap(file, {
      imageOrientation: "from-image",
    });
    const scale = Math.min(1, MAX_SIDE / Math.max(bitmap.width, bitmap.height));
    if (scale === 1 && file.size < 1.5 * 1024 * 1024) return file;
    const canvas = Object.assign(document.createElement("canvas"), {
      width: Math.round(bitmap.width * scale),
      height: Math.round(bitmap.height * scale),
    });
    canvas.getContext("2d").drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    bitmap.close?.();
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.86));
    return blob && blob.size < file.size ? new File([blob], "moment.jpg", { type: "image/jpeg" }) : file;
  } catch {
    return file;
  }
}
