import { Copy, Ellipsis, Trash2, X } from "lucide-react";
import { useEffect, useState } from "react";
import { useClosedReason } from "../../lib/access";
import { copyText, messageActions } from "../../lib/message-actions";
import { useAuth } from "../../store/auth";
import { useChat } from "../../store/chat";
import { clearSelection, isSelectable, useSelection } from "../../store/selection";
import { toast } from "../../store/toast";
import { Confirm } from "../common/Confirm";
import { Menu } from "../common/Popover";

const NONE = [];

/** Lies over a chat's (or thread's) header while messages are selected, with what can be done with them. */
export function SelectionBar({ conv, composerKey, items = NONE, inThread = false }) {
  const me = useAuth((s) => s.user._id);
  const ids = useSelection((s) => (s.key === composerKey ? s.ids : NONE));
  const closed = Boolean(useClosedReason(conv._id));
  const [menu, setMenu] = useState(null);
  const [deleting, setDeleting] = useState(null);
  const chosen = ids.length ? items.filter((m) => ids.includes(m._id) && isSelectable(m)) : NONE;
  const open = ids.length > 0;

  // Someone deleted a selected message, or it's no longer loaded.
  useEffect(() => {
    if (chosen.length !== ids.length) useSelection.setState({ key: composerKey, ids: chosen.map((m) => m._id) });
  }, [chosen, ids, composerKey]);

  useEffect(() => () => void (useSelection.getState().key === composerKey && clearSelection()), [composerKey]);

  useEffect(() => {
    if (!open) return setMenu(null);
    const onKey = (e) => e.key === "Escape" && !document.querySelector("dialog[open]") && clearSelection();
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open]);

  const confirm = deleting && (
    <Confirm
      title={deleting.length > 1 ? `Delete ${deleting.length} messages?` : "Delete this message?"}
      body={`${deleting.length > 1 ? "They" : "It"} will be removed for everyone in this chat. This can't be undone.`}
      confirmLabel="Delete"
      onClose={() => setDeleting(null)}
      onConfirm={async () => {
        clearSelection();
        const results = await Promise.allSettled(deleting.map((m) => useChat.getState().deleteMessage(m)));
        const failed = results.filter((r) => r.status === "rejected");
        if (failed.length) toast.error(failed.length > 1 ? `${failed.length} messages not deleted` : "Message not deleted", failed[0].reason.message);
      }}
    />
  );
  // The dialog keeps its place in the list, so it stays the same one when the bar goes away.
  if (!chosen.length)
    return (
      <>
        {null}
        {null}
        {confirm}
      </>
    );

  const one = chosen.length === 1 ? chosen[0] : null;
  const isAdmin = conv.type === "group" && conv.participants.find((p) => p.user._id === me)?.role === "admin";
  const actions = one
    ? messageActions(one, { me, convId: conv._id, composerKey, inThread, closed, pinned: conv.pinnedMessages.includes(one._id), canPin: conv.type !== "group" || isAdmin })
    : {
        copy: chosen.some((m) => m.text) && {
          icon: Copy,
          label: "Copy text",
          onClick: () =>
            copyText(
              chosen
                .filter((m) => m.text)
                .map((m) => `${m.sender?._id === me ? "You" : m.sender?.displayName}: ${m.text}`)
                .join("\n")
            ),
        },
      };
  const run = (action) => ({
    ...action,
    onClick: () => {
      clearSelection();
      action.onClick();
    },
  });
  const buttons = [actions.reply, actions.save, actions.copy].filter(Boolean).map(run);
  const more = [actions.thread, actions.edit, actions.pin].filter(Boolean).map(run);
  const canDelete = isAdmin || chosen.every((m) => m.sender?._id === me);

  return (
    <>
      {/* Pressing a button doesn't take the focus, so an open keyboard stays open. */}
      <div className="select-bar" role="toolbar" aria-label="Selected messages" onMouseDown={(e) => e.preventDefault()}>
        <button className="icon-btn" onClick={clearSelection} aria-label="Cancel selection" title="Cancel">
          <X size={20} />
        </button>
        <strong role="status">{chosen.length} selected</strong>
        {buttons.map((b) => (
          <button key={b.label} className="icon-btn" onClick={b.onClick} aria-label={b.label} title={b.label}>
            <b.icon size={20} />
          </button>
        ))}
        {canDelete && (
          <button className="icon-btn" onClick={() => setDeleting(chosen)} aria-label="Delete for everyone" title="Delete for everyone">
            <Trash2 size={20} />
          </button>
        )}
        {more.length > 0 && (
          <button className="icon-btn" onClick={(e) => setMenu(e.currentTarget)} aria-label="More actions" title="More">
            <Ellipsis size={20} />
          </button>
        )}
      </div>
      {menu && <Menu anchor={menu} onClose={() => setMenu(null)} items={more} placement="bottom-end" />}
      {confirm}
    </>
  );
}
