import { ArrowLeft, Building2, Info, Phone, Pin, Search, ShieldAlert, Upload, Video } from "lucide-react";
import { useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router";
import { dragPayload, endDrag } from "../../lib/drag";
import { formatLastSeen } from "../../lib/format";
import { messagePreview } from "../../lib/preview";
import { useClosedReason } from "../../lib/access";
import { useAuth } from "../../store/auth";
import { useCall } from "../../store/call";
import { conversationTitle, peerOf, useChat } from "../../store/chat";
import { useSaved } from "../../store/saved";
import { useSelection } from "../../store/selection";
import { toast } from "../../store/toast";
import { useTrust } from "../../store/trust";
import { useUI } from "../../store/ui";
import { PadBanner, PadButton } from "../pad/PadEntry";
import { ConversationAvatar } from "../common/Avatar";
import { Composer } from "./Composer";
import { MessageList } from "./MessageList";
import { SelectionBar } from "./SelectionBar";
import { TypingDots } from "../common/TypingDots";

function useStatusLine(conv, me) {
  const online = useChat((s) => s.online);
  const lastSeen = useChat((s) => s.lastSeen);
  const typingMap = useChat((s) => s.typing[conv._id]);
  const typers = Object.keys(typingMap || {}).filter((id) => id !== me);
  if (conv.type === "direct") {
    const peer = peerOf(conv, me);
    if (typers.length) return { text: "typing", tone: "accent", typing: true };
    if (online[peer?._id]) return { text: "Online", tone: "online" };
    return { text: formatLastSeen(lastSeen[peer?._id] || peer?.lastSeen) };
  }
  if (typers.length) {
    const name = conv.participants.find((p) => p.user._id === typers[0])?.user.displayName.split(" ")[0];
    return { text: typers.length > 1 ? `${name} and ${typers.length - 1} more are typing` : `${name} is typing`, tone: "accent", typing: true };
  }
  const n = conv.participants.length;
  const on = conv.participants.filter((p) => p.user._id === me || online[p.user._id]).length;
  return { text: `${n} members, ${on} online` };
}

function PinnedBar({ conv }) {
  const pins = useChat((s) => s.pins[conv._id]);
  const me = useAuth((s) => s.user._id);
  const [index, setIndex] = useState(0);
  if (!pins && conv.pinnedMessages.length) {
    // Loading: keep its place, so the messages don't jump when it appears.
    return (
      <div className="pinned-bar" aria-hidden="true">
        <span className="pinned-text">
          <strong>&nbsp;</strong>
          <span>&nbsp;</span>
        </span>
      </div>
    );
  }
  if (!pins?.length) return null;
  const i = index % pins.length;
  const msg = pins[i];
  return (
    <button
      className="pinned-bar"
      onClick={() => {
        useChat.getState().jumpToMessage(conv._id, msg);
        setIndex(i + 1);
      }}
      aria-label={`Pinned message ${i + 1} of ${pins.length}. Jump to message`}
    >
      <span className="pin-track" aria-hidden="true">
        {pins.slice(0, 4).map((p, k) => (
          <i key={p._id} className={k === i % 4 ? "on" : ""} />
        ))}
      </span>
      <Pin size={16} className="pin-icon" />
      <span className="pinned-text">
        <strong>{pins.length > 1 ? `Pinned message ${i + 1} of ${pins.length}` : "Pinned message"}</strong>
        <span>
          {msg.sender?.displayName}: {messagePreview({ ...msg, sender: { _id: "x" } }, me)}
        </span>
      </span>
    </button>
  );
}

/** Shown when a contact's account isn't the one we first saw: someone may be posing as them. */
function AccountChangedBanner({ conv, me }) {
  const records = useTrust((s) => s.records);
  const changed = conv.participants.map((p) => p.user).filter((u) => u._id !== me && records[u._id]?.changed);
  if (!changed.length) return null;
  return (
    <div className="key-banner" role="alert">
      <ShieldAlert size={17} />
      <span>{changed.map((u) => u.displayName).join(", ")} may not be who you talked to before. Check it's really them before sharing anything sensitive.</span>
      <button className="btn btn-ghost btn-sm" onClick={() => changed.forEach((u) => useTrust.getState().accept(u._id))}>
        It's them
      </button>
    </div>
  );
}

export function Conversation({ id }) {
  const navigate = useNavigate();
  const me = useAuth((s) => s.user._id);
  const conv = useChat((s) => s.conversations[id]);
  const online = useChat((s) => s.online);
  const panel = useUI((s) => s.panel);
  const status = useStatusLine(conv, me);
  const composer = useRef(null);
  const [dragging, setDragging] = useState(false);
  const dragDepth = useRef(0);
  const items = useChat((s) => s.messages[id]?.items);
  const selecting = useSelection((s) => s.key === id && s.ids.length > 0);
  const peer = useMemo(() => peerOf(conv, me), [conv, me]);
  const closed = useClosedReason(id);
  const canCall = conv.type === "direct" && !closed && Boolean(peer?._id);
  const call = (kind) => useCall.getState().start({ conversationId: id, peer }, kind);

  // Files from the computer, or items from Saved.
  const droppable = (e) => !closed && (dragPayload() ? dragPayload().from === "saved" : [...e.dataTransfer.types].includes("Files"));
  const dragProps = {
    onDragEnter: (e) => {
      if (!droppable(e)) return;
      e.preventDefault();
      dragDepth.current++;
      setDragging(true);
    },
    onDragLeave: () => {
      dragDepth.current = Math.max(0, dragDepth.current - 1);
      if (!dragDepth.current) setDragging(false);
    },
    onDragOver: (e) => droppable(e) && e.preventDefault(),
    onDrop: (e) => {
      e.preventDefault();
      if (closed) return;
      dragDepth.current = 0;
      setDragging(false);
      const saved = dragPayload();
      if (saved?.from === "saved") useSaved.getState().queueForChat(id, saved.items);
      else if (!saved) composer.current?.addFiles(e.dataTransfer.files);
      endDrag();
    },
  };

  return (
    <section className="conversation" aria-label={conversationTitle(conv, me)} {...dragProps}>
      <header className="chat-head">
        <SelectionBar conv={conv} composerKey={id} items={items} />
        <button inert={selecting} className="icon-btn back-btn" onClick={() => navigate("/")} aria-label="Back to chats">
          <ArrowLeft size={20} />
        </button>
        <button inert={selecting} className="chat-head-who" onClick={() => useUI.getState().togglePanel("info")} aria-label="Show conversation details">
          <ConversationAvatar conv={conv} peer={peer} size={44} online={conv.type === "direct" && Boolean(online[peer?._id])} />
          <span>
            <h2>{conversationTitle(conv, me)}</h2>
            <small className={`status tone-${status.tone || "plain"}${status.typing ? " is-typing" : ""}`}>
              {status.typing ? <span className="ellipsis">{status.text}</span> : status.text}
              {status.typing && <TypingDots small />}
            </small>
          </span>
        </button>
        <div inert={selecting} className="chat-head-actions">
          <button className="icon-btn" onClick={() => useUI.getState().togglePanel("search")} aria-pressed={panel === "search"} aria-label="Search in conversation" title="Search">
            <Search size={19} />
          </button>
          {!closed && <PadButton conv={conv} />}
          {canCall && (
            <>
              <button className="icon-btn" onClick={() => call("audio")} aria-label="Voice call" title="Voice call">
                <Phone size={19} />
              </button>
              <button className="icon-btn" onClick={() => call("video")} aria-label="Video call" title="Video call">
                <Video size={20} />
              </button>
            </>
          )}
          <button className="icon-btn" onClick={() => useUI.getState().togglePanel("info")} aria-pressed={panel === "info"} aria-label="Conversation details" title="Details">
            <Info size={19} />
          </button>
        </div>
      </header>
      <AccountChangedBanner conv={conv} me={me} />
      <PadBanner convId={id} />
      <PinnedBar conv={conv} />
      <MessageList conv={conv} />
      {closed ? (
        <p className="composer-closed">
          <Building2 size={17} /> {closed}
        </p>
      ) : (
        <Composer ref={composer} convId={id} composerKey={id} placeholder={`Message ${conv.type === "group" ? conversationTitle(conv, me) : conversationTitle(conv, me).split(" ")[0]}`} />
      )}
      {dragging && (
        <div className="drop-zone" aria-hidden="true">
          <Upload size={28} />
          <strong>{dragPayload() ? "Drop to add it to your message" : "Drop files to attach"}</strong>
          <span>{dragPayload() ? "You can still edit before sending" : "Images, PDFs, documents and audio up to 25 MB"}</span>
        </div>
      )}
    </section>
  );
}
