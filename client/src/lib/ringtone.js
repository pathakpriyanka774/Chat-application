/**
 * Call tones, synthesised like the message chimes (lib/sound.js), so nothing is downloaded:
 * a ring for an incoming call, the ringback while calling out, and a short sign-off.
 *
 * Browsers only make sound after someone has used the page; until then a call still shows,
 * silently. In the Android app the phone's own ringtone rings while ChitChat is in the background.
 */
import { audioOut } from "./sound";

let playing = null; // { stop }

function tone(c, out, freqs, start, length, volume) {
  const gain = c.createGain();
  gain.gain.setValueAtTime(0.0001, start);
  gain.gain.exponentialRampToValueAtTime(volume, start + 0.02);
  gain.gain.setValueAtTime(volume, start + length - 0.05);
  gain.gain.exponentialRampToValueAtTime(0.0001, start + length);
  gain.connect(out);
  for (const f of freqs) {
    const osc = c.createOscillator();
    osc.type = "sine";
    osc.frequency.value = f;
    osc.connect(gain);
    osc.start(start);
    osc.stop(start + length + 0.02);
  }
}

const PATTERNS = {
  // Someone is calling me: a bright rising figure, twice, every 2.6 s.
  ring: {
    every: 2.6,
    play: (c, out, t) =>
      [0, 0.52].forEach((d) =>
        [
          [659.3, 0],
          [830.6, 0.11],
          [987.8, 0.22],
        ].forEach(([f, o]) => tone(c, out, [f, f * 2.01], t + d + o, 0.24, 0.16))
      ),
  },
  // I'm calling: a soft double purr, as phones do, every 3 s.
  ringback: {
    every: 3,
    play: (c, out, t) => [0, 0.6].forEach((d) => tone(c, out, [400, 450], t + d, 0.4, 0.07)),
  },
};

/** Start a looping tone ("ring" or "ringback"); any other one stops. */
export function startTone(kind) {
  stopTone();
  const sound = audioOut();
  const pattern = PATTERNS[kind];
  if (!sound || !pattern) return;
  const { c } = sound;
  // Its own output, cut on stop: notes already scheduled ahead go silent with it.
  const out = c.createGain();
  out.connect(sound.out);
  let stopped = false;
  let next = 0;
  let timer;
  const loop = () => {
    if (stopped) return;
    if (c.state !== "running") c.resume().catch(() => {});
    // Scheduled a little ahead, so a busy page doesn't make it stutter.
    const now = c.currentTime;
    if (next < now) next = now + 0.05;
    while (next < now + 1.2) {
      pattern.play(c, out, next);
      next += pattern.every;
    }
    timer = setTimeout(loop, 400);
  };
  loop();
  playing = {
    stop: () => {
      stopped = true;
      clearTimeout(timer);
      out.gain.setTargetAtTime(0, c.currentTime, 0.015);
      setTimeout(() => out.disconnect(), 200);
    },
  };
}

export function stopTone() {
  playing?.stop();
  playing = null;
}

/** Two falling notes: the call is over. */
export function endTone() {
  stopTone();
  const sound = audioOut();
  if (!sound || sound.c.state !== "running") return;
  const t = sound.c.currentTime + 0.02;
  tone(sound.c, sound.out, [523.3], t, 0.16, 0.12);
  tone(sound.c, sound.out, [392], t + 0.18, 0.24, 0.12);
}
