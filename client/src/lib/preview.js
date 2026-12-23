import { callLine } from "./call-text";
import { formatDuration } from "./format";

/** One-line summary of a message for the chat list, notifications and reply quotes. */
export function messagePreview(m, me) {
  if (!m) return "";
  if (m.deleted) return "Message deleted";
  const who = m.sender?._id === me ? "You" : m.sender?.displayName || "Someone";
  if (m.kind === "system") return `${who} ${m.text}`;
  if (m.kind === "call" && m.call) return callLine(m.call, m.sender?._id === me);
  if (m.locked) return "Message can't be opened";
  const a = m.attachments?.[0] ?? m.attachment;
  if (m.text) return m.text;
  if (!a) return "";
  if (a.kind === "voice") return `Voice message${a.duration ? ` (${formatDuration(a.duration)})` : ""}`;
  if (a.kind === "image") return m.attachments?.length > 1 ? `${m.attachments.length} photos` : "Photo";
  if (a.kind === "video") return "Video";
  if (a.kind === "audio") return a.name || "Audio";
  return a.name || "File";
}
