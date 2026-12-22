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
    // "data": the app (1.5.0+) wakes, shows the notification itself and confirms delivery.
    // "notification": older apps, where Android shows it and the app isn't woken.
    format: { type: String, enum: ["notification", "data"], default: "notification" },
  },
  { timestamps: true }
);

export const PushToken = mongoose.model("PushToken", pushTokenSchema, "pushtokens");
