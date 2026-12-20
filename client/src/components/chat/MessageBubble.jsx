import { Ban, Bookmark, Copy, Ellipsis, Lock, MessageSquareReply, Pencil, Pin, PinOff, Plus, Reply, RotateCcw, ShieldAlert, Smile, Trash2, X } from "lucide-react";
import { memo, useRef, useState } from "react";
import { useClosedReason } from "../../lib/access";
import { formatRelative, formatTime } from "../../lib/format";
import { messagePreview } from "../../lib/preview";
import { isEmojiOnly, linkify } from "../../lib/text";
import { useChat } from "../../store/chat";
import { sourceOf, useSaved } from "../../store/saved";
import { toast } from "../../store/toast";
import { useUI } from "../../store/ui";
import { UserAvatar } from "../common/Avatar";
import { Confirm } from "../common/Confirm";
import { EmojiPicker } from "../common/EmojiPicker";
import { Menu, Popover } from "../common/Popover";
import { Receipt } from "../common/Receipt";
import { SecureImage } from "../common/SecureImage";
import { Attachments } from "./Attachments";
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

function ReactionPicker({ anchor, onClose, onPick }) {
  const [full, setFull] = useState(false);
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
  const mediaOnly = !m.text && m.attachments.length > 0 && m.attachments.every((a) => a.kind === "image");
  const interactive = !m.deleted && !m.locked && !m.pending && !m.failed;
  const react = (emoji) => {
    setReactAnchor(null);
    chat()
      .toggleReaction(m, emoji)
      .catch((e) => toast.error("Reaction not saved", e.message));
  };
  const jump = () => m.replyTo?.createdAt && chat().jumpToMessage(convId, m.replyTo);

  const menuItems = [
    mine && m.text && !closed && { icon: Pencil, label: "Edit", onClick: () => chat().setEditing(composerKey, m) },
    canPin && !inThread && !closed && {
      icon: pinned ? PinOff : Pin,
      label: pinned ? "Unpin" : "Pin message",
      onClick: () =>
        chat()
          .togglePin(m)
          .then((on) => toast.success(on ? "Message pinned" : "Message unpinned"))
          .catch((e) => toast.error("Couldn't change the pin", e.message)),
    },
    !emojiOnly && {
      icon: Bookmark,
      label: "Save",
      onClick: () => useSaved.getState().saveFromChat({ attachments: m.attachments, text: m.text, source: sourceOf(m, convId) }),
    },
    m.text && {
      icon: Copy,
      label: "Copy text",
      onClick: () => navigator.clipboard?.writeText(m.text).then(() => toast.success("Copied to clipboard")),
    },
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
      className={`msg ${mine ? "out" : "in"} ${isGroup && !mine ? "has-avatar" : ""} ${first ? "first" : ""} ${last ? "last" : ""} ${highlight ? "flash" : ""} ${m.pending ? "pending" : ""}`}
    >
      <div className="msg-body">
        {isGroup && !mine && first && <span className="msg-name">{m.sender?.displayName}</span>}
        <div className="msg-line">
          {isGroup && !mine && <div className="msg-avatar">{last && <UserAvatar user={m.sender} size={32} />}</div>}
          <div
            ref={bubbleRef}
            className={`bubble ${emojiOnly ? "emoji-only" : ""} ${mediaOnly ? "media-only" : ""} ${m.deleted || m.locked ? "deleted" : ""}`}
            tabIndex={0}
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

          {interactive && (
            <div className="msg-actions" role="toolbar" aria-label="Message actions">
              {!closed && (
                <>
                  <button className="icon-btn sm" onClick={(e) => setReactAnchor(e.currentTarget)} aria-label="Add reaction" title="React">
                    <Smile size={17} />
                  </button>
                  <button className="icon-btn sm" onClick={() => chat().setReply(composerKey, m)} aria-label="Reply" title="Reply">
                    <Reply size={17} />
                  </button>
                </>
              )}
              {!inThread && !closed && (
                <button className="icon-btn sm" onClick={() => useUI.getState().openThread(m._id)} aria-label="Reply in thread" title="Reply in thread">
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
      {reactAnchor && <ReactionPicker anchor={reactAnchor} onClose={() => setReactAnchor(null)} onPick={react} />}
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
