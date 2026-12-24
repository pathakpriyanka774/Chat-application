import { env } from "../config/env.js";
import { HttpError } from "../utils/http.js";

/**
 * The music library for moments: Apple's iTunes Search API. Free, no key. Each song comes with
 * a 30-second preview, and a moment plays a part of that preview (never the whole song), with
 * the song credited and a link to it on Apple Music.
 *
 * A moment keeps only a track's id; its sound is fetched from Apple by our server's redirect
 * (stream in controllers/music.controller.js), so a moment can't make anyone's app load an
 * address of its sender's choosing. With no search, the list is the country's top songs
 * (Apple's charts feed). MUSIC_COUNTRY picks the store (default IN).
 *
 * Apple allows roughly 20 searches a minute from one server, so answers are kept for a while.
 */

export const PREVIEW_SEC = 30;
const SEARCH_TTL_MS = 30 * 60 * 1000;
const TOP_TTL_MS = 3 * 60 * 60 * 1000;
const TRACK_TTL_MS = 6 * 60 * 60 * 1000;
const CACHE_MAX = 1000;
const searches = new Map(); // query -> { at, tracks }
const previews = new Map(); // track id -> { at, url }

function remember(cache, key, value) {
  if (cache.size >= CACHE_MAX) cache.delete(cache.keys().next().value);
  cache.set(key, { at: Date.now(), ...value });
}

const busy = () => new HttpError(503, "The music library is busy. Try again in a minute.");
const down = () => new HttpError(502, "The music library didn't answer. Try again in a moment.");

async function ask(url) {
  let res;
  try {
    res = await fetch(url, { signal: AbortSignal.timeout(8000), headers: { accept: "application/json" } });
  } catch {
    throw down();
  }
  if (res.status === 403 || res.status === 429) {
    console.warn("[music] Apple is limiting our searches for now");
    throw busy();
  }
  if (!res.ok) throw down();
  try {
    return await res.json();
  } catch {
    throw down();
  }
}

/** Songs Apple can play a preview of, as the app needs them (no preview address: the app asks us by id). */
function toTracks(results) {
  const tracks = [];
  for (const t of results || []) {
    if (t?.kind !== "song" || !t.trackId || !/^https:\/\//.test(t.previewUrl || "")) continue;
    const id = String(t.trackId);
    remember(previews, id, { url: t.previewUrl });
    tracks.push({
      id,
      title: String(t.trackName || "Untitled").slice(0, 120),
      artist: String(t.artistName || "").slice(0, 120),
      cover: typeof t.artworkUrl100 === "string" ? t.artworkUrl100.replace(/\/\d+x\d+bb\./, "/300x300bb.") : "",
      duration: PREVIEW_SEC,
      link: typeof t.trackViewUrl === "string" ? t.trackViewUrl : "",
      explicit: t.trackExplicitness === "explicit",
    });
  }
  return tracks;
}

const store = () => encodeURIComponent(env.musicCountry);

async function search(q) {
  const query = new URLSearchParams({ term: q, media: "music", entity: "song", limit: "30", country: env.musicCountry });
  return toTracks((await ask(`${env.itunesApi}/search?${query}`)).results);
}

/** The country's most played songs right now: the chart has ids, a lookup has their previews. */
async function top() {
  const chart = await ask(`${env.appleChartsApi}/api/v2/${store().toLowerCase()}/music/most-played/30/songs.json`);
  const ids = (chart?.feed?.results || []).map((r) => r.id).filter((id) => /^\d{1,15}$/.test(String(id)));
  if (!ids.length) return [];
  const found = toTracks((await ask(`${env.itunesApi}/lookup?id=${ids.join(",")}&country=${store()}`)).results);
  const order = new Map(ids.map((id, i) => [String(id), i]));
  return found.sort((a, b) => order.get(a.id) - order.get(b.id));
}

/** Songs for a search, or the top songs for none. */
export async function searchTracks(q = "") {
  const key = q.trim().toLowerCase();
  const hit = searches.get(key);
  if (hit && Date.now() - hit.at < (key ? SEARCH_TTL_MS : TOP_TTL_MS)) return hit.tracks;
  const tracks = key ? await search(q.trim()) : await top();
  remember(searches, key, { tracks });
  return tracks;
}

/** Where a song's preview is, or null if Apple doesn't know it. */
export async function trackAudio(id) {
  const hit = previews.get(id);
  if (hit && Date.now() - hit.at < TRACK_TTL_MS) return hit.url;
  const [t] = toTracks((await ask(`${env.itunesApi}/lookup?id=${id}&country=${store()}`)).results);
  return t ? previews.get(t.id).url : null;
}

/** For tests. */
export function forgetMusic() {
  searches.clear();
  previews.clear();
}
