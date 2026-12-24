import { z } from "zod";
import { searchTracks, trackAudio } from "../services/music.js";
import { notFound } from "../utils/http.js";

export const searchSchema = z.object({ q: z.string().trim().max(80).optional().default("") });

/** GET /music?q= — songs from the music library (Apple) to put on a moment; the top songs for no search. */
export async function search(req, res) {
  res.set("Cache-Control", "private, max-age=300");
  res.json({ tracks: await searchTracks(req.validQuery.q) });
}

/**
 * GET /music/:id/stream — on to the song's 30-second preview at Apple. Moments carry only the
 * id, so a moment can't make anyone's app fetch an address of its sender's choosing.
 */
export async function stream(req, res) {
  const id = req.params.id;
  if (!/^\d{1,15}$/.test(id)) throw notFound("Track not found");
  const url = await trackAudio(id);
  if (!url) throw notFound("Track not found");
  res.set("Cache-Control", "private, max-age=3600");
  res.redirect(302, url);
}
