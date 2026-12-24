import { ImagePlus, Music, SendHorizontal, Type, Volume2, VolumeX, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useSide } from "../../lib/access";
import { formatBytes, plural } from "../../lib/format";
import { NO_POSTER } from "../../lib/media";
import { CLIP_SEC, useClip } from "../../lib/music";
import { cutVideo, MIN_VIDEO_PART } from "../../lib/video-edit";
import { MAX_BYTES, MAX_VIDEO_SEC, useMoments } from "../../store/moments";
import { toast } from "../../store/toast";
import { BACKGROUNDS, MAX_CAPTION, MAX_TEXT, textSize } from "./backgrounds";
import { MusicPicker } from "./MusicPicker";
import { VideoTrimmer } from "./VideoTrimmer";

export function MomentComposer() {
  const composing = useMoments((s) => s.composing);
  return composing ? <Composer start={composing} /> : null;
}

/** A video's length in seconds (NaN when it can't be played). Recorded WebM files often say
 * "Infinity" until the end is looked for, so it's looked for. */
const videoLength = (url) =>
  new Promise((resolve) => {
    const v = document.createElement("video");
    v.preload = "metadata";
    v.muted = true;
    const done = (d) => {
      v.onloadedmetadata = v.ondurationchange = v.onerror = null;
      v.removeAttribute("src");
      v.load();
      resolve(d);
    };
    v.onloadedmetadata = () => {
      if (Number.isFinite(v.duration)) return done(v.duration);
      v.ondurationchange = () => Number.isFinite(v.duration) && done(v.duration);
      v.currentTime = 1e9;
    };
    v.onerror = () => done(NaN);
    setTimeout(() => done(Number.isFinite(v.duration) ? v.duration : NaN), 10000);
    v.src = url;
  });

/** Music fitted to how long it plays: the part keeps its place as far as it can. */
const fitMusic = (m, want) => {
  const length = Math.min(want, m.duration);
  const start = Math.min(m.start, Math.max(0, m.duration - length));
  return length === m.length && start === m.start ? m : { ...m, length, start };
};

/**
 * Words on a colour, or a photo or video with a caption. Tools at the top, one round send button.
 * A video of any length can be picked: the part to post (up to MAX_VIDEO_SEC) is chosen on a
 * strip of its frames and cut, and made smaller when it needs to be, on this device.
 */
function Composer({ start }) {
  const side = useSide();
  const dialog = useRef(null);
  const input = useRef(null);
  const abort = useRef(null);
  const [mode, setMode] = useState("text");
  const [text, setText] = useState("");
  const [bg, setBg] = useState(() => Math.floor(Math.random() * BACKGROUNDS.length));
  const [media, setMedia] = useState(null); // { file, url, kind, duration (videos) }
  const [part, setPart] = useState(null); // a video's part to post: { start, end } in seconds
  const [sound, setSound] = useState(true); // a video keeps its own sound
  const [preparing, setPreparing] = useState(false); // the video is being cut before it's sent
  const preview = useRef(null);
  const [caption, setCaption] = useState("");
  const [progress, setProgress] = useState(null); // null, or 0..1 while sharing
  const [music, setMusic] = useState(null); // see MusicPicker.jsx
  const [picking, setPicking] = useState(false); // the music picker is open
  const busy = progress !== null;
  const isVideo = mode === "media" && media?.kind === "video";
  // Music plays 15 seconds on words or a photo; with a video, as long as the video's part.
  const musicWant = isVideo && part ? Math.max(MIN_VIDEO_PART, part.end - part.start) : CLIP_SEC;
  useEffect(() => setMusic((m) => (m ? fitMusic(m, musicWant) : m)), [musicWant]);

  useEffect(() => {
    dialog.current.showModal();
    if (start === "media") input.current.click(); // still part of the tap that opened it
    return () => abort.current?.abort();
  }, []);
  useEffect(() => () => media && URL.revokeObjectURL(media.url), [media]);
  const songUrl = music?.source === "song" ? music.src : null; // the same song with another part keeps its file
  useEffect(() => () => songUrl && URL.revokeObjectURL(songUrl), [songUrl]);
  // The chosen part plays over and over while composing, as it will for everyone.
  useClip(music ? music.src : null, music?.start ?? 0, music?.length ?? 0, !picking && !busy);

  const close = () => useMoments.getState().compose(false);

  async function pick(file) {
    if (!file) return;
    const kind = file.type.startsWith("video/") ? "video" : file.type.startsWith("image/") ? "image" : null;
    if (!kind) return toast.error("That's not a photo or video", "Moments can be a photo, a video or some words.");
    // A photo too large is refused; a video of any size or length is cut and made smaller here.
    if (kind === "image" && file.size > MAX_BYTES) return toast.error(`${file.name} is too large`, `Photos can be up to ${formatBytes(MAX_BYTES)}.`);
    const url = URL.createObjectURL(file);
    let duration = null;
    if (kind === "video") {
      duration = await videoLength(url);
      if (!Number.isFinite(duration) || duration < MIN_VIDEO_PART / 2) {
        URL.revokeObjectURL(url);
        return toast.error("That video can't be played", "Try another one, or record it again.");
      }
      setPart({ start: 0, end: Math.min(duration, MAX_VIDEO_SEC) });
      setSound(true);
    } else setPart(null);
    setMedia({ file, url, kind, duration });
    setMode("media");
  }

  const words = text.trim();
  const canShare = !busy && (mode === "text" ? words.length > 0 : Boolean(media));

  async function share() {
    if (!canShare) return;
    abort.current = new AbortController();
    const signal = abort.current.signal;
    setProgress(0);
    try {
      let file = media?.file;
      let sendFrom = 0; // how much of the progress ring cutting a video takes
      if (isVideo) {
        setPreparing(true);
        file = await cutVideo(media.file, {
          ...part,
          duration: media.duration,
          keepSound: sound && !music,
          maxBytes: MAX_BYTES,
          onProgress: (p) => setProgress(p * 0.6),
          signal,
        });
        setPreparing(false);
        sendFrom = file === media.file ? 0 : 0.6;
      }
      const { audience } = await useMoments.getState().share({
        side,
        kind: mode === "text" ? "text" : media.kind,
        file,
        text: words,
        bg,
        caption: caption.trim(),
        music,
        onProgress: (p) => setProgress(sendFrom + p * (0.95 - sendFrom)),
        signal,
      });
      toast.success("Moment shared", audience ? `${plural(audience, "person", "people")} can see it.` : "Only you can see it until you chat with someone.");
      close();
    } catch (err) {
      setProgress(null);
      setPreparing(false);
      if (err.name !== "AbortError") toast.error("Couldn't share the moment", err.message);
    }
  }

  const send = (
    <button
      className={`mc-send ${busy ? "is-busy" : ""}`}
      onClick={share}
      disabled={!canShare}
      aria-label={busy ? `Sharing, ${Math.round(progress * 100)}%` : "Share moment"}
      title="Share moment"
      style={busy ? { "--p": progress } : undefined}
    >
      <SendHorizontal size={22} />
    </button>
  );

  return (
    <dialog
      ref={dialog}
      className="moment-composer"
      aria-label="New moment"
      onCancel={(e) => {
        e.preventDefault();
        // The file input's "cancel" (picker dismissed) bubbles up here too: that's not a close.
        if (e.target !== dialog.current) return;
        if (picking) setPicking(false); // Escape or Back closes the music picker first
        else close();
      }}
      onClick={(e) => e.target === dialog.current && !busy && close()}
    >
      <div className={`mc-stage ${mode === "text" ? "is-text" : ""}`} style={mode === "text" ? { background: BACKGROUNDS[bg].css } : undefined}>
        <div className="mc-head">
          <button className="mc-tool" onClick={close} aria-label="Close">
            <X size={20} />
          </button>
          <span className="mc-tools">
            {mode === "text" ? (
              <button
                className="mc-tool mc-colour"
                onClick={() => setBg((b) => (b + 1) % BACKGROUNDS.length)}
                aria-label={`Background: ${BACKGROUNDS[bg].name}. Change`}
                title="Change colour"
                style={{ "--next": BACKGROUNDS[(bg + 1) % BACKGROUNDS.length].css }}
                disabled={busy}
              />
            ) : (
              <button className="mc-tool" onClick={() => setMode("text")} aria-label="Write instead" title="Write instead" disabled={busy}>
                <Type size={19} />
              </button>
            )}
            {isVideo && !music && (
              <button className="mc-tool" onClick={() => setSound((on) => !on)} aria-label={sound ? "Video sound on. Turn off" : "Video sound off. Turn on"} title={sound ? "Sound on" : "Sound off"} disabled={busy}>
                {sound ? <Volume2 size={19} /> : <VolumeX size={19} />}
              </button>
            )}
            <button
              className={`mc-tool ${music ? "is-on" : ""}`}
              onClick={() => setPicking(true)}
              aria-label={music ? `Music: ${music.title}. Change` : "Add music"}
              title="Music"
              disabled={busy}
            >
              <Music size={19} />
            </button>
            <button
              className="mc-tool"
              onClick={() => input.current.click()}
              aria-label={media ? "Choose another photo or video" : "Photo or video"}
              title="Photo or video"
              disabled={busy}
            >
              <ImagePlus size={19} />
            </button>
          </span>
        </div>

        {music && (
          <div className="mc-tune">
            <button className="mc-tune-name" onClick={() => setPicking(true)} disabled={busy} aria-label={`Music: ${music.title}. Choose another part`}>
              <Music size={15} aria-hidden="true" />
              <span>
                {music.title}
                {music.artist && <small> · {music.artist}</small>}
              </span>
            </button>
            <button className="mc-tune-off" onClick={() => setMusic(null)} disabled={busy} aria-label="Remove the music">
              <X size={15} />
            </button>
          </div>
        )}

        {mode === "text" ? (
          <>
            <textarea
              className="mc-text"
              value={text}
              onChange={(e) => setText(e.target.value.slice(0, MAX_TEXT))}
              onKeyDown={(e) => e.key === "Enter" && (e.ctrlKey || e.metaKey) && share()}
              placeholder="Type a moment"
              aria-label="Your moment"
              style={{ fontSize: textSize(text) }}
              autoFocus={start !== "media"}
              disabled={busy}
            />
            <div className="mc-foot">{send}</div>
          </>
        ) : (
          <>
            <div className="mc-media">
              {media.kind === "image" ? <img src={media.url} alt="" /> : <video ref={preview} src={media.url} poster={NO_POSTER} autoPlay muted={!sound || Boolean(music) || busy} playsInline />}
            </div>
            {isVideo && part && (
              <VideoTrimmer file={media.file} url={media.url} duration={media.duration} part={part} max={MAX_VIDEO_SEC} video={preview} onChange={setPart} disabled={busy} />
            )}
            {preparing && (
              <p className="mc-status" role="status">
                Getting your video ready… {Math.round((progress / 0.6) * 100)}%
              </p>
            )}
            <div className="mc-foot">
              <input
                className="mc-caption"
                value={caption}
                onChange={(e) => setCaption(e.target.value.slice(0, MAX_CAPTION))}
                onKeyDown={(e) => e.key === "Enter" && share()}
                placeholder="Add a caption"
                aria-label="Caption"
                disabled={busy}
              />
              {send}
            </div>
          </>
        )}
        {picking && (
          <MusicPicker
            initial={music}
            want={musicWant}
            onClose={() => setPicking(false)}
            onDone={(chosen) => {
              setMusic(chosen);
              setPicking(false);
            }}
          />
        )}
      </div>
      <input
        ref={input}
        type="file"
        accept="image/*,video/*"
        hidden
        onChange={(e) => {
          pick(e.target.files[0]);
          e.target.value = "";
        }}
        // Opened straight to the picker and nothing picked: they didn't want a moment after all.
        onCancel={() => start === "media" && !media && close()}
      />
    </dialog>
  );
}
