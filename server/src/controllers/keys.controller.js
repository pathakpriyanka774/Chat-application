import mongoose from "mongoose";
import { z } from "zod";
import { Conversation } from "../models/Conversation.js";
import { ConversationKey } from "../models/ConversationKey.js";
import { User } from "../models/User.js";
import { assertCanWrite } from "../services/access.js";
import { broadcastConversation, loadConversationForMember } from "../services/chat.service.js";
import { badRequest, conflict, isObjectId } from "../utils/http.js";

const b64url = (max) => z.string().min(1).max(max).regex(/^[A-Za-z0-9_-]+$/, "Invalid encoding");
const entry = z.object({
  recipient: z.string().refine(isObjectId, "Invalid id"),
  epk: b64url(64),
  iv: b64url(32),
  ct: b64url(128),
  sig: b64url(128),
});

export const rotateSchema = z.object({
  epoch: z.number().int().min(1),
  entries: z.array(entry).min(1).max(500),
});

export const keysQuerySchema = z.object({ epoch: z.coerce.number().int().min(1).optional() });

const toEntryDTO = (k) => ({
  conversation: String(k.conversation),
  epoch: k.epoch,
  createdBy: String(k.createdBy),
  epk: k.epk,
  iv: k.iv,
  ct: k.ct,
  sig: k.sig,
});

/** Signing keys of the epoch creators, so the client can verify each wrapped key. */
async function creatorsOf(keys) {
  const ids = [...new Set(keys.map((k) => String(k.createdBy)))];
  const users = await User.find({ _id: { $in: ids } }, { publicKeys: 1 }).lean();
  return Object.fromEntries(users.map((u) => [String(u._id), u.publicKeys?.sign || null]));
}

/** GET /keys — every conversation key wrapped for me. */
export async function mine(req, res) {
  const keys = await ConversationKey.find({ recipient: req.userId }).sort({ conversation: 1, epoch: 1 }).limit(5000).lean();
  res.json({ keys: keys.map(toEntryDTO), creators: await creatorsOf(keys) });
}

/** GET /conversations/:id/keys[?epoch=n] — my copies for one conversation. */
export async function forConversation(req, res) {
  const { conv } = await loadConversationForMember(req.params.id, req.userId);
  const filter = { conversation: conv._id, recipient: req.userId };
  if (req.validQuery.epoch) filter.epoch = req.validQuery.epoch;
  const keys = await ConversationKey.find(filter).sort({ epoch: 1 }).lean();
  res.json({ keys: keys.map(toEntryDTO), creators: await creatorsOf(keys) });
}

/**
 * POST /conversations/:id/keys — start a new epoch. The client must wrap the new key for
 * exactly the current members who have encryption keys. Two members rotating at the same
 * time is resolved by the epoch number: the second one gets 409 and uses the new epoch.
 */
export async function rotate(req, res) {
  const { conv } = await loadConversationForMember(req.params.id, req.userId);
  await assertCanWrite(conv, req.userId);
  const { epoch, entries } = req.body;

  const memberIds = conv.participants.map((p) => String(p.user));
  const withKeys = await User.find({ _id: { $in: memberIds }, "publicKeys.dh": { $exists: true } }, { _id: 1 }).lean();
  const expected = new Set(withKeys.map((u) => String(u._id)));
  const given = new Set(entries.map((e) => e.recipient));
  if (given.size !== entries.length) throw badRequest("Duplicate recipients");
  if (!expected.has(req.userId)) throw badRequest("Set up encryption before sending");
  if (given.size !== expected.size || [...given].some((id) => !expected.has(id))) {
    throw conflict("Members changed. Refresh and try again.", { code: "E2EE_MEMBERS_CHANGED" });
  }

  const recipients = [...given].map((id) => new mongoose.Types.ObjectId(id));
  // Chats created before encryption have no keyEpoch stored at all; for them, epoch 1 is
  // claimed against "missing" (null matches a missing field), not against a stored 0.
  const previous = epoch === 1 ? { $in: [0, null] } : epoch - 1;
  const updated = await Conversation.findOneAndUpdate(
    { _id: conv._id, keyEpoch: previous },
    { $set: { keyEpoch: epoch, keyEpochMembers: recipients } },
    { returnDocument: "after" }
  );
  if (!updated) {
    throw conflict("Someone else just updated the conversation key.", { code: "E2EE_STALE_KEY", keyEpoch: conv.keyEpoch || 0 });
  }
  try {
    await ConversationKey.insertMany(
      entries.map((e) => ({ ...e, conversation: conv._id, epoch, createdBy: req.userId }))
    );
  } catch (err) {
    // Give the epoch back so the conversation never points at keys that don't exist.
    await ConversationKey.deleteMany({ conversation: conv._id, epoch });
    await Conversation.updateOne(
      { _id: conv._id, keyEpoch: epoch },
      { $set: { keyEpoch: epoch - 1, keyEpochMembers: conv.keyEpochMembers } }
    );
    throw err;
  }
  await broadcastConversation(conv._id);
  res.status(201).json({ keyEpoch: epoch, keyEpochMembers: [...given] });
}
