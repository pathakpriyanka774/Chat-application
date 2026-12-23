import mongoose from "mongoose";

const { ObjectId } = mongoose.Schema.Types;

/**
 * One voice or video call between two people, for the Calls list. The call itself goes
 * straight between their devices (WebRTC, encrypted by it end to end); the server only
 * introduces them (socket/calls.js) and keeps this record: who, when, how it ended.
 */
const callSchema = new mongoose.Schema(
  {
    caller: { type: ObjectId, ref: "User", required: true },
    callee: { type: ObjectId, ref: "User", required: true },
    conversation: { type: ObjectId, ref: "Conversation", required: true },
    kind: { type: String, enum: ["audio", "video"], required: true },
    // ringing → active → ended; or ringing → missed (no answer, or the caller gave up) / declined;
    // failed: answered but the two devices never connected
    status: { type: String, enum: ["ringing", "active", "ended", "missed", "declined", "failed"], default: "ringing" },
    endReason: { type: String, default: "" }, // "busy", "no-answer", "connection"…
    answeredAt: { type: Date, default: null },
    endedAt: { type: Date, default: null },
    // Removed from these people's call lists (the chat keeps its entry).
    hiddenFor: { type: [ObjectId], default: [] },
  },
  { timestamps: true }
);

callSchema.index({ caller: 1, createdAt: -1 });
callSchema.index({ callee: 1, createdAt: -1 });

export const Call = mongoose.model("Call", callSchema, "calls");
