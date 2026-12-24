import { Bell, BellOff, Bookmark, Building2, CheckCheck, CircleFadingPlus, EllipsisVertical, Moon, Pin, PinOff, Search, Settings, SquarePen, Sun, Trash2, UserPlus, Users } from "lucide-react";
import { memo, useDeferredValue, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useNavigate, useParams } from "react-router";
import { api } from "../../lib/api";
import { formatListTime } from "../../lib/format";
import { messagePreview } from "../../lib/preview";
import { receiptMarks, receiptStatus } from "../../lib/receipts";
import { onSide, useSide } from "../../lib/access";
import { useAuth } from "../../store/auth";
import { conversationTitle, isStarted, peerOf, sortConversations, useChat } from "../../store/chat";
import { toast } from "../../store/toast";
import { useUI } from "../../store/ui";
import { ConversationAvatar, UserAvatar } from "../common/Avatar";
import { DeleteChatDialog } from "../common/DeleteChatDialog";
import { Menu } from "../common/Popover";
import { Receipt } from "../common/Receipt";
import { NotificationsButton } from "./NotificationsPanel";
import { PeoplePicker } from "./PeoplePicker";
import { TypingDots } from "../common/TypingDots";
import { ANDROID } from "../../lib/platform";
import { useMoments } from "../../store/moments";
import { useCompactNav } from "../NavRail";

/**
 * Android: a finger resting on a chat (not scrolling past it) starts loading its messages, and so
 * does the tap, before the chat is drawn. A scroll cancels the touch (pointercancel) within a few ms.
 */
let pressing = 0;
function pressChat(e, id) {
  if (e.pointerType !== "touch") return;
  clearTimeout(pressing);
  pressing = setTimeout(() => useChat.getState().prefetch(id), 60);
  e.currentTarget.addEventListener("pointercancel", () => clearTimeout(pressing), { once: true });
}

const ChatRow = memo(function ChatRow({ conv, me, active, online, typingText }) {
  const navigate = useNavigate();
  const peer = peerOf(conv, me);
  const last = conv.lastMessage;
  const mine = last && last.sender?._id === me && last.kind === "user" && !last.deleted;
  const status = mine ? receiptStatus(last, receiptMarks(conv, me)) : null;
  let preview = messagePreview(last, me);
  if (last && last.kind === "user" && !last.deleted) {
    if (mine) preview = `You: ${preview}`;
    else if (conv.type === "group") preview = `${last.sender?.displayName?.split(" ")[0]}: ${preview}`;
  }
  const [menu, setMenu] = useState(null);
  const [deleting, setDeleting] = useState(false);
  const title = conversationTitle(conv, me);
  const prefs = (body, done) =>
    useChat
      .getState()
      .updatePrefs(conv._id, body)
      .then(() => toast.success(done))
      .catch((err) => toast.error("Couldn't update the chat", err.message));

  return (
    <li className={`chat-item ${menu ? "menu-open" : ""}`}>
      <button
        className="chat-row"
        aria-current={active ? "true" : undefined}
        onPointerDown={ANDROID ? (e) => pressChat(e, conv._id) : undefined}
        onClick={() => {
          if (ANDROID) useChat.getState().prefetch(conv._id);
          navigate(`/c/${conv._id}`);
        }}
      >
        <ConversationAvatar conv={conv} peer={peer} size={46} online={online} />
        <span className="chat-row-main">
          <span className="chat-row-top">
            <strong>{title}</strong>
            {conv.muted && <BellOff size={13} className="muted-icon" aria-label="Muted" />}
            <time>{last ? formatListTime(last.createdAt) : ""}</time>
          </span>
          <span className="chat-row-bottom">
            {typingText ? (
              <span className="preview is-typing">
                <span className="ellipsis">{typingText}</span>
                <TypingDots small />
              </span>
            ) : (
              <span className="preview">
                {status && <Receipt status={status} size={14} />}
                <span className="ellipsis">{preview || <em>No messages yet</em>}</span>
              </span>
            )}
            {conv.unreadCount > 0 ? (
              <span className={`badge ${conv.muted ? "muted" : ""}`}>{conv.unreadCount > 99 ? "99+" : conv.unreadCount}</span>
            ) : (
              conv.pinned && <Pin size={14} className="pin-icon" aria-label="Pinned" />
            )}
          </span>
        </span>
      </button>
      <button
        className="chat-more"
        aria-label={`More options for ${title}`}
        aria-haspopup="menu"
        aria-expanded={Boolean(menu)}
        onClick={(e) => setMenu(menu ? null : e.currentTarget)}
      >
        <EllipsisVertical size={17} />
      </button>
      {menu && (
        <Menu
          anchor={menu}
          onClose={() => setMenu(null)}
          items={[
            { icon: conv.pinned ? PinOff : Pin, label: conv.pinned ? "Unpin chat" : "Pin chat", onClick: () => prefs({ pinned: !conv.pinned }, conv.pinned ? "Chat unpinned" : "Chat pinned") },
            { icon: conv.muted ? Bell : BellOff, label: conv.muted ? "Unmute" : "Mute notifications", onClick: () => prefs({ muted: !conv.muted }, conv.muted ? "Notifications on" : "Notifications muted") },
            { divider: true },
            { icon: Trash2, label: conv.type === "group" ? "Delete group" : "Delete chat", danger: true, onClick: () => setDeleting(true) },
          ]}
        />
      )}
      {deleting && <DeleteChatDialog conv={conv} onClose={() => setDeleting(false)} />}
    </li>
  );
});

const NOBODY = [];

function usePeopleSearch(query, existingPeerIds, side) {
  const [people, setPeople] = useState(NOBODY);
  const short = query.trim().length < 2;
  useEffect(() => {
    if (short) return setPeople(NOBODY);
    const ctrl = new AbortController();
    const t = setTimeout(() => {
      api(`/users${api.qs({ search: query.trim(), limit: 8, side })}`, { signal: ctrl.signal })
        .then(({ users }) => setPeople(users.filter((u) => !existingPeerIds.has(u._id))))
        .catch(() => {});
    }, 250);
    return () => {
      clearTimeout(t);
      ctrl.abort();
    };
  }, [query, short, existingPeerIds, side]);
  return short ? NOBODY : people; // cleared words drop the results in the same frame as the list comes back
}

/**
 * `hidden`: kept in the page while another section shows (the Android app does this for Chats),
 * so coming back shows the same list at once, scrolled where it was, instead of building it again.
 */
export function ChatList({ groupsOnly = false, hidden = false }) {
  const navigate = useNavigate();
  const { conversationId } = useParams();
  const me = useAuth((s) => s.user._id);
  const conversations = useChat((s) => s.conversations);
  const loaded = useChat((s) => s.loaded);
  const typing = useChat((s) => s.typing);
  const online = useChat((s) => s.online);
  const filter = useUI((s) => s.filter);
  const setFilter = useUI((s) => s.setFilter);
  const [query, setQuery] = useState("");
  const [picker, setPicker] = useState(null);
  const [more, setMore] = useState(null); // the ⋮ menu's button while it's open
  // The list follows the words a moment later while typing; what it says about them follows the same words.
  const shownQuery = useDeferredValue(query).trim();
  const q = shownQuery.toLowerCase();
  const scroller = useRef(null);
  const scrolled = useRef(0);
  useEffect(() => {
    if (!hidden) return;
    setQuery(""); // leaving Chats ends a search, as it did when the list was built again
    setMore(null);
  }, [hidden]);
  useLayoutEffect(() => {
    if (!hidden && scroller.current) scroller.current.scrollTop = scrolled.current; // before it's drawn
  }, [hidden]);
  const activeFilter = groupsOnly ? "groups" : filter;

  const user = useAuth((s) => s.user);
  const compact = useCompactNav(); // phones: Saved at the top, New chat in the ⋮ menu
  const side = useSide();
  // Only this side's chats; the switch above shows what's new on the other one.
  const sided = useMemo(() => sortConversations(conversations).filter((c) => onSide(c, user, side)), [conversations, user, side]);
  const all = useMemo(() => sided.filter(isStarted), [sided]);
  const list = useMemo(
    () =>
      all.filter((c) => {
        if (activeFilter === "groups" && c.type !== "group") return false;
        if (activeFilter === "unread" && !c.unreadCount) return false;
        if (!q) return true;
        return conversationTitle(c, me).toLowerCase().includes(q) || (c.lastMessage?.text || "").toLowerCase().includes(q);
      }),
    [all, activeFilter, q, me]
  );
  const existingPeers = useMemo(() => new Set(all.filter((c) => c.type === "direct").map((c) => peerOf(c, me)?._id)), [all, me]);
  const people = usePeopleSearch(groupsOnly ? "" : query, existingPeers, side);
  const unreadChats = all.filter((c) => c.unreadCount > 0).length;
  const pinned = list.filter((c) => c.pinned);
  const rest = list.filter((c) => !c.pinned);

  const typingText = (c) => {
    const ids = Object.keys(typing[c._id] || {}).filter((id) => id !== me);
    if (!ids.length) return null;
    if (c.type === "direct") return "typing";
    const name = c.participants.find((p) => p.user._id === ids[0])?.user.displayName?.split(" ")[0] || "Someone";
    return ids.length > 1 ? `${name} and ${ids.length - 1} more are typing` : `${name} is typing`;
  };

  const row = (c) => {
    const peer = peerOf(c, me);
    return (
      <ChatRow
        key={c._id}
        conv={c}
        me={me}
        active={c._id === conversationId}
        online={c.type === "direct" && Boolean(peer && online[peer._id])}
        typingText={typingText(c)}
      />
    );
  };

  /** The ⋮ menu at the top of Chats. */
  function moreItems() {
    const ui = useUI.getState();
    const dark = ui.theme === "dark" || (ui.theme === "system" && matchMedia("(prefers-color-scheme: dark)").matches);
    const org = user?.organization;
    return [
      ...(compact ? [{ icon: SquarePen, label: "New chat", onClick: () => setPicker("chat") }] : []),
      { icon: Users, label: "New group", onClick: () => setPicker("group") },
      { icon: CircleFadingPlus, label: "New moment", onClick: () => useMoments.getState().compose() },
      unreadChats > 0 && {
        icon: CheckCheck,
        label: "Mark all as read",
        onClick: () => all.forEach((c) => c.unreadCount > 0 && useChat.getState().markRead(c._id)),
      },
      // Where the invite code, requests and leaving are.
      {
        icon: Building2,
        label: org ? org.name : user?.pending ? "Request to join" : "Join an organization",
        onClick: () => {
          ui.setSection("profile");
          // Straight to the organization part, below the profile form.
          requestAnimationFrame(() => document.querySelector(".org-section")?.scrollIntoView({ block: "start" }));
        },
      },
      { icon: dark ? Sun : Moon, label: dark ? "Light theme" : "Dark theme", onClick: () => ui.setTheme(dark ? "light" : "dark") },
      { divider: true },
      { icon: Settings, label: "Settings", onClick: () => ui.setSection("settings") },
    ];
  }

  async function startChat(userId) {
    try {
      const id = await useChat.getState().openDirect(userId, side);
      setQuery("");
      navigate(`/c/${id}`);
    } catch (err) {
      toast.error("Couldn't start the chat", err.message);
    }
  }

  return (
    <div className="side" hidden={hidden}>
      <header className="side-head">
        <h1>
          {groupsOnly ? "Groups" : "Chats"} {loaded && <span className="head-count">{groupsOnly ? list.length : all.length}</span>}
        </h1>
        <div className="side-actions">
          {!groupsOnly && <NotificationsButton />}
          {/* On phones Saved sits here (its place in the bar went to Moments) and New chat moves into the ⋮ menu. */}
          {!groupsOnly &&
            (compact ? (
              <button className="icon-btn" onClick={() => useUI.getState().setSection("saved")} aria-label="Saved" title="Saved">
                <Bookmark size={19} />
              </button>
            ) : (
              <button className="icon-btn" onClick={() => setPicker("chat")} aria-label="New chat" title="New chat">
                <SquarePen size={19} />
              </button>
            ))}
          {groupsOnly ? (
            <button className="icon-btn" onClick={() => setPicker("group")} aria-label="New group" title="New group">
              <Users size={19} />
            </button>
          ) : (
            <button className="icon-btn" onClick={(e) => setMore(more ? null : e.currentTarget)} aria-label="More options" aria-haspopup="menu" aria-expanded={Boolean(more)} title="More options">
              <EllipsisVertical size={19} />
            </button>
          )}
        </div>
      </header>
      {more && <Menu anchor={more} onClose={() => setMore(null)} placement="bottom-end" items={moreItems()} />}

      <div className="side-tools">
        <label className="search">
          <Search size={17} />
          <span className="sr-only">Search conversations</span>
          <input className="input" placeholder="Search conversations or people" value={query} onChange={(e) => setQuery(e.target.value)} />
        </label>
        {!groupsOnly && (
          <div className="segmented" role="tablist" aria-label="Filter conversations">
            {[
              ["all", "All"],
              ["unread", "Unread", unreadChats],
              ["groups", "Groups"],
            ].map(([id, label, count]) => (
              <button key={id} role="tab" aria-selected={filter === id} onClick={() => setFilter(id)}>
                {label}
                {count > 0 && <span className="count">{count}</span>}
              </button>
            ))}
          </div>
        )}
      </div>

      <div className="side-scroll scroll" ref={scroller} onScroll={(e) => !hidden && (scrolled.current = e.currentTarget.scrollTop)}>
        {!loaded ? (
          <ul className="chat-rows" aria-busy="true">
            {Array.from({ length: 7 }, (_, i) => (
              <li key={i} className="chat-row skeleton-row">
                <span className="skeleton" style={{ width: 46, height: 46, borderRadius: "50%" }} />
                <span style={{ flex: 1, display: "grid", gap: 8 }}>
                  <span className="skeleton" style={{ width: "55%", height: 12 }} />
                  <span className="skeleton" style={{ width: "80%", height: 10 }} />
                </span>
              </li>
            ))}
          </ul>
        ) : (
          <>
            {pinned.length > 0 && (
              <>
                <h2 className="side-label">
                  <Pin size={13} /> Pinned
                </h2>
                <ul className="chat-rows">{pinned.map(row)}</ul>
              </>
            )}
            {rest.length > 0 && (
              <>
                {pinned.length > 0 && <h2 className="side-label">All chats</h2>}
                <ul className="chat-rows">{rest.map(row)}</ul>
              </>
            )}
            {people.length > 0 && (
              <>
                <h2 className="side-label">
                  <UserPlus size={13} /> Start a new chat
                </h2>
                <ul className="chat-rows">
                  {people.map((u) => (
                    <li key={u._id}>
                      <button className="chat-row" onClick={() => startChat(u._id)}>
                        <UserAvatar user={u} size={46} online={Boolean(online[u._id])} />
                        <span className="chat-row-main">
                          <span className="chat-row-top">
                            <strong>{u.displayName}</strong>
                          </span>
                          <span className="chat-row-bottom">
                            <span className="preview">@{u.username}</span>
                          </span>
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
              </>
            )}
            {!list.length && !people.length && (
              <div className="empty">
                {q ? (
                  <>
                    <h3>No matches for “{shownQuery}”</h3>
                    <p>Try a different name, or search for people to start a new chat.</p>
                  </>
                ) : activeFilter === "unread" ? (
                  <>
                    <h3>You're all caught up</h3>
                    <p>New messages you haven't read will show up here.</p>
                  </>
                ) : activeFilter === "groups" ? (
                  <>
                    <h3>No groups yet</h3>
                    <p>Bring a few people together in one conversation.</p>
                    <button className="btn btn-primary btn-sm" onClick={() => setPicker("group")}>
                      New group
                    </button>
                  </>
                ) : (
                  <>
                    <h3>No conversations yet</h3>
                    <p>Find someone in Contacts or start a chat here.</p>
                    <button className="btn btn-primary btn-sm" onClick={() => setPicker("chat")}>
                      New chat
                    </button>
                  </>
                )}
              </div>
            )}
          </>
        )}
      </div>
      {picker && <PeoplePicker mode={picker} onClose={() => setPicker(null)} />}
    </div>
  );
}
