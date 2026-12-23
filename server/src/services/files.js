import { UPLOAD_URL_RE } from "../middleware/upload.js";
import { Conversation } from "../models/Conversation.js";
import { Message } from "../models/Message.js";
import { Moment } from "../models/Moment.js";
import { SavedItem } from "../models/SavedItem.js";
import { User } from "../models/User.js";
import { removeFile } from "./storage.js";

/**
 * Delete stored files that nothing points at any more. One file can be used in several
 * places: saving from a chat and sending from Saved both reuse the upload instead of copying it.
 */
export async function removeUnusedFiles(urls) {
  const candidates = [...new Set(urls)].filter((u) => UPLOAD_URL_RE.test(u));
  if (!candidates.length) return;
  const used = new Set(
    (
      await Promise.all([
        Message.distinct("attachments.url", { "attachments.url": { $in: candidates } }),
        SavedItem.distinct("file.url", { "file.url": { $in: candidates } }),
        Conversation.distinct("avatar", { avatar: { $in: candidates } }),
        User.distinct("avatar", { avatar: { $in: candidates } }),
        Moment.distinct("media.url", { "media.url": { $in: candidates } }),
        Moment.distinct("music.url", { "music.url": { $in: candidates } }),
      ])
    ).flat()
  );
  await Promise.all(
    candidates
      .filter((u) => !used.has(u))
      .map((u) => removeFile(u.slice("/uploads/".length)).catch((err) => console.warn("[files] couldn't delete", u, err.message)))
  );
}
