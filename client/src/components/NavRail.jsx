import { BookUser, LogOut, MessagesSquare, Moon, Phone, Settings, Sun, Users } from "lucide-react";
import { useNavigate, useParams } from "react-router";
import { useAuth } from "../store/auth";
import { useChat } from "../store/chat";
import { useUI } from "../store/ui";
import { UserAvatar } from "./common/Avatar";

const ITEMS = [
  { id: "chats", label: "Chats", icon: MessagesSquare },
  { id: "contacts", label: "Contacts", icon: BookUser },
  { id: "groups", label: "Groups", icon: Users },
  { id: "calls", label: "Calls", icon: Phone },
  { id: "settings", label: "Settings", icon: Settings },
];

function useUnread(groupsOnly) {
  return useChat((s) => {
    let n = 0;
    for (const c of Object.values(s.conversations)) {
      if (c.muted || (groupsOnly && c.type !== "group")) continue;
      n += c.unreadCount || 0;
    }
    return n;
  });
}

export function NavRail() {
  const navigate = useNavigate();
  const { conversationId } = useParams();
  const section = useUI((s) => s.section);
  const setSection = useUI((s) => s.setSection);
  const theme = useUI((s) => s.theme);
  const setTheme = useUI((s) => s.setTheme);
  const user = useAuth((s) => s.user);
  const logout = useAuth((s) => s.logout);
  const unread = { chats: useUnread(false), groups: useUnread(true) };
  const dark = theme === "dark" || (theme === "system" && matchMedia("(prefers-color-scheme: dark)").matches);

  const go = (id) => {
    setSection(id);
    // On phones the list pane is hidden while a chat is open; go back to it.
    if (conversationId && window.innerWidth < 768) navigate("/");
  };

  return (
    <nav className="rail" aria-label="Main">
      <img className="rail-logo" src="/logo.svg" alt="ChitChat" width="40" height="40" />
      <ul className="rail-items">
        {ITEMS.map(({ id, label, icon: Icon }) => (
          <li key={id}>
            <button className="rail-item" aria-current={section === id ? "page" : undefined} onClick={() => go(id)}>
              <span className="rail-icon">
                <Icon size={21} />
                {unread[id] > 0 && <span className="rail-badge">{unread[id] > 99 ? "99+" : unread[id]}</span>}
              </span>
              <span className="rail-label">{label}</span>
            </button>
          </li>
        ))}
      </ul>
      <div className="rail-foot">
        <button
          className="rail-item compact"
          onClick={() => setTheme(dark ? "light" : "dark")}
          aria-label={dark ? "Switch to light theme" : "Switch to dark theme"}
          title={theme === "system" ? "Following system theme" : undefined}
        >
          <span className="rail-icon">{dark ? <Sun size={20} /> : <Moon size={20} />}</span>
        </button>
        <button className="rail-item compact profile" aria-current={section === "profile" ? "page" : undefined} onClick={() => go("profile")} aria-label="Your profile">
          <UserAvatar user={user} size={36} />
        </button>
        <button className="rail-item compact" onClick={logout} aria-label="Log out">
          <span className="rail-icon">
            <LogOut size={19} />
          </span>
        </button>
      </div>
    </nav>
  );
}
