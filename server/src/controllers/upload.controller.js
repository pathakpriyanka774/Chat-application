import { badRequest } from "../utils/http.js";
import { kindForMime } from "../middleware/upload.js";

/** Store one file and describe it; the client then attaches it to a message. */
export function uploadFile(req, res) {
  const f = req.file;
  if (!f) throw badRequest("No file received (field name must be 'file')");
  // Browsers send non-ASCII filenames as latin1 in multipart headers.
  const name = Buffer.from(f.originalname, "latin1").toString("utf8").slice(0, 255);
  res.status(201).json({
    attachment: {
      kind: kindForMime(f.mimetype),
      url: `/uploads/${f.filename}`,
      name,
      mime: f.mimetype.split(";")[0],
      size: f.size,
    },
  });
}
