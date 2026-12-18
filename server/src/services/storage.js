import crypto from "node:crypto";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import mongoose from "mongoose";
import { notFound } from "../utils/http.js";

/**
 * Uploaded files live in MongoDB (GridFS, bucket "uploads"), not on local disk.
 * Hosts like Render's free tier wipe the filesystem on every restart, and a
 * database-backed store also works unchanged with several server instances.
 */
const BUCKET = "uploads";
const buckets = new WeakMap();

function bucket() {
  const db = mongoose.connection.db;
  if (!db) throw new Error("Database not connected");
  let b = buckets.get(db);
  if (!b) buckets.set(db, (b = new mongoose.mongo.GridFSBucket(db, { bucketName: BUCKET })));
  return b;
}

const files = () => mongoose.connection.db.collection(`${BUCKET}.files`);

export const FILE_NAME_RE = /^[a-f0-9]{32}\.[a-z0-9]{2,5}$/;
export const randomFileName = (ext) => `${crypto.randomBytes(16).toString("hex")}.${ext}`;

/** Stream a file into storage. Resolves once every chunk is written. */
export async function saveStream(source, { filename, contentType, owner }) {
  const sink = bucket().openUploadStream(filename, { metadata: { contentType, owner: owner ?? null } });
  await pipeline(source, sink);
  return { filename, size: sink.length };
}

export const saveBuffer = (buffer, meta) => saveStream(Readable.from([buffer]), meta);

export async function removeFile(filename) {
  const docs = await files().find({ filename }, { projection: { _id: 1 } }).toArray();
  await Promise.all(docs.map((d) => bucket().delete(d._id)));
}

/** True when every name refers to a stored file. */
export async function filesExist(names) {
  const unique = [...new Set(names)];
  if (!unique.length) return true;
  return (await files().countDocuments({ filename: { $in: unique } })) === unique.length;
}

/** Delete every stored file (used by the seed script's --reset). */
export async function removeAllFiles() {
  await bucket()
    .drop()
    .catch((err) => {
      if (err.codeName !== "NamespaceNotFound" && err.code !== 26) throw err;
    });
}

const INLINE_PREFIXES = ["image/", "audio/", "video/"];

/** Parse a single "bytes=a-b" range. Returns null for none/unsupported, false for unsatisfiable. */
function parseRange(header, size) {
  const m = /^bytes=(\d*)-(\d*)$/.exec(String(header || "").trim());
  if (!m || (m[1] === "" && m[2] === "")) return null;
  let start;
  let end;
  if (m[1] === "") {
    start = Math.max(0, size - Number(m[2]));
    end = size - 1;
  } else {
    start = Number(m[1]);
    end = m[2] === "" ? size - 1 : Math.min(Number(m[2]), size - 1);
  }
  return start <= end && start < size ? { start, end } : false;
}

/**
 * GET/HEAD /uploads/:name — streams a stored file. Supports ETag revalidation and
 * byte ranges (browsers need ranges to seek in audio and video).
 */
export async function serveUpload(req, res) {
  const name = req.params.name;
  if (!FILE_NAME_RE.test(name)) throw notFound("File not found");
  const file = await files().findOne({ filename: name });
  if (!file) throw notFound("File not found");

  const type = file.metadata?.contentType || "application/octet-stream";
  const etag = `"${file._id}"`;
  res.setHeader("Content-Type", type);
  res.setHeader("ETag", etag);
  res.setHeader("Last-Modified", file.uploadDate.toUTCString());
  res.setHeader("Cache-Control", "private, max-age=31536000, immutable");
  res.setHeader("Accept-Ranges", "bytes");
  if (!INLINE_PREFIXES.some((p) => type.startsWith(p))) {
    res.setHeader("Content-Disposition", `attachment; filename="${name}"`);
  }
  if (req.headers["if-none-match"] === etag) return res.status(304).end();

  const size = file.length;
  let start = 0;
  let end = size - 1;
  const range = size > 0 ? parseRange(req.headers.range, size) : null;
  if (range === false) {
    res.setHeader("Content-Range", `bytes */${size}`);
    return res.status(416).end();
  }
  if (range) {
    ({ start, end } = range);
    res.status(206).setHeader("Content-Range", `bytes ${start}-${end}/${size}`);
  }
  res.setHeader("Content-Length", size ? end - start + 1 : 0);
  if (req.method === "HEAD" || size === 0) return res.end();

  const stream = bucket().openDownloadStream(file._id, { start, end: end + 1 });
  await pipeline(stream, res).catch((err) => {
    if (err.code !== "ERR_STREAM_PREMATURE_CLOSE") console.error("[uploads] stream failed", err);
  });
}
