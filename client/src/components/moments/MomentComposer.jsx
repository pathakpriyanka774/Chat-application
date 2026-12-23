import { ImagePlus, Music, SendHorizontal, Type, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useSide } from "../../lib/access";
import { formatBytes, plural } from "../../lib/format";
import { useClip } from "../../lib/music";
import { MAX_BYTES, MAX_VIDEO_SEC, useMoments } from "../../store/moments";
import { toast } from "../../store/toast";
import { BACKGROUNDS, MAX_CAPTION, MAX_TEXT, textSize } from "./backgrounds";
import { MusicPicker } from "./MusicPicker";

export function MomentComposer() {
  const composing = useMoments((s) => s.composing);
  return composing ? <Composer start={composing} /> : null;
}

const videoLength = (url) =>
  new Promise((resolve) => {
    const v = document.createElement("video");
    v.preload = "metadata";
    v.onloadedmetadata = () => resolve(v.duration);
    v.onerror = () => resolve(NaN);
    v.src = url;
  });

/** Words on a colour, or a photo or video with a caption. Tools at the top, one round send button. */
function Composer({ start }) {
  const side = useSide();
  const dialog = useRef(null);
  const input = useRef(null);
  const abort = useRef(null);
  const [mode, setMode] = useState("text");
  const [text, setText] = useState("");
  const [bg, setBg] = useState(() => Math.floor(Math.random() * BACKGROUNDS.length));
  const [media, setMedia] = useState(null); // { file, url, kind }
  const [caption, setCaption] = useState("");
  const [progress, setProgress] = useState(null); // null, or 0..1 while sharing
  const [music, setMusic] = useState(null); // see MusicPicker.jsx
  const [picking, setPicking] = useState(false); // the music picker is open
  const busy = progress !== null;
  const canHaveMusic = mode === "text" || media?.kind === "image"; // a video has its own sound

  useEffect(() => {
    dialog.current.showModal();
    if (start === "media") input.current.click(); // still part of the tap that opened it
    return () => abort.current?.abort();
  }, []);
  useEffect(() => () => media && URL.revokeObjectURL(media.url), [media]);
  const songUrl = music?.source === "song" ? music.src : null; // the same song with another part keeps its file
  useEffect(() => () => songUrl && URL.revokeObjectURL(songUrl), [songUrl]);
  // The chosen part plays over and over while composing, as it will for everyone.
  useClip(canHaveMusic && music ? music.src : null, music?.start ?? 0, music?.length ?? 0, !picking && !busy);

  const close = () => useMoments.getState().compose(false);

  async function pick(file) {
    if (!file) return;
    const kind = file.type.startsWith("video/") ? "video" : file.type.startsWith("image/") ? "image" : null;
    if (!kind) return toast.error("That's not a photo or video", "Moments can be a photo, a video or some words.");
    if (file.size > MAX_BYTES) return toast.error(`${file.name} is too large`, `Moments can be up to ${formatBytes(MAX_BYTES)}.`);
    const url = URL.createObjectURL(file);
    if (kind === "video" && (await videoLength(url)) > MAX_VIDEO_SEC + 0.5) {
      URL.revokeObjectURL(url);
      return toast.error("That video is too long", `Moments can be up to ${MAX_VIDEO_SEC} seconds. Trim it and try again.`);
    }
    setMedia({ file, url, kind });
    setMode("media");
  }

  const words = text.trim();
  const canShare = !busy && (mode === "text" ? words.length > 0 : Boolean(media));

  async function share() {
    if (!canShare) return;
    abort.current = new AbortController();
    setProgress(0);
    try {
      const { audience } = await useMoments.getState().share({
        side,
        kind: mode === "text" ? "text" : media.kind,
        file: media?.file,
        text: words,
        bg,
        caption: caption.trim(),
        music: canHaveMusic ? music : null,
        onProgress: (p) => setProgress(p * 0.95),
        signal: abort.current.signal,
      });
      toast.success("Moment shared", audience ? `${plural(audience, "person", "people")} can see it.` : "Only you can see it until you chat with someone.");
      close();
    } catch (err) {
      setProgress(null);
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
            {canHaveMusic && (
              <button
                className={`mc-tool ${music ? "is-on" : ""}`}
                onClick={() => setPicking(true)}
                aria-label={music ? `Music: ${music.title}. Change` : "Add music"}
                title="Music"
                disabled={busy}
              >
                <Music size={19} />
              </button>
            )}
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

        {canHaveMusic && music && (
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
            <div className="mc-media">{media.kind === "image" ? <img src={media.url} alt="" /> : <video src={media.url} autoPlay muted loop playsInline />}</div>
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
