import mongoose from "mongoose";

/** Who can see a contact detail: everyone who can see my profile, no one, or the people I chose. */
export const VISIBILITY = ["everyone", "nobody", "selected"];
export const MAX_ALLOWED = 200;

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
    // Who can find and message this account: see services/access.js.
    organization: { type: mongoose.Schema.Types.ObjectId, ref: "Organization", default: null, index: true },
    // Made for an organization (signed up with its code, or creating it): no public side.
    orgOnly: { type: Boolean, default: false },
    // Asked to join with an invite code; the organization's owner lets them in or not.
    pendingOrganization: { type: mongoose.Schema.Types.ObjectId, ref: "Organization", default: null, index: true },
    pendingSince: { type: Date, default: null },
    isPrivate: { type: Boolean, default: false },
    // Optional phone number, international format (+15551234567). Who sees it and the email: `privacy`.
    phone: { type: String, trim: true, maxlength: 20, default: "" },
    privacy: {
      phone: { type: String, enum: VISIBILITY, default: "nobody" },
      phoneAllow: { type: [mongoose.Schema.Types.ObjectId], ref: "User", default: [] },
      email: { type: String, enum: VISIBILITY, default: "nobody" },
      emailAllow: { type: [mongoose.Schema.Types.ObjectId], ref: "User", default: [] },
    },
    // Legacy (2023) fields: base64 SVG avatars from multiavatar
    isAvatarImageSet: { type: Boolean, select: false },
    avatarImage: { type: String, default: "" },
    // End-to-end encryption (see shared/e2ee-core.js). The server stores only public keys
    // and the private keys sealed with a key derived from the password in the browser.
    kdf: { salt: String, iterations: Number },
    publicKeys: { dh: String, sign: String },
    keyVault: { iv: String, ct: String },
    // Key to the user's "Saved" space, encrypted to their own public key.
    savedKey: { epk: String, iv: String, ct: String, sig: String },
  },
  { timestamps: true }
);

/** Fields safe to expose to other users. */
export const PUBLIC_USER_FIELDS = "username displayName bio avatar avatarImage lastSeen publicKeys organization orgOnly";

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
    orgId: u.organization ? String(u.organization) : null,
    orgOnly: Boolean(u.orgOnly),
    publicKeys: u.publicKeys?.dh ? { dh: u.publicKeys.dh, sign: u.publicKeys.sign } : null,
  };
}

export function toSelfUser(u) {
  return {
    ...toPublicUser(u),
    email: u.email,
    phone: u.phone || "",
    privacy: {
      phone: u.privacy?.phone || "nobody",
      phoneAllow: (u.privacy?.phoneAllow || []).map(String),
      email: u.privacy?.email || "nobody",
      emailAllow: (u.privacy?.emailAllow || []).map(String),
    },
    isPrivate: Boolean(u.isPrivate),
    createdAt: u.createdAt,
    kdf: u.kdf?.salt ? { salt: u.kdf.salt, iterations: u.kdf.iterations } : null,
    keyVault: u.keyVault?.ct ? { iv: u.keyVault.iv, ct: u.keyVault.ct } : null,
  };
}

/** The contact details `u` shows to `viewerId` (their own: all of them). */
export function contactFor(u, viewerId) {
  const mine = String(u._id) === String(viewerId);
  const sees = (field) => {
    const mode = u.privacy?.[field] || "nobody";
    return mine || mode === "everyone" || (mode === "selected" && (u.privacy?.[`${field}Allow`] || []).some((id) => String(id) === String(viewerId)));
  };
  return { ...(u.phone && sees("phone") && { phone: u.phone }), ...(u.email && sees("email") && { email: u.email }) };
}

export const User = mongoose.model("User", userSchema, "users");
