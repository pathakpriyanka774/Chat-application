import { badRequest } from "../utils/http.js";
import { kindForMime } from "../middleware/upload.js";

const KINDS = new Set(["image", "video", "audio", "voice", "file"]);

/** Store one file and describe it; the client then attaches it to a message. */
export function uploadFile(req, res) {
  const f = req.file;
  if (!f) throw badRequest("No file received (field name must be 'file')");
  // Browsers send non-ASCII filenames as latin1 in multipart headers.
  const name = Buffer.from(f.originalname, "latin1").toString("utf8").slice(0, 255);
  const mime = f.mimetype.split(";")[0];
  // Encrypted uploads are opaque; the client says what they are (kept for the media tabs).
  const encrypted = mime === "application/octet-stream";
  const kind = encrypted && KINDS.has(req.body?.kind) ? req.body.kind : kindForMime(mime);
  res.status(201).json({
    attachment: {
      kind,
      url: `/uploads/${f.filename}`,
      name,
      mime,
      size: f.size,
    },
  });
}
