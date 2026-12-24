/**
 * Music on moments from Apple's iTunes Search API, against a stand-in for Apple (search, lookup
 * and the top-songs chart). Its own file: where Apple is gets read once, when the config loads.
 */
import assert from "node:assert/strict";
import http from "node:http";
import { after, beforeEach, test } from "node:test";

const asked = [];
let limited = false;
const song = (id, extra = {}) => ({
  kind: "song",
  trackId: id,
  trackName: `Song ${id}`,
  artistName: `Artist ${id}`,
  artworkUrl100: `https://is1-ssl.mzstatic.com/image/thumb/x/${id}.jpg/100x100bb.jpg`,
  previewUrl: `https://audio-ssl.itunes.apple.com/preview/${id}.m4a`,
  trackViewUrl: `https://music.apple.com/in/album/x/1?i=${id}`,
  trackExplicitness: "notExplicit",
  ...extra,
});
const apple = http.createServer((req, res) => {
  const url = new URL(req.url, "http://x");
  asked.push(url.pathname + url.search);
  const json = (body, status = 200) => res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));
  if (limited) return json({ errorMessage: "slow down" }, 403);
  if (url.pathname === "/search") {
    return json({
      results: [
        song(11),
        song(12, { trackExplicitness: "explicit" }),
        song(13, { previewUrl: undefined }), // no preview: left out
        { kind: "music-video", trackId: 14, previewUrl: "https://audio-ssl.itunes.apple.com/v.m4v" }, // not a song
      ],
    });
  }
  if (url.pathname === "/lookup") return json({ results: url.searchParams.get("id").split(",").filter((id) => id !== "999").map((id) => song(Number(id))) });
  if (url.pathname === "/api/v2/in/music/most-played/30/songs.json") return json({ feed: { results: [{ id: "23" }, { id: "21" }, { id: "22" }, { id: "evil/../" }] } });
  json({}, 404);
});
await new Promise((r) => apple.listen(0, "127.0.0.1", r));
const base = `http://127.0.0.1:${apple.address().port}`;

process.env.MONGO_URL ||= "mongodb://127.0.0.1:27017/unused";
process.env.JWT_SECRET = "test-secret-" + "x".repeat(32);
process.env.ITUNES_API = base;
process.env.APPLE_CHARTS_API = base;
delete process.env.MUSIC_COUNTRY;
const { searchTracks, trackAudio, forgetMusic } = await import("../src/services/music.js");

beforeEach(() => {
  forgetMusic();
  asked.length = 0;
  limited = false;
});
after(() => apple.close());

test("a search gives songs with a preview, as the app needs them", async () => {
  const tracks = await searchTracks("  Kesariya ");
  assert.equal(asked.length, 1);
  assert.equal(asked[0], "/search?term=Kesariya&media=music&entity=song&limit=30&country=IN");
  assert.deepEqual(
    tracks.map((t) => t.id),
    ["11", "12"],
    "no preview, or not a song: left out",
  );
  assert.deepEqual(tracks[0], {
    id: "11",
    title: "Song 11",
    artist: "Artist 11",
    cover: "https://is1-ssl.mzstatic.com/image/thumb/x/11.jpg/300x300bb.jpg",
    duration: 30,
    link: "https://music.apple.com/in/album/x/1?i=11",
    explicit: false,
  });
  assert.equal(tracks[1].explicit, true);
  assert.ok(!JSON.stringify(tracks).includes("audio-ssl"), "where the sound is stays on the server");
  await searchTracks("kesariya");
  assert.equal(asked.length, 1, "kept for a while");
});

test("with no search: the country's top songs, in chart order", async () => {
  const tracks = await searchTracks("");
  assert.deepEqual(asked, ["/api/v2/in/music/most-played/30/songs.json", "/lookup?id=23,21,22&country=IN"]);
  assert.deepEqual(
    tracks.map((t) => t.id),
    ["23", "21", "22"],
  );
});

test("a song's sound: remembered from the search, else looked up; unknown ones aren't found", async () => {
  await searchTracks("x");
  assert.equal(await trackAudio("11"), "https://audio-ssl.itunes.apple.com/preview/11.m4a");
  assert.equal(asked.length, 1, "no second request");
  forgetMusic();
  assert.equal(await trackAudio("42"), "https://audio-ssl.itunes.apple.com/preview/42.m4a");
  assert.equal(asked.at(-1), "/lookup?id=42&country=IN");
  assert.equal(await trackAudio("999"), null);
});

test("when Apple says slow down, people are told to try again in a minute", async () => {
  limited = true;
  const warn = console.warn;
  console.warn = () => {};
  try {
    await assert.rejects(searchTracks("x"), (err) => err.status === 503 && /busy/.test(err.message));
  } finally {
    console.warn = warn;
  }
});
