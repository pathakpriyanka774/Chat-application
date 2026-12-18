/**
 * One-off: copy files from the old disk folder (server/uploads) into MongoDB storage.
 * Safe to run more than once; files already stored are skipped. The folder is left as is.
 *   npm run import:uploads [-- /path/to/uploads]
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import mongoose from "mongoose";
import { connectDB, disconnectDB } from "../src/config/db.js";
import { ALLOWED_MIME } from "../src/middleware/upload.js";
import { FILE_NAME_RE, filesExist, saveStream } from "../src/services/storage.js";

const dir = path.resolve(process.argv[2] || path.join(path.dirname(fileURLToPath(import.meta.url)), "../uploads"));
const mimeForExt = {};
for (const [mime, ext] of Object.entries(ALLOWED_MIME)) mimeForExt[ext] ??= mime;

await connectDB();
let copied = 0;
let skipped = 0;
for (const name of fs.existsSync(dir) ? fs.readdirSync(dir) : []) {
  const contentType = mimeForExt[name.split(".").pop()];
  if (!FILE_NAME_RE.test(name) || !contentType || (await filesExist([name]))) {
    skipped++;
    continue;
  }
  await saveStream(fs.createReadStream(path.join(dir, name)), { filename: name, contentType });
  copied++;
}
console.log(`[import] ${copied} copied, ${skipped} skipped from ${dir} into ${mongoose.connection.name}`);
await disconnectDB();
