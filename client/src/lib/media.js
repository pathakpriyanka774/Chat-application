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

/** Short gentle "ding" for incoming messages, synthesised (no audio asset to download). */
let audioCtx;
export function playPing() {
  try {
    audioCtx ||= new (window.AudioContext || window.webkitAudioContext)();
    const t = audioCtx.currentTime;
    const osc = audioCtx.createOscillator();
    const gain = audioCtx.createGain();
    osc.type = "sine";
    osc.frequency.setValueAtTime(880, t);
    osc.frequency.exponentialRampToValueAtTime(1320, t + 0.08);
    gain.gain.setValueAtTime(0.0001, t);
    gain.gain.exponentialRampToValueAtTime(0.08, t + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.35);
    osc.connect(gain).connect(audioCtx.destination);
    osc.start(t);
    osc.stop(t + 0.4);
  } catch {
    /* audio not available */
  }
}
