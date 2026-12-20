import multer from "multer";
import { env } from "../config/env.js";
import { HttpError } from "../utils/http.js";

export function notFoundHandler(req, res) {
  res.status(404).json({ message: `Route ${req.method} ${req.originalUrl} not found` });
}

// eslint-disable-next-line no-unused-vars
export function errorHandler(err, req, res, _next) {
  if (err instanceof HttpError) {
    return res.status(err.status).json({ message: err.message, details: err.details });
  }
  if (err instanceof multer.MulterError) {
    const message =
      err.code === "LIMIT_FILE_SIZE"
        ? `File is too large (max ${Math.round(env.maxUploadBytes / 1024 / 1024)} MB)`
        : err.message;
    return res.status(400).json({ message });
  }
  if (err?.name === "ValidationError") {
    return res.status(400).json({ message: Object.values(err.errors)[0]?.message || "Invalid data" });
  }
  if (err?.name === "CastError") {
    return res.status(400).json({ message: `Invalid ${err.path}` });
  }
  if (err?.code === 11000) {
    const field = Object.keys(err.keyPattern || {})[0] || "value";
    return res.status(409).json({ message: `That ${field} is already taken` });
  }
  if (err?.type === "entity.parse.failed") {
    return res.status(400).json({ message: "Malformed JSON body" });
  }
  if (err?.type === "entity.too.large") {
    return res.status(413).json({ message: "That's too large to save at once" });
  }
  console.error("[error]", req.method, req.originalUrl, err);
  res.status(500).json({ message: "Something went wrong" });
}
