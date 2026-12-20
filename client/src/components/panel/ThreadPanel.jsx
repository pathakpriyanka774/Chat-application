import { LoaderCircle, X } from "lucide-react";
import { useLayoutEffect, useMemo, useRef } from "react";
import { useClosedReason } from "../../lib/access";
import { plural } from "../../lib/format";
import { receiptMarks, receiptStatus } from "../../lib/receipts";
import { useAuth } from "../../store/auth";
import { conversationTitle, useChat } from "../../store/chat";
import { useSelection } from "../../store/selection";
import { useUI } from "../../store/ui";
import { Composer } from "../chat/Composer";
import { MessageBubble } from "../chat/MessageBubble";
import { buildRows, useParticipantNames } from "../chat/MessageList";
import { SelectionBar } from "../chat/SelectionBar";

export function ThreadPanel({ conversationId, rootId }) {
  const me = useAuth((s) => s.user._id);
  const conv = useChat((s) => s.conversations[conversationId]);
  const thread = useChat((s) => s.threads[rootId]);
  const closed = useClosedReason(conversationId);
  const scroller = useRef(null);
  const names = useParticipantNames(conv);
  const marks = useMemo(() => receiptMarks(conv, me), [conv, me]);
  const items = thread?.items ?? [];
  const rows = useMemo(() => buildRows(items).filter((r) => r.type === "msg"), [items]);
  const isGroup = conv.type === "group";
  const isAdmin = isGroup && conv.participants.find((p) => p.user._id === me)?.role === "admin";
  const key = `t:${rootId}`;
  const selecting = useSelection((s) => s.key === key && s.ids.length > 0);
  const all = useMemo(() => (thread?.root ? [thread.root, ...items] : items), [thread?.root, items]);

  useLayoutEffect(() => {
    if (rootId) useChat.getState().loadThread(conversationId, rootId);
  }, [conversationId, rootId]);

  useLayoutEffect(() => {
    const el = scroller.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [items.length]);

  const bubble = (m, first, last) => (
    <MessageBubble
      key={m.clientId ?? m._id}
      m={m}
      me={me}
      convId={conversationId}
      isGroup={isGroup}
      first={first}
      last={last}
      status={m.sender?._id === me ? receiptStatus(m, marks) : undefined}
      pinned={false}
      canPin={false}
      canModerate={isAdmin}
      names={names}
      inThread
      composerKey={key}
    />
  );

  return (
    <div className="panel thread">
      <header className="panel-head">
        <SelectionBar conv={conv} composerKey={key} items={all} inThread />
        <span>
          <h2>Thread</h2>
          <small>{conversationTitle(conv, me)}</small>
        </span>
        <button inert={selecting} className="icon-btn" onClick={() => useUI.getState().closeThread()} aria-label="Close thread">
          <X size={19} />
        </button>
      </header>
      <div className={`panel-scroll scroll thread-scroll ${selecting ? "selecting" : ""}`} ref={scroller}>
        {!thread?.root ? (
          <div className="empty">
            {thread?.error ? <p>{thread.error}</p> : <LoaderCircle size={20} className="spinner" />}
          </div>
        ) : (
          <>
            <div className="thread-root">{bubble(thread.root, true, true)}</div>
            <div className="day-divider" role="separator">
              <span>{items.length ? plural(items.length, "reply", "replies") : "No replies yet"}</span>
            </div>
            {rows.map((r) => bubble(r.m, r.first, r.last))}
          </>
        )}
      </div>
      {thread?.root && !thread.root.deleted && !closed && (
        <Composer convId={conversationId} threadRoot={rootId} composerKey={key} placeholder="Reply in thread…" />
      )}
    </div>
  );
}
