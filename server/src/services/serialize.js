import { PUBLIC_USER_FIELDS, toPublicUser } from "../models/User.js";

const id = (v) => (v == null ? null : String(v._id ?? v));

/** Populate spec for a message so the client never needs a second round-trip. */
export const MESSAGE_POPULATE = [
  { path: "sender", select: PUBLIC_USER_FIELDS },
  {
    path: "replyTo",
    select: "sender text attachments kind deletedAt createdAt e2ee",
    populate: { path: "sender", select: PUBLIC_USER_FIELDS },
  },
  { path: "threadParticipants", select: PUBLIC_USER_FIELDS, perDocumentLimit: 3 },
];

function toReplyPreview(r) {
  if (!r || !r._id) return r ? { _id: id(r), missing: true } : null;
  const deleted = Boolean(r.deletedAt);
  return {
    _id: id(r),
    sender: r.sender?._id ? toPublicUser(r.sender) : null,
    text: deleted ? "" : (r.text || "").slice(0, 200),
    e2ee: deleted ? null : r.e2ee || null,
    attachment: deleted ? null : r.attachments?.[0]
      ? { kind: r.attachments[0].kind, name: r.attachments[0].name, url: r.attachments[0].url, mime: r.attachments[0].mime }
      : null,
    deleted,
    createdAt: r.createdAt,
  };
}

export function toMessageDTO(m, extra) {
  if (!m) return null;
  const deleted = Boolean(m.deletedAt);
  return {
    _id: id(m),
    conversation: id(m.conversation),
    sender: m.sender ? toPublicUser(m.sender) : null,
    kind: m.kind || "user",
    ...(m.call && { call: { id: id(m.call.id), kind: m.call.kind, status: m.call.status, duration: m.call.duration || 0 } }),
    text: deleted ? "" : m.text || "",
    attachments: deleted ? [] : m.attachments || [],
    links: deleted ? [] : m.links || [],
    e2ee: deleted ? null : m.e2ee || null,
    hasLinks: !deleted && Boolean(m.hasLinks),
    replyTo: deleted ? null : toReplyPreview(m.replyTo),
    threadRoot: id(m.threadRoot),
    threadCount: m.threadCount || 0,
    threadLastAt: m.threadLastAt || null,
    threadParticipants: (m.threadParticipants || []).filter((u) => u?._id).map(toPublicUser),
    reactions: deleted ? [] : (m.reactions || []).map((r) => ({ emoji: r.emoji, user: id(r.user) })),
    editedAt: m.editedAt || null,
    deleted,
    createdAt: m.createdAt,
    ...extra,
  };
}

function toParticipantDTO(p) {
  return {
    user: toPublicUser(p.user),
    role: p.role,
    joinedAt: p.joinedAt,
    lastReadAt: p.lastReadAt,
    lastDeliveredAt: p.lastDeliveredAt,
  };
}

/** Fields that are the same for every member (safe to broadcast). */
export function toSharedConversationDTO(c) {
  return {
    _id: id(c),
    type: c.type,
    name: c.name || "",
    description: c.description || "",
    avatar: c.avatar || "",
    createdBy: id(c.createdBy),
    orgId: id(c.organization),
    // A direct chat appears in the list once someone has written in it; a group right away.
    started: c.type === "group" || Boolean(c.lastMessage),
    participants: (c.participants || []).map(toParticipantDTO),
    pinnedMessages: (c.pinnedMessages || []).map(id),
    lastMessageAt: c.lastMessageAt,
    createdAt: c.createdAt,
    keyEpoch: c.keyEpoch || 0,
    keyEpochMembers: (c.keyEpochMembers || []).map(id),
  };
}

/** Full conversation as seen by one member, including their personal state. */
export function toConversationDTO(c, userId, { unreadCount = 0 } = {}) {
  const me = c.participants.find((p) => id(p.user) === String(userId));
  const clearedAt = me?.clearedAt || new Date(0);
  const last = c.lastMessage && c.lastMessage._id && new Date(c.lastMessage.createdAt) > clearedAt ? c.lastMessage : null;
  return {
    ...toSharedConversationDTO(c),
    lastMessage: last ? toMessageDTO(last) : null,
    unreadCount,
    pinned: Boolean(me?.pinned),
    muted: Boolean(me?.muted),
    clearedAt,
    role: me?.role || "member",
  };
}
