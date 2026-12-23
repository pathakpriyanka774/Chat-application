/**
 * Notification sounds, synthesised with Web Audio (no files to download).
 *
 * Browsers only let a page make sound after the person has interacted with it, so the
 * audio context is created and resumed on the first click/tap/keypress (see unlockAudio)
 * and resumed again before every sound, e.g. after the tab was in the background.
 */

let ctx = null;
let master = null;
const lastPlayed = {};

function context() {
  if (ctx) return ctx;
  const Ctx = window.AudioContext || window.webkitAudioContext;
  if (!Ctx) return null;
  ctx = new Ctx();
  // A gentle compressor keeps overlapping notes from clipping.
  master = ctx.createDynamicsCompressor();
  master.threshold.value = -6; // only touch the peaks, so the chime keeps its shape
  master.knee.value = 6;
  master.ratio.value = 4;
  master.connect(ctx.destination);
  return ctx;
}

/** The shared audio context and its output, for the call tones (lib/ringtone.js). Null without Web Audio. */
export function audioOut() {
  const c = context();
  return c && { c, out: master };
}

/** Call once at startup: the first interaction with the page unlocks sound. */
export function unlockAudio() {
  const events = ["pointerdown", "keydown", "touchstart"];
  const unlock = () => {
    const c = context();
    if (!c) return;
    c.resume().then(() => {
      if (c.state === "running") events.forEach((e) => window.removeEventListener(e, unlock, true));
    });
  };
  events.forEach((e) => window.addEventListener(e, unlock, { capture: true, passive: true }));
}

/** One soft bell-like note: a sine with a quieter overtone and a quick decay. */
function note(c, freq, start, { volume, length }) {
  const gain = c.createGain();
  gain.gain.setValueAtTime(0.0001, start);
  gain.gain.exponentialRampToValueAtTime(volume, start + 0.012);
  gain.gain.exponentialRampToValueAtTime(0.0001, start + length);
  gain.connect(master);
  for (const [mult, level] of [
    [1, 1],
    [2.01, 0.22],
  ]) {
    const osc = c.createOscillator();
    const g = c.createGain();
    osc.type = "sine";
    osc.frequency.setValueAtTime(freq * mult, start);
    g.gain.value = level;
    osc.connect(g).connect(gain);
    osc.start(start);
    osc.stop(start + length + 0.05);
  }
}

const SOUNDS = {
  // A message in another chat, or while ChitChat is in the background: a rising two-note chime.
  incoming: { gap: 1200, play: (c, t) => (note(c, 880, t, { volume: 0.32, length: 0.32 }), note(c, 1318.5, t + 0.1, { volume: 0.28, length: 0.5 })) },
  // A message in the chat you're looking at: one short, quieter tick.
  inChat: { gap: 500, play: (c, t) => note(c, 1046.5, t, { volume: 0.13, length: 0.16 }) },
};

/**
 * Play a notification sound. Bursts (several messages at once) play it only once.
 * Returns false if the browser hasn't allowed sound yet.
 */
export async function playSound(kind = "incoming") {
  const sound = SOUNDS[kind];
  const c = context();
  if (!sound || !c) return false;
  const now = performance.now();
  if (now - (lastPlayed[kind] || 0) < sound.gap) return true;
  try {
    if (c.state !== "running") await c.resume();
    if (c.state !== "running") return false;
    lastPlayed[kind] = now;
    sound.play(c, c.currentTime + 0.01);
    return true;
  } catch {
    return false;
  }
}
