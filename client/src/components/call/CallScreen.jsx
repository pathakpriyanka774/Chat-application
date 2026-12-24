import { ChevronDown, Mic, MicOff, Phone, PhoneOff, SwitchCamera, Video, VideoOff, Volume2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { callDevice } from "../../lib/call-device";
import { NO_POSTER } from "../../lib/media";
import { useCall } from "../../store/call";
import { UserAvatar } from "../common/Avatar";
import "../../styles/call.css";

export const callLength = (s) => {
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = String(s % 60).padStart(2, "0");
  return h ? `${h}:${String(m).padStart(2, "0")}:${sec}` : `${m}:${sec}`;
};

/** Seconds since the call connected, ticking. */
function useElapsed(startedAt) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!startedAt) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [startedAt]);
  return startedAt ? Math.max(0, Math.floor((now - startedAt) / 1000)) : 0;
}

function statusOf(call, elapsed) {
  switch (call.phase) {
    case "preparing":
      return "Starting…";
    case "outgoing":
      return call.ringing ? "Ringing…" : "Calling…";
    case "incoming":
      return call.kind === "video" ? "Incoming video call" : "Incoming voice call";
    case "answering":
    case "connecting":
      return "Connecting…";
    case "reconnecting":
      return "Reconnecting…";
    case "ended":
      return call.endText;
    default:
      return callLength(elapsed);
  }
}

/** A stream on a <video>, kept in step when its tracks change (a flipped camera, a late picture). */
function StreamVideo({ stream, tracks, mirror, className }) {
  const ref = useRef(null);
  useEffect(() => {
    const v = ref.current;
    if (!v) return;
    if (v.srcObject !== stream) v.srcObject = stream;
    v.play?.().catch(() => {});
  }, [stream, tracks]);
  return <video ref={ref} className={className} data-mirror={mirror || undefined} poster={NO_POSTER} autoPlay playsInline muted />;
}

/** The other person's voice: always here, also while the call is minimised. */
function RemoteAudio({ stream, tracks }) {
  const ref = useRef(null);
  useEffect(() => {
    const a = ref.current;
    if (!a) return;
    a.srcObject = stream || null;
    if (stream) a.play().catch(() => {});
  }, [stream, tracks]);
  return <audio ref={ref} autoPlay playsInline hidden />;
}

function Control({ label, onClick, active, danger, children, disabled }) {
  return (
    <button type="button" className={`call-btn${danger ? " is-danger" : ""}`} aria-pressed={active ?? undefined} aria-label={label} title={label} onClick={onClick} disabled={disabled}>
      {children}
    </button>
  );
}

function Stage({ call }) {
  const store = useCall.getState();
  const elapsed = useElapsed(call.startedAt);
  const live = ["connecting", "active", "reconnecting"].includes(call.phase);
  const video = call.kind === "video";
  // Their picture once the call is through (before, the video would be an empty frame).
  const remoteVideo = video && (call.phase === "active" || call.phase === "reconnecting") && call.peerCamera && call.remote?.getVideoTracks().length > 0;
  // Until the call connects, my own camera fills the screen; after, it sits in a corner.
  const selfFull = video && !remoteVideo && !call.cameraOff && call.local && ["preparing", "outgoing", "answering", "connecting"].includes(call.phase);
  const selfCorner = video && live && !selfFull && !call.cameraOff && call.local;
  const waiting = call.phase === "outgoing" || call.phase === "incoming";
  const canMinimize = !["incoming", "ended", "preparing"].includes(call.phase);
  const answerRef = useRef(null);

  useEffect(() => {
    if (call.phase === "incoming") answerRef.current?.focus();
  }, [call.phase]);

  return (
    <div
      className="call-stage topo"
      role="dialog"
      aria-modal="true"
      aria-label={`${call.kind === "video" ? "Video" : "Voice"} call with ${call.peer?.displayName}`}
      data-phase={call.phase}
      data-video={remoteVideo || selfFull || undefined}
    >
      {remoteVideo && <StreamVideo stream={call.remote} tracks={call.tracks} className="call-remote" />}
      {selfFull && <StreamVideo stream={call.local} tracks={call.flips} mirror={call.facing === "user"} className="call-remote" />}

      <header className="call-top">
        {canMinimize && (
          <button type="button" className="call-icon" onClick={() => store.minimize(true)} aria-label="Minimise call">
            <ChevronDown size={22} />
          </button>
        )}
      </header>

      <div className="call-who" aria-live="polite">
        {!remoteVideo && (
          <div className="call-face" data-rings={waiting || undefined}>
            <span className="call-ring" aria-hidden="true" />
            <span className="call-ring" aria-hidden="true" />
            <span className="call-ring" aria-hidden="true" />
            <UserAvatar user={call.peer} size={112} />
          </div>
        )}
        <h2>{call.peer?.displayName}</h2>
        <p className="call-status">{statusOf(call, elapsed)}</p>
        <div className="call-chips">
          {live && call.peerMuted && (
            <span className="call-chip">
              <MicOff size={13} /> Muted
            </span>
          )}
          {live && video && !call.peerCamera && (
            <span className="call-chip">
              <VideoOff size={13} /> Camera off
            </span>
          )}
          {call.phase === "active" && call.weak && <span className="call-chip is-warn">Weak connection</span>}
        </div>
      </div>

      {selfCorner && (
        <StreamVideo stream={call.local} tracks={call.flips} mirror={call.facing === "user"} className="call-self" />
      )}

      {call.phase === "incoming" ? (
        <div className="call-controls is-answer">
          <div className="call-labelled">
            <Control label="Decline" danger onClick={store.decline}>
              <PhoneOff size={26} />
            </Control>
            <span>Decline</span>
          </div>
          <div className="call-labelled">
            <button ref={answerRef} type="button" className="call-btn is-answer" onClick={store.accept} aria-label="Answer">
              {video ? <Video size={26} /> : <Phone size={26} />}
            </button>
            <span>Answer</span>
          </div>
        </div>
      ) : (
        <div className="call-controls" hidden={call.phase === "ended"}>
          <Control label={call.muted ? "Unmute" : "Mute"} active={call.muted} onClick={store.toggleMute} disabled={!call.local}>
            {call.muted ? <MicOff size={22} /> : <Mic size={22} />}
          </Control>
          {video && (
            <Control label={call.cameraOff ? "Turn camera on" : "Turn camera off"} active={call.cameraOff} onClick={store.toggleCamera} disabled={!call.local}>
              {call.cameraOff ? <VideoOff size={22} /> : <Video size={22} />}
            </Control>
          )}
          {video && (
            <Control label="Switch camera" onClick={store.flipCamera} disabled={!call.local || call.cameraOff}>
              <SwitchCamera size={22} />
            </Control>
          )}
          {callDevice.canRoute && (
            <Control label={call.speaker ? "Speaker off" : "Speaker on"} active={call.speaker} onClick={store.toggleSpeaker}>
              <Volume2 size={22} />
            </Control>
          )}
          <Control label={live ? "Hang up" : "Cancel call"} danger onClick={() => store.hangUp()}>
            <PhoneOff size={24} />
          </Control>
        </div>
      )}
    </div>
  );
}

/** Minimised: a slim bar to go back to the call, while the chats stay usable. */
function Pill({ call }) {
  const elapsed = useElapsed(call.startedAt);
  return (
    <div className="call-pill" role="status">
      <button type="button" className="call-pill-back" onClick={() => useCall.getState().minimize(false)}>
        <UserAvatar user={call.peer} size={28} />
        <span>
          <strong>{call.peer?.displayName}</strong>
          <small>{statusOf(call, elapsed)}</small>
        </span>
      </button>
      <button type="button" className="call-pill-end" onClick={() => useCall.getState().hangUp()} aria-label="Hang up">
        <PhoneOff size={17} />
      </button>
    </div>
  );
}

export function CallScreen() {
  const call = useCall((s) => s.call);
  const minimized = useCall((s) => s.minimized);
  if (!call) return null;
  return (
    <>
      <RemoteAudio stream={call.remote} tracks={call.tracks} />
      {minimized && call.phase !== "incoming" && call.phase !== "ended" ? <Pill call={call} /> : <Stage call={call} />}
    </>
  );
}
