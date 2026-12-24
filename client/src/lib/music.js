import { useEffect } from "react";
import { api, API_BASE } from "./api";

/**
 * Music on moments. Two places it comes from:
 * - the library (Apple's iTunes Search API): a moment names the song and where its part of the
 *   song's 30-second preview starts; the preview comes from Apple through our server's redirect
 *   (streamUrl), and the moment credits the song with a link to it on Apple Music;
 * - the person's own song: the part they chose is cut here, on their device, into a small
 *   WAV file that is encrypted and sent like the photo. The song itself never leaves it.
 */

/** How long the music on a photo or words plays (they stay that long); on a video, as long as the video. */
export const CLIP_SEC = 15;
const RATE = 32000; // a cut part: mono, 32 kHz, 16 bit; about 1 MB for 15 seconds
const MAX_SONG_BYTES = 40 * 1024 * 1024;
const MAX_SONG_SEC = 15 * 60;

export const searchMusic = (q, signal) => api(`/music?q=${encodeURIComponent(q.trim())}`, { signal }).then((r) => r.tracks);

export const streamUrl = (id) => `${API_BASE}/api/music/${encodeURIComponent(id)}/stream`;

/** Covers are only shown from Apple: a moment can't make the app load an address of its sender's choosing. */
export const coverUrl = (url) => (typeof url === "string" && /^https:\/\/[a-z0-9-]+\.mzstatic\.com\//i.test(url) ? url : null);

/** The song's page on Apple Music (and nowhere else), for the credit on a moment. */
export const songLink = (url) => (typeof url === "string" && /^https:\/\/music\.apple\.com\//i.test(url) ? url : null);

export const clipLength = (duration, want = CLIP_SEC) => Math.min(want, duration);

export const timeLabel = (sec) => {
  const s = Math.max(0, Math.round(sec));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
};

/** A song's title from its file name: "03 - Artist - Song.mp3" reads "Artist - Song". */
export const titleOf = (name) =>
  String(name || "Song")
    .replace(/\.[a-z0-9]{2,5}$/i, "")
    .replace(/^\d{1,3}[\s._-]+/, "")
    .replace(/_/g, " ")
    .trim()
    .slice(0, 80) || "Song";

/** Decode a song from the device. Throws with a message for people. */
export async function readSong(file) {
  if (file.size > MAX_SONG_BYTES) throw new Error("That song is too large. Pick one under 40 MB.");
  const Ctx = window.AudioContext || window.webkitAudioContext;
  const ctx = new Ctx();
  try {
    const buffer = await ctx.decodeAudioData(await file.arrayBuffer());
    if (!buffer.duration) throw new Error("empty");
    if (buffer.duration > MAX_SONG_SEC) throw new Error("That's longer than 15 minutes. Pick a song.");
    return buffer;
  } catch (err) {
    throw new Error(err.message?.startsWith("That") ? err.message : "That file can't be played. Pick an MP3, M4A, WAV or OGG song.");
  } finally {
    ctx.close?.();
  }
}

/** Loudness along a decoded song, `n` bars from 0.08 to 1. */
export function peaksOf(buffer, n = 90) {
  const data = buffer.getChannelData(0);
  const size = Math.max(1, Math.floor(data.length / n));
  const step = Math.max(1, Math.floor(size / 400)); // a sample of each slice is plenty
  const peaks = [];
  for (let b = 0; b < n; b++) {
    let max = 0;
    for (let i = b * size; i < Math.min(data.length, (b + 1) * size); i += step) max = Math.max(max, Math.abs(data[i]));
    peaks.push(max);
  }
  const top = Math.max(...peaks) || 1;
  return peaks.map((p) => 0.08 + (p / top) * 0.92);
}

/** A steady pattern for library songs, whose sound isn't decoded here. */
export function patternOf(seed, n = 90) {
  let h = 0;
  for (const ch of String(seed)) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return Array.from({ length: n }, (_, i) => 0.25 + 0.6 * Math.abs(Math.sin(i * 0.9 + h) * Math.cos(i * 0.23 + h / 7)));
}

/** The chosen part of a decoded song as a WAV file, faded in and out a touch so it doesn't click. */
export async function cutClip(buffer, start, length) {
  const frames = Math.ceil(length * RATE);
  const ctx = new OfflineAudioContext(1, frames, RATE);
  const source = ctx.createBufferSource();
  source.buffer = buffer;
  const gain = ctx.createGain();
  gain.gain.setValueAtTime(0, 0);
  gain.gain.linearRampToValueAtTime(1, 0.04);
  gain.gain.setValueAtTime(1, Math.max(0.05, length - 0.6));
  gain.gain.linearRampToValueAtTime(0, length);
  source.connect(gain).connect(ctx.destination);
  source.start(0, start, length);
  const rendered = await ctx.startRendering();
  return new File([wav(rendered.getChannelData(0), RATE)], "music.wav", { type: "audio/wav" });
}

function wav(samples, rate) {
  const out = new DataView(new ArrayBuffer(44 + samples.length * 2));
  const text = (at, s) => [...s].forEach((c, i) => out.setUint8(at + i, c.charCodeAt(0)));
  text(0, "RIFF");
  out.setUint32(4, 36 + samples.length * 2, true);
  text(8, "WAVE");
  text(12, "fmt ");
  out.setUint32(16, 16, true);
  out.setUint16(20, 1, true); // PCM
  out.setUint16(22, 1, true); // mono
  out.setUint32(24, rate, true);
  out.setUint32(28, rate * 2, true);
  out.setUint16(32, 2, true);
  out.setUint16(34, 16, true);
  text(36, "data");
  out.setUint32(40, samples.length * 2, true);
  for (let i = 0; i < samples.length; i++) out.setInt16(44 + i * 2, Math.max(-1, Math.min(1, samples[i])) * 0x7fff, true);
  return out.buffer;
}

/**
 * Plays [start, start + length) of `src` over and over while `on`, as previews do.
 * `muted` keeps it going silently (the position still moves).
 */
export function useClip(src, start, length, on, muted = false) {
  useEffect(() => {
    if (!src || !on) return;
    const audio = new Audio();
    audio.preload = "auto";
    audio.muted = muted;
    let alive = true;
    const begin = () => {
      if (!alive) return;
      audio.currentTime = start;
      audio.play().catch(() => {});
    };
    const loop = () => audio.currentTime >= start + length - 0.05 && begin();
    audio.addEventListener("loadedmetadata", begin, { once: true });
    audio.addEventListener("timeupdate", loop);
    audio.addEventListener("ended", begin);
    audio.src = src;
    return () => {
      alive = false;
      audio.pause();
      audio.removeAttribute("src");
      audio.load();
    };
  }, [src, start, length, on, muted]);
}
