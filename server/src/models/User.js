import mongoose from "mongoose";

const userSchema = new mongoose.Schema(
  {
    username: {
      type: String,
      required: true,
      unique: true,
      trim: true,
      minlength: 3,
      maxlength: 20,
    },
    email: {
      type: String,
      required: true,
      unique: true,
      trim: true,
      lowercase: true,
      maxlength: 100,
    },
    // Never returned unless explicitly selected with .select("+password")
    password: { type: String, required: true, select: false },
    displayName: { type: String, trim: true, maxlength: 40, default: "" },
    bio: { type: String, trim: true, maxlength: 160, default: "" },
    avatar: { type: String, default: "" },
    lastSeen: { type: Date, default: Date.now },
    // Legacy (2023) fields: base64 SVG avatars from multiavatar
    isAvatarImageSet: { type: Boolean, select: false },
    avatarImage: { type: String, default: "" },
  },
  { timestamps: true }
);

/** Fields safe to expose to other users. */
export const PUBLIC_USER_FIELDS = "username displayName bio avatar avatarImage lastSeen";

export function toPublicUser(u) {
  if (!u) return null;
  if (typeof u !== "object" || !u._id) return { _id: String(u) };
  return {
    _id: String(u._id),
    username: u.username,
    displayName: u.displayName || u.username,
    bio: u.bio || "",
    avatar: u.avatar || (u.avatarImage ? `data:image/svg+xml;base64,${u.avatarImage}` : ""),
    lastSeen: u.lastSeen,
  };
}

export function toSelfUser(u) {
  return { ...toPublicUser(u), email: u.email, createdAt: u.createdAt };
}

export const User = mongoose.model("User", userSchema, "users");
