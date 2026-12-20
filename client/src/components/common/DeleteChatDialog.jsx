import { LoaderCircle, LogOut, Trash2, Users } from "lucide-react";
import { useState } from "react";
import { useNavigate } from "react-router";
import { useAuth } from "../../store/auth";
import { conversationTitle, peerOf, useChat } from "../../store/chat";
import { toast } from "../../store/toast";
import { Modal } from "./Modal";

/**
 * "Delete chat" with its two choices:
 * - for me: a direct chat disappears from my list (it returns, empty, if they write again);
 *   in a group this means leaving it.
 * - for everyone: removes the chat, messages and files for every member. In groups, admins only.
 */
export function DeleteChatDialog({ conv, onClose }) {
  const navigate = useNavigate();
  const me = useAuth((s) => s.user._id);
  const [busy, setBusy] = useState(null);
  const isGroup = conv.type === "group";
  const isAdmin = conv.participants.find((p) => p.user._id === me)?.role === "admin";
  const title = conversationTitle(conv, me);
  const firstName = peerOf(conv, me)?.displayName?.split(" ")[0] || title;

  async function run(scope) {
    setBusy(scope);
    try {
      await useChat.getState().deleteConversation(conv._id, scope);
      if (location.pathname.endsWith(conv._id)) navigate("/");
      toast.success(scope === "everyone" ? (isGroup ? "Group deleted for everyone" : "Chat deleted for both of you") : isGroup ? `You left ${title}` : "Chat deleted");
      onClose();
    } catch (err) {
      toast.error("Couldn't delete the chat", err.message);
      setBusy(null);
    }
  }

  const options = [
    {
      scope: "me",
      icon: isGroup ? LogOut : Trash2,
      label: isGroup ? "Leave and delete for me" : "Delete for me",
      hint: isGroup
        ? "You leave the group and it's removed from your chats, with any notepads you made in it. Others keep it."
        : `Removed from your chats and history. ${firstName} keeps their copy, and the chat comes back if they write again.`,
    },
    (!isGroup || isAdmin) && {
      scope: "everyone",
      icon: isGroup ? Users : Trash2,
      label: isGroup ? "Delete group for everyone" : `Delete for me and ${firstName}`,
      hint: isGroup
        ? `Removes the group, its messages, notepads and files for all ${conv.participants.length} members, except what they kept in Saved.`
        : "Removes every message, notepad, photo and file for both of you, except what either of you kept in Saved.",
      danger: true,
    },
  ].filter(Boolean);

  return (
    <Modal
      title={isGroup ? `Delete ${title}?` : `Delete chat with ${title}?`}
      onClose={busy ? () => {} : onClose}
      width={440}
      footer={
        <button className="btn btn-soft" onClick={onClose} disabled={Boolean(busy)}>
          Cancel
        </button>
      }
    >
      <div className="modal-body">
        <div className="delete-options" role="group" aria-label="Delete options">
          {options.map((o) => (
            <button key={o.scope} className={`delete-option ${o.danger ? "danger" : ""}`} onClick={() => run(o.scope)} disabled={Boolean(busy)}>
              <span className="delete-option-icon">{busy === o.scope ? <LoaderCircle size={18} className="spinner" /> : <o.icon size={18} />}</span>
              <span>
                <strong>{o.label}</strong>
                <small>{o.hint}</small>
              </span>
            </button>
          ))}
        </div>
        <p className="modal-note">{isGroup && !isAdmin ? "Only group admins can delete the group for everyone. " : ""}This can't be undone.</p>
      </div>
    </Modal>
  );
}
