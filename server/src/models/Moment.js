import mongoose from "mongoose";

const { ObjectId } = mongoose.Schema.Types;

/** How long a moment can be seen. */
export const MOMENT_TTL_MS = 24 * 60 * 60 * 1000;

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
 * A photo, video or few words that people see for a day (a story, a status). A photo or words
 * can have music: a clip from the owner's own song, uploaded like the photo (`music`), or a
 * track from the free music library, which is only named inside the encrypted part.
 *
 * It belongs to one side, like a chat: the public side or an organization. Everything in it
 * is encrypted in the owner's browser with the moment's own key, which is wrapped for each
 * person who may see it (`keys`): the people the owner has a direct chat with on that side.
 * The server sees only who posted, who may see it, who has, and how big the file is.
 *
 * Comments go to the owner only (like a reply), encrypted with the moment's key and signed
 * by whoever wrote them. They live and die with the moment.
 *
 * Gone after a day: lists ignore it once `expiresAt` passes, and services/moments.js deletes
 * it together with its file within minutes, and on every start. (Not a TTL index: MongoDB
 * would delete the moment without its file while the server sleeps, leaving the file behind.)
 */
const momentSchema = new mongoose.Schema(
  {
    owner: { type: ObjectId, ref: "User", required: true },
    organization: { type: ObjectId, ref: "Organization", default: null },
    ref: { type: String, required: true }, // random id the encryption is bound to
    kind: { type: String, enum: ["image", "video", "text"], required: true },
    media: {
      type: new mongoose.Schema({ url: { type: String, required: true }, size: { type: Number, min: 0 } }, { _id: false }),
      default: undefined,
    },
    music: {
      type: new mongoose.Schema({ url: { type: String, required: true }, size: { type: Number, min: 0 } }, { _id: false }),
      default: undefined,
    },
    e2ee: { type: envelope, required: true }, // text, caption, colours, the files' keys, the music's name and part
    keys: { type: [wrappedKey], default: [] },
    views: {
      type: [new mongoose.Schema({ user: { type: ObjectId, ref: "User", required: true }, at: { type: Date, default: Date.now } }, { _id: false })],
      default: [],
    },
    comments: {
      type: [
        new mongoose.Schema({
          user: { type: ObjectId, ref: "User", required: true },
          e2ee: { type: envelope, required: true },
          at: { type: Date, default: Date.now },
        }),
      ],
      default: [],
    },
    commentCount: { type: Number, default: 0 },
    expiresAt: { type: Date, required: true },
  },
  { timestamps: true }
);

momentSchema.index({ "keys.user": 1, expiresAt: 1 }); // what I may see
momentSchema.index({ owner: 1, expiresAt: 1 }); // mine
momentSchema.index({ expiresAt: 1 }); // the sweeper's

export const Moment = mongoose.model("Moment", momentSchema, "moments");
