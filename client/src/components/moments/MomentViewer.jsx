import { ChevronLeft, ChevronRight, Eye, ImageOff, MessageCircle, Pause, Play, Trash2, Volume2, VolumeX, X } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router";
import { useFileUrl } from "../../hooks/useFileUrl";
import { fileUrl, momentFile, openMoment } from "../../lib/e2ee";
import { formatRelative, plural } from "../../lib/format";
import { useAuth } from "../../store/auth";
import { useChat } from "../../store/chat";
import { MAX_VIDEO_SEC, SHOW_MS, useMoments } from "../../store/moments";
import { toast } from "../../store/toast";
import { UserAvatar } from "../common/Avatar";
import { Confirm } from "../common/Confirm";
import { backgroundOf, textSize } from "./backgrounds";

const TAP_MS = 250; // a press shorter than this is a tap; longer holds the moment
const PREV_ZONE = 0.3; // the left part of the picture goes back
const first = (u) => u.displayName?.split(" ")[0] || u.username;

const itemsOf = (byId, ownerId, now = Date.now()) =>
  Object.values(byId)
    .filter((m) => m.owner._id === ownerId && new Date(m.expiresAt) > now)
    .sort((a, b) => new Date(a.createdAt) - new Date(b.createdAt));

function startOf(ownerId, startId) {
  const items = itemsOf(useMoments.getState().byId, ownerId);
  return {
    ownerId,
    id: startId ?? (items.find((m) => !m.seen) ?? items[0])?._id ?? null,
  };
}

function hoursLeft(m) {
  const h = Math.max(1, Math.ceil((new Date(m.expiresAt) - Date.now()) / 3_600_000));
  return `${h} h left`;
}

export function MomentViewer() {
  const viewer = useMoments((s) => s.viewer);
  return viewer ? <Viewer viewer={viewer} /> : null;
}

/** Full screen, one person's moments at a time, then on to the next person's. */
function Viewer({ viewer }) {
  const me = useAuth((s) => s.user._id);
  const byId = useMoments((s) => s.byId);
  const close = useMoments.getState().close;
  const navigate = useNavigate();
  const dialog = useRef(null);
  const stage = useRef(null);
  const bars = useRef(null);
  const video = useRef(null);
  const [at, setAt] = useState(() => startOf(viewer.ownerId, viewer.startId));
  const [restart, setRestart] = useState(0);
  const [ready, setReady] = useState(false);
  const [held, setHeld] = useState(false);
  const [stopped, setStopped] = useState(false); // the pause button
  const [hidden, setHidden] = useState(document.hidden);
  const [sheet, setSheet] = useState(false);
  const [asking, setAsking] = useState(false);
  const [muted, setMuted] = useState(false);

  const items = useMemo(() => itemsOf(byId, at.ownerId), [byId, at.ownerId]);
  const index = items.findIndex((m) => m._id === at.id);
  const current = items[index] ?? null;
  const owner = current?.owner ?? items[0]?.owner;
  const mine = owner?._id === me;
  const paused = held || stopped || hidden || sheet || asking;
  const lastIndex = useRef(0);
  if (index >= 0) lastIndex.current = index;

  useEffect(() => {
    dialog.current.showModal();
    const vis = () => setHidden(document.hidden);
    document.addEventListener("visibilitychange", vis);
    return () => document.removeEventListener("visibilitychange", vis);
  }, []);

  const toOwner = useCallback(
    (d) => {
      const ids = viewer.ownerIds;
      const state = useMoments.getState().byId;
      for (let i = ids.indexOf(at.ownerId) + d; i >= 0 && i < ids.length; i += d) {
        if (itemsOf(state, ids[i]).length) return setAt(startOf(ids[i]));
      }
      if (d > 0) close();
      else setRestart((n) => n + 1); // nothing before: start this one again
    },
    [viewer.ownerIds, at.ownerId, close],
  );
  const next = useCallback(
    () => (index >= 0 && index < items.length - 1 ? setAt({ ownerId: at.ownerId, id: items[index + 1]._id }) : toOwner(1)),
    [index, items, at.ownerId, toOwner],
  );
  const prev = useCallback(() => (index > 0 ? setAt({ ownerId: at.ownerId, id: items[index - 1]._id }) : toOwner(-1)), [index, items, at.ownerId, toOwner]);

  // Deleted or a day old while open: show the one in its place, or move on.
  useEffect(() => {
    if (current) return;
    if (items.length)
      setAt({
        ownerId: at.ownerId,
        id: items[Math.min(lastIndex.current, items.length - 1)]._id,
      });
    else toOwner(1);
  }, [current, items, at.ownerId, toOwner]);

  useEffect(() => setReady(false), [current?._id]);

  // Seen once it's actually on screen.
  useEffect(() => {
    if (ready && current && !mine && !current.seen) useMoments.getState().markSeen(current._id);
  }, [ready, current, mine]);

  // The next one is fetched and decrypted meanwhile, so it opens at once.
  useEffect(() => {
    const after = items[index + 1];
    if (!after?.media) return;
    openMoment(after)
      .then((p) => {
        const f = momentFile(after, p);
        return f && fileUrl(f);
      })
      .catch(() => {});
  }, [items, index]);

  // The progress bar, and moving on when it's full.
  const spent = useRef(0);
  const fill = (i, p) => bars.current?.children[i]?.firstChild?.style.setProperty("--p", String(p));
  useEffect(() => {
    spent.current = 0;
    [...(bars.current?.children ?? [])].forEach((_, i) => fill(i, i < index ? 1 : 0));
  }, [current?._id, index, items.length, restart]);
  useEffect(() => {
    if (!current || !ready || paused) return;
    let raf;
    let last = performance.now();
    const tick = (t) => {
      let p;
      const v = video.current;
      if (current.kind === "video" && v) {
        const length = Math.min(v.duration || MAX_VIDEO_SEC, MAX_VIDEO_SEC);
        p = v.currentTime / length;
      } else {
        spent.current += t - last;
        p = spent.current / SHOW_MS;
      }
      last = t;
      fill(index, Math.min(p, 1));
      if (p >= 1) return next();
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [current, index, ready, paused, next, restart]);

  useEffect(() => {
    if (restart && video.current) video.current.currentTime = 0;
  }, [restart]);
  useEffect(() => {
    const v = video.current;
    if (!v) return;
    if (paused || !ready) return v.pause();
    v.play().catch(() => {
      // Sound needs a tap first in some browsers: play quietly instead.
      v.muted = true;
      setMuted(true);
      v.play().catch(() => {});
    });
  }, [paused, ready, current?._id]);

  /* ---- touch and mouse: tap the sides, hold to pause, swipe down to close, sideways for the next person */
  const drag = useRef(null);
  const resetStage = () => {
    const el = stage.current;
    if (!el) return;
    el.style.transition = "transform 200ms var(--ease)";
    el.style.transform = "";
    dialog.current?.style.setProperty("--pull", "0");
  };
  const down = (e) => {
    if (e.button !== 0 || e.target.closest("button, a, input, .mv-sheet")) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = {
      id: e.pointerId,
      x: e.clientX,
      y: e.clientY,
      t: performance.now(),
      axis: null,
      hold: setTimeout(() => setHeld(true), TAP_MS),
    };
  };
  const move = (e) => {
    const d = drag.current;
    if (!d || d.id !== e.pointerId) return;
    const dx = e.clientX - d.x;
    const dy = e.clientY - d.y;
    if (!d.axis && Math.hypot(dx, dy) > 10) {
      d.axis = Math.abs(dy) > Math.abs(dx) ? "y" : "x";
      clearTimeout(d.hold);
      setHeld(true);
      stage.current.style.transition = "none";
    }
    if (d.axis === "y") {
      const pull = Math.max(0, dy);
      stage.current.style.transform = `translateY(${pull}px) scale(${1 - Math.min(pull, 400) / 2000})`;
      dialog.current.style.setProperty("--pull", String(Math.min(pull / 300, 1)));
    } else if (d.axis === "x") {
      stage.current.style.transform = `translateX(${dx * 0.35}px)`;
    }
  };
  const up = (e, cancelled = false) => {
    const d = drag.current;
    if (!d || d.id !== e.pointerId) return;
    drag.current = null;
    clearTimeout(d.hold);
    const dx = e.clientX - d.x;
    const dy = e.clientY - d.y;
    const dt = performance.now() - d.t;
    setHeld(false);
    resetStage();
    if (cancelled) return;
    if (d.axis === "y") {
      if (dy > 110 || dy / dt > 0.6) close();
      return;
    }
    if (d.axis === "x") {
      if (Math.abs(dx) > 60) toOwner(dx < 0 ? 1 : -1);
      return;
    }
    if (dt < TAP_MS) {
      const r = stage.current.getBoundingClientRect();
      if (e.clientX - r.left < r.width * PREV_ZONE) prev();
      else next();
    }
  };

  async function message() {
    try {
      const id = await useChat.getState().openDirect(owner._id, current.orgId ? "org" : "public");
      close();
      navigate(`/c/${id}`);
    } catch (err) {
      toast.error("Couldn't open the chat", err.message);
    }
  }

  return (
    <>
      <dialog
        ref={dialog}
        className={`moment-viewer ${held ? "is-held" : ""}`}
        aria-label={owner ? `${mine ? "Your" : `${owner.displayName}'s`} moments` : "Moments"}
        onCancel={(e) => {
          if (e.target !== dialog.current) return; // a dialog over this one
          e.preventDefault();
          if (sheet) setSheet(false);
          else close();
        }}
        onClick={(e) => e.target === dialog.current && close()}
        onKeyDown={(e) => {
          if (asking || e.target.closest?.("input, textarea")) return;
          if (e.key === "ArrowRight") next();
          else if (e.key === "ArrowLeft") prev();
          else if (e.key === " ") {
            e.preventDefault();
            setStopped((s) => !s);
          }
        }}
      >
        {current && (
          <>
            <button className="mv-step prev" onClick={prev} aria-label="Previous moment">
              <ChevronLeft size={22} />
            </button>
            <div className="mv-stage" ref={stage} onPointerDown={down} onPointerMove={move} onPointerUp={(e) => up(e)} onPointerCancel={(e) => up(e, true)}>
              <MomentContent key={current._id} m={current} video={video} muted={muted} onReady={() => setReady(true)} onEnded={next} />

              <div className="mv-top">
                <div className="mv-bars" ref={bars} aria-hidden="true">
                  {items.map((m) => (
                    <span key={m._id}>
                      <i />
                    </span>
                  ))}
                </div>
                <div className="mv-head">
                  <UserAvatar user={owner} size={36} />
                  <span className="mv-who">
                    <strong>{mine ? "You" : owner.displayName}</strong>
                    <time dateTime={current.createdAt}>{formatRelative(current.createdAt)}</time>
                  </span>
                  {current.kind === "video" && (
                    <button className="mv-btn" onClick={() => setMuted((v) => !v)} aria-label={muted ? "Sound on" : "Sound off"}>
                      {muted ? <VolumeX size={20} /> : <Volume2 size={20} />}
                    </button>
                  )}
                  <button className="mv-btn" onClick={() => setStopped((s) => !s)} aria-label={stopped ? "Play" : "Pause"} aria-pressed={stopped}>
                    {stopped ? <Play size={20} /> : <Pause size={20} />}
                  </button>
                  {mine && (
                    <button className="mv-btn" onClick={() => setAsking(true)} aria-label="Delete this moment">
                      <Trash2 size={19} />
                    </button>
                  )}
                  <button className="mv-btn" onClick={close} aria-label="Close">
                    <X size={22} />
                  </button>
                </div>
              </div>

              <div className="mv-foot">
                {mine ? (
                  <button className="mv-pill" onClick={() => setSheet(true)}>
                    <Eye size={17} />
                    {plural(current.viewCount ?? 0, "view")}
                    <span className="mv-left">{hoursLeft(current)}</span>
                  </button>
                ) : (
                  <button className="mv-pill" onClick={message}>
                    <MessageCircle size={17} /> Message {first(owner)}
                  </button>
                )}
              </div>

              {sheet && <ViewsSheet moment={current} onClose={() => setSheet(false)} />}
            </div>
            <button className="mv-step next" onClick={next} aria-label="Next moment">
              <ChevronRight size={22} />
            </button>
          </>
        )}
      </dialog>
      {/* Beside the viewer, not in it: its Escape and Back are its own. */}
      {asking && (
        <Confirm
          title="Delete this moment?"
          body="It's removed for everyone who could see it."
          confirmLabel="Delete"
          onClose={() => setAsking(false)}
          onConfirm={() =>
            useMoments
              .getState()
              .remove(current._id)
              .catch((err) => {
                toast.error("Couldn't delete the moment", err.message);
                throw err;
              })
          }
        />
      )}
    </>
  );
}

/** The picture, video or words. Calls onReady once there's something to look at. */
function MomentContent({ m, video, muted, onReady, onEnded }) {
  const [payload, setPayload] = useState(null);
  const [error, setError] = useState(null);
  const ready = useRef(onReady);
  ready.current = onReady;
  useEffect(() => {
    let live = true;
    openMoment(m).then(
      (p) => live && setPayload(p),
      (err) => live && setError(err),
    );
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [m._id]);
  const file = useMemo(() => (payload ? momentFile(m, payload) : null), [m, payload]);
  const { url, error: fileError } = useFileUrl(file, {
    enabled: Boolean(file),
  });
  const failed = error || fileError || (payload && m.kind !== "text" && !file);
  useEffect(() => {
    if (failed || (payload && m.kind === "text")) ready.current(); // a broken one shows its notice for the usual time
  }, [failed, payload, m.kind]);

  if (failed) {
    return (
      <div className="mv-media mv-error">
        <ImageOff size={28} />
        <p>This moment can't be opened.</p>
      </div>
    );
  }
  if (!payload || (m.kind !== "text" && !url)) {
    return (
      <div className="mv-media">
        <span className="mv-spinner" aria-label="Loading" />
      </div>
    );
  }
  if (m.kind === "text") {
    return (
      <div className="mv-media mv-text" style={{ background: backgroundOf(payload.bg) }}>
        <p style={{ fontSize: textSize(payload.t) }}>{payload.t}</p>
      </div>
    );
  }
  return (
    <div className="mv-media">
      {m.kind === "image" ? (
        <>
          <img className="mv-blur" src={url} alt="" aria-hidden="true" draggable="false" />
          <img src={url} alt={payload.c || "Photo"} draggable="false" onLoad={() => ready.current()} onError={() => ready.current()} />
        </>
      ) : (
        <video ref={video} src={url} playsInline muted={muted} preload="auto" onLoadedData={() => ready.current()} onEnded={onEnded} />
      )}
      {payload.c && <p className="mv-caption">{payload.c}</p>}
    </div>
  );
}

/** Who saw my moment, latest first; it grows while open. */
function ViewsSheet({ moment, onClose }) {
  const views = useMoments((s) => s.views[moment._id]);
  const [error, setError] = useState(null);
  useEffect(() => {
    useMoments
      .getState()
      .loadViews(moment._id)
      .catch((err) => setError(err.message));
  }, [moment._id]);
  return (
    <div className="mv-sheet" role="region" aria-label="Who saw it">
      <div className="mv-sheet-head">
        <strong>
          <Eye size={17} /> {plural(moment.viewCount ?? views?.length ?? 0, "view")}
        </strong>
        <button className="icon-btn" onClick={onClose} aria-label="Close the list">
          <X size={19} />
        </button>
      </div>
      {error ? (
        <p className="mv-sheet-note">{error}</p>
      ) : !views ? (
        <p className="mv-sheet-note">Loading…</p>
      ) : !views.length ? (
        <p className="mv-sheet-note">No one has seen it yet. The people you chat with see it in their Moments row.</p>
      ) : (
        <ul>
          {views.map((v) => (
            <li key={v.user._id}>
              <UserAvatar user={v.user} size={38} />
              <span>
                <strong>{v.user.displayName}</strong>
                <time dateTime={v.at}>{formatRelative(v.at)}</time>
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
