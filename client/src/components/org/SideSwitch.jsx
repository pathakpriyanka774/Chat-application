import { Building2, Globe } from "lucide-react";
import { useNavigate, useParams } from "react-router";
import { onSide, sideOfConv, useSide } from "../../lib/access";
import { useAuth } from "../../store/auth";
import { useChat } from "../../store/chat";
import { useUI } from "../../store/ui";

function useUnreadOn(side) {
  const user = useAuth((s) => s.user);
  return useChat((s) => Object.values(s.conversations).filter((c) => !c.muted && c.unreadCount > 0 && onSide(c, user, side)).length);
}

/**
 * For a public account in an organization: one tap between the public side and the organization.
 * Each has its own chats, groups and contacts.
 */
export function SideSwitch() {
  const user = useAuth((s) => s.user);
  const side = useSide();
  const navigate = useNavigate();
  const { conversationId } = useParams();
  const unread = { public: useUnreadOn("public"), org: useUnreadOn("org") };

  function go(next) {
    if (next === side) return;
    useUI.getState().setSide(next);
    // A chat from the other side doesn't stay open beside this side's list.
    const conv = conversationId && useChat.getState().conversations[conversationId];
    if (conv && sideOfConv(conv, user) !== next) navigate("/");
  }

  const tabs = [
    ["public", "Public", Globe],
    ["org", user.organization.name, Building2],
  ];
  return (
    <div className={`side-switch is-${side}`} role="tablist" aria-label="Which side">
      {tabs.map(([id, label, Icon]) => (
        <button key={id} role="tab" aria-selected={side === id} onClick={() => go(id)} title={id === "org" ? `${label}: its people, chats and groups` : "Everyone else on ChitChat"}>
          <Icon size={15} aria-hidden="true" />
          <span>{label}</span>
          {side !== id && unread[id] > 0 && (
            <span className="badge" aria-label={`${unread[id]} unread`}>
              {unread[id]}
            </span>
          )}
        </button>
      ))}
    </div>
  );
}
