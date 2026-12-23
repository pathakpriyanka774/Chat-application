import mongoose from "mongoose";

const { ObjectId } = mongoose.Schema.Types;

const attachmentSchema = new mongoose.Schema(
  {
    kind: { type: String, enum: ["image", "video", "audio", "voice", "file"], required: true },
    url: { type: String, required: true },
    name: { type: String, maxlength: 255 },
    mime: { type: String, maxlength: 120 },
    size: { type: Number, min: 0 },
    width: Number,
    height: Number,
    duration: Number, // seconds (audio / voice / video)
    waveform: { type: [Number], default: undefined }, // 0..1 peaks (plaintext legacy messages only)
  },
  { _id: false }
);

const reactionSchema = new mongoose.Schema(
  {
    emoji: { type: String, required: true, maxlength: 16 },
    user: { type: ObjectId, ref: "User", required: true },
  },
  { _id: false }
);

/** Encrypted body: AES-GCM under the conversation's epoch key, signed by the sender. */
const e2eeSchema = new mongoose.Schema(
  {
    v: { type: Number, required: true },
    epoch: { type: Number, required: true },
    iv: { type: String, required: true },
    ct: { type: String, required: true },
    sig: { type: String, required: true },
  },
  { _id: false }
);

const callEntrySchema = new mongoose.Schema(
  {
    id: { type: ObjectId, ref: "Call" },
    kind: { type: String, enum: ["audio", "video"] },
    status: { type: String, enum: ["ended", "missed", "declined", "failed"] },
    duration: { type: Number, default: 0 }, // seconds, from answer to hang-up
  },
  { _id: false }
);

const messageSchema = new mongoose.Schema(
  {
    conversation: { type: ObjectId, ref: "Conversation", required: true },
    sender: { type: ObjectId, ref: "User" },
    // "call": a voice or video call in this chat, written by the server when it ends (sender: the caller)
    kind: { type: String, enum: ["user", "system", "call"], default: "user" },
    call: { type: callEntrySchema, default: undefined },
    text: { type: String, maxlength: 5000, default: "" },
    attachments: { type: [attachmentSchema], default: [] },
    links: { type: [String], default: [] }, // plaintext (system/legacy) messages only
    e2ee: { type: e2eeSchema, default: undefined },
    hasLinks: { type: Boolean, default: false }, // lets the "Links" tab find encrypted messages
    // WhatsApp-style quoted reply (stays in main timeline)
    replyTo: { type: ObjectId, ref: "Message", default: null },
    // Slack-style thread: replies carry threadRoot and are hidden from main timeline
    threadRoot: { type: ObjectId, ref: "Message", default: null },
    threadCount: { type: Number, default: 0 },
    threadLastAt: Date,
    threadParticipants: [{ type: ObjectId, ref: "User" }],
    reactions: { type: [reactionSchema], default: [] },
    editedAt: Date,
    deletedAt: Date,
    legacyId: { type: ObjectId, select: false },
  },
  { timestamps: true }
);

// Timeline pagination, unread counts, thread loading
messageSchema.index({ conversation: 1, threadRoot: 1, createdAt: -1 });
// Shared media / files / links panels
messageSchema.index({ conversation: 1, "attachments.kind": 1, createdAt: -1 });
messageSchema.index({ conversation: 1, links: 1, createdAt: -1 });
messageSchema.index({ conversation: 1, hasLinks: 1, createdAt: -1 });
messageSchema.index({ legacyId: 1 }, { sparse: true });

// New collection name so the legacy "messages" collection stays untouched
// until scripts/migrate-legacy.js has converted it.
export const Message = mongoose.model("Message", messageSchema, "chat_messages");
