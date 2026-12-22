import mongoose from "mongoose";

const { ObjectId } = mongoose.Schema.Types;

/**
 * A phone that can be woken with a push notification (Firebase Cloud Messaging).
 * A token belongs to one app install; whoever signs in on that phone last owns it.
 */
const pushTokenSchema = new mongoose.Schema(
  {
    token: { type: String, required: true, unique: true, maxlength: 4096 },
    user: { type: ObjectId, ref: "User", required: true, index: true },
    sound: { type: Boolean, default: true }, // Settings, Notifications, Sound on that phone
  },
  { timestamps: true }
);

export const PushToken = mongoose.model("PushToken", pushTokenSchema, "pushtokens");
