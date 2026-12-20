import { useAuth } from "../store/auth";
import { peerOf, useChat } from "../store/chat";

/**
 * Why this chat can't be written in, or null if it can. People in an organization only write
 * to each other, so a chat that crosses its border is read-only. The server enforces it too.
 */
export function closedReason(conv, user) {
  const mine = user.orgId || null;
  const peer = conv.type === "direct" ? peerOf(conv, user._id) : null;
  if (((conv.type === "direct" ? peer?.orgId : conv.orgId) || null) === mine) return null;
  if (mine) return `This chat is outside ${user.organization?.name || "your organization"}, so you can read it but not write in it.`;
  return `${peer ? peer.displayName.split(" ")[0] : "This group"} is now part of an organization, so you can read this chat but not write in it.`;
}

export function useClosedReason(conversationId) {
  const user = useAuth((s) => s.user);
  return useChat((s) => (s.conversations[conversationId] ? closedReason(s.conversations[conversationId], user) : null));
}
