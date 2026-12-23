import mongoose from "mongoose";
import { z } from "zod";
import { Call } from "../models/Call.js";
import { PUBLIC_USER_FIELDS, toPublicUser } from "../models/User.js";
import { relayConfigured } from "../services/ice.js";
import { declineByToken } from "../socket/calls.js";
import { assertObjectId, notFound } from "../utils/http.js";

export const listSchema = z.object({
  before: z.iso.datetime().optional(),
  limit: z.coerce.number().int().min(1).max(100).optional().default(40),
});
export const declineSchema = z.object({ token: z.string().max(200) });

const mine = (me) => ({ $or: [{ caller: me }, { callee: me }], hiddenFor: { $ne: me } });

function toCallDTO(c, me) {
  const out = String(c.caller?._id ?? c.caller) === me;
  return {
    _id: String(c._id),
    kind: c.kind,
    status: c.status,
    reason: c.endReason || "",
    direction: out ? "out" : "in",
    peer: toPublicUser(out ? c.callee : c.caller),
    conversationId: String(c.conversation),
    createdAt: c.createdAt,
    duration: c.answeredAt && c.endedAt ? Math.round((c.endedAt - c.answeredAt) / 1000) : 0,
  };
}

/** GET /calls: my calls, newest first. relay: whether calls can go through a TURN relay. */
export async function list(req, res) {
  const { before, limit } = req.validQuery;
  const me = new mongoose.Types.ObjectId(req.userId);
  const calls = await Call.find({ ...mine(me), ...(before && { createdAt: { $lt: new Date(before) } }) })
    .sort({ createdAt: -1 })
    .limit(limit + 1)
    .populate([
      { path: "caller", select: PUBLIC_USER_FIELDS },
      { path: "callee", select: PUBLIC_USER_FIELDS },
    ])
    .lean();
  res.json({ items: calls.slice(0, limit).map((c) => toCallDTO(c, req.userId)), hasMore: calls.length > limit, relay: relayConfigured() });
}

/** DELETE /calls/:id: off my list (the other person keeps theirs). */
export async function hide(req, res) {
  assertObjectId(req.params.id, "call id");
  const me = new mongoose.Types.ObjectId(req.userId);
  const r = await Call.updateOne({ _id: req.params.id, ...mine(me) }, { $addToSet: { hiddenFor: me } });
  if (!r.matchedCount) throw notFound("Call not found");
  res.status(204).end();
}

/** DELETE /calls: clear my whole list. */
export async function clear(req, res) {
  const me = new mongoose.Types.ObjectId(req.userId);
  await Call.updateMany(mine(me), { $addToSet: { hiddenFor: me } });
  res.status(204).end();
}

/**
 * POST /calls/decline: "Decline" on the phone's ringing screen while ChitChat is closed. The
 * token came in the call's push, signed by this server: it can only decline that one call.
 */
export async function decline(req, res) {
  declineByToken(req.body.token);
  res.status(204).end();
}
