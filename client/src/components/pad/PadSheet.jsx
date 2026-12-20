import { memo, useCallback, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState } from "react";
import { avatarColors } from "../../lib/avatar";
import { LINE_H, MAX_POINTS, PAD_TOP, PAGE_W, pathOf, StrokeRecorder, strokeStyle, touches } from "../../lib/ink";
import { TYPED } from "../../lib/pad-session";

export const MAX_CHARS = 50_000;
const END = "\u200b"; // gives the end of the text a position to measure

const Stroke = memo(function Stroke({ s }) {
  return <path d={s.d} stroke={s.ink.css} strokeWidth={s.width} opacity={s.opacity} />;
});

/**
 * The page: text and ink on the same sheet. It is always PAGE_W units wide and scaled to
 * fit, so lines wrap identically for everyone and drawings stay next to their words.
 */
export function PadSheet({ ref, session, canEdit, mode, pen, people, autoFocus }) {
  const scroller = useRef(null);
  const area = useRef(null);
  const mirror = useRef(null);
  const svg = useRef(null);
  const live = useRef(null); // path of the stroke being drawn
  const known = useRef(""); // what the text box and the document last agreed on
  const sel = useRef({ start: null, end: null });
  const gesture = useRef({ touches: new Map() });
  const moved = useRef(0); // when the reader last scrolled

  const [size, setSize] = useState({ w: 0, h: 0 });
  const [text, setText] = useState("");
  const [inkVersion, setInkVersion] = useState(0);
  const [peersVersion, setPeersVersion] = useState(0);
  const [flow, setFlow] = useState({ height: 0, carets: [] });
  const [drawnTo, setDrawnTo] = useState(0);

  const scale = Math.min(1.6, Math.max(0.5, (size.w - 12) / PAGE_W));
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const strokes = useMemo(() => session.strokes(), [session, inkVersion]);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const ghosts = useMemo(() => session.liveStrokes(), [session, inkVersion, peersVersion]);
  const inkBottom = strokes.reduce((m, s) => Math.max(m, s.bottom), drawnTo);
  // One pixel short of the box, because zoomed browsers round its size up.
  const height = Math.max((size.h - 25) / scale, flow.height, inkBottom + (mode === "draw" ? 240 : 60));

  useLayoutEffect(() => {
    const el = scroller.current;
    const measure = () => setSize({ w: el.clientWidth, h: el.clientHeight });
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  /* ----------------------------------------------------------- text */

  const keepSelection = useCallback(() => {
    const el = area.current;
    sel.current = { start: session.anchor(el.selectionStart), end: session.anchor(el.selectionEnd) };
  }, [session]);

  useEffect(() => {
    const show = () => {
      const el = area.current;
      const value = session.text.toString();
      setText(value);
      known.current = value;
      if (el.value === value) return;
      const start = session.resolve(sel.current.start);
      const end = session.resolve(sel.current.end);
      el.value = value;
      if (document.activeElement === el && start !== null) el.setSelectionRange(start, end ?? start);
    };
    show();
    setInkVersion((v) => v + 1);
    return session.on((type, detail) => {
      if (type === "text") {
        if (detail === TYPED) setText(session.text.toString());
        else show();
      } else if (type === "ink") setInkVersion((v) => v + 1);
      else if (type === "presence") setPeersVersion((v) => v + 1);
    });
  }, [session]);

  // Drop half-drawn strokes whose author went away.
  useEffect(() => {
    if (!ghosts.length) return;
    const t = setTimeout(() => setPeersVersion((v) => v + 1), 5200);
    return () => clearTimeout(t);
  }, [ghosts]);

  function onInput() {
    const el = area.current;
    session.replaceText(known.current, el.value, el.selectionEnd);
    known.current = el.value;
    keepSelection();
    session.shareCaret(el.selectionEnd);
    if (gesture.current.composing) armRelease();
  }
  const release = () => {
    clearTimeout(gesture.current.releaseTimer);
    session.release();
  };
  // Phone keyboards can stay "composing" for as long as the caret sits in a word.
  const armRelease = () => {
    clearTimeout(gesture.current.releaseTimer);
    session.hold();
    gesture.current.releaseTimer = setTimeout(release, 2000);
  };

  function onKeyDown(e) {
    if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
    const k = e.key.toLowerCase();
    if (k === "z" || k === "y") {
      e.preventDefault();
      if (k === "y" || e.shiftKey) session.undoer.redo();
      else session.undoer.undo();
    }
  }

  useEffect(() => {
    if (autoFocus && canEdit) area.current.focus({ preventScroll: true });
  }, [autoFocus, canEdit]);

  useImperativeHandle(
    ref,
    () => ({
      /** Put dictated words where the caret was, or at the end. */
      insert(words) {
        if (document.activeElement === area.current) keepSelection();
        const at = session.resolve(sel.current.end) ?? session.text.length;
        const before = session.text.toString()[at - 1];
        const str = (before && !/\s/.test(before) ? " " : "") + words;
        if (session.text.length + str.length > MAX_CHARS) return false;
        session.insertText(at, str);
        const caret = at + str.length;
        sel.current = { start: session.anchor(caret), end: session.anchor(caret) };
        if (document.activeElement === area.current) area.current.setSelectionRange(caret, caret);
        session.shareCaret(caret);
        return true;
      },
      focus: () => area.current?.focus(),
      mirror: () => mirror.current,
      height: () => Math.max(flow.height, inkBottom + 40),
      scale: () => scale,
    }),
    [session, keepSelection, flow.height, inkBottom, scale]
  );

  /* ------------------------------------- layout: height and other carets */

  useLayoutEffect(() => {
    const el = mirror.current;
    const box = el.getBoundingClientRect();
    const node = el.firstChild;
    const carets = [];
    for (const [userId, peer] of session.presence) {
      const at = session.resolve(peer.caret);
      if (at === null || at > text.length) continue;
      const range = document.createRange();
      range.setStart(node, at);
      range.setEnd(node, at + 1);
      const r = range.getClientRects()[0];
      if (r) carets.push({ userId, x: (r.left - box.left) / scale, y: (r.top - box.top) / scale, h: r.height / scale });
    }
    setFlow({ height: el.offsetHeight + LINE_H * 2, carets });
  }, [session, text, scale, peersVersion]);

  // Reading along: keep what's being written in view, unless the reader scrolls themselves.
  useEffect(() => {
    if (canEdit || Date.now() - moved.current < 5000) return;
    const y = ghosts.at(-1)?.points.at(-1)?.[1] ?? flow.carets[0]?.y;
    const el = scroller.current;
    if (y === undefined) return;
    const top = y * scale;
    if (top < el.scrollTop + 40 || top > el.scrollTop + el.clientHeight - 80) el.scrollTo({ top: top - el.clientHeight / 2, behavior: "smooth" });
  }, [canEdit, ghosts, flow.carets, scale]);

  /* ------------------------------------------------------------ ink */

  const at = (e) => {
    const box = svg.current.getBoundingClientRect();
    return [(e.clientX - box.left) / scale, (e.clientY - box.top) / scale];
  };
  const clampX = (x) => Math.max(0, Math.min(PAGE_W, x));

  function eraseAt(e) {
    const [x, y] = at(e);
    const hit = session.strokes().filter((s) => touches(s, x, y));
    if (hit.length) session.erase(hit.map((s) => s.id));
  }
  function beginStroke(x, y) {
    const rec = new StrokeRecorder({ id: crypto.randomUUID().slice(0, 13), t: pen.tool, c: pen.ink, w: pen.width });
    gesture.current.rec = rec;
    const style = strokeStyle(rec);
    live.current.setAttribute("stroke", style.ink.css);
    live.current.setAttribute("stroke-width", style.width);
    live.current.setAttribute("opacity", style.opacity);
    rec.add(clampX(x), Math.max(0, y));
  }
  function endStroke() {
    const { rec } = gesture.current;
    gesture.current.rec = null;
    if (!rec) return;
    session.shareStroke(rec); // the last few points
    session.addStroke(rec.id, rec.toStroke());
    live.current.setAttribute("d", "");
  }
  function onPointerDown(e) {
    const g = gesture.current;
    if (e.pointerType === "pen") g.hasPen = true;
    if (e.pointerType === "touch") {
      g.touches.set(e.pointerId, e.clientY);
      // Two fingers, or a hand next to a stylus, scroll instead of drawing.
      if (g.touches.size > 1 || g.hasPen) {
        g.rec = null;
        g.erasing = false;
        live.current.setAttribute("d", "");
        g.panning = true;
        return;
      }
    } else if (e.button !== 0 && e.button !== 5) return;
    e.preventDefault();
    svg.current.setPointerCapture(e.pointerId);
    if (pen.tool === "eraser" || e.button === 5 || e.buttons & 32) {
      session.undoer.stopCapturing();
      g.erasing = true;
      return eraseAt(e);
    }
    beginStroke(...at(e));
    live.current.setAttribute("d", pathOf(g.rec.points));
  }
  function onPointerMove(e) {
    const g = gesture.current;
    if (g.panning && g.touches.has(e.pointerId)) {
      scroller.current.scrollTop -= (e.clientY - g.touches.get(e.pointerId)) / g.touches.size;
      g.touches.set(e.pointerId, e.clientY);
      return;
    }
    if (g.erasing) return eraseAt(e);
    if (!g.rec) return;
    const events = e.nativeEvent.getCoalescedEvents?.() || [];
    for (const ev of events.length ? events : [e]) {
      const [x, y] = at(ev);
      g.rec.add(clampX(x), Math.max(0, y));
    }
    live.current.setAttribute("d", pathOf(g.rec.points));
    session.shareStroke(g.rec);
    if (g.rec.points.length > MAX_POINTS) {
      const last = g.rec.points.at(-1);
      endStroke();
      beginStroke(...last);
    }
  }
  function onPointerUp(e) {
    const g = gesture.current;
    g.touches.delete(e.pointerId);
    if (!g.touches.size) g.panning = false;
    g.erasing = false;
    if (g.rec) setDrawnTo(Math.max(...g.rec.points.map((q) => q[1])));
    endStroke();
  }

  const drawing = canEdit && mode === "draw";
  const name = (id) => people[id]?.displayName?.split(" ")[0] || "Someone";

  return (
    <div className="pad-scroll scroll" ref={scroller} onWheel={() => (moved.current = Date.now())} onTouchMove={() => (moved.current = Date.now())}>
      <div className="pad-frame" style={{ width: PAGE_W * scale, height: height * scale }}>
        <div className="pad-sheet" style={{ width: PAGE_W, height, transform: `scale(${scale})`, backgroundPositionY: PAD_TOP }}>
          <div className="pad-text pad-mirror" ref={mirror} aria-hidden="true">
            {text + END}
          </div>
          <textarea
            ref={area}
            className="pad-text pad-input"
            aria-label="Notepad text"
            placeholder={canEdit && !strokes.length && mode !== "draw" ? "Type here, or switch to Draw or Speak" : ""}
            readOnly={!canEdit}
            tabIndex={drawing ? -1 : 0}
            maxLength={MAX_CHARS}
            spellCheck={canEdit}
            onInput={onInput}
            onKeyDown={onKeyDown}
            onSelect={() => {
              keepSelection();
              if (document.activeElement === area.current) session.shareCaret(area.current.selectionEnd);
            }}
            onBlur={() => {
              keepSelection();
              gesture.current.composing = false;
              release();
              session.shareCaret(null);
            }}
            onCompositionStart={() => {
              gesture.current.composing = true;
              armRelease();
            }}
            onCompositionEnd={() => {
              gesture.current.composing = false;
              release();
            }}
          />
          <svg
            ref={svg}
            className={`pad-ink ${drawing ? `is-active tool-${pen.tool}` : ""}`}
            viewBox={`0 0 ${PAGE_W} ${height}`}
            aria-label={strokes.length ? "Drawing" : undefined}
            aria-hidden={!strokes.length}
            role="img"
            onPointerDown={drawing ? onPointerDown : undefined}
            onPointerMove={drawing ? onPointerMove : undefined}
            onPointerUp={drawing ? onPointerUp : undefined}
            onPointerCancel={drawing ? onPointerUp : undefined}
          >
            {strokes.map((s) => (
              <Stroke key={s.id} s={s} />
            ))}
            {ghosts.map((s) => (
              <Stroke key={s.id} s={s} />
            ))}
            <path ref={live} />
          </svg>
          {flow.carets.map((c) => (
            <span key={c.userId} className="pad-caret" style={{ left: c.x, top: c.y, height: c.h, "--who": avatarColors(c.userId)[1] }}>
              <i className={c.y < 24 ? "below" : ""}>{name(c.userId)}</i>
            </span>
          ))}
        </div>
      </div>
    </div>
  );
}
