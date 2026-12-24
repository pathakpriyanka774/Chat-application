/**
 * Videos for moments, edited on the device before they're encrypted and sent: the part the
 * person chose is cut out and, when it needs to be, made smaller (at most 720p, a bitrate that
 * keeps it under the size limit). Uses the browser's own video encoder (WebCodecs) through
 * Mediabunny, which is loaded only when a video is picked.
 */

const SHORT_SIDE = 720; // the shorter side of an edited video, at most
const TOP_VIDEO_BITRATE = 2_500_000;
const AUDIO_BITRATE = 96_000;
const SIZE_MARGIN = 0.85; // encoders overshoot a little: aim under the limit
const MIN_PART_SEC = 1;

export const MIN_VIDEO_PART = MIN_PART_SEC;

const load = () => import("mediabunny");

const even = (n) => Math.max(2, Math.round(n / 2) * 2);

function cancelled() {
  return new DOMException("The video wasn't prepared", "AbortError");
}

/**
 * The video to post: [start, end) of `file`, under `maxBytes`, with or without its own sound.
 * Returns `file` itself when it's already right. `onProgress` gets 0..1. Throws with a message
 * for people.
 */
export async function cutVideo(file, { start, end, duration, keepSound, maxBytes, onProgress = () => {}, signal }) {
  const whole = start <= 0.05 && end >= duration - 0.05;
  if (whole && keepSound && file.size <= maxBytes) return file;

  const mb = await load();
  if (signal?.aborted) throw cancelled();
  const input = new mb.Input({ source: new mb.BlobSource(file), formats: mb.ALL_FORMATS });
  try {
    const track = await input.getPrimaryVideoTrack().catch(() => null);
    if (!track) throw new Error("That video can't be read. Try another one.");
    const hasSound = Boolean(await input.getPrimaryAudioTrack().catch(() => null));

    // Only the sound to take away: the video itself can be copied as it is, which is quick.
    if (whole && file.size <= maxBytes && hasSound) {
      const copied = await run(mb, input, { audio: { discard: true }, copy: { mode: "forced" } }, onProgress, signal).catch((err) => {
        if (err.name === "AbortError") throw err;
        return null;
      });
      if (copied && copied.size <= maxBytes) return copied;
    }
    if (whole && !hasSound && file.size <= maxBytes) return file;

    const length = Math.max(MIN_PART_SEC, end - start);
    const budget = (maxBytes * 8 * SIZE_MARGIN) / length; // bits a second for all of it
    const soundBits = keepSound && hasSound ? AUDIO_BITRATE : 0;
    const w = track.displayWidth;
    const h = track.displayHeight;
    const scale = Math.min(1, SHORT_SIDE / Math.min(w, h));
    const size = { width: even(w * scale), height: even(h * scale) };
    const codec = await mb.getFirstEncodableVideoCodec(["avc", "vp9", "av1", "hevc"], size).catch(() => null);

    if (codec) {
      let bits = Math.min(TOP_VIDEO_BITRATE, budget - soundBits);
      for (let attempt = 0; attempt < 2; attempt++) {
        const edited = await run(
          mb,
          input,
          {
            trim: { start, end },
            video: { ...size, fit: "fill", codec, quality: new mb.Quality({ bitrate: Math.max(250_000, Math.round(bits)) }), forceTranscode: true },
            audio: keepSound ? { quality: new mb.Quality({ bitrate: AUDIO_BITRATE }) } : { discard: true },
          },
          onProgress,
          signal,
        );
        if (edited.size <= maxBytes) return edited;
        bits *= (maxBytes / edited.size) * 0.8; // too big after all: once more, smaller
      }
      throw new Error("That part is still too large to post. Choose a shorter part.");
    }

    // No video encoder here (some older browsers): cut without re-encoding, from the key frame before the start.
    const copied = await run(mb, input, { trim: { start, end }, audio: keepSound ? {} : { discard: true }, copy: { mode: "forced" } }, onProgress, signal).catch((err) => {
      if (err.name === "AbortError") throw err;
      throw new Error("This browser can't edit videos. Try the Android app or Chrome, or pick a shorter video.");
    });
    if (copied.size <= maxBytes) return copied;
    throw new Error("This browser can't make that part smaller. Choose a shorter part, or try the Android app or Chrome.");
  } finally {
    input.dispose();
  }
}

async function run(mb, input, options, onProgress, signal) {
  const output = new mb.Output({ format: new mb.Mp4OutputFormat({ fastStart: "in-memory" }), target: new mb.BufferTarget() });
  const conversion = await mb.Conversion.init({ input, output, showWarnings: false, ...options });
  if (!conversion.isValid || conversion.discardedTracks.some((d) => d.track.type === "video")) {
    throw new Error("That video can't be edited here.");
  }
  conversion.onProgress = (p) => onProgress(Math.min(1, Math.max(0, p)));
  const stop = () => conversion.cancel();
  signal?.addEventListener("abort", stop, { once: true });
  try {
    await conversion.execute();
  } catch (err) {
    if (signal?.aborted) throw cancelled();
    throw err;
  } finally {
    signal?.removeEventListener("abort", stop);
  }
  if (signal?.aborted) throw cancelled();
  return new File([output.target.buffer], "moment.mp4", { type: "video/mp4" });
}

/**
 * Small pictures along a video for its trimming strip: `count` image URLs (blob: or data:),
 * oldest first. Uses the browser's decoder when it can, a hidden <video> otherwise. Never throws:
 * whatever can't be made is null.
 */
export async function filmstrip(file, url, duration, count, height = 96) {
  const times = Array.from({ length: count }, (_, i) => ((i + 0.5) / count) * duration);
  try {
    const mb = await load();
    const input = new mb.Input({ source: new mb.BlobSource(file), formats: mb.ALL_FORMATS });
    try {
      const track = await input.getPrimaryVideoTrack();
      if (!track || !(await track.canDecode())) throw new Error("can't decode");
      const sink = new mb.CanvasSink(track, { height });
      const out = [];
      for await (const wrapped of sink.canvasesAtTimestamps(times)) out.push(wrapped ? await pictureOf(wrapped.canvas) : null);
      if (out.some(Boolean)) return out;
    } finally {
      input.dispose();
    }
  } catch {
    // on to the <video> way
  }
  return framesFromElement(url, times, height);
}

async function pictureOf(canvas) {
  if ("toDataURL" in canvas) return canvas.toDataURL("image/jpeg", 0.7);
  const blob = await canvas.convertToBlob({ type: "image/jpeg", quality: 0.7 });
  return URL.createObjectURL(blob);
}

function framesFromElement(url, times, height) {
  return new Promise((resolve) => {
    const v = document.createElement("video");
    v.muted = true;
    v.preload = "auto";
    v.playsInline = true;
    const out = [];
    const canvas = document.createElement("canvas");
    let i = 0;
    const done = () => {
      v.removeAttribute("src");
      v.load();
      resolve(times.map((_, k) => out[k] ?? null));
    };
    const next = () => {
      if (i >= times.length) return done();
      v.currentTime = times[i];
    };
    v.onloadeddata = next;
    v.onseeked = () => {
      try {
        canvas.height = height;
        canvas.width = Math.max(1, Math.round((v.videoWidth / v.videoHeight) * height));
        canvas.getContext("2d").drawImage(v, 0, 0, canvas.width, canvas.height);
        out[i] = canvas.toDataURL("image/jpeg", 0.7);
      } catch {
        out[i] = null;
      }
      i++;
      next();
    };
    v.onerror = done;
    setTimeout(done, 15000); // never hold the strip up for long
    v.src = url;
  });
}
