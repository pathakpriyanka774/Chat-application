import { z } from "zod";
import { confirmDelivered } from "../services/chat.service.js";
import { dropPushToken, pushEnabled, savePushToken } from "../services/push.js";

const token = z.string().trim().min(20).max(4096);
export const saveSchema = z.object({ token, sound: z.boolean().optional(), format: z.enum(["notification", "data"]).optional() });
export const deliveredSchema = z.object({ ack: z.string().max(200) });
export const dropSchema = z.object({ token });

/** POST /push/token: this phone may be woken for me. Says whether the server sends pushes at all. */
export async function save(req, res) {
  await savePushToken(req.userId, req.body.token, req.body.sound ?? true, req.body.format);
  res.json({ enabled: await pushEnabled() });
}

/** DELETE /push/token: notifications were turned off on this phone. */
export async function drop(req, res) {
  await dropPushToken(req.body.token, req.userId);
  res.status(204).end();
}

/**
 * POST /push/delivered: a phone got a push for a message, maybe with ChitChat closed. The
 * receipt in it is signed by this server, so it needs no session: it can only say that
 * this person's phone has everything in that chat up to that message.
 */
export async function delivered(req, res) {
  await confirmDelivered(req.body.ack);
  res.status(204).end();
}
