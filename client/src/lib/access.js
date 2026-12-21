import { useAuth } from "../store/auth";
import { peerOf, useChat } from "../store/chat";
import { useUI } from "../store/ui";

/**
 * Sides (see server/src/services/access.js): the public side, and an organization. An account
 * made for an organization has only that. A public account in an organization has both and
 * switches between them; each side has its own chats, groups and contacts.
 */
export const orgIdOf = (user) => user?.organization?._id ?? null;
export const hasBothSides = (user) => Boolean(user && !user.orgOnly && user.organization);
/** Made for an organization and not (or no longer) let in. */
export const isWaiting = (user) => Boolean(user?.orgOnly && !user.organization);

/** The side the app shows: "public" or "org". */
export const sideFor = (user, chosen) => (user?.orgOnly ? "org" : hasBothSides(user) && chosen === "org" ? "org" : "public");
export const currentSide = () => sideFor(useAuth.getState().user, useUI.getState().side);
export const useSide = () => sideFor(useAuth((s) => s.user), useUI((s) => s.side));

/** Which side a chat is on, for this user. Chats of an organization they left count as public ones (closed). */
export const sideOfConv = (conv, user) => (conv.orgId && conv.orgId === orgIdOf(user) ? "org" : "public");
/** Whether to list a chat on a side. With only one side, everything is on it. */
export const onSide = (conv, user, side) => !hasBothSides(user) || sideOfConv(conv, user) === side;

const first = (u) => u?.displayName?.split(" ")[0] || "They";

/** Why this chat can't be written in, or null if it can. The server enforces it too. */
export function closedReason(conv, user) {
  const peer = conv.type === "direct" ? peerOf(conv, user._id) : null;
  if (conv.orgId) {
    if (conv.orgId !== orgIdOf(user)) return "You're no longer in this chat's organization, so you can read it but not write in it.";
    if (peer && peer.orgId !== conv.orgId) return `${first(peer)} is no longer in ${user.organization.name}, so you can read this chat but not write in it.`;
    return null;
  }
  if (user.orgOnly) return `Your account is only for ${user.organization?.name || "your organization"}, so you can read this chat but not write in it.`;
  if (peer?.orgOnly) return `${first(peer)} now uses ChitChat only inside an organization, so you can read this chat but not write in it.`;
  return null;
}

export function useClosedReason(conversationId) {
  const user = useAuth((s) => s.user);
  return useChat((s) => (s.conversations[conversationId] ? closedReason(s.conversations[conversationId], user) : null));
}
