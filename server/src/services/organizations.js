import crypto from "node:crypto";
import { Organization } from "../models/Organization.js";
import { User, toSelfUser } from "../models/User.js";
import { badRequest, conflict } from "../utils/http.js";

const ALPHABET = "23456789ABCDEFGHJKMNPQRSTUVWXYZ"; // nothing that looks like something else
const newCode = () => Array.from({ length: 10 }, () => ALPHABET[crypto.randomInt(ALPHABET.length)]).join("");
export const normalizeCode = (code) => code.toUpperCase().replace(/[^A-Z0-9]/g, "");
const showCode = (code) => `${code.slice(0, 5)}-${code.slice(5)}`;

/** Production doesn't build indexes by itself (see config/db.js); these are needed for correctness. */
export async function ensureOrganizationIndexes() {
  await Organization.createIndexes();
  await User.collection.createIndex({ organization: 1 });
}

/** The signed-in user's own view of their account, with their organization. */
export async function selfDTO(user) {
  const org = user.organization && (await Organization.findById(user.organization).lean());
  const isOwner = Boolean(org) && String(org.owner) === String(user._id);
  return {
    ...toSelfUser(user),
    organization: org ? { _id: String(org._id), name: org.name, isOwner, ...(isOwner && { code: showCode(org.code) }) } : null,
  };
}

// The path tells the form which field the message belongs to.
export async function findByCode(code) {
  const message = "That invite code isn't valid. Ask for the current one.";
  const org = await Organization.findOne({ code: normalizeCode(code) }).lean();
  if (!org) throw badRequest(message, [{ path: "organizationCode", message }]);
  return org;
}

export async function createOrganization(name, owner) {
  const taken = () => {
    const message = `${name} is already on ChitChat. Ask them for an invite code to join.`;
    return conflict(message, [{ path: "organizationName", message }]);
  };
  if (await Organization.findByName(name)) throw taken();
  try {
    return await Organization.create({ name, owner, code: newCode() });
  } catch (err) {
    if (err?.code === 11000) throw taken();
    throw err;
  }
}

export const renewCode = (organizationId) => Organization.updateOne({ _id: organizationId }, { $set: { code: newCode() } });

/** After the owner left: the longest-standing account takes over; an empty organization goes. */
export async function replaceOwner(org, leavingId) {
  if (String(org.owner) !== String(leavingId)) return null;
  const next = await User.findOne({ organization: org._id }, { _id: 1 }).sort({ _id: 1 }).lean();
  if (next) await Organization.updateOne({ _id: org._id }, { $set: { owner: next._id } });
  else await Organization.deleteOne({ _id: org._id });
  return next ? String(next._id) : null;
}
