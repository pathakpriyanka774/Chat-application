import { ChevronLeft, ChevronRight, Eye, Heart, ImageOff, MessageCircle, Music, Pause, Play, SendHorizontal, Trash2, Volume2, VolumeX, X } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router";
import { useFileUrl } from "../../hooks/useFileUrl";
import { fileUrl, momentFile, momentMusicFile, openMoment, openMomentComment } from "../../lib/e2ee";
import { songLink, streamUrl } from "../../lib/music";
import { formatRelative, plural } from "../../lib/format";
import { NO_POSTER } from "../../lib/media";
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

export function MomentViewer() {
  const viewer = useMoments((s) => s.viewer);
  return viewer ? <Viewer key={`${viewer.ownerId}:${viewer.startId}:${viewer.panel}`} viewer={viewer} /> : null;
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
  const audio = useRef(null); // a photo's or words' music
  const [at, setAt] = useState(() => startOf(viewer.ownerId, viewer.startId));
  const [restart, setRestart] = useState(0);
  const [ready, setReady] = useState(false);
  const [length, setLength] = useState(SHOW_MS); // how long a photo or words stay: longer with music
  const [tuned, setTuned] = useState(false); // this one has music
  const [held, setHeld] = useState(false);
  const [stopped, setStopped] = useState(false); // the pause button
  const [hidden, setHidden] = useState(document.hidden);
  const [sheet, setSheet] = useState(viewer.panel || false); // false, "views" or "comments"
  const [typing, setTyping] = useState(false); // writing a comment
  const [asking, setAsking] = useState(false);
  const [muted, setMuted] = useState(false);

  const items = useMemo(() => itemsOf(byId, at.ownerId), [byId, at.ownerId]);
  const index = items.findIndex((m) => m._id === at.id);
  const current = items[index] ?? null;
  const owner = current?.owner ?? items[0]?.owner;
  const mine = owner?._id === me;
  const paused = held || stopped || hidden || Boolean(sheet) || asking || typing;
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

  useEffect(() => {
    setReady(false);
    setLength(SHOW_MS);
    setTuned(false);
  }, [current?._id]);

  // Seen once it's actually on screen.
  useEffect(() => {
    if (ready && current && !mine && !current.seen) useMoments.getState().markSeen(current._id);
  }, [ready, current, mine]);

  // The next one is fetched and decrypted meanwhile, so it opens at once.
  useEffect(() => {
    const after = items[index + 1];
    if (!after?.media && !after?.music) return;
    openMoment(after)
      .then((p) => Promise.all([momentFile(after, p), momentMusicFile(after, p)].filter(Boolean).map(fileUrl)))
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
        p = spent.current / length;
      }
      last = t;
      fill(index, Math.min(p, 1));
      if (p >= 1) return next();
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [current, index, ready, paused, next, restart, length]);

  useEffect(() => {
    if (restart && video.current) video.current.currentTime = 0;
    if (restart && audio.current) audio.current.currentTime = Number(audio.current.dataset.start) || 0;
  }, [restart]);
  // The music plays and stops with the moment, like a video.
  useEffect(() => {
    const a = audio.current;
    if (!a) return;
    if (paused || !ready) return a.pause();
    a.play().catch(() => {
      a.muted = true;
      setMuted(true);
      a.play().catch(() => {});
    });
  }, [paused, ready, current?._id]);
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
    if (e.button !== 0 || e.target.closest("button, a, input, .mv-sheet, .mv-comment")) return;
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
        className={`moment-viewer ${held ? "is-held" : ""} ${typing ? "is-writing" : ""}`}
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
              <MomentContent
                key={current._id}
                m={current}
                video={video}
                audio={audio}
                muted={muted}
                onReady={(info) => {
                  if (info?.length) setLength(info.length);
                  setTuned(Boolean(info?.music));
                  setReady(true);
                }}
                onEnded={next}
              />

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
                  {(current.kind === "video" || tuned) && (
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
                  <span className="mv-stats">
                    <button className="mv-stat" onClick={() => setSheet("views")} aria-label={`${plural(current.viewCount ?? 0, "view")}. Show who`}>
                      <Eye size={17} /> {current.viewCount ?? 0}
                    </button>
                    <button className="mv-stat" onClick={() => setSheet("comments")} aria-label={`${plural(current.commentCount ?? 0, "comment")}. Show them`}>
                      <MessageCircle size={17} /> {current.commentCount ?? 0}
                    </button>
                  </span>
                ) : (
                  <CommentBar key={current._id} m={current} owner={owner} onActive={setTyping} onMessage={message} />
                )}
              </div>

              {sheet && mine && <ActivitySheet moment={current} tab={sheet} onTab={setSheet} onClose={() => setSheet(false)} />}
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

const MAX_TUNE_SEC = 60;
const WAIT_TUNE_MS = 5000; // music that's slow to come doesn't hold the moment up; it joins when it can

/**
 * The picture, video or words, and their music. Calls onReady once there's something to look
 * at and the music can play: with { length } in ms when the music sets how long it stays.
 */
function MomentContent({ m, video, audio, muted, onReady, onEnded }) {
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

  // Music: a library song (Apple, by id, through our server) or the part of the owner's own song.
  // On a video it plays instead of the video's sound, over and over if the video is longer.
  // (Moments from before Apple named songs of another library, "lib": they stay without music.)
  const tune = payload && payload.m && (payload.m.s === "song" || (payload.m.s === "apple" && /^\d{1,15}$/.test(String(payload.m.id)))) ? payload.m : null;
  const tuneFile = useMemo(() => (tune?.s === "song" ? momentMusicFile(m, payload) : null), [m, payload, tune]);
  const { url: tuneUrl, error: tuneError } = useFileUrl(tuneFile, { enabled: Boolean(tuneFile) });
  const tuneSrc = tune ? (tune.s === "apple" ? streamUrl(tune.id) : tuneUrl) : null;
  const tuneStart = tune?.s === "apple" ? Math.max(0, Number(tune.start) || 0) : 0;
  const tuneLink = tune?.s === "apple" ? songLink(tune.link) : null;
  const tuneLength = tune ? Math.min(MAX_TUNE_SEC, Math.max(1, Number(tune.dur) || 15)) : 0;

  const [seen, setSeen] = useState(false); // the picture or words are there
  const [heard, setHeard] = useState(false); // the music can play, or there's none, or it isn't coming
  useEffect(() => {
    if (payload && m.kind === "text") setSeen(true);
  }, [payload, m.kind]);
  useEffect(() => {
    if (!payload) return;
    if (!tune || tuneError) return setHeard(true);
    const t = setTimeout(() => setHeard(true), WAIT_TUNE_MS);
    return () => clearTimeout(t);
  }, [payload, tune, tuneError]);
  const told = useRef(false);
  useEffect(() => {
    if (told.current) return;
    if (failed) ready.current({}); // a broken one shows its notice for the usual time
    else if (seen && heard) ready.current({ music: Boolean(tune), length: tune ? tuneLength * 1000 : null });
    else return;
    told.current = true;
  }, [failed, seen, heard, tune, tuneLength]);

  const tuneEl = tuneSrc && (
    <>
      <audio
        ref={(el) => {
          if (el) audio.current = el;
          else if (audio.current?.dataset.moment === m._id) audio.current = null;
        }}
        data-moment={m._id}
        data-start={tuneStart}
        src={tuneSrc}
        preload="auto"
        muted={muted}
        onLoadedMetadata={(e) => {
          if (tuneStart) e.currentTarget.currentTime = tuneStart;
        }}
        onCanPlay={(e) => Math.abs(e.currentTarget.currentTime - tuneStart) < 1.5 && setHeard(true)}
        onSeeked={(e) => e.currentTarget.readyState >= 3 && setHeard(true)}
        onTimeUpdate={(e) => {
          const a = e.currentTarget;
          if (m.kind === "video" && a.currentTime >= tuneStart + tuneLength - 0.05) a.currentTime = tuneStart;
        }}
        onEnded={(e) => {
          if (m.kind !== "video") return; // a photo's or words' music ends with them
          const a = e.currentTarget;
          a.currentTime = tuneStart;
          a.play().catch(() => {});
        }}
        onError={() => setHeard(true)}
      />
      <p className="mv-music">
        <Music size={14} aria-hidden="true" />
        <span>
          {tune.title}
          {tune.artist && <small> · {tune.artist}</small>}
        </span>
        {tuneLink && (
          <a className="mv-music-link" href={tuneLink} target="_blank" rel="noreferrer" onPointerDown={(e) => e.stopPropagation()} onClick={(e) => e.stopPropagation()}>
            Apple Music
          </a>
        )}
      </p>
    </>
  );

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
        {tuneEl}
      </div>
    );
  }
  return (
    <div className="mv-media">
      {m.kind === "image" ? (
        <>
          <img className="mv-blur" src={url} alt="" aria-hidden="true" draggable="false" />
          <img src={url} alt={payload.c || "Photo"} draggable="false" onLoad={() => setSeen(true)} onError={() => setSeen(true)} />
        </>
      ) : (
        <>
          {/* Hidden until its first frame is in, so nothing else shows in its place. */}
          <video ref={video} className={seen ? "" : "is-waiting"} src={url} poster={NO_POSTER} playsInline muted={muted || Boolean(tune)} preload="auto" onLoadedData={() => setSeen(true)} onEnded={onEnded} />
          {!seen && <span className="mv-spinner mv-wait" aria-label="Loading" />}
        </>
      )}
      {payload.c && <p className="mv-caption">{payload.c}</p>}
      {tuneEl}
    </div>
  );
}

const QUICK = ["❤️", "😂", "😮", "😢", "👏", "🔥"];

/** Say something to the moment's owner: words, a quick emoji or a heart. Only they see it. */
function CommentBar({ m, owner, onActive, onMessage }) {
  const [text, setText] = useState("");
  const [focused, setFocused] = useState(false);
  const [sending, setSending] = useState(false);
  const [sent, setSent] = useState(false);
  const field = useRef(null);
  const active = focused || text.length > 0;
  useEffect(() => {
    onActive(active);
    return () => onActive(false);
  }, [active, onActive]);

  async function send(words) {
    const t = words.trim();
    if (!t || sending) return;
    setSending(true);
    try {
      await useMoments.getState().comment(m, t);
      setText("");
      setSent(true);
      field.current?.blur();
      setTimeout(() => setSent(false), 1800);
    } catch (err) {
      toast.error("Couldn't send the comment", err.message);
    } finally {
      setSending(false);
    }
  }

  const keep = (e) => e.preventDefault(); // tapping these keeps the keyboard open
  return (
    <div className={`mv-comment ${sent ? "is-sent" : ""}`}>
      {focused && (
        <div className="mv-quick" role="group" aria-label="Quick reactions">
          {QUICK.map((q) => (
            <button key={q} onMouseDown={keep} onClick={() => send(q)} disabled={sending}>
              {q}
            </button>
          ))}
        </div>
      )}
      <div className="mv-comment-row">
        <input
          ref={field}
          className="mv-input"
          value={text}
          maxLength={500}
          onChange={(e) => setText(e.target.value)}
          onFocus={() => setFocused(true)}
          onBlur={() => setTimeout(() => setFocused(false), 150)}
          onKeyDown={(e) => e.key === "Enter" && send(text)}
          placeholder={sent ? `Sent to ${first(owner)}` : `Comment to ${first(owner)}…`}
          aria-label={`Comment to ${owner.displayName}`}
          enterKeyHint="send"
        />
        {text.trim() ? (
          <button className="mv-round is-send" onMouseDown={keep} onClick={() => send(text)} disabled={sending} aria-label="Send comment">
            <SendHorizontal size={19} />
          </button>
        ) : (
          <>
            <button className="mv-round is-heart" onClick={() => send("❤️")} disabled={sending} aria-label="Send a heart" title="Send a heart">
              <Heart size={20} />
            </button>
            <button className="mv-round" onClick={onMessage} aria-label={`Message ${owner.displayName}`} title={`Message ${first(owner)}`}>
              <MessageCircle size={19} />
            </button>
          </>
        )}
      </div>
    </div>
  );
}

/** Who saw my moment and what they said, latest first; both grow while open. */
function ActivitySheet({ moment, tab, onTab, onClose }) {
  const views = useMoments((s) => s.views[moment._id]);
  const comments = useMoments((s) => s.comments[moment._id]);
  const [error, setError] = useState(null);
  useEffect(() => {
    setError(null);
    const load = tab === "views" ? useMoments.getState().loadViews : useMoments.getState().loadComments;
    load(moment._id).catch((err) => setError(err.message));
  }, [moment._id, tab]);
  const list = tab === "views" ? views : comments;
  return (
    <div className="mv-sheet" role="region" aria-label="Views and comments">
      <div className="mv-sheet-head">
        <div className="mv-tabs" role="tablist">
          <button role="tab" aria-selected={tab === "views"} onClick={() => onTab("views")}>
            <Eye size={16} /> {plural(moment.viewCount ?? 0, "view")}
          </button>
          <button role="tab" aria-selected={tab === "comments"} onClick={() => onTab("comments")}>
            <MessageCircle size={16} /> {plural(moment.commentCount ?? 0, "comment")}
          </button>
        </div>
        <button className="icon-btn" onClick={onClose} aria-label="Close the list">
          <X size={19} />
        </button>
      </div>
      {error ? (
        <p className="mv-sheet-note">{error}</p>
      ) : !list ? (
        <p className="mv-sheet-note">Loading…</p>
      ) : !list.length ? (
        <p className="mv-sheet-note">{tab === "views" ? "No one has seen it yet." : "No comments yet. Only you see what people say here."}</p>
      ) : (
        <ul>
          {tab === "views"
            ? list.map((v) => (
                <li key={v.user._id}>
                  <UserAvatar user={v.user} size={38} />
                  <span>
                    <strong>{v.user.displayName}</strong>
                    <time dateTime={v.at}>{formatRelative(v.at)}</time>
                  </span>
                </li>
              ))
            : list.map((c) => <CommentItem key={c._id} m={moment} c={c} />)}
        </ul>
      )}
    </div>
  );
}

function CommentItem({ m, c }) {
  const [text, setText] = useState(null);
  useEffect(() => {
    let live = true;
    openMomentComment(m, c).then(
      (t) => live && setText(t),
      () => live && setText(false),
    );
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [c._id]);
  return (
    <li className="mv-said">
      <UserAvatar user={c.user} size={38} />
      <span>
        <strong>
          {c.user.displayName} <time dateTime={c.at}>{formatRelative(c.at)}</time>
        </strong>
        <q className={text === false ? "is-broken" : ""}>{text === null ? "…" : text === false ? "This comment can't be opened" : text}</q>
      </span>
    </li>
  );
}
