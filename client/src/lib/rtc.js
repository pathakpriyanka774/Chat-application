/**
 * The connection between the two devices in a call (WebRTC). Sound and picture go straight
 * from one device to the other, encrypted end to end by WebRTC itself (DTLS-SRTP); the
 * server only passes the setup along (`send` → socket "call:signal").
 *
 * The caller makes every offer, including the ones that repair a broken connection (an
 * "ICE restart"); the callee answers and, when it notices trouble first, asks for one. One
 * side offering means the two never offer at the same time, so no "glare" handling is needed.
 */

const AUDIO_KBPS = 40; // Opus speech, with room for its error correction
const VIDEO_KBPS = { normal: 900, low: 250 };
const RECOVER_AFTER_MS = 2500; // "disconnected" often heals by itself; after this, restart

/** What to ask the camera and microphone for: modest, so phones and mobile data keep up. */
export function mediaConstraints(kind, facingMode = "user") {
  return {
    audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
    video:
      kind === "video"
        ? { facingMode, width: { ideal: 640, max: 1280 }, height: { ideal: 480, max: 720 }, frameRate: { ideal: 24, max: 30 } }
        : false,
  };
}

/**
 * A connection with these servers. The browser refuses the whole list over one bad address
 * (a typo, a stray quote from the server's settings), so: only well-formed ones, and if it
 * still refuses, each that it takes on its own. Without servers, devices on one network still meet.
 */
function openPeer(iceServers) {
  const options = (servers) => ({ iceServers: servers, bundlePolicy: "max-bundle", rtcpMuxPolicy: "require" });
  const servers = (iceServers || [])
    .map((s) => ({ ...s, urls: [].concat(s?.urls || []).map((u) => String(u).trim().replace(/^["'`]+|["'`]+$/g, "")).filter((u) => /^(stun|turns?):[^\s"'`]+$/.test(u)) }))
    .filter((s) => s.urls.length);
  try {
    return { pc: new RTCPeerConnection(options(servers)), servers };
  } catch (err) {
    console.warn("[call] connection servers refused:", err?.message || err);
    const taken = servers.filter((s) => {
      try {
        new RTCPeerConnection(options([s])).close();
        return true;
      } catch {
        return false;
      }
    });
    return { pc: new RTCPeerConnection(options(taken)), servers: taken };
  }
}

/** "candidate:… typ srflx …" → "srflx". */
const kindOf = (line) => /\btyp (\w+)/.exec(line || "")?.[1] || "unknown";

export class CallLink {
  /**
   * @param {{ iceServers: RTCIceServer[], offerer: boolean, send: (data: object) => void,
   *   onTrack: (stream: MediaStream) => void, onState: (state: "connected"|"recovering"|"failed") => void,
   *   onPeer: (state: object) => void }} options
   */
  constructor({ iceServers, offerer, send, onTrack, onState, onPeer }) {
    this.offerer = offerer;
    this.send = send;
    this.onState = onState;
    this.onPeer = onPeer;
    this.pending = []; // candidates that came before the description they belong to
    this.outbox = [];
    this.closed = false;
    this.everConnected = false;
    const { pc, servers } = openPeer(iceServers);
    this.pc = pc;
    this.relayOffered = servers.some((s) => s.username && s.urls.some((u) => /^turns?:/.test(u)));
    this.found = { mine: new Set(), theirs: new Set() }; // kinds of address: host, srflx (via STUN), relay
    this.remote = new MediaStream();

    this.pc.onicecandidate = ({ candidate }) => {
      if (!candidate) return;
      this.found.mine.add(kindOf(candidate.candidate));
      // Candidates come in bursts: sent together, as one message over the (maybe long-polling) socket.
      this.outbox.push(candidate.toJSON());
      if (this.outbox.length === 1) setTimeout(() => this.flush(), 60);
    };
    this.pc.ontrack = ({ track }) => {
      this.remote.addTrack(track);
      onTrack(this.remote);
    };
    this.pc.onconnectionstatechange = () => this.watch();
  }

  flush() {
    if (this.closed || !this.outbox.length) return;
    this.send({ candidates: this.outbox });
    this.outbox = [];
  }

  /** My microphone (and camera), with sending limits that suit calls. */
  addLocal(stream) {
    for (const track of stream.getTracks()) {
      const sender = this.pc.addTrack(track, stream);
      this.limit(sender, track.kind === "video" ? VIDEO_KBPS.normal : AUDIO_KBPS);
    }
  }

  limit(sender, kbps) {
    const p = sender.getParameters();
    if (!p.encodings?.length) p.encodings = [{}];
    p.encodings[0].maxBitrate = kbps * 1000;
    // A video call on a weak connection keeps moving and gets blurrier, rather than freezing.
    if (sender.track?.kind === "video") p.degradationPreference = "maintain-framerate";
    sender.setParameters(p).catch(() => {}); // before negotiation some browsers refuse: the offer still works
  }

  /** On a weak link, ask less of the camera (and more again when it's better). */
  setLowData(low) {
    for (const s of this.pc.getSenders()) if (s.track?.kind === "video") this.limit(s, low ? VIDEO_KBPS.low : VIDEO_KBPS.normal);
  }

  sender(kind) {
    return this.pc.getSenders().find((s) => s.track?.kind === kind);
  }

  async offer({ restart = false } = {}) {
    if (this.closed || this.pc.signalingState !== "stable") return;
    const offer = await this.pc.createOffer({ iceRestart: restart });
    await this.pc.setLocalDescription(offer);
    this.send({ sdp: this.pc.localDescription.toJSON() });
  }

  /** Something from the other device: its offer or answer, its addresses, or how it is. In order, one at a time. */
  handle(data) {
    this.queue = (this.queue || Promise.resolve()).then(() => this.apply(data)).catch((err) => console.warn("[call]", err?.message || err));
    return this.queue;
  }

  async apply(data) {
    if (this.closed) return;
    if (data.sdp) {
      const { type } = data.sdp;
      if (type === "offer" && this.offerer) return; // only one side offers
      if (type === "answer" && this.pc.signalingState !== "have-local-offer") return; // late or repeated
      await this.pc.setRemoteDescription(data.sdp);
      for (const c of this.pending.splice(0)) await this.addCandidate(c);
      if (type === "offer") {
        await this.pc.setLocalDescription(await this.pc.createAnswer());
        this.send({ sdp: this.pc.localDescription.toJSON() });
      }
    }
    for (const c of data.candidates || []) {
      this.found.theirs.add(kindOf(c?.candidate));
      if (this.pc.remoteDescription) await this.addCandidate(c);
      else this.pending.push(c);
    }
    if (data.restart && this.offerer) this.offer({ restart: true }).catch(() => {});
    if (data.peer) this.onPeer(data.peer);
  }

  async addCandidate(c) {
    try {
      await this.pc.addIceCandidate(c);
    } catch {
      // One unusable address among many: the others still work.
    }
  }

  /** Mend a dropped connection: the caller offers anew, the callee asks the caller to. */
  recover() {
    if (this.closed) return;
    if (this.offerer) this.offer({ restart: true }).catch(() => {});
    else this.send({ restart: true });
  }

  watch() {
    if (this.closed) return;
    const state = this.pc.connectionState;
    clearTimeout(this.recovering);
    if (state === "connected") {
      this.everConnected = true;
      this.onState("connected");
    } else if (state === "disconnected" && this.everConnected) {
      this.onState("recovering");
      this.recovering = setTimeout(() => this.pc.connectionState !== "connected" && this.recover(), RECOVER_AFTER_MS);
    } else if (state === "failed") {
      this.onState(this.everConnected ? "recovering" : "failed");
      this.recover();
    }
  }

  /** Which kinds of address each side found: why a call didn't connect (sent to the server's log). */
  diagnosis() {
    return { mine: [...this.found.mine], theirs: [...this.found.theirs], relay: this.relayOffered };
  }

  get connected() {
    return this.pc.connectionState === "connected";
  }

  /** Round-trip time and incoming packet loss, to tell a weak connection (null when unknown). */
  async quality() {
    if (this.closed) return null;
    let rtt = null;
    let lost = 0;
    let received = 0;
    for (const r of (await this.pc.getStats()).values()) {
      if (r.type === "candidate-pair" && r.nominated && r.state === "succeeded" && r.currentRoundTripTime != null) rtt = r.currentRoundTripTime;
      if (r.type === "inbound-rtp") {
        lost += r.packetsLost || 0;
        received += r.packetsReceived || 0;
      }
    }
    return { rtt, lost, received };
  }

  close() {
    this.closed = true;
    clearTimeout(this.recovering);
    this.pc.onicecandidate = this.pc.ontrack = this.pc.onconnectionstatechange = null;
    this.pc.close();
  }
}
