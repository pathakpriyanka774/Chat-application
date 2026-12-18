import mongoose from "mongoose";

const { ObjectId } = mongoose.Schema.Types;

/**
 * One member's copy of a conversation key for one epoch, encrypted to that member's
 * X25519 public key and signed by the member who created the epoch. The server can't
 * decrypt these; it only stores and hands them out to their recipient.
 */
const conversationKeySchema = new mongoose.Schema(
  {
    conversation: { type: ObjectId, ref: "Conversation", required: true },
    epoch: { type: Number, required: true },
    recipient: { type: ObjectId, ref: "User", required: true },
    createdBy: { type: ObjectId, ref: "User", required: true },
    epk: { type: String, required: true },
    iv: { type: String, required: true },
    ct: { type: String, required: true },
    sig: { type: String, required: true },
  },
  { timestamps: { createdAt: true, updatedAt: false } }
);

conversationKeySchema.index({ conversation: 1, epoch: 1, recipient: 1 }, { unique: true });
conversationKeySchema.index({ recipient: 1, conversation: 1, epoch: 1 });

export const ConversationKey = mongoose.model("ConversationKey", conversationKeySchema, "conversation_keys");
