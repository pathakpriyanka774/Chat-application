/**
 * The call on screen, from first ring to hang-up: one at a time, one-to-one.
 *
 * The server introduces the two devices (socket "call:*" events, server/src/socket/calls.js);
 * lib/rtc.js connects them; this store follows the call and keeps the screen in step.
 *
 *   out:  preparing → outgoing (calling, then ringing) → connecting → active ⇄ reconnecting → ended
 *   in:   incoming → answering → connecting → active ⇄ reconnecting → ended
 */
import { create } from "zustand";
import { callDevice } from "../lib/call-device";
import { endTone, startTone, stopTone } from "../lib/ringtone";
import { CallLink, mediaConstraints } from "../lib/rtc";
import { getSocket } from "../lib/socket";
import { toast } from "./toast";

const CONNECT_MS = 30_000; // answered, but the devices never found each other
const LOST_MS = 30_000; // the connection broke and didn't mend
const RING_MS = 55_000; // the server gives up after 45 s; this is in case it can't say so
const ENDED_MS = 1800; // "Call ended" stays this long
const QUALITY_MS = 3000;

let link = null;
let local = null;
let early = []; // what the other device sent before this one was ready
let timers = {};
let desktopNote = null;
let wakeLock = null;
let answerSoon = null; // { callId, until }: answered on the phone's ringing screen before the app heard of the call
let lastLoss = null;

const clearTimers = () => {
  Object.values(timers).forEach((t) => (clearTimeout(t), clearInterval(t)));
  timers = {};
};

function ask(event, payload, ms = 12_000) {
  const s = getSocket();
  if (!s?.connected) return Promise.resolve({ ok: false, error: "You're offline. Check the connection and try again." });
  return new Promise((resolve) => s.timeout(ms).emit(event, payload, (err, r) => resolve(err ? { ok: false, error: "The server didn't answer. Try again." } : r)));
}
const emit = (event, payload) => getSocket()?.emit(event, payload);

function mediaError(err, kind) {
  const video = kind === "video";
  if (!navigator.mediaDevices?.getUserMedia) return "Calls need a secure (https) connection and a recent browser";
  if (err.name === "NotAllowedError" || err.name === "SecurityError")
    return video ? "Allow camera and microphone access in your browser to make video calls" : "Allow microphone access in your browser to make calls";
  if (err.name === "NotFoundError" || err.name === "OverconstrainedError") return video ? "No camera found. Try a voice call." : "No microphone found";
  if (err.name === "NotReadableError" || err.name === "AbortError") return video ? "Another app is using the camera or microphone" : "Another app is using the microphone";
  return video ? "The camera couldn't start" : "The microphone couldn't start";
}

async function getMedia(kind) {
  try {
    return await navigator.mediaDevices.getUserMedia(mediaConstraints(kind));
  } catch (err) {
    throw new Error(mediaError(err, kind));
  }
}

const stopStream = (s) => s?.getTracks().forEach((t) => t.stop());

function release() {
  clearTimers();
  stopTone();
  link?.close();
  link = null;
  stopStream(local);
  local = null;
  early = [];
  lastLoss = null;
  desktopNote?.close();
  desktopNote = null;
  wakeLock?.release().catch(() => {});
  wakeLock = null;
  callDevice.ended();
}

function ringDesktop(inc) {
  if (!document.hidden || !("Notification" in window) || Notification.permission !== "granted") return;
  desktopNote = new Notification(inc.caller.displayName, {
    body: inc.kind === "video" ? "Incoming video call" : "Incoming voice call",
    icon: "/logo.svg",
    tag: `call:${inc.callId}`,
    requireInteraction: true,
  });
  desktopNote.onclick = () => {
    window.focus();
    desktopNote?.close();
  };
}

/** Shown on both phones when a call never got through. */
function explainFailure(relay) {
  // Most often one of the two networks (mobile data, many offices) blocks direct connections.
  if (!relay) toast.advice("The call couldn't get through", "One of your networks blocks direct calls. Try both on Wi-Fi; the app's admin can add a relay server so calls work everywhere.");
  else toast.advice("The call couldn't get through", "Check both connections and try again.");
}

export const useCall = create((set, get) => {
  const patch = (fields) => get().call && set({ call: { ...get().call, ...fields } });
  const isCurrent = (callId) => Boolean(callId) && get().call?.id === callId;

  /** The call is over here: say why for a moment (or close at once with no text). */
  function finish(text) {
    const c = get().call;
    release();
    if (!c) return;
    if (!text) return set({ call: null, minimized: false });
    endTone();
    set({ call: { ...c, phase: "ended", endText: text, local: null, remote: null }, minimized: false });
    setTimeout(() => get().call?.phase === "ended" && get().call.id === c.id && set({ call: null }), ENDED_MS);
  }

  /** Tell the other device how I am: muted, camera off. */
  const sharePeer = () => {
    const c = get().call;
    if (link && c) link.send({ peer: { muted: c.muted, camera: !c.cameraOff } });
  };

  function onLinkState(state) {
    const c = get().call;
    if (!c || !link) return;
    if (state === "connected") {
      clearTimeout(timers.connect);
      clearTimeout(timers.lost);
      stopTone();
      if (c.phase !== "active") {
        patch({ phase: "active", startedAt: c.startedAt || Date.now() });
        callDevice.connected(get().call);
        sharePeer();
        if (c.kind === "video" && navigator.wakeLock && !wakeLock) navigator.wakeLock.request("screen").then((l) => (wakeLock = l), () => {});
      } else patch({ phase: "active" });
      if (!timers.quality) timers.quality = setInterval(watchQuality, QUALITY_MS);
    } else if (state === "recovering" && c.phase !== "reconnecting") {
      patch({ phase: "reconnecting" });
      timers.lost = setTimeout(() => get().hangUp({ text: "Connection lost" }), LOST_MS);
    }
  }

  /** A weak connection: say so, and ask less of the camera until it's better. */
  async function watchQuality() {
    const q = await link?.quality();
    if (!q) return;
    const prev = lastLoss;
    lastLoss = q;
    if (!prev) return;
    const got = q.received - prev.received;
    const lost = q.lost - prev.lost;
    const loss = got + lost > 0 ? lost / (got + lost) : 0;
    const c = get().call;
    const weak = c?.weak ? loss > 0.03 || q.rtt > 0.5 : loss > 0.08 || q.rtt > 0.7;
    if (c && weak !== Boolean(c.weak)) {
      patch({ weak });
      link?.setLowData(weak);
    }
  }

  function connect(iceServers, offerer) {
    const callId = get().call.id;
    // First, so a call can never sit on "Connecting…" for good, whatever goes wrong below.
    timers.connect = setTimeout(() => {
      if (link?.everConnected) return;
      const relay = Boolean(link?.relayOffered);
      get().hangUp({ failed: true, text: "Couldn't connect", diag: link?.diagnosis() ?? { mine: [], theirs: [], relay } });
      explainFailure(relay);
    }, CONNECT_MS);
    link = new CallLink({
      iceServers,
      offerer,
      send: (data) => emit("call:signal", { callId, data }),
      onTrack: (remote) => patch({ remote, tracks: remote.getTracks().length }),
      onState: onLinkState,
      onPeer: (p) => patch({ peerMuted: Boolean(p.muted), peerCamera: p.camera !== false }),
    });
    link.addLocal(local);
    for (const d of early.splice(0)) link.handle(d);
    if (offerer) link.offer().catch((err) => console.warn("[call]", err));
  }

  const base = (fields) => ({
    muted: false,
    cameraOff: false,
    facing: "user",
    speaker: fields.kind === "video",
    peerMuted: false,
    peerCamera: true,
    weak: false,
    ringing: false,
    startedAt: null,
    local: null,
    remote: null,
    ...fields,
  });

  return {
    call: null,
    minimized: false,

    /** Call someone: from a chat ({ conversationId, peer }) or the call list ({ userId, peer }). */
    async start({ conversationId, userId, peer }, kind) {
      const now = get().call;
      if (now && now.phase !== "ended") return toast.info("You're already on a call");
      release();
      set({ call: base({ id: null, kind, direction: "out", peer, conversationId, phase: "preparing" }), minimized: false });
      let stream;
      try {
        stream = await getMedia(kind);
      } catch (err) {
        set({ call: null });
        return toast.error("Call not started", err.message);
      }
      if (get().call?.phase !== "preparing") return stopStream(stream); // called off meanwhile
      local = stream;
      patch({ local: stream });
      const r = await ask("call:invite", { conversationId, userId, kind });
      if (get().call?.phase !== "preparing") {
        if (r.ok) emit("call:end", { callId: r.callId });
        return;
      }
      if (!r.ok) {
        if (r.busy) return finish(r.error);
        release();
        set({ call: null });
        return toast.error("Call not started", r.error);
      }
      patch({ id: r.callId, peer: r.peer, conversationId: r.conversationId, phase: "outgoing", ringing: r.ringing, iceServers: r.iceServers });
      startTone("ringback");
      timers.ring = setTimeout(() => get().hangUp({ text: "No answer" }), RING_MS);
      callDevice.started(get().call);
    },

    async accept() {
      const c = get().call;
      if (!c || c.phase !== "incoming") return;
      stopTone();
      desktopNote?.close();
      clearTimeout(timers.ring);
      patch({ phase: "answering" });
      let stream;
      try {
        stream = await getMedia(c.kind);
      } catch (err) {
        emit("call:decline", { callId: c.id });
        finish();
        return toast.error("Call not answered", err.message);
      }
      if (!isCurrent(c.id)) return stopStream(stream);
      local = stream;
      const r = await ask("call:accept", { callId: c.id });
      if (!isCurrent(c.id)) return;
      if (!r.ok) {
        finish();
        return toast.info(r.error);
      }
      patch({ local, phase: "connecting" });
      connect(r.iceServers, false);
      callDevice.started(get().call);
    },

    decline() {
      const c = get().call;
      if (!c || c.phase !== "incoming") return;
      emit("call:decline", { callId: c.id });
      finish();
    },

    /** Hang up, or call off before an answer. */
    hangUp({ failed = false, text, diag } = {}) {
      const c = get().call;
      if (!c || c.phase === "ended") return;
      if (c.phase === "incoming") return get().decline();
      // Hung up while it was still connecting: the server's log still says why it hadn't.
      const stuck = !diag && link && !link.everConnected && c.phase === "connecting";
      if (c.id) emit("call:end", { callId: c.id, failed, diag: diag || (stuck ? link.diagnosis() : undefined) });
      finish(text ?? (c.phase === "preparing" || c.phase === "outgoing" ? "" : "Call ended"));
    },

    toggleMute() {
      const c = get().call;
      if (!c || !local) return;
      local.getAudioTracks().forEach((t) => (t.enabled = c.muted));
      patch({ muted: !c.muted });
      sharePeer();
    },

    toggleCamera() {
      const c = get().call;
      if (!c || !local || c.kind !== "video") return;
      local.getVideoTracks().forEach((t) => (t.enabled = c.cameraOff));
      patch({ cameraOff: !c.cameraOff });
      sharePeer();
    },

    /** Front or back camera. The old one stops first: many phones can't run both. */
    async flipCamera() {
      const c = get().call;
      const old = local?.getVideoTracks()[0];
      if (!c || !old || c.kind !== "video") return;
      const facing = c.facing === "user" ? "environment" : "user";
      const open = (f) => navigator.mediaDevices.getUserMedia({ video: mediaConstraints("video", f).video });
      old.stop();
      let track;
      let used = facing;
      try {
        track = (await open(facing)).getVideoTracks()[0];
      } catch {
        used = c.facing;
        track = (await open(c.facing).catch(() => null))?.getVideoTracks()[0];
        toast.info("This device has one camera");
      }
      if (!track || !isCurrent(c.id) || !local) return track?.stop();
      track.enabled = !get().call.cameraOff;
      local.removeTrack(old);
      local.addTrack(track);
      await link?.sender("video")?.replaceTrack(track);
      patch({ facing: used, local, flips: (c.flips || 0) + 1 });
    },

    toggleSpeaker() {
      const c = get().call;
      if (!c || !callDevice.canRoute) return;
      callDevice.route(!c.speaker);
      patch({ speaker: !c.speaker });
    },

    minimize: (minimized) => set({ minimized }),

    /* ---------------------------------------------- from the server */

    incoming(inc) {
      const c = get().call;
      if (c && c.phase !== "ended") return; // already on one (the server says busy to new callers)
      release();
      set({ call: base({ id: inc.callId, kind: inc.kind, direction: "in", peer: inc.caller, conversationId: inc.conversationId, phase: "incoming" }), minimized: false });
      timers.ring = setTimeout(() => isCurrent(inc.callId) && get().call.phase === "incoming" && finish(), RING_MS);
      if (answerSoon?.callId === inc.callId && Date.now() < answerSoon.until) {
        answerSoon = null;
        return get().accept();
      }
      if (!callDevice.ringsItself()) startTone("ring");
      ringDesktop(inc);
    },

    ringing({ callId }) {
      if (isCurrent(callId)) patch({ ringing: true });
    },

    accepted({ callId }) {
      const c = get().call;
      if (!isCurrent(callId) || c.phase !== "outgoing") return;
      stopTone();
      clearTimeout(timers.ring);
      patch({ phase: "connecting" });
      connect(c.iceServers, true);
    },

    signal({ callId, data }) {
      if (!isCurrent(callId) || !data) return;
      if (link) link.handle(data);
      else early.push(data);
    },

    /** Answered on another of my devices. */
    taken({ callId }) {
      if (isCurrent(callId) && get().call.phase === "incoming") finish();
    },

    ended({ callId, status, reason }) {
      const c = get().call;
      if (!isCurrent(callId) || c.phase === "ended") return;
      const out = c.direction === "out";
      if (status === "failed" && link && !link.everConnected) explainFailure(link.relayOffered);
      const text =
        status === "declined" ? (out ? "Declined" : "") : status === "missed" ? (out && reason === "no-answer" ? "No answer" : "") : status === "failed" ? "Couldn't connect" : "Call ended";
      finish(text);
    },

    /** The other device is back on the server after a drop: mend the connection if it broke meanwhile. */
    rejoined({ callId }) {
      if (isCurrent(callId) && link && !link.connected) link.recover();
    },

    /** My connection to the server came back: pick the call up again there (it may have carried on). */
    async reconnected() {
      const c = get().call;
      if (!c?.id || !["outgoing", "connecting", "active", "reconnecting"].includes(c.phase)) return;
      const r = await ask("call:rejoin", { callId: c.id });
      if (!isCurrent(c.id)) return;
      if (!r.ok) return finish("Call ended");
      if (link && !link.connected) link.recover();
    },

    /** "Answer" on the phone's ringing screen: the call may not have reached the app yet. */
    answerFromDevice(callId) {
      const c = get().call;
      if (c?.id === callId && c.phase === "incoming") return get().accept();
      answerSoon = { callId, until: Date.now() + 30_000 };
    },
  };
});

/** Socket events → the store (wired in hooks/useRealtime.js). */
export const callEvents = {
  "call:incoming": (e) => useCall.getState().incoming(e),
  "call:ringing": (e) => useCall.getState().ringing(e),
  "call:accepted": (e) => useCall.getState().accepted(e),
  "call:signal": (e) => useCall.getState().signal(e),
  "call:taken": (e) => useCall.getState().taken(e),
  "call:ended": (e) => useCall.getState().ended(e),
  "call:rejoined": (e) => useCall.getState().rejoined(e),
};

// Closing the tab ends a call I'm in straight away (the server would otherwise wait for me to come
// back). One that's only ringing goes on ringing on my other devices and phone.
addEventListener("pagehide", (e) => {
  const c = useCall.getState().call;
  if (!e.persisted && c?.id && !["incoming", "ended"].includes(c.phase)) getSocket()?.emit("call:end", { callId: c.id });
});
