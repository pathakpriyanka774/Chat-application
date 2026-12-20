import mongoose from "mongoose";

const { ObjectId } = mongoose.Schema.Types;

/** A closed space: its people find and message only each other (see services/access.js). */
const organizationSchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true, maxlength: 60 },
    owner: { type: ObjectId, ref: "User", required: true },
    // Whoever knows it can join. Only the owner sees it and can replace it.
    code: { type: String, required: true, unique: true },
  },
  { timestamps: true }
);

const CI = { locale: "en", strength: 2 };
organizationSchema.index({ name: 1 }, { unique: true, collation: CI });
organizationSchema.statics.findByName = function findByName(name) {
  return this.findOne({ name }).collation(CI);
};

export const Organization = mongoose.model("Organization", organizationSchema, "organizations");
