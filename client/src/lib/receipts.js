const ts = (v) => (v ? Date.parse(v) : 0);

/** Lowest read / delivered high-water mark across everyone except me. */
export function receiptMarks(conv, me) {
  const others = conv.participants.filter((p) => p.user._id !== me);
  if (!others.length) return { read: 0, delivered: 0 };
  return {
    read: Math.min(...others.map((p) => ts(p.lastReadAt))),
    delivered: Math.min(...others.map((p) => ts(p.lastDeliveredAt))),
  };
}

/** sending → sent → delivered → seen (or failed) */
export function receiptStatus(msg, marks) {
  if (msg.failed) return "failed";
  if (msg.pending) return "sending";
  const t = ts(msg.createdAt);
  if (marks.read && marks.read >= t) return "seen";
  if (marks.delivered && marks.delivered >= t) return "delivered";
  return "sent";
}
