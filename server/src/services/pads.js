import { Conversation } from "../models/Conversation.js";
import { Pad, PadUpdate, updatesOf } from "../models/Pad.js";
import { PUBLIC_USER_FIELDS } from "../models/User.js";
import { isObjectId, notFound } from "../utils/http.js";
import { forget } from "./notifications.js";

const same = (a, b) => String(a?._id ?? a) === String(b);

export const ownsPad = (pad, userId) => same(pad.owner, userId);
export const canEditPad = (pad, userId) => ownsPad(pad, userId) || (pad.shared && pad.editors.some((e) => same(e, userId)));

/** A notepad this user may see, with the ids of the chat's members. 404 otherwise. */
export async function loadPad(padId, userId) {
  const pad = isObjectId(padId) ? await Pad.findById(padId).populate({ path: "owner", select: PUBLIC_USER_FIELDS }).lean() : null;
  if (!pad || !(pad.shared || ownsPad(pad, userId))) throw notFound("Notepad not found");
  const conv = await Conversation.findOne({ _id: pad.conversation, "participants.user": userId }, { type: 1, name: 1, organization: 1, "participants.user": 1 }).lean();
  if (!conv) throw notFound("Notepad not found");
  return { pad, members: conv.participants.map((p) => String(p.user)), conv };
}

export async function deletePads(filter) {
  const pads = await Pad.find(filter, { _id: 1 }).lean();
  if (!pads.length) return;
  await Pad.deleteMany({ _id: { $in: pads.map((p) => p._id) } });
  await Promise.all(pads.map((p) => PadUpdate.deleteMany(updatesOf(p._id))));
  await forget({ pad: { $in: pads.map((p) => p._id) } }); // nothing left to ask about
}
