import { ChevronLeft, FileAudio, Music, Search, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { deviceMusic } from "../../lib/device-music";
import { ANDROID } from "../../lib/platform";
import { CLIP_SEC, clipLength, coverUrl, patternOf, peaksOf, readSong, searchMusic, songLink, streamUrl, timeLabel, titleOf, useClip } from "../../lib/music";

/**
 * What a moment's music is while composing:
 * { source: "library" | "song", title, artist, cover, duration, start, length, src, bars,
 *   track (library) or buffer (song) }. `src` plays it here: the library's stream, or the song file.
 */
export const libraryMusic = (track, want) => ({
  source: "library",
  track,
  title: track.title,
  artist: track.artist,
  cover: coverUrl(track.cover),
  link: songLink(track.link),
  duration: track.duration,
  start: 0,
  length: clipLength(track.duration, want),
  src: streamUrl(track.id),
  bars: patternOf(track.id),
});

/**
 * Pick music for a moment, then the part of it that plays: `want` seconds of it (or all of it,
 * when it's shorter). Lives inside the composer.
 */
export function MusicPicker({ initial, want = CLIP_SEC, onDone, onClose }) {
  const [choice, setChoice] = useState(initial);
  const [tab, setTab] = useState(initial?.source === "song" ? "song" : "library");
  const back = () => {
    if (choice?.source === "song" && choice.src !== initial?.src) URL.revokeObjectURL(choice.src); // a song picked and not kept
    setChoice(null);
  };
  return (
    <div className="mc-music" role="dialog" aria-label="Add music">
      {choice ? (
        <Trimmer key={choice.src} choice={choice} onBack={back} onDone={onDone} />
      ) : (
        <>
          <div className="mm-head">
            <button className="mm-icon" onClick={onClose} aria-label="Close">
              <X size={20} />
            </button>
            <h2>Add music</h2>
          </div>
          <div className="mm-tabs" role="tablist">
            <button role="tab" aria-selected={tab === "library"} onClick={() => setTab("library")}>
              Library
            </button>
            <button role="tab" aria-selected={tab === "song"} onClick={() => setTab("song")}>
              Your music
            </button>
          </div>
          {tab === "library" ? <Library onPick={(t) => setChoice(libraryMusic(t, want))} onYours={() => setTab("song")} /> : <YourMusic want={want} onPick={setChoice} />}
        </>
      )}
    </div>
  );
}

function Library({ onPick, onYours }) {
  const [q, setQ] = useState("");
  const [state, setState] = useState({ loading: true, tracks: [], error: null });
  useEffect(() => {
    const ctl = new AbortController();
    setState((s) => ({ ...s, loading: true }));
    const t = setTimeout(
      () =>
        searchMusic(q, ctl.signal).then(
          (tracks) => setState({ loading: false, tracks, error: null }),
          (error) => error.name !== "AbortError" && setState({ loading: false, tracks: [], error }),
        ),
      q.trim() ? 350 : 0,
    );
    return () => {
      clearTimeout(t);
      ctl.abort();
    };
  }, [q]);

  return (
    <>
      <label className="mm-search">
        <Search size={17} aria-hidden="true" />
        <input value={q} onChange={(e) => setQ(e.target.value.slice(0, 80))} placeholder="Search songs or artists" aria-label="Search music" enterKeyHint="search" />
      </label>
      <div className="mm-list">
        {state.error ? (
          <div className="mm-note">
            <p>{state.error.message}</p>
            <button className="btn btn-ghost" onClick={onYours}>
              Use a song of yours
            </button>
          </div>
        ) : state.loading && !state.tracks.length ? (
          <div className="mm-note">
            <span className="mm-spinner" aria-label="Loading" />
          </div>
        ) : !state.tracks.length ? (
          <div className="mm-note">
            <p>No songs for “{q.trim()}”.</p>
          </div>
        ) : (
          <>
            {!q.trim() && <p className="mm-label">Top songs right now</p>}
            {state.tracks.map((t) => (
              <button key={t.id} className="mm-track" onClick={() => onPick(t)}>
                <Cover url={coverUrl(t.cover)} />
                <span className="mm-track-text">
                  <strong>
                    {t.title}
                    {t.explicit && (
                      <span className="mm-explicit" title="Explicit" aria-label="Explicit">
                        E
                      </span>
                    )}
                  </strong>
                  <small>{t.artist}</small>
                </span>
              </button>
            ))}
          </>
        )}
      </div>
      {!state.error && <p className="mm-credit">Songs and 30-second previews from Apple Music.</p>}
    </>
  );
}

function Cover({ url }) {
  return url ? <img className="mm-cover" src={url} alt="" loading="lazy" /> : <span className="mm-cover is-empty" aria-hidden="true"><Music size={18} /></span>;
}

function YourMusic({ want, onPick }) {
  const input = useRef(null);
  const [reading, setReading] = useState(false);
  const [error, setError] = useState(null);
  async function pick(file, song) {
    if (!file) return;
    setError(null);
    setReading(song?.id ?? true);
    try {
      const buffer = await readSong(file);
      onPick({
        source: "song",
        buffer,
        title: song?.title || titleOf(file.name),
        artist: song?.artist || "",
        cover: null,
        duration: buffer.duration,
        start: 0,
        length: clipLength(buffer.duration, want),
        src: URL.createObjectURL(file),
        bars: peaksOf(buffer),
      });
    } catch (err) {
      setError(err.message);
      setReading(false);
    }
  }
  const chooser = (
    <input
      ref={input}
      type="file"
      accept="audio/*"
      hidden
      onChange={(e) => {
        pick(e.target.files[0]);
        e.target.value = "";
      }}
    />
  );
  // The Android app lists the phone's songs, like a music app; elsewhere, a file chooser.
  if (deviceMusic.list) {
    return (
      <>
        <PhoneSongs want={want} reading={reading} error={error} onChooseFile={() => input.current.click()} onPick={async (song) => {
          setError(null);
          setReading(song.id);
          try {
            await pick(await deviceMusic.open(song), song);
          } catch (err) {
            setError(err.message || "That song can't be opened.");
            setReading(false);
          }
        }} />
        {chooser}
      </>
    );
  }
  return (
    <div className="mm-list">
      <div className="mm-note">
        <FileAudio size={30} aria-hidden="true" />
        <p>
          Use a song from your {ANDROID ? "phone" : "device"}. Only the {Math.round(want)} seconds you choose are shared.
        </p>
        {error && <p className="mm-error">{error}</p>}
        <button className="btn btn-primary" onClick={() => input.current.click()} disabled={reading}>
          {reading ? "Reading the song…" : "Choose a song"}
        </button>
      </div>
      {chooser}
    </div>
  );
}

/** The songs on the phone (Android): search them, tap one. */
function PhoneSongs({ want, reading, error, onPick, onChooseFile }) {
  const [state, setState] = useState({ loading: true, songs: [], denied: false, error: null });
  const [q, setQ] = useState("");
  const load = () => {
    setState((s) => ({ ...s, loading: true }));
    deviceMusic.list().then(
      (songs) => setState({ loading: false, songs, denied: false, error: null }),
      (err) => setState({ loading: false, songs: [], denied: Boolean(err?.denied), error: err?.message || "Your songs can't be read." }),
    );
  };
  useEffect(load, []);
  const shown = useMemo(() => {
    const words = q.trim().toLowerCase().split(/\s+/).filter(Boolean);
    return words.length ? state.songs.filter((s) => words.every((w) => `${s.title} ${s.artist}`.toLowerCase().includes(w))) : state.songs;
  }, [q, state.songs]);

  if (state.loading) {
    return (
      <div className="mm-list">
        <div className="mm-note">
          <span className="mm-spinner" aria-label="Loading" />
        </div>
      </div>
    );
  }
  if (state.error || !state.songs.length) {
    return (
      <div className="mm-list">
        <div className="mm-note">
          <FileAudio size={30} aria-hidden="true" />
          <p>
            {state.denied
              ? "ChitChat needs your permission to show the songs on your phone."
              : state.error || "No songs on this phone yet."}
          </p>
          {state.denied && (
            <button className="btn btn-primary" onClick={load}>
              Allow
            </button>
          )}
          <button className="btn btn-ghost" onClick={onChooseFile}>
            Choose a file instead
          </button>
        </div>
      </div>
    );
  }
  return (
    <>
      <label className="mm-search">
        <Search size={17} aria-hidden="true" />
        <input value={q} onChange={(e) => setQ(e.target.value.slice(0, 80))} placeholder="Search your songs" aria-label="Search your songs" enterKeyHint="search" />
      </label>
      <div className="mm-list">
        {error && <p className="mm-error mm-error-top">{error}</p>}
        {!shown.length ? (
          <div className="mm-note">
            <p>No songs for “{q.trim()}”.</p>
          </div>
        ) : (
          shown.map((s) => (
            <button key={s.id} className="mm-track" onClick={() => onPick(s)} disabled={Boolean(reading)}>
              <span className="mm-cover is-empty" aria-hidden="true">
                {reading === s.id ? <span className="mm-spinner is-small" /> : <Music size={18} />}
              </span>
              <span className="mm-track-text">
                <strong>{s.title}</strong>
                <small>{s.artist}</small>
              </span>
              <small className="mm-time">{timeLabel(s.duration)}</small>
            </button>
          ))
        )}
      </div>
      <p className="mm-credit">Only the {Math.round(want)} seconds you choose are shared.</p>
    </>
  );
}

/** Slide the highlighted part along the song; it plays over and over meanwhile. */
function Trimmer({ choice, onBack, onDone }) {
  const [start, setStart] = useState(choice.start);
  const [dragging, setDragging] = useState(false);
  const strip = useRef(null);
  const drag = useRef(null);
  const { duration, length } = choice;
  const max = Math.max(0, duration - length);
  const clamp = (t) => Math.min(max, Math.max(0, t));
  useClip(choice.src, start, length, !dragging);

  const timeAt = (x) => {
    const r = strip.current.getBoundingClientRect();
    return ((x - r.left) / r.width) * duration;
  };
  const down = (e) => {
    if (!max) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    const t = timeAt(e.clientX);
    const offset = t >= start && t <= start + length ? t - start : length / 2; // holding the part moves it; elsewhere it jumps there
    drag.current = { id: e.pointerId, offset };
    setStart(clamp(t - offset));
    setDragging(true);
  };
  const move = (e) => drag.current?.id === e.pointerId && setStart(clamp(timeAt(e.clientX) - drag.current.offset));
  const up = (e) => {
    if (drag.current?.id !== e.pointerId) return;
    drag.current = null;
    setDragging(false);
  };
  const key = (e) => {
    const step = { ArrowLeft: -1, ArrowRight: 1, PageDown: -10, PageUp: 10 }[e.key];
    if (step === undefined) return;
    e.preventDefault();
    setStart((s) => clamp(s + step));
  };

  const n = choice.bars.length;
  return (
    <>
      <div className="mm-head">
        <button className="mm-icon" onClick={onBack} aria-label="Choose other music">
          <ChevronLeft size={22} />
        </button>
        <h2>Choose the part</h2>
      </div>
      <div className="mm-trim">
        <Cover url={choice.cover} />
        <p className="mm-now">
          <strong>{choice.title}</strong>
          {choice.artist && <small>{choice.artist}</small>}
        </p>
        <div
          ref={strip}
          className={`mm-strip ${max ? "" : "is-whole"}`}
          role="slider"
          tabIndex={0}
          aria-label="Part of the song that plays"
          aria-valuemin={0}
          aria-valuemax={Math.round(max)}
          aria-valuenow={Math.round(start)}
          aria-valuetext={`${timeLabel(start)} to ${timeLabel(start + length)}`}
          onPointerDown={down}
          onPointerMove={move}
          onPointerUp={up}
          onPointerCancel={up}
          onKeyDown={key}
        >
          {choice.bars.map((h, i) => {
            const t = ((i + 0.5) / n) * duration;
            return <i key={i} className={t >= start && t <= start + length ? "on" : ""} style={{ height: `${Math.round(h * 100)}%` }} />;
          })}
          <span className="mm-window" style={{ left: `${(start / duration) * 100}%`, width: `${(length / duration) * 100}%` }} />
        </div>
        <p className="mm-range">
          {timeLabel(start)} – {timeLabel(start + length)}
          <small> of {timeLabel(duration)}</small>
        </p>
        {max > 0 && <p className="mm-hint">Slide to choose which {Math.round(length)} seconds play.</p>}
        <button className="btn btn-primary mm-done" onClick={() => onDone({ ...choice, start })}>
          Use this part
        </button>
      </div>
    </>
  );
}
