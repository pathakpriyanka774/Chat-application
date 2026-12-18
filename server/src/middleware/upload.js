import multer from "multer";
import { env } from "../config/env.js";
import { randomFileName, removeFile, saveStream } from "../services/storage.js";
import { badRequest } from "../utils/http.js";

/**
 * Allow-list of MIME types → stored extension. SVG and HTML are deliberately
 * excluded: they can carry scripts when served from our origin.
 */
export const ALLOWED_MIME = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/gif": "gif",
  "image/webp": "webp",
  "image/avif": "avif",
  "video/mp4": "mp4",
  "video/webm": "webm",
  "audio/webm": "weba",
  "audio/ogg": "ogg",
  "audio/mpeg": "mp3",
  "audio/mp4": "m4a",
  "audio/wav": "wav",
  "audio/x-wav": "wav",
  "application/pdf": "pdf",
  "text/plain": "txt",
  "text/csv": "csv",
  "application/zip": "zip",
  "application/x-zip-compressed": "zip",
  "application/msword": "doc",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": "docx",
  "application/vnd.ms-excel": "xls",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": "xlsx",
  "application/vnd.ms-powerpoint": "ppt",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation": "pptx",
  "application/x-figma": "fig",
  // End-to-end encrypted files: the real type is inside the encrypted message.
  "application/octet-stream": "bin",
};

const baseMime = (m) => String(m || "").split(";")[0].trim().toLowerCase();

export function kindForMime(mime) {
  const m = baseMime(mime);
  if (m.startsWith("image/")) return "image";
  if (m.startsWith("video/")) return "video";
  if (m.startsWith("audio/")) return "audio";
  return "file";
}

/** Multer storage engine that streams straight into GridFS (no temp files, no buffering). */
const storage = {
  _handleFile(req, file, cb) {
    const mime = baseMime(file.mimetype);
    const filename = randomFileName(ALLOWED_MIME[mime]);
    saveStream(file.stream, { filename, contentType: mime, owner: req.userId }).then(
      ({ size }) => cb(null, { filename, size }),
      (err) => removeFile(filename).finally(() => cb(err))
    );
  },
  _removeFile(_req, file, cb) {
    removeFile(file.filename).then(() => cb(null), cb);
  },
};

export const upload = multer({
  storage,
  limits: { fileSize: env.maxUploadBytes, files: 1 },
  fileFilter: (_req, file, cb) => {
    if (ALLOWED_MIME[baseMime(file.mimetype)]) cb(null, true);
    else cb(badRequest(`File type ${file.mimetype || "unknown"} is not allowed`));
  },
});

/** Only accept attachment URLs that point at a file we stored ourselves. */
export const UPLOAD_URL_RE = /^\/uploads\/[a-f0-9]{32}\.[a-z0-9]{2,5}$/;
