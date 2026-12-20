import * as Y from "yjs";
import { useChat } from "../store/chat";
import { padKey } from "../store/pads";
import { api } from "./api";
import { fromBase64, openPadEnvelope, sealPad, toBase64 } from "./e2ee";
import { strokeStyle, toPoints, pathOf } from "./ink";
import { getSocket } from "./socket";

const SEND_EVERY = 180;
const PRESENCE_EVERY = 80;
const MERGE_EVERY = 100; // changes
const REMOTE = "remote";
const LOCAL = "local"; // undoable
export const TYPED = { typed: true }; // already in the text box, also undoable

/**
 * One open notepad. The page is a Yjs document (text + strokes), so changes made at the
 * same time by several people, or while offline, always combine to the same result.
 * Changes are encrypted here, stored by the server in order, and passed on live.
 */
export class PadSession {
  constructor(pad) {
    this.pad = pad;
    this.doc = new Y.Doc();
    this.text = this.doc.getText("text");
    this.ink = this.doc.getMap("ink");
    this.undoer = new Y.UndoManager([this.text, this.ink], { trackedOrigins: new Set([LOCAL, TYPED]), captureTimeout: 600 });
    this.listeners = new Set();
    this.pending = [];
    this.backoff = 0;
    this.done = 0; // every change up to here is in the document
    this.ahead = new Set();
    this.authors = {};
    this.presence = new Map(); // userId -> { caret, strokes: Map(id -> stroke), at }
    this.viewers = [];
    this.status = "loading"; // loading | ready | error
    this.saving = "saved"; // saved | saving | offline | full
    this.parsed = new Map();
    this.inbox = Promise.resolve();
    this.outbox = Promise.resolve();

    this.doc.on("update", (u, origin) => {
      if (origin === REMOTE) return;
      this.pending.push(u);
      this.set({ saving: "saving" });
      this.schedule();
    });
    this.text.observe((e, tx) => this.emit("text", tx.origin));
    this.ink.observe(() => this.emit("ink"));
    for (const ev of ["stack-item-added", "stack-item-popped", "stack-cleared"]) this.undoer.on(ev, () => this.emit("state"));

    this.handlers = {
      connect: () => this.open(),
      "pad:update": (m) => m.padId === pad._id && this.receive([m]),
      "pad:viewers": (m) => m.padId === pad._id && this.setViewers(m.users),
      "pad:presence": (m) => m.padId === pad._id && this.receivePresence(m),
    };
    this.onUnload = (e) => this.pending.length && e.preventDefault();
  }

  on(fn) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }
  emit(type, detail) {
    for (const fn of this.listeners) fn(type, detail);
  }
  set(patch) {
    if (Object.entries(patch).every(([k, v]) => this[k] === v)) return;
    Object.assign(this, patch);
    this.emit("state");
  }

  /* ------------------------------------------------------- lifecycle */

  start() {
    this.socket = getSocket();
    if (this.socket) for (const [ev, fn] of Object.entries(this.handlers)) this.socket.on(ev, fn);
    window.addEventListener("beforeunload", this.onUnload);
    return this.open();
  }

  /** Join the live room first, then read the page, so nothing falls in between. */
  async open() {
    if (this.closed) return;
    this.socket?.emit("pad:join", { padId: this.pad._id });
    try {
      this.key = await padKey(this.pad._id);
      const { updates, authors } = await api(`/pads/${this.pad._id}`);
      Object.assign(this.authors, authors);
      await this.receive(updates);
      if (this.closed) return;
      this.set({ status: "ready" });
      if (updates.length > MERGE_EVERY) this.merge();
      if (this.pending.length) this.schedule();
    } catch {
      if (this.status === "loading") this.set({ status: "error" });
    }
  }

  /** Stops listening at once; unsaved changes still get sent. */
  async close() {
    this.closed = true;
    this.listeners.clear();
    this.socket?.emit("pad:leave", { padId: this.pad._id });
    if (this.socket) for (const [ev, fn] of Object.entries(this.handlers)) this.socket.off(ev, fn);
    clearTimeout(this.presenceTimer);
    if (this.pending.length && !this.sending) await this.flush();
    if (!this.pending.length) this.dispose();
  }
  dispose() {
    window.removeEventListener("beforeunload", this.onUnload);
    clearTimeout(this.timer);
    this.doc.destroy();
  }

  /* --------------------------------------------------------- syncing */

  signKeyOf(userId) {
    if (this.authors[userId]) return this.authors[userId];
    const conv = useChat.getState().conversations[this.pad.conversation];
    return conv?.participants.find((p) => p.user._id === userId)?.user.publicKeys?.sign;
  }

  saw(seq) {
    if (seq > this.done) this.ahead.add(seq);
    while (this.ahead.delete(this.done + 1)) this.done++;
  }

  receive(changes) {
    this.inbox = this.inbox.then(async () => {
      const opened = await Promise.all(
        changes.map(({ by, e2ee }) =>
          this.key ? openPadEnvelope(this.pad.ref, this.key, "u", { by, signPub: this.signKeyOf(by), e2ee }).then((p) => fromBase64(p.u)).catch(() => null) : null
        )
      );
      if (!this.key) return;
      changes.forEach((c, i) => {
        if (opened[i]) this.apply(opened[i]);
        if (c.merged && c.seq > this.done) {
          this.done = c.seq;
          for (const s of this.ahead) if (s <= c.seq) this.ahead.delete(s);
        }
        this.saw(c.seq);
      });
    });
    return this.inbox;
  }

  apply(update) {
    if (this.held) return void this.held.push(update);
    try {
      Y.applyUpdate(this.doc, update, REMOTE);
    } catch (err) {
      console.error("[notepad] skipped an unreadable change", err);
    }
  }

  /** While a word is being composed (IME, phone keyboards), changing the text box would break it. */
  hold() {
    this.held ||= [];
  }
  release() {
    const held = this.held;
    this.held = null;
    held?.forEach((u) => this.apply(u));
  }

  schedule(delay = SEND_EVERY) {
    if (this.sending || this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      this.flush();
    }, delay);
  }

  async flush() {
    if (this.sending || !this.pending.length) return;
    this.sending = true;
    const update = this.pending.length > 1 ? Y.mergeUpdates(this.pending) : this.pending[0];
    this.pending = [];
    let wait = SEND_EVERY;
    try {
      this.key ||= await padKey(this.pad._id);
      const e2ee = await sealPad(this.pad.ref, this.key, { k: "u", u: toBase64(update) });
      const { seq } = await api(`/pads/${this.pad._id}/updates`, { method: "POST", body: { e2ee } });
      this.saw(seq);
      this.backoff = 0;
      if (seq % MERGE_EVERY === 0) this.merge();
    } catch (err) {
      if ([401, 403, 404].includes(err.status)) {
        // Access ended while typing: what couldn't be saved can't stay on the page.
        this.sending = false;
        this.pending = [];
        if (this.closed) return this.dispose();
        return this.emit("lost");
      }
      this.pending.unshift(update);
      if (err.status === 413 && !this.squeezed) {
        // Full: storing the page as one change drops everything that was erased since.
        this.squeezed = true;
        await this.merge();
      } else {
        this.set({ saving: err.status === 413 ? "full" : "offline" });
        this.backoff = Math.min(30_000, (this.backoff || 1500) * 2);
        wait = this.backoff;
      }
    }
    this.sending = false;
    if (this.pending.length) return this.schedule(wait);
    this.squeezed = false;
    this.set({ saving: "saved" });
    if (this.closed) this.dispose();
  }

  /** Store everything up to now as a single change, so opening the page stays fast. */
  async merge() {
    const upTo = this.done;
    if (!upTo || !this.canEdit) return;
    try {
      const e2ee = await sealPad(this.pad.ref, this.key, { k: "u", u: toBase64(Y.encodeStateAsUpdate(this.doc)) });
      await api(`/pads/${this.pad._id}/merge`, { method: "POST", body: { upTo, e2ee } });
    } catch {
      /* only an optimisation: someone will do it later */
    }
  }

  /* --------------------------------------------------------- editing */

  /** The text box changed from `before` to `after`; find the edit around the caret. */
  replaceText(before, after, caret) {
    const max = Math.min(before.length, after.length);
    let tail = 0;
    while (tail < Math.min(max, after.length - caret) && before[before.length - 1 - tail] === after[after.length - 1 - tail]) tail++;
    let head = 0;
    while (head < max - tail && before[head] === after[head]) head++;
    // Never cut an emoji in half.
    if (/[\uD800-\uDBFF]/.test(after[head - 1] || before[head - 1] || "")) head--;
    if (tail && /[\uDC00-\uDFFF]/.test(after[after.length - tail])) tail--;
    const removed = before.length - head - tail;
    const added = after.slice(head, after.length - tail);
    if (!removed && !added) return;
    this.doc.transact(() => {
      if (removed) this.text.delete(head, removed);
      if (added) this.text.insert(head, added);
    }, TYPED);
  }
  insertText(at, str) {
    this.undoer.stopCapturing();
    this.doc.transact(() => this.text.insert(Math.min(at, this.text.length), str), LOCAL);
  }
  addStroke(id, stroke) {
    this.undoer.stopCapturing();
    this.doc.transact(() => this.ink.set(id, { ...stroke, o: Date.now() }), LOCAL);
  }
  erase(ids) {
    this.doc.transact(() => ids.forEach((id) => this.ink.delete(id)), LOCAL);
  }
  clear() {
    this.undoer.stopCapturing();
    this.doc.transact(() => {
      this.text.delete(0, this.text.length);
      for (const id of [...this.ink.keys()]) this.ink.delete(id);
    }, LOCAL);
    this.undoer.stopCapturing();
  }
  get isEmpty() {
    return !this.text.toString().trim() && !this.ink.size;
  }

  /** Strokes ready to draw, oldest first. Strokes never change, so each is prepared once. */
  strokes() {
    const list = [];
    for (const [id, s] of this.ink.entries()) {
      let st = this.parsed.get(id);
      if (!st) {
        const points = toPoints(s.p);
        this.parsed.set(id, (st = { id, o: s.o, t: s.t, points, d: pathOf(points), bottom: points.reduce((m, q) => Math.max(m, q[1]), 0), ...strokeStyle(s) }));
      }
      list.push(st);
    }
    return list.sort((a, b) => a.o - b.o || (a.id < b.id ? -1 : 1));
  }

  anchor(index) {
    return Y.createRelativePositionFromTypeIndex(this.text, Math.min(index, this.text.length));
  }
  resolve(anchor) {
    return anchor ? (Y.createAbsolutePositionFromRelativePosition(anchor, this.doc)?.index ?? null) : null;
  }

  /* -------------------------------------------------------- presence */

  setViewers(users) {
    this.viewers = users;
    for (const id of this.presence.keys()) if (!users.includes(id)) this.presence.delete(id);
    this.emit("presence");
  }

  /** Show others my caret (an index, or null when I leave the text). */
  shareCaret(index) {
    if (!this.canEdit) return;
    this.caretOut = { caret: index === null ? null : Y.relativePositionToJSON(this.anchor(index)) };
    this.schedulePresence();
  }
  /** Show others a stroke while it's being drawn; only the new points are sent. */
  shareStroke(rec) {
    this.strokeOut = rec;
    this.schedulePresence();
  }
  schedulePresence() {
    if (this.presenceTimer || this.viewers.length < 2) return;
    this.presenceTimer = setTimeout(() => {
      this.presenceTimer = null;
      const payload = { k: "p", ...this.caretOut };
      const rec = this.strokeOut;
      if (rec) {
        const from = rec.sent || 0;
        payload.s = { id: rec.id, t: rec.t, c: rec.c, w: rec.w, from, p: rec.p.slice(from) };
        rec.sent = rec.p.length;
      }
      this.caretOut = this.strokeOut = null;
      this.outbox = this.outbox
        .then(() => sealPad(this.pad.ref, this.key, payload))
        .then((e2ee) => this.socket?.connected && !this.closed && this.socket.emit("pad:presence", { padId: this.pad._id, e2ee }))
        .catch(() => {});
    }, PRESENCE_EVERY);
  }

  receivePresence({ by, e2ee }) {
    this.inbox = this.inbox.then(async () => {
      if (!this.key || !this.mayEdit?.(by)) return; // viewers have nothing to show
      const p = await openPadEnvelope(this.pad.ref, this.key, "p", { by, signPub: this.signKeyOf(by), e2ee }).catch(() => null);
      if (!p) return;
      const peer = this.presence.get(by) || { caret: null, strokes: new Map() };
      peer.at = Date.now();
      if ("caret" in p) peer.caret = p.caret && Y.createRelativePositionFromJSON(p.caret);
      if (p.s && Array.isArray(p.s.p)) {
        const { from, ...s } = p.s;
        const have = peer.strokes.get(s.id);
        if (!from) peer.strokes.set(s.id, { ...s, at: peer.at });
        else if (have?.p.length === from) peer.strokes.set(s.id, { ...have, p: have.p.concat(s.p), at: peer.at });
      }
      this.presence.set(by, peer);
      this.emit("presence", by);
    });
  }
  /** Strokes others are drawing right now (until the finished one arrives). */
  liveStrokes() {
    const out = [];
    for (const peer of this.presence.values()) {
      for (const [id, s] of peer.strokes) {
        if (this.ink.has(id) || Date.now() - s.at > 5000) peer.strokes.delete(id);
        else {
          const points = toPoints(s.p);
          out.push({ id, points, d: pathOf(points), ...strokeStyle(s) });
        }
      }
    }
    return out;
  }
}
