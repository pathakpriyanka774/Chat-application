import mongoose from "mongoose";

const { ObjectId } = mongoose.Schema.Types;
const envelope = new mongoose.Schema(
  {
    v: { type: Number, required: true },
    epoch: { type: Number, required: true },
    iv: { type: String, required: true },
    ct: { type: String, required: true },
    sig: { type: String, required: true },
  },
  { _id: false }
);
const wrappedKey = new mongoose.Schema(
  {
    user: { type: ObjectId, ref: "User", required: true },
    epk: { type: String, required: true },
    iv: { type: String, required: true },
    ct: { type: String, required: true },
    sig: { type: String, required: true },
  },
  { _id: false }
);

/**
 * A notepad that belongs to a chat. Private to its owner until it's shared; then every
 * member can watch it live, and the people in `editors` can write too.
 * The page itself and the title are encrypted with the notepad's own key.
 */
const padSchema = new mongoose.Schema(
  {
    conversation: { type: ObjectId, ref: "Conversation", required: true },
    owner: { type: ObjectId, ref: "User", required: true },
    ref: { type: String, required: true }, // random id the encryption is bound to
    head: { type: envelope, required: true }, // title
    keys: { type: [wrappedKey], default: [] }, // the notepad key, wrapped by the owner for each person
    shared: { type: Boolean, default: false },
    sharedAt: { type: Date, default: null },
    editors: [{ type: ObjectId, ref: "User" }],
    seq: { type: Number, default: 0 }, // number of the last change
    bytes: { type: Number, default: 0 }, // stored size of the page
    editedAt: { type: Date, default: Date.now },
  },
  { timestamps: true }
);
padSchema.index({ conversation: 1 });

/**
 * One encrypted change to a page (a Yjs update), in order. Now and then a client replaces
 * the older ones with a single change that contains them all (`merged`).
 * _id is "<pad>:<seq>", zero-padded, so a page reads in order straight from the _id index.
 */
const padUpdateSchema = new mongoose.Schema({
  _id: String,
  seq: { type: Number, required: true },
  by: { type: ObjectId, ref: "User", required: true },
  e2ee: { type: envelope, required: true },
  size: { type: Number, required: true },
  merged: { type: Boolean, default: false },
});

export const updateId = (padId, seq) => `${padId}:${String(seq).padStart(12, "0")}`;
/** Every change of a page, optionally only those before `seq`. (";" sorts right after ":".) */
export const updatesOf = (padId, beforeSeq) => ({ _id: { $gt: `${padId}:`, $lt: beforeSeq ? updateId(padId, beforeSeq) : `${padId};` } });

export const Pad = mongoose.model("Pad", padSchema, "pads");
export const PadUpdate = mongoose.model("PadUpdate", padUpdateSchema, "pad_updates");
