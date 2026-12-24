import { Ban, Ellipsis, Lock, MessageSquareReply, Pin, Plus, Reply, RotateCcw, ShieldAlert, Smile, Trash2, X } from "lucide-react";
import { memo, useLayoutEffect, useRef, useState } from "react";
import { useMessageGestures } from "../../hooks/useMessageGestures";
import { useClosedReason } from "../../lib/access";
import { formatRelative, formatTime } from "../../lib/format";
import { messageActions } from "../../lib/message-actions";
import { messagePreview } from "../../lib/preview";
import { isEmojiOnly, linkify } from "../../lib/text";
import { useChat } from "../../store/chat";
import { sourceOf } from "../../store/saved";
import { clearSelection, isSelectable, useSelection } from "../../store/selection";
import { toast } from "../../store/toast";
import { useUI } from "../../store/ui";
import { UserAvatar } from "../common/Avatar";
import { Confirm } from "../common/Confirm";
import { EmojiPicker } from "../common/EmojiPicker";
import { Menu, Popover } from "../common/Popover";
import { Receipt } from "../common/Receipt";
import { SecureImage } from "../common/SecureImage";
import { Attachments } from "./Attachments";
import { CallEntry } from "./CallEntry";
import { QUICK_REACTIONS, Reactions } from "./Reactions";

function Text({ text }) {
  return (
    <p className="msg-text">
      {linkify(text).map((part, i) =>
        typeof part === "string" ? (
          part
        ) : (
          <a key={i} href={part.href} target="_blank" rel="noopener noreferrer nofollow">
            {part.href}
          </a>
        )
      )}
    </p>
  );
}

function ReplyQuote({ reply, me, onJump }) {
  const who = reply.sender?._id === me ? "You" : reply.sender?.displayName || "Message";
  const body = reply.deleted ? "Message deleted" : messagePreview({ ...reply, sender: { _id: "x" }, kind: "user" }, me);
  return (
    <button className="reply-quote" onClick={onJump} disabled={reply.missing || reply.deleted}>
      {reply.attachment?.kind === "image" && <SecureImage a={reply.attachment} alt="" />}
      <span>
        <strong>{who}</strong>
        <span>{reply.missing ? "Original message unavailable" : body}</span>
      </span>
    </button>
  );
}

function ReactionPicker({ anchor, onClose, onPick, startFull = false }) {
  const [full, setFull] = useState(startFull);
  return (
    <Popover anchor={anchor} onClose={onClose} placement="top-start" className={full ? "menu emoji-pop" : "menu reaction-pop"} role="dialog">
      {full ? (
        <EmojiPicker onPick={onPick} />
      ) : (
        <>
          {QUICK_REACTIONS.map((e) => (
            <button key={e} onClick={() => onPick(e)} aria-label={`React with ${e}`}>
              {e}
            </button>
          ))}
          <button onClick={() => setFull(true)} aria-label="More reactions" className="more">
            <Plus size={18} />
          </button>
        </>
      )}
    </Popover>
  );
}

/** Quick reactions at the one selected message: above it if there's room, else below. */
function SelectedReactions({ bubble, onPick, onMore }) {
  const ref = useRef(null);
  useLayoutEffect(() => {
    const el = ref.current;
    const b = bubble.current.getBoundingClientRect();
    const view = el.closest(".scroll").getBoundingClientRect();
    const above = b.top - el.offsetHeight - 6;
    const below = b.bottom + 6;
    const top = above >= view.top + 6 ? above : below + el.offsetHeight <= view.bottom - 6 ? below : view.top + 6;
    el.style.top = `${top - el.offsetParent.getBoundingClientRect().top}px`;
  }, [bubble]);
  return (
    <div ref={ref} className="msg-react menu reaction-pop" role="toolbar" aria-label="React">
      {QUICK_REACTIONS.map((e) => (
        <button key={e} onClick={() => onPick(e)} aria-label={`React with ${e}`}>
          {e}
        </button>
      ))}
      <button onClick={(e) => onMore(e.currentTarget)} aria-label="More reactions" className="more">
        <Plus size={18} />
      </button>
    </div>
  );
}

export const MessageBubble = memo(function MessageBubble({
  m,
  me,
  convId,
  isGroup,
  first,
  last,
  status,
  pinned,
  canPin,
  canModerate,
  names,
  highlight,
  inThread,
  composerKey,
}) {
  const mine = m.sender?._id === me;
  const [menu, setMenu] = useState(null);
  const [reactAnchor, setReactAnchor] = useState(null);
  const [confirm, setConfirm] = useState(false);
  const bubbleRef = useRef(null);
  const closed = Boolean(useClosedReason(convId));
  const chat = useChat.getState;
  const interactive = isSelectable(m);
  const selected = useSelection((s) => s.key === composerKey && s.ids.includes(m._id));
  const alone = useSelection((s) => s.key === composerKey && s.ids.length === 1 && s.ids[0] === m._id);
  const { body, icon, pulling, rowProps, bubbleProps } = useMessageGestures({
    id: m._id,
    composerKey,
    enabled: interactive,
    onReply: closed ? null : () => chat().setReply(composerKey, m),
  });

  if (m.kind === "call" && m.call) return <CallEntry m={m} me={me} convId={convId} closed={closed} />;
  if (m.kind === "system") {
    return (
      <div className="msg-system" id={`m-${m._id}`}>
        <span>
          <strong>{mine ? "You" : m.sender?.displayName}</strong> {m.text}
        </span>
      </div>
    );
  }

  const emojiOnly = !m.deleted && !m.attachments.length && !m.replyTo && isEmojiOnly(m.text);
  // Photos on their own show as the photos, without a bubble around them (a reply keeps its bubble for the quote).
  const mediaOnly = !m.text && !m.replyTo && m.attachments.length > 0 && m.attachments.every((a) => a.kind === "image");
  const react = (emoji) => {
    setReactAnchor(null);
    clearSelection();
    chat()
      .toggleReaction(m, emoji)
      .catch((e) => toast.error("Reaction not saved", e.message));
  };
  const jump = () => m.replyTo?.createdAt && chat().jumpToMessage(convId, m.replyTo);

  const actions = messageActions(m, { me, convId, composerKey, inThread, closed, pinned, canPin });
  const menuItems = [
    actions.edit,
    actions.pin,
    actions.save,
    actions.copy,
    (mine || canModerate) && { divider: true },
    (mine || canModerate) && { icon: Trash2, label: "Delete for everyone", danger: true, onClick: () => setConfirm(true) },
  ];

  const meta = (
    <span className="msg-meta">
      {m.verified === false && !m.locked && (
        <ShieldAlert size={12} className="sig-warn" aria-label="Sender not confirmed" title="This message may not be from who it says." />
      )}
      {m.editedAt && !m.deleted && <span className="edited">edited</span>}
      {pinned && <Pin size={11} aria-label="Pinned" />}
      <time dateTime={m.createdAt}>{formatTime(m.createdAt)}</time>
      {mine && !m.deleted && <Receipt status={status} size={15} />}
    </span>
  );

  return (
    <div
      id={`m-${m._id}`}
      className={`msg ${mine ? "out" : "in"} ${isGroup && !mine ? "has-avatar" : ""} ${first ? "first" : ""} ${last ? "last" : ""} ${highlight ? "flash" : ""} ${m.pending ? "pending" : ""} ${selected ? "selected" : ""}`}
      aria-selected={selected || undefined}
      {...rowProps}
    >
      {pulling && (
        <span ref={icon} className="pull-reply" aria-hidden="true">
          <Reply size={17} />
        </span>
      )}
      <div className="msg-body" ref={body}>
        {isGroup && !mine && first && <span className="msg-name">{m.sender?.displayName}</span>}
        <div className="msg-line">
          {isGroup && !mine && <div className="msg-avatar">{last && <UserAvatar user={m.sender} size={32} />}</div>}
          <div
            ref={bubbleRef}
            className={`bubble ${emojiOnly ? "emoji-only" : ""} ${mediaOnly ? "media-only" : ""} ${m.deleted || m.locked ? "deleted" : ""}`}
            tabIndex={0}
            {...bubbleProps}
          >
            {m.deleted ? (
              <p className="msg-text">
                <Ban size={14} /> This message was deleted {meta}
              </p>
            ) : m.locked ? (
              <p className="msg-text">
                <Lock size={14} />
                {m.locked === "no-key" ? " This message was sent before you could read this chat" : " This message can't be opened"} {meta}
              </p>
            ) : (
              <>
                {m.replyTo && <ReplyQuote reply={m.replyTo} me={me} onJump={jump} />}
                {m.attachments.length > 0 && <Attachments items={m.attachments} source={interactive ? sourceOf(m, convId) : null} />}
                {emojiOnly ? (
                  <p className="msg-text">
                    {m.text}
                    {meta}
                  </p>
                ) : m.text ? (
                  <div className="msg-text-wrap">
                    <Text text={m.text} />
                    {meta}
                  </div>
                ) : (
                  meta
                )}
              </>
            )}
          </div>

          {alone && !closed && <SelectedReactions bubble={bubbleRef} onPick={react} onMore={setReactAnchor} />}
          {interactive && (
            <div className="msg-actions" role="toolbar" aria-label="Message actions">
              {!closed && (
                <>
                  <button className="icon-btn sm" onClick={(e) => setReactAnchor(e.currentTarget)} aria-label="Add reaction" title="React">
                    <Smile size={17} />
                  </button>
                  <button className="icon-btn sm" onClick={actions.reply.onClick} aria-label="Reply" title="Reply">
                    <Reply size={17} />
                  </button>
                </>
              )}
              {!inThread && !closed && (
                <button className="icon-btn sm" onClick={actions.thread.onClick} aria-label="Reply in thread" title="Reply in thread">
                  <MessageSquareReply size={17} />
                </button>
              )}
              {menuItems.some(Boolean) && (
                <button className="icon-btn sm" onClick={(e) => setMenu(e.currentTarget)} aria-label="More actions" title="More">
                  <Ellipsis size={17} />
                </button>
              )}
            </div>
          )}
        </div>

        {m.reactions.length > 0 && <Reactions message={m} me={me} names={names} />}

        {!inThread && m.threadCount > 0 && (
          <button className="thread-summary" onClick={() => useUI.getState().openThread(m._id)}>
            <span className="thread-faces">
              {m.threadParticipants.slice(0, 3).map((u) => (
                <UserAvatar key={u._id} user={u} size={20} />
              ))}
            </span>
            <strong>{m.threadCount === 1 ? "1 reply" : `${m.threadCount} replies`}</strong>
            {m.threadLastAt && <span>Last reply {formatRelative(m.threadLastAt)}</span>}
          </button>
        )}

        {m.failed && (
          <div className="msg-failed" role="alert">
            Not sent{m.error ? `: ${m.error}` : ""}
            <button onClick={() => chat().retryMessage(convId, m).catch(() => {})}>
              <RotateCcw size={13} /> Retry
            </button>
            <button onClick={() => chat().discardMessage(convId, m)}>
              <X size={13} /> Discard
            </button>
          </div>
        )}
      </div>

      {menu && <Menu anchor={menu} onClose={() => setMenu(null)} items={menuItems} placement={mine ? "bottom-end" : "bottom-start"} />}
      {reactAnchor && <ReactionPicker anchor={reactAnchor} onClose={() => setReactAnchor(null)} onPick={react} startFull={reactAnchor.classList.contains("more")} />}
      {confirm && (
        <Confirm
          title="Delete this message?"
          body="It will be removed for everyone in this chat. This can't be undone."
          confirmLabel="Delete"
          onClose={() => setConfirm(false)}
          onConfirm={() => chat().deleteMessage(m).catch((e) => toast.error("Message not deleted", e.message))}
        />
      )}
    </div>
  );
});
