import { ArrowDown, LoaderCircle } from "lucide-react";
import { startTransition, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { ANDROID } from "../../lib/platform";
import { formatDay, sameDay } from "../../lib/format";
import { receiptMarks, receiptStatus } from "../../lib/receipts";
import { useAuth } from "../../store/auth";
import { useChat } from "../../store/chat";
import { useSelection } from "../../store/selection";
import { UserAvatar } from "../common/Avatar";
import { TypingDots } from "../common/TypingDots";
import { MessageBubble } from "./MessageBubble";

const GROUP_GAP = 5 * 60_000;
/** Android: how many of the newest messages a chat opens with; the older ones follow once it's on screen. */
const FIRST = 15;
const ts = (v) => (v ? Date.parse(v) : 0);

/** Day dividers, the "New messages" divider and sender grouping (first/last of a run). */
export function buildRows(items, { unreadFrom, me } = {}) {
  const rows = [];
  let unreadPlaced = false;
  for (let i = 0; i < items.length; i++) {
    const m = items[i];
    const prev = items[i - 1];
    const next = items[i + 1];
    if (!prev || !sameDay(prev.createdAt, m.createdAt)) rows.push({ type: "day", key: `d-${m.createdAt}`, label: formatDay(m.createdAt) });
    if (unreadFrom && !unreadPlaced && m.sender?._id !== me && m.kind === "user" && ts(m.createdAt) > ts(unreadFrom)) {
      rows.push({ type: "unread", key: "unread" });
      unreadPlaced = true;
    }
    const joins = (a, b) =>
      a && b && a.kind === "user" && b.kind === "user" && a.sender?._id === b.sender?._id && sameDay(a.createdAt, b.createdAt) && Math.abs(ts(a.createdAt) - ts(b.createdAt)) < GROUP_GAP;
    rows.push({ type: "msg", key: m.clientId ?? m._id, m, first: !joins(prev, m), last: !joins(m, next) });
  }
  return rows;
}

/** Each day becomes its own section so its sticky label is pushed away by the next day's. */
function groupByDay(rows) {
  const groups = [];
  for (const r of rows) {
    if (r.type === "day") groups.push({ key: r.key, label: r.label, rows: [] });
    else groups.at(-1)?.rows.push(r);
  }
  return groups;
}

export function useParticipantNames(conv) {
  const signature = conv.participants.map((p) => `${p.user._id}:${p.user.displayName}`).join("|");
  // eslint-disable-next-line react-hooks/exhaustive-deps
  return useMemo(() => Object.fromEntries(conv.participants.map((p) => [p.user._id, p.user.displayName])), [signature]);
}

/** "Maya", "Maya and Kai", "Maya and 2 others". */
function typists(users) {
  const first = (u) => u.displayName?.split(" ")[0] || "Someone";
  if (users.length === 1) return first(users[0]);
  if (users.length === 2) return `${first(users[0])} and ${first(users[1])}`;
  return `${first(users[0])} and ${users.length - 1} others`;
}

export function TypingBubble({ users, isGroup }) {
  if (!users.length) return null;
  const who = typists(users);
  const verb = users.length === 1 ? "is typing" : "are typing";
  return (
    <div className={`msg in first last typing-row ${isGroup ? "has-avatar" : ""}`} role="status" aria-label={`${who} ${verb}`}>
      <div className="msg-body">
        <div className="msg-line">
          {isGroup && (
            <div className="msg-avatar">
              <UserAvatar user={users[0]} size={32} />
            </div>
          )}
          <div className="typing-bubble">
            <TypingDots />
          </div>
        </div>
        {isGroup && (
          <span className="typing-label">
            <b>{who}</b> {verb}
          </span>
        )}
      </div>
    </div>
  );
}

export function MessageList({ conv }) {
  const me = useAuth((s) => s.user._id);
  const bucket = useChat((s) => s.messages[conv._id]);
  const jumpTo = useChat((s) => s.jumpTo);
  // Where "New messages" goes: what I'd read up to when I opened the chat. Taken as the list is
  // created (a list per chat visit), before the chat is marked read, so the first frame is already
  // right and nothing from an earlier visit shows for a moment.
  const [unreadFrom] = useState(() => (conv.unreadCount ? conv.participants.find((p) => p.user._id === me)?.lastReadAt : null) ?? null);
  const typingMap = useChat((s) => s.typing[conv._id]);
  const selecting = useSelection((s) => s.key === conv._id && s.ids.length > 0);
  const scroller = useRef(null);
  const [atBottom, setAtBottom] = useState(true);
  const [newBelow, setNewBelow] = useState(0);
  const [flash, setFlash] = useState(null);
  const waited = useRef(!bucket?.loaded);

  const loadedItems = bucket?.items ?? [];
  // Android: open with the newest few (the ones on screen), then draw the rest above them, out of
  // sight, without holding anything up. The list is anchored at the bottom, so nothing visible moves.
  const [all, setAll] = useState(!ANDROID);
  const cut = !all && loadedItems.length > FIRST;
  const items = cut ? loadedItems.slice(-FIRST) : loadedItems;
  const hasItems = loadedItems.length > 0;
  useEffect(() => {
    if (all || !hasItems) return;
    let t;
    const f = requestAnimationFrame(() => (t = setTimeout(() => startTransition(() => setAll(true)))));
    return () => {
      cancelAnimationFrame(f);
      clearTimeout(t);
    };
  }, [all, hasItems]);
  useEffect(() => {
    if (jumpTo && !all) setAll(true); // the message to show may be among the older ones
  }, [jumpTo, all]);
  const isGroup = conv.type === "group";
  const mePart = conv.participants.find((p) => p.user._id === me);
  const isAdmin = isGroup && mePart?.role === "admin";
  const marks = useMemo(() => receiptMarks(conv, me), [conv, me]);
  const names = useParticipantNames(conv);
  const pinnedSet = useMemo(() => new Set(conv.pinnedMessages), [conv.pinnedMessages]);
  const groups = useMemo(() => groupByDay(buildRows(items, { unreadFrom, me })), [items, unreadFrom, me]);
  const typingUsers = useMemo(
    () =>
      Object.keys(typingMap || {})
        .filter((id) => id !== me)
        .map((id) => conv.participants.find((p) => p.user._id === id)?.user)
        .filter(Boolean),
    [typingMap, conv.participants, me]
  );

  // New message at the bottom: follow it if I'm at the bottom or I sent it; otherwise count it.
  const lastItem = items.at(-1);
  const lastKey = lastItem?.clientId ?? lastItem?._id;
  const prevLast = useRef(lastKey);
  useLayoutEffect(() => {
    if (!lastKey || lastKey === prevLast.current) return;
    const appended = prevLast.current !== undefined;
    prevLast.current = lastKey;
    if (!appended) return;
    const el = scroller.current;
    if (lastItem.sender?._id === me || atBottom) el?.scrollTo({ top: 0, behavior: "smooth" });
    else setNewBelow((n) => n + 1);
  }, [lastKey, lastItem, me, atBottom]);

  // Jump to a specific message (reply quote, pin, search result).
  useEffect(() => {
    if (!jumpTo) return;
    const el = document.getElementById(`m-${jumpTo.id}`);
    if (!el) return;
    el.scrollIntoView({ block: "center", behavior: "smooth" });
    setFlash(jumpTo.id);
    const t = setTimeout(() => setFlash(null), 1800);
    return () => clearTimeout(t);
  }, [jumpTo, items]);


  function onScroll() {
    const el = scroller.current;
    // column-reverse: scrollTop is 0 at the bottom and negative as you scroll up.
    const fromBottom = -el.scrollTop;
    const bottom = fromBottom < 80;
    if (bottom !== atBottom) setAtBottom(bottom);
    if (bottom && newBelow) setNewBelow(0);
    const fromTop = el.scrollHeight - el.clientHeight - fromBottom;
    if (fromTop < 600) {
      if (cut) setAll(true); // what's already here comes first
      else useChat.getState().loadOlder(conv._id);
    }
  }

  // If the first page doesn't fill the screen, keep loading older messages.
  useEffect(() => {
    const el = scroller.current;
    if (el && !cut && bucket?.loaded && bucket.hasMore && !bucket.loading && el.scrollHeight <= el.clientHeight + 40) {
      useChat.getState().loadOlder(conv._id);
    }
  }, [bucket, conv._id, cut]);

  return (
    <div className="messages-wrap">
      <div className={`messages scroll ${selecting ? "selecting" : ""}`} ref={scroller} onScroll={onScroll} role="log" aria-label="Messages" aria-live="polite">
        <div className={`messages-inner ${waited.current && bucket?.loaded ? "arrived" : ""}`}>
          {bucket?.loading && (
            <div className="messages-loading">
              <LoaderCircle size={20} className="spinner" />
            </div>
          )}
          {bucket?.loaded && !bucket.hasMore && !cut && (
            <div className="chat-start">
              <p>{items.length ? "This is the beginning of the conversation." : "No messages yet. Say hello!"}</p>
            </div>
          )}
          {groups.map((g) => (
            <section key={g.key} className="day-group" aria-label={g.label}>
              <div className="day-divider" role="separator">
                <span>{g.label}</span>
              </div>
              {g.rows.map((r) =>
                r.type === "unread" ? (
                  <div key={r.key} className="unread-divider" role="separator">
                    <span>New messages</span>
                  </div>
                ) : (
                  <MessageBubble
                    key={r.key}
                    m={r.m}
                    me={me}
                    convId={conv._id}
                    isGroup={isGroup}
                    first={r.first}
                    last={r.last}
                    status={r.m.sender?._id === me ? receiptStatus(r.m, marks) : undefined}
                    pinned={pinnedSet.has(r.m._id)}
                    canPin={!isGroup || isAdmin}
                    canModerate={isAdmin}
                    names={names}
                    highlight={flash === r.m._id}
                    composerKey={conv._id}
                  />
                )
              )}
            </section>
          ))}
          <TypingBubble users={typingUsers} isGroup={isGroup} />
        </div>
      </div>
      {!atBottom && (
        <button
          className="jump-latest"
          onClick={() => {
            scroller.current?.scrollTo({ top: 0, behavior: "smooth" });
            setNewBelow(0);
          }}
          aria-label="Jump to latest message"
        >
          <ArrowDown size={18} />
          {newBelow > 0 && <span className="badge">{newBelow}</span>}
        </button>
      )}
    </div>
  );
}
