import mongoose from "mongoose";

const { ObjectId } = mongoose.Schema.Types;

/**
 * One thing a user keeps in their private "Saved" space: a file, a note or a link.
 * Titles, notes, collections, file names, file keys and where it came from are all inside
 * the encrypted envelope; the server only knows what it needs to store and serve the file.
 */
const savedItemSchema = new mongoose.Schema(
  {
    owner: { type: ObjectId, ref: "User", required: true },
    kind: { type: String, enum: ["image", "video", "audio", "voice", "file", "note", "link"], required: true },
    file: { type: new mongoose.Schema({ url: { type: String, required: true }, size: Number }, { _id: false }), default: undefined },
    e2ee: {
      type: new mongoose.Schema(
        {
          v: { type: Number, required: true },
          epoch: { type: Number, required: true },
          iv: { type: String, required: true },
          ct: { type: String, required: true },
          sig: { type: String, required: true },
        },
        { _id: false }
      ),
      required: true,
    },
    pinned: { type: Boolean, default: false },
  },
  { timestamps: true }
);

savedItemSchema.index({ owner: 1, createdAt: -1 });
savedItemSchema.index({ "file.url": 1 });

export const SavedItem = mongoose.model("SavedItem", savedItemSchema, "saved_items");
