import { env } from "../config/env.js";
import { HttpError } from "../utils/http.js";

/**
 * The free music library for moments: Jamendo, whose tracks are Creative Commons licensed and
 * may be streamed through its API with the artist named. A moment keeps only a track's id;
 * its sound is streamed from Jamendo itself (see stream in controllers/music.controller.js),
 * so nothing is copied or changed.
 *
 * Needs JAMENDO_CLIENT_ID (free, from https://devportal.jamendo.com). Without it the library
 * says it isn't set up, and moments can still take music from the person's own device.
 */

const SEARCH_TTL_MS = 10 * 60 * 1000;
const TRACK_TTL_MS = 60 * 60 * 1000;
const CACHE_MAX = 500;
const searches = new Map(); // query -> { at, tracks }
const audio = new Map(); // track id -> { at, url }

export const unavailable = () => new HttpError(503, "The music library isn't set up yet");

function remember(cache, key, value) {
  if (cache.size >= CACHE_MAX) cache.delete(cache.keys().next().value);
  cache.set(key, { at: Date.now(), ...value });
}

async function jamendo(params) {
  if (!env.jamendoClientId) throw unavailable();
  const query = new URLSearchParams({ client_id: env.jamendoClientId, format: "json", audioformat: "mp32", imagesize: "200", ...params });
  let body;
  try {
    const res = await fetch(`${env.jamendoApi}/tracks/?${query}`, { signal: AbortSignal.timeout(8000) });
    body = await res.json();
  } catch {
    throw new HttpError(502, "The music library didn't answer. Try again in a moment.");
  }
  if (body?.headers?.status !== "success") {
    console.warn("[music] Jamendo said:", body?.headers?.code, body?.headers?.error_message);
    throw new HttpError(502, "The music library didn't answer. Try again in a moment.");
  }
  const tracks = (body.results || []).filter((t) => t.id && t.audio && Number(t.duration) > 0);
  for (const t of tracks) remember(audio, String(t.id), { url: t.audio });
  return tracks;
}

/** What the app needs of a track: no stream address, which the app gets from us by id. */
const toTrack = (t) => ({
  id: String(t.id),
  title: String(t.name || "Untitled"),
  artist: String(t.artist_name || ""),
  cover: t.image || t.album_image || "",
  duration: Math.round(Number(t.duration)),
  license: t.license_ccurl || "",
});

/** Tracks for a search, or this week's popular ones for none. */
export async function searchTracks(q = "") {
  const key = q.toLowerCase();
  const hit = searches.get(key);
  if (hit && Date.now() - hit.at < SEARCH_TTL_MS) return hit.tracks;
  const tracks = (await jamendo(q ? { search: q, limit: "30" } : { order: "popularity_week", limit: "30" })).map(toTrack);
  remember(searches, key, { tracks });
  return tracks;
}

/** Where a track's sound is, or null if Jamendo doesn't know it. */
export async function trackAudio(id) {
  const hit = audio.get(id);
  if (hit && Date.now() - hit.at < TRACK_TTL_MS) return hit.url;
  const [t] = await jamendo({ id });
  return t?.audio ?? null;
}
