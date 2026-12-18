/**
 * One-off migration from the 2023 schema:
 *   messages { message: { text }, users: [from, to], sender, createdAt }
 * to the new conversations + chat_messages collections.
 *
 * Safe to re-run: each legacy message is copied once (tracked by legacyId).
 * The legacy collection is left untouched so you can verify before dropping it.
 *
 *   npm run migrate:legacy
 */
import mongoose from "mongoose";
import { connectDB, disconnectDB } from "../src/config/db.js";
import { Conversation, directKeyFor } from "../src/models/Conversation.js";
import { Message } from "../src/models/Message.js";
import { extractLinks } from "../src/utils/http.js";

await connectDB();
const legacy = mongoose.connection.collection("messages");
const total = await legacy.countDocuments();
console.log(`[migrate] ${total} legacy messages found`);

const convCache = new Map();
async function conversationFor(a, b) {
  const key = directKeyFor(a, b);
  if (convCache.has(key)) return convCache.get(key);
  let conv = await Conversation.findOne({ directKey: key });
  if (!conv) {
    conv = await Conversation.create({ type: "direct", directKey: key, participants: [{ user: a }, { user: b }] });
  }
  convCache.set(key, conv);
  return conv;
}

let copied = 0;
let skipped = 0;
for await (const old of legacy.find({}).sort({ createdAt: 1 })) {
  const [a, b] = (old.users || []).map(String);
  if (!a || !b || a === b || !old.sender || !mongoose.isValidObjectId(a) || !mongoose.isValidObjectId(b)) {
    skipped++;
    continue;
  }
  if (await Message.exists({ legacyId: old._id })) {
    skipped++;
    continue;
  }
  const conv = await conversationFor(a, b);
  const text = String(old.message?.text ?? "").slice(0, 5000);
  const createdAt = old.createdAt || old._id.getTimestamp();
  const [msg] = await Message.insertMany(
    [{ conversation: conv._id, sender: old.sender, text, links: extractLinks(text), createdAt, updatedAt: old.updatedAt || createdAt, legacyId: old._id }],
    { timestamps: false }
  );
  if (!conv.lastMessageAt || createdAt >= conv.lastMessageAt) {
    conv.lastMessage = msg._id;
    conv.lastMessageAt = createdAt;
  }
  copied++;
}

// Legacy users have seen their history; don't flood them with "unread" badges.
for (const conv of convCache.values()) {
  for (const p of conv.participants) {
    p.lastReadAt = conv.lastMessageAt;
    p.lastDeliveredAt = conv.lastMessageAt;
  }
  await conv.save();
}

console.log(`[migrate] copied ${copied}, skipped ${skipped}, conversations ${convCache.size}`);
await disconnectDB();
