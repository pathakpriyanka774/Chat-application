import { Bookmark, BookUser, CircleDashed, LogOut, MessagesSquare, Moon, Phone, Settings, Sun, Users } from "lucide-react";
import { useNavigate, useParams } from "react-router";
import { MOBILE, useMediaQuery } from "../hooks/useMediaQuery";
import { onSide, useSide } from "../lib/access";
import { useDragging, useDropTarget } from "../lib/drag";
import { useAuth } from "../store/auth";
import { ANDROID } from "../lib/platform";
import { useChat } from "../store/chat";
import { useMomentGroups } from "./moments/useMomentGroups";
import { useSaved } from "../store/saved";
import { useUI } from "../store/ui";
import { UserAvatar } from "./common/Avatar";

const ITEMS = [
  { id: "chats", label: "Chats", icon: MessagesSquare },
  { id: "contacts", label: "Contacts", icon: BookUser },
  { id: "groups", label: "Groups", icon: Users },
  { id: "calls", label: "Calls", icon: Phone },
  { id: "moments", label: "Moments", icon: CircleDashed },
  { id: "saved", label: "Saved", icon: Bookmark },
  { id: "settings", label: "Settings", icon: Settings },
];

/**
 * On a phone (the Android app, or a narrow browser) the bar at the bottom has room for five:
 * Settings opens from the ⋮ menu in Chats and Saved from the top of Chats.
 */
export const useCompactNav = () => useMediaQuery(MOBILE) || ANDROID;

/** People with moments not seen yet, on the Moments tab. */
function MomentsBadge() {
  const n = useMomentGroups().others.filter((g) => g.unseen).length;
  return n > 0 && <span className="rail-badge is-moments">{n > 99 ? "99+" : n}</span>;
}

/** Unread on the side shown (see SideSwitch for the other one). */
function useUnread(groupsOnly) {
  const user = useAuth((s) => s.user);
  const side = useSide();
  return useChat((s) => {
    let n = 0;
    for (const c of Object.values(s.conversations)) {
      if (c.muted || (groupsOnly && c.type !== "group") || !onSide(c, user, side)) continue;
      n += c.unreadCount || 0;
    }
    return n;
  });
}

export function NavRail({ inert }) {
  const navigate = useNavigate();
  const { conversationId } = useParams();
  const section = useUI((s) => s.section);
  const setSection = useUI((s) => s.setSection);
  const theme = useUI((s) => s.theme);
  const setTheme = useUI((s) => s.setTheme);
  const user = useAuth((s) => s.user);
  const logout = useAuth((s) => s.logout);
  const phone = useMediaQuery(MOBILE); // no Settings or profile in the bottom bar: they open from the ⋮ menu in Chats
  const compact = useCompactNav();
  // Settings, profile and notifications (and on phones Saved) open from the top of Chats: Chats stays lit.
  const fromChats = section === "notifications" || (compact && section === "saved") || (phone && (section === "settings" || section === "profile"));
  const items = ITEMS.filter((it) => !(phone && it.id === "settings") && !(compact && it.id === "saved"));
  const unread = { chats: useUnread(false), groups: useUnread(true) };
  const dark = theme === "dark" || (theme === "system" && matchMedia("(prefers-color-scheme: dark)").matches);

  const fromChat = useDragging((s) => s.from === "chat");
  const { over, dropProps } = useDropTarget({ from: "chat", onItems: (d) => useSaved.getState().saveFromChat(d) });

  const go = (id) => {
    setSection(id);
    // On phones the list pane is hidden while a chat is open; go back to it.
    if (conversationId && window.innerWidth < 768) navigate("/");
  };

  return (
    <nav className="rail" aria-label="Main" inert={inert}>
      <img className="rail-logo" src="/logo.svg" alt="ChitChat" width="40" height="40" />
      <ul className="rail-items">
        {items.map(({ id, label, icon: Icon }) => (
          <li key={id}>
            <button
              className={`rail-item ${id === "saved" && fromChat ? (over ? "drop-hint over" : "drop-hint") : ""}`}
              aria-current={section === id || (id === "chats" && fromChats) ? "page" : undefined}
              onClick={() => go(id)}
              {...(id === "saved" && dropProps)}
            >
              <span className="rail-icon">
                <Icon size={21} />
                {unread[id] > 0 && <span className="rail-badge">{unread[id] > 99 ? "99+" : unread[id]}</span>}
                {id === "moments" && <MomentsBadge />}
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
