/** Read natural image size before upload, so bubbles reserve space (no layout shift). */
export function imageSize(file) {
  return new Promise((resolve) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      resolve({ width: img.naturalWidth, height: img.naturalHeight });
      URL.revokeObjectURL(url);
    };
    img.onerror = () => {
      resolve({});
      URL.revokeObjectURL(url);
    };
    img.src = url;
  });
}

/** A video's size, read before upload like an image's, so its bubble has its shape from the start. */
export function videoSize(file) {
  return new Promise((resolve) => {
    const url = URL.createObjectURL(file);
    const video = document.createElement("video");
    const done = (size) => {
      clearTimeout(timer);
      video.removeAttribute("src");
      URL.revokeObjectURL(url);
      resolve(size);
    };
    const timer = setTimeout(() => done({}), 5000);
    video.preload = "metadata";
    video.muted = true;
    video.onloadedmetadata = () => done(video.videoWidth ? { width: video.videoWidth, height: video.videoHeight } : {});
    video.onerror = () => done({});
    video.src = url;
  });
}

export const isVideoFile = (f) => /^video\//.test(f.type);

/** Decode recorded audio and reduce it to `bars` normalised peaks + exact duration. */
export async function analyseAudio(blob, bars = 48) {
  const Ctx = window.AudioContext || window.webkitAudioContext;
  const ctx = new Ctx();
  try {
    const buffer = await ctx.decodeAudioData(await blob.arrayBuffer());
    const data = buffer.getChannelData(0);
    const size = Math.max(1, Math.floor(data.length / bars));
    const peaks = [];
    for (let b = 0; b < bars; b++) {
      let max = 0;
      for (let i = b * size; i < Math.min(data.length, (b + 1) * size); i++) max = Math.max(max, Math.abs(data[i]));
      peaks.push(max);
    }
    const top = Math.max(...peaks) || 1;
    return {
      duration: buffer.duration,
      waveform: peaks.map((p) => +(0.08 + (p / top) * 0.92).toFixed(3)),
    };
  } catch {
    return { duration: 0, waveform: [] };
  } finally {
    ctx.close();
  }
}

export const isImageFile = (f) => /^image\/(jpeg|png|gif|webp|avif)$/.test(f.type);

/**
 * A clear 1×1 picture for <video poster>. Without a poster, Android's WebView paints its own grey
 * play-button picture in the frame until the first video frame arrives.
 */
export const NO_POSTER = "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7";
