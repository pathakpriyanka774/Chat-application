import mongoose from "mongoose";

const { ObjectId } = mongoose.Schema.Types;

const EPOCH = () => new Date(0);

/**
 * Read receipts are tracked per participant as high-water marks
 * (lastDeliveredAt / lastReadAt) instead of per-message arrays.
 * One write per "read" event instead of one write per message.
 */
const participantSchema = new mongoose.Schema(
  {
    user: { type: ObjectId, ref: "User", required: true },
    role: { type: String, enum: ["admin", "member"], default: "member" },
    joinedAt: { type: Date, default: Date.now },
    lastReadAt: { type: Date, default: EPOCH },
    lastDeliveredAt: { type: Date, default: EPOCH },
    // Per-user preferences
    pinned: { type: Boolean, default: false },
    muted: { type: Boolean, default: false },
    // "Clear chat": hide messages older than this for this user only
    clearedAt: { type: Date, default: EPOCH },
    // "Delete chat" (for me): hidden from my list until a newer message arrives
    hiddenAt: { type: Date, default: null },
  },
  { _id: false }
);

const conversationSchema = new mongoose.Schema(
  {
    type: { type: String, enum: ["direct", "group"], required: true },
    // Sorted "<idA>:<idB>" so a pair of users only ever has one direct chat on each side;
    // inside an organization it's prefixed with "<orgId>|" (see directKeyFor)
    directKey: { type: String },
    name: { type: String, trim: true, maxlength: 60 },
    description: { type: String, trim: true, maxlength: 300, default: "" },
    avatar: { type: String, default: "" },
    createdBy: { type: ObjectId, ref: "User" },
    // The side it belongs to: an organization, or the public side (null). See services/access.js.
    organization: { type: ObjectId, ref: "Organization", default: null },
    participants: { type: [participantSchema], default: [] },
    lastMessage: { type: ObjectId, ref: "Message" },
    lastMessageAt: { type: Date, default: Date.now },
    pinnedMessages: [{ type: ObjectId, ref: "Message" }],
    // Current end-to-end key epoch and the members it was wrapped for. When membership
    // no longer matches, the next sender creates a new epoch (see keys.controller.js).
    keyEpoch: { type: Number, default: 0 },
    keyEpochMembers: [{ type: ObjectId, ref: "User" }],
  },
  { timestamps: true }
);

conversationSchema.index({ "participants.user": 1, lastMessageAt: -1 });
conversationSchema.index(
  { directKey: 1 },
  { unique: true, partialFilterExpression: { directKey: { $type: "string" } } }
);

conversationSchema.methods.participantOf = function participantOf(userId) {
  const id = String(userId);
  return this.participants.find((p) => String(p.user?._id ?? p.user) === id);
};

export const directKeyFor = (a, b, organization = null) => `${organization ? `${organization}|` : ""}${[String(a), String(b)].sort().join(":")}`;

export const Conversation = mongoose.model("Conversation", conversationSchema, "conversations");
