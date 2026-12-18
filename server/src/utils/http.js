import mongoose from "mongoose";

export class HttpError extends Error {
  constructor(status, message, details) {
    super(message);
    this.status = status;
    this.details = details;
  }
}

export const badRequest = (msg, details) => new HttpError(400, msg, details);
export const unauthorized = (msg = "Not authenticated") => new HttpError(401, msg);
export const forbidden = (msg = "Not allowed") => new HttpError(403, msg);
export const notFound = (msg = "Not found") => new HttpError(404, msg);
export const conflict = (msg, details) => new HttpError(409, msg, details);

export const isObjectId = (v) => typeof v === "string" && mongoose.isValidObjectId(v) && /^[a-f\d]{24}$/i.test(v);

export function assertObjectId(v, label = "id") {
  if (!isObjectId(v)) throw badRequest(`Invalid ${label}`);
  return v;
}

/** Escape user input before using it inside a RegExp (prevents ReDoS / regex injection). */
export const escapeRegex = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const URL_RE = /\bhttps?:\/\/[^\s<>"']+[^\s<>"'.,;:!?)\]]/gi;
export function extractLinks(text) {
  if (!text) return [];
  return [...new Set(text.match(URL_RE) || [])].slice(0, 10);
}
