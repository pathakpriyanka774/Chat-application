import { memo } from "react";
import { assetUrl } from "../../lib/api";
import { avatarColors, initials } from "../../lib/avatar";

/** Circle for people, rounded square for groups. Initials on a stable gradient when there's no photo. */
export const Avatar = memo(function Avatar({ name = "", src, seed, size = 40, online = false, group = false, className = "" }) {
  const [a, b] = avatarColors(seed || name);
  return (
    <span
      className={`avatar ${group ? "is-group" : ""} ${className}`}
      style={{ "--size": `${size}px`, background: src ? "var(--paper-3)" : `linear-gradient(140deg, ${a}, ${b})` }}
      aria-hidden="true"
    >
      {src ? <img src={assetUrl(src)} alt="" loading="lazy" decoding="async" /> : initials(name)}
      {online && <span className="presence" />}
    </span>
  );
});

export function UserAvatar({ user, size, online }) {
  return <Avatar name={user?.displayName} src={user?.avatar} seed={user?._id} size={size} online={online} />;
}

export function ConversationAvatar({ conv, peer, size, online }) {
  if (conv.type === "group") return <Avatar name={conv.name} src={conv.avatar} seed={conv._id} size={size} group />;
  return <UserAvatar user={peer} size={size} online={online} />;
}
