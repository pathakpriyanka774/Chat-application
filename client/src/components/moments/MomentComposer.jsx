import { ImagePlus, Type, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { api } from "../../lib/api";
import { orgIdOf, useSide } from "../../lib/access";
import { formatBytes, plural } from "../../lib/format";
import { useAuth } from "../../store/auth";
import { MAX_BYTES, MAX_VIDEO_SEC, useMoments } from "../../store/moments";
import { toast } from "../../store/toast";
import { BACKGROUNDS, MAX_CAPTION, MAX_TEXT, textSize } from "./backgrounds";

export function MomentComposer() {
  const composing = useMoments((s) => s.composing);
  return composing ? <Composer /> : null;
}

const videoLength = (url) =>
  new Promise((resolve) => {
    const v = document.createElement("video");
    v.preload = "metadata";
    v.onloadedmetadata = () => resolve(v.duration);
    v.onerror = () => resolve(NaN);
    v.src = url;
  });

/** Words on a colour, or a photo or video with a caption, for a day. */
function Composer() {
  const user = useAuth((s) => s.user);
  const side = useSide();
  const dialog = useRef(null);
  const input = useRef(null);
  const abort = useRef(null);
  const [mode, setMode] = useState("text");
  const [text, setText] = useState("");
  const [bg, setBg] = useState(() => Math.floor(Math.random() * BACKGROUNDS.length));
  const [media, setMedia] = useState(null); // { file, url, kind }
  const [caption, setCaption] = useState("");
  const [audience, setAudience] = useState(null); // how many will see it; -1 unknown
  const [progress, setProgress] = useState(null); // null, or 0..1 while sharing
  const busy = progress !== null;

  useEffect(() => {
    dialog.current.showModal();
    api(`/moments/audience?side=${side}`).then(
      (r) => setAudience(r.users.length),
      () => setAudience(-1),
    );
    return () => abort.current?.abort();
  }, [side]);
  useEffect(() => () => media && URL.revokeObjectURL(media.url), [media]);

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
      const { audience: n } = await useMoments.getState().share({
        side,
        kind: mode === "text" ? "text" : media.kind,
        file: media?.file,
        text: words,
        bg,
        caption: caption.trim(),
        onProgress: (p) => setProgress(p * 0.95),
        signal: abort.current.signal,
      });
      toast.success("Moment shared", n ? `${plural(n, "person", "people")} can see it for 24 hours.` : "Only you can see it until you chat with someone.");
      close();
    } catch (err) {
      setProgress(null);
      if (err.name !== "AbortError") toast.error("Couldn't share the moment", err.message);
    }
  }

  const where = side === "org" && orgIdOf(user) ? ` in ${user.organization.name}` : "";
  const hint =
    audience === null
      ? "Checking who'll see it…"
      : audience === 0
        ? "No one will see it yet: moments go to the people you've chatted with."
        : audience > 0
          ? `Shown for 24 hours to the ${plural(audience, "person", "people")} you chat with${where}, then deleted.`
          : "Shown for 24 hours to the people you chat with, then deleted.";

  return (
    <dialog
      ref={dialog}
      className="moment-composer"
      aria-label="Share a moment"
      onCancel={(e) => {
        e.preventDefault();
        close();
      }}
      onClick={(e) => e.target === dialog.current && !busy && close()}
    >
      <div className={`mc-stage ${mode === "text" ? "is-text" : ""}`} style={mode === "text" ? { background: BACKGROUNDS[bg].css } : undefined}>
        <div className="mc-head">
          <button className="mv-btn" onClick={close} aria-label="Close">
            <X size={22} />
          </button>
          <strong>New moment</strong>
          {mode === "media" && media && (
            <button className="mc-replace" onClick={() => input.current.click()} disabled={busy}>
              Replace
            </button>
          )}
        </div>

        {mode === "text" ? (
          <>
            <textarea
              className="mc-text"
              value={text}
              onChange={(e) => setText(e.target.value.slice(0, MAX_TEXT))}
              onKeyDown={(e) => e.key === "Enter" && (e.ctrlKey || e.metaKey) && share()}
              placeholder="Say something"
              aria-label="Your moment"
              style={{ fontSize: textSize(text) }}
              autoFocus
              disabled={busy}
            />
            <div className="mc-swatches" role="radiogroup" aria-label="Background">
              {BACKGROUNDS.map((b, i) => (
                <button
                  key={b.name}
                  role="radio"
                  aria-checked={bg === i}
                  aria-label={b.name}
                  title={b.name}
                  style={{ background: b.css }}
                  onClick={() => setBg(i)}
                  disabled={busy}
                />
              ))}
            </div>
          </>
        ) : media ? (
          <>
            <div className="mc-media">{media.kind === "image" ? <img src={media.url} alt="" /> : <video src={media.url} autoPlay muted loop playsInline />}</div>
            <input
              className="mc-caption"
              value={caption}
              onChange={(e) => setCaption(e.target.value.slice(0, MAX_CAPTION))}
              onKeyDown={(e) => e.key === "Enter" && share()}
              placeholder="Add a caption"
              aria-label="Caption"
              disabled={busy}
            />
          </>
        ) : (
          <button className="mc-pick" onClick={() => input.current.click()}>
            <ImagePlus size={34} />
            <strong>Choose a photo or video</strong>
            <span>Videos up to {MAX_VIDEO_SEC} seconds</span>
          </button>
        )}
        {busy && <span className="mc-progress" style={{ "--p": progress }} aria-hidden="true" />}
      </div>

      <div className="mc-bar">
        <div className="segmented" role="tablist" aria-label="Kind of moment">
          <button role="tab" aria-selected={mode === "text"} onClick={() => setMode("text")} disabled={busy}>
            <Type size={16} /> Text
          </button>
          <button role="tab" aria-selected={mode === "media"} onClick={() => (media ? setMode("media") : input.current.click())} disabled={busy}>
            <ImagePlus size={16} /> {media ? "Photo or video" : "Add photo or video"}
          </button>
        </div>
        <p className="mc-hint">{hint}</p>
        <button className="btn btn-primary" onClick={share} disabled={!canShare}>
          {busy ? `Sharing ${Math.round(progress * 100)}%` : "Share moment"}
        </button>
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
      />
    </dialog>
  );
}
