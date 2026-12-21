import { Notification } from "../models/Notification.js";
import { listNotifications } from "../services/notifications.js";
import { emitToUser } from "../socket/index.js";
import { assertObjectId } from "../utils/http.js";

/** GET /notifications — newest first, with how many I haven't seen. */
export async function list(req, res) {
  res.json(await listNotifications(req.userId));
}

/** POST /notifications/seen — I've looked: the badge clears on every device. */
export async function markSeen(req, res) {
  const r = await Notification.updateMany({ user: req.userId, seen: false }, { $set: { seen: true } });
  if (r.modifiedCount) emitToUser(req.userId, "notifications:seen", {});
  res.status(204).end();
}

export async function remove(req, res) {
  const id = assertObjectId(req.params.id, "notification id");
  const r = await Notification.deleteOne({ _id: id, user: req.userId });
  if (r.deletedCount) emitToUser(req.userId, "notification:removed", { _id: id });
  res.status(204).end();
}

/** DELETE /notifications — everything that doesn't still wait for an answer. */
export async function clear(req, res) {
  const r = await Notification.deleteMany({ user: req.userId, state: { $ne: "pending" } });
  if (r.deletedCount) emitToUser(req.userId, "notifications:changed", {});
  res.status(204).end();
}
