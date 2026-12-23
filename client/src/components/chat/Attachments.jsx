import { Download, Loader2, Pause, Play } from "lucide-react";
import { memo, useEffect, useRef, useState } from "react";
import { useFileUrl } from "../../hooks/useFileUrl";
import { dragSource } from "../../lib/drag";
import { downloadAttachment } from "../../lib/e2ee";
import { fileExt, formatBytes, formatDuration } from "../../lib/format";
import { toast } from "../../store/toast";
import { useUI } from "../../store/ui";
import { SecureImage } from "../common/SecureImage";

export const EXT_TONE = { PDF: "red", DOC: "blue", DOCX: "blue", XLS: "green", XLSX: "green", CSV: "green", PPT: "amber", PPTX: "amber", ZIP: "grey", TXT: "grey", FIG: "violet" };

/** Download decrypts the file in the browser first, so it's a button rather than a link. */
export function FileCard({ a, compact }) {
  const ext = fileExt(a.name);
  const [busy, setBusy] = useState(false);
  const download = async () => {
    setBusy(true);
    try {
      await downloadAttachment(a);
    } catch (err) {
      toast.error("Download failed", err.message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <button type="button" className={`file-card ${compact ? "compact" : ""}`} onClick={download} title={`Download ${a.name}`} aria-busy={busy}>
      <span className={`file-ext tone-${EXT_TONE[ext] || "violet"}`}>{ext}</span>
      <span className="file-info">
        <strong>{a.name}</strong>
        <small>{formatBytes(a.size)}</small>
      </span>
      {busy ? <Loader2 size={17} className="file-dl spin" aria-hidden="true" /> : <Download size={17} className="file-dl" aria-hidden="true" />}
    </button>
  );
}

/**
 * A video keeps one frame from the first moment: shaped by the size stored when it was sent
 * (16:9 for older ones), never by the video as it loads. Otherwise it changes height once its
 * data arrives, and in a chat, which stays anchored at the bottom, everything above it jumps.
 */
const videoFrame = (a) => (a.width && a.height ? { aspectRatio: String(Math.min(16 / 9, Math.max(3 / 4, a.width / a.height))) } : undefined);

function SecureVideo({ a }) {
  const { url } = useFileUrl(a);
  return url ? (
    <video className="msg-video" style={videoFrame(a)} src={url} controls preload="metadata" />
  ) : (
    <span className="msg-video skeleton" style={videoFrame(a)} aria-label="Loading video" />
  );
}

/** Lets an attachment be dragged to Saved. `source` says which message it's from. */
const draggable = (a, source) => (source ? dragSource(() => ({ from: "chat", attachments: [a], source })) : {});

export function ImageGrid({ images, source }) {
  const open = useUI((s) => s.openLightbox);
  const shown = images.slice(0, 4);
  const extra = images.length - shown.length;
  const single = images.length === 1;
  return (
    <div className={`img-grid n${Math.min(images.length, 4)}`}>
      {shown.map((img, i) => (
        <button
          key={img.url}
          className="img-cell"
          onClick={() => open(images.map((x) => ({ ...x, source })), i)}
          {...draggable(img, source)}
          aria-label={`Open ${img.name || "image"}`}
          style={single && img.width ? { aspectRatio: `${img.width} / ${img.height}` } : undefined}
        >
          <SecureImage a={img} alt={img.name || ""} decoding="async" draggable={false} width={img.width} height={img.height} />
          {extra > 0 && i === 3 && <span className="img-more">+{extra}</span>}
        </button>
      ))}
    </div>
  );
}

// Only one voice note plays at a time.
let current = null;

/** Seeded fallback bars for audio files that have no stored waveform. */
const fallbackWave = (seed) => Array.from({ length: 40 }, (_, i) => 0.25 + 0.6 * Math.abs(Math.sin(i * 1.7 + seed.length)));

export const VoicePlayer = memo(function VoicePlayer({ a }) {
  const audio = useRef(null);
  const [playing, setPlaying] = useState(false);
  const [progress, setProgress] = useState(0);
  const [time, setTime] = useState(0);
  const [rate, setRate] = useState(1);
  const bars = a.waveform?.length ? a.waveform : fallbackWave(a.url);
  const { url: src } = useFileUrl(a);
  const duration = a.duration || audio.current?.duration || 0;

  useEffect(() => () => audio.current?.pause(), []);

  const toggle = () => {
    const el = audio.current;
    if (playing) return el.pause();
    if (current && current !== el) current.pause();
    current = el;
    el.playbackRate = rate;
    el.play().catch(() => setPlaying(false));
  };

  const seek = (e) => {
    const el = audio.current;
    const r = e.currentTarget.getBoundingClientRect();
    const ratio = Math.min(1, Math.max(0, (e.clientX - r.left) / r.width));
    const d = Number.isFinite(el.duration) ? el.duration : duration;
    if (d) {
      el.currentTime = ratio * d;
      setProgress(ratio);
    }
  };

  const cycleRate = () => {
    const next = rate === 1 ? 1.5 : rate === 1.5 ? 2 : 1;
    setRate(next);
    if (audio.current) audio.current.playbackRate = next;
  };

  return (
    <div className="voice">
      <button className="voice-play" onClick={toggle} aria-label={playing ? "Pause voice message" : "Play voice message"}>
        {playing ? <Pause size={17} fill="currentColor" /> : <Play size={17} fill="currentColor" />}
      </button>
      <div
        className="voice-wave"
        onClick={seek}
        role="slider"
        tabIndex={0}
        aria-label="Seek"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(progress * 100)}
        onKeyDown={(e) => {
          const el = audio.current;
          if (e.key === "ArrowRight") el.currentTime = Math.min((el.currentTime || 0) + 3, duration);
          if (e.key === "ArrowLeft") el.currentTime = Math.max((el.currentTime || 0) - 3, 0);
        }}
      >
        {bars.map((h, i) => (
          <i key={i} className={i / bars.length < progress ? "on" : ""} style={{ height: `${Math.max(12, h * 100)}%` }} />
        ))}
      </div>
      <span className="voice-time">{formatDuration(playing || time ? time : duration)}</span>
      <button className="voice-rate" onClick={cycleRate} aria-label={`Playback speed ${rate}x`}>
        {rate}×
      </button>
      <audio
        ref={audio}
        src={src || undefined}
        preload="metadata"
        onPlay={() => setPlaying(true)}
        onPause={() => setPlaying(false)}
        onEnded={() => {
          setPlaying(false);
          setProgress(0);
          setTime(0);
        }}
        onTimeUpdate={(e) => {
          const el = e.currentTarget;
          const d = Number.isFinite(el.duration) && el.duration ? el.duration : duration;
          setTime(el.currentTime);
          if (d) setProgress(el.currentTime / d);
        }}
      />
    </div>
  );
});

export function Attachments({ items, source }) {
  const images = items.filter((a) => a.kind === "image");
  const others = items.filter((a) => a.kind !== "image");
  return (
    <>
      {images.length > 0 && <ImageGrid images={images} source={source} />}
      {others.map((a) =>
        a.kind === "voice" || a.kind === "audio" ? (
          <div key={a.url} {...draggable(a, source)}>
            <VoicePlayer a={a} />
          </div>
        ) : a.kind === "video" ? (
          <SecureVideo key={a.url} a={a} />
        ) : (
          <div key={a.url} {...draggable(a, source)}>
            <FileCard a={a} />
          </div>
        )
      )}
    </>
  );
}
