import mongoose from "mongoose";

const { ObjectId } = mongoose.Schema.Types;

/**
 * Something that happened to someone outside their chats, kept until they've seen it:
 *   org.request   someone asked to join my organization (I own it): pending → approved | declined | withdrawn
 *   org.joined    my request was accepted         org.declined   …or not
 *   org.removed   I was taken out of an organization
 *   org.owner     the owner left and the organization is mine now
 *   group.added / group.removed / group.admin / group.deleted, chat.deleted
 *   pad.ask       someone wants to edit my notepad: pending → approved
 * Names are kept as they were, so a notification still reads right after a group is gone.
 */
export const NOTIFICATION_TYPES = [
  "org.request",
  "org.joined",
  "org.declined",
  "org.removed",
  "org.owner",
  "group.added",
  "group.removed",
  "group.admin",
  "group.deleted",
  "chat.deleted",
  "pad.ask",
];
export const REQUEST_STATES = ["pending", "approved", "declined", "withdrawn"];

const named = new mongoose.Schema({ id: { type: ObjectId, required: true }, name: { type: String, default: "" } }, { _id: false });

const notificationSchema = new mongoose.Schema({
  user: { type: ObjectId, ref: "User", required: true }, // who it's for
  type: { type: String, enum: NOTIFICATION_TYPES, required: true },
  // One notification per key (a request): asking again moves it back to the top instead of adding another.
  key: { type: String },
  actor: { type: ObjectId, ref: "User", default: null },
  organization: { type: named, default: null },
  conversation: { type: named, default: null },
  pad: { type: ObjectId, default: null },
  state: { type: String, enum: [...REQUEST_STATES, null], default: null },
  seen: { type: Boolean, default: false },
  at: { type: Date, default: Date.now },
});

notificationSchema.index({ user: 1, at: -1 });
notificationSchema.index({ user: 1, key: 1 }, { unique: true, partialFilterExpression: { key: { $type: "string" } } });
notificationSchema.index({ "organization.id": 1, type: 1, state: 1 });
notificationSchema.index({ pad: 1 }, { partialFilterExpression: { pad: { $type: "objectId" } } });
notificationSchema.index({ at: 1 }, { expireAfterSeconds: 90 * 86_400 }); // three months

export const Notification = mongoose.model("Notification", notificationSchema, "notifications");
