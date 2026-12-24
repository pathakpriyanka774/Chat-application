import { useEffect, useRef, useState } from "react";
import { timeLabel } from "../../lib/music";
import { filmstrip, MIN_VIDEO_PART } from "../../lib/video-edit";

const FRAMES = 10;

/**
 * The part of a video a moment posts: frames along the video, a window with a handle at each
 * end. Drag a handle to change where the part starts or ends, the window to move it, or tap the
 * strip to move it there. The part is at most `max` seconds. The preview (`video`) plays the
 * part over and over and shows the frame under a handle while it's dragged.
 */
export function VideoTrimmer({ file, url, duration, part, max, video, onChange, disabled }) {
  const [frames, setFrames] = useState([]);
  const [dragging, setDragging] = useState(null); // "start" | "end" | "move"
  const strip = useRef(null);
  const head = useRef(null);
  const drag = useRef(null);
  const resume = useRef(null);
  const { start, end } = part;
  useEffect(() => () => clearTimeout(resume.current), []);

  useEffect(() => {
    let live = true;
    setFrames([]);
    filmstrip(file, url, duration, FRAMES).then((f) => live && setFrames(f));
    return () => {
      live = false;
    };
  }, [file, url, duration]);
  useEffect(
    () => () => frames.forEach((f) => f?.startsWith("blob:") && URL.revokeObjectURL(f)),
    [frames],
  );

  // The preview plays the part over and over; the playhead follows it.
  useEffect(() => {
    let raf;
    const tick = () => {
      const v = video.current;
      if (v && !dragging) {
        if (v.currentTime >= end - 0.03 || v.currentTime < start - 0.25) {
          v.currentTime = start;
          if (v.paused) v.play().catch(() => {});
        }
        head.current?.style.setProperty("left", `${(v.currentTime / duration) * 100}%`);
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [video, start, end, duration, dragging]);

  const set = (s, e, edge) => {
    onChange({ start: s, end: e });
    const v = video.current;
    if (!v) return;
    v.pause();
    v.currentTime = edge === "end" ? Math.max(s, e - 0.1) : s; // the frame under the handle
  };
  const moveStart = (t) => set(Math.min(end - MIN_VIDEO_PART, Math.max(0, end - max, t)), end, "start");
  const moveEnd = (t) => set(start, Math.max(start + MIN_VIDEO_PART, Math.min(duration, start + max, t)), "end");
  const moveWhole = (t) => {
    const len = end - start;
    const s = Math.min(duration - len, Math.max(0, t));
    set(s, s + len, "move");
  };

  const timeAt = (x) => {
    const r = strip.current.getBoundingClientRect();
    return Math.min(duration, Math.max(0, ((x - r.left) / r.width) * duration));
  };
  const down = (e) => {
    if (disabled || (e.pointerType === "mouse" && e.button !== 0)) return;
    e.preventDefault();
    strip.current.setPointerCapture(e.pointerId);
    const edge = e.target.closest(".vt-handle")?.dataset.edge;
    const t = timeAt(e.clientX);
    const mode = edge || "move";
    // Holding the window moves it from where it was held; elsewhere on the strip it jumps there, centred.
    const offset = !edge && t >= start && t <= end ? t - start : (end - start) / 2;
    drag.current = { id: e.pointerId, mode, offset };
    setDragging(mode);
    if (mode === "move" && !(t >= start && t <= end)) moveWhole(t - offset);
  };
  const move = (e) => {
    const d = drag.current;
    if (d?.id !== e.pointerId) return;
    const t = timeAt(e.clientX);
    if (d.mode === "start") moveStart(t);
    else if (d.mode === "end") moveEnd(t);
    else moveWhole(t - d.offset);
  };
  const up = (e) => {
    if (drag.current?.id !== e.pointerId) return;
    drag.current = null;
    setDragging(null);
    const v = video.current;
    if (v) {
      v.currentTime = start;
      v.play().catch(() => {});
    }
  };
  const key = (edge) => (e) => {
    const step = { ArrowLeft: -1, ArrowRight: 1, ArrowDown: -1, ArrowUp: 1 }[e.key];
    if (step === undefined || disabled) return;
    e.preventDefault();
    const by = step * (e.shiftKey ? 5 : 1);
    if (edge === "start") moveStart(start + by);
    else moveEnd(end + by);
    // Plays the part again once the keys stop.
    clearTimeout(resume.current);
    resume.current = setTimeout(() => video.current?.play().catch(() => {}), 600);
  };

  const pct = (t) => `${(t / duration) * 100}%`;
  const length = end - start;
  return (
    <div className={`vt ${dragging ? "is-dragging" : ""}`}>
      <div
        ref={strip}
        className="vt-strip"
        onPointerDown={down}
        onPointerMove={move}
        onPointerUp={up}
        onPointerCancel={up}
      >
        <div className="vt-frames" aria-hidden="true">
          {Array.from({ length: FRAMES }, (_, i) => (frames[i] ? <img key={i} src={frames[i]} alt="" draggable="false" /> : <span key={i} />))}
        </div>
        <span className="vt-shade" style={{ left: 0, width: pct(start) }} />
        <span className="vt-shade" style={{ left: pct(end), right: 0 }} />
        <div className="vt-window" style={{ left: pct(start), width: pct(length) }}>
          <span
            className="vt-handle is-start"
            data-edge="start"
            role="slider"
            tabIndex={disabled ? -1 : 0}
            aria-label="Where the part starts"
            aria-valuemin={0}
            aria-valuemax={Math.round(duration)}
            aria-valuenow={Math.round(start)}
            aria-valuetext={timeLabel(start)}
            onKeyDown={key("start")}
          />
          <span
            className="vt-handle is-end"
            data-edge="end"
            role="slider"
            tabIndex={disabled ? -1 : 0}
            aria-label="Where the part ends"
            aria-valuemin={0}
            aria-valuemax={Math.round(duration)}
            aria-valuenow={Math.round(end)}
            aria-valuetext={timeLabel(end)}
            onKeyDown={key("end")}
          />
        </div>
        <i ref={head} className="vt-head" aria-hidden="true" />
      </div>
      <p className="vt-time">
        {timeLabel(start)} – {timeLabel(end)}
        <small>
          {" "}
          · {Math.round(length)} s{duration > max + 0.5 ? ` of up to ${max}` : ""}
        </small>
      </p>
    </div>
  );
}
