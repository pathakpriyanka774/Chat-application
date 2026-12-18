import { PUBLIC_USER_FIELDS, toPublicUser } from "../models/User.js";

const id = (v) => (v == null ? null : String(v._id ?? v));

/** Populate spec for a message so the client never needs a second round-trip. */
export const MESSAGE_POPULATE = [
  { path: "sender", select: PUBLIC_USER_FIELDS },
  {
    path: "replyTo",
    select: "sender text attachments kind deletedAt createdAt",
    populate: { path: "sender", select: "username displayName" },
  },
  { path: "threadParticipants", select: PUBLIC_USER_FIELDS, perDocumentLimit: 3 },
];

function toReplyPreview(r) {
  if (!r || !r._id) return r ? { _id: id(r), missing: true } : null;
  const deleted = Boolean(r.deletedAt);
  return {
    _id: id(r),
    sender: r.sender ? { _id: id(r.sender), displayName: r.sender.displayName || r.sender.username } : null,
    text: deleted ? "" : (r.text || "").slice(0, 200),
    attachment: deleted ? null : r.attachments?.[0]
      ? { kind: r.attachments[0].kind, name: r.attachments[0].name, url: r.attachments[0].url }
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
    text: deleted ? "" : m.text || "",
    attachments: deleted ? [] : m.attachments || [],
    links: deleted ? [] : m.links || [],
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
    participants: (c.participants || []).map(toParticipantDTO),
    pinnedMessages: (c.pinnedMessages || []).map(id),
    lastMessageAt: c.lastMessageAt,
    createdAt: c.createdAt,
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
