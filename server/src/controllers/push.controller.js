import { z } from "zod";
import { dropPushToken, pushEnabled, savePushToken } from "../services/push.js";

const token = z.string().trim().min(20).max(4096);
export const saveSchema = z.object({ token, sound: z.boolean().optional() });
export const dropSchema = z.object({ token });

/** POST /push/token: this phone may be woken for me. Says whether the server sends pushes at all. */
export async function save(req, res) {
  await savePushToken(req.userId, req.body.token, req.body.sound ?? true);
  res.json({ enabled: await pushEnabled() });
}

/** DELETE /push/token: notifications were turned off on this phone. */
export async function drop(req, res) {
  await dropPushToken(req.body.token, req.userId);
  res.status(204).end();
}
