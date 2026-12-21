import { Search } from "lucide-react";
import { useDeferredValue, useMemo, useState } from "react";
import { useNavigate } from "react-router";
import { closedReason } from "../../lib/access";
import { useAuth } from "../../store/auth";
import { conversationTitle, isStarted, peerOf, sortConversations, useChat } from "../../store/chat";
import { useSaved } from "../../store/saved";
import { ConversationAvatar } from "../common/Avatar";
import { Modal } from "../common/Modal";

/** Pick a chat; the item is added to its message box, ready to review and send. */
export function SendToChat({ items, onClose }) {
  const navigate = useNavigate();
  const user = useAuth((s) => s.user);
  const me = user._id;
  const conversations = useChat((s) => s.conversations);
  const [query, setQuery] = useState("");
  const q = useDeferredValue(query.trim().toLowerCase());
  const list = useMemo(
    () => sortConversations(conversations).filter((c) => isStarted(c) && !closedReason(c, user) && (!q || conversationTitle(c, me).toLowerCase().includes(q))),
    [conversations, q, me, user]
  );
  return (
    <Modal title="Send to chat" onClose={onClose} width={420}>
      <div className="modal-body picker">
        <label className="search">
          <Search size={17} />
          <span className="sr-only">Search chats</span>
          <input className="input" placeholder="Search chats" value={query} onChange={(e) => setQuery(e.target.value)} autoFocus />
        </label>
        <ul className="people scroll">
          {!list.length && (
            <li className="empty">
              <p>{q ? `No chat matches “${query.trim()}”.` : "Start a chat first, then send things to it."}</p>
            </li>
          )}
          {list.map((c) => (
            <li key={c._id}>
              <button
                className="person"
                onClick={() => {
                  useSaved.getState().queueForChat(c._id, items);
                  onClose();
                  navigate(`/c/${c._id}`);
                }}
              >
                <ConversationAvatar conv={c} peer={peerOf(c, me)} size={40} />
                <span>
                  <strong>{conversationTitle(c, me)}</strong>
                  <small>{c.type === "group" ? `${c.participants.length} members` : `@${peerOf(c, me)?.username}`}</small>
                </span>
              </button>
            </li>
          ))}
        </ul>
      </div>
    </Modal>
  );
}
