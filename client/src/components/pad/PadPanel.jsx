import { ChevronRight, Lock, NotebookPen, Plus, Users, X } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { formatRelative } from "../../lib/format";
import { useAuth } from "../../store/auth";
import { conversationTitle, useChat } from "../../store/chat";
import { canEdit, isNew, isOwner, padTitle, usePads } from "../../store/pads";
import { toast } from "../../store/toast";
import { useUI } from "../../store/ui";
import { PadEditor } from "./PadEditor";

/** The notepad window beside a chat: the list of notepads, or one of them. */
export default function PadPanel({ conversationId }) {
  const me = useAuth((s) => s.user._id);
  const conv = useChat((s) => s.conversations[conversationId]);
  const padId = useUI((s) => s.padId);
  const byId = usePads((s) => s.byId);
  const seen = usePads((s) => s.seen);
  const status = usePads((s) => s.status[conversationId]);
  const [created, setCreated] = useState(null);
  const [busy, setBusy] = useState(false);
  const pads = useMemo(
    () => Object.values(byId).filter((p) => p.conversation === conversationId).sort((a, b) => Date.parse(b.editedAt) - Date.parse(a.editedAt)),
    [byId, conversationId]
  );
  const pad = padId ? byId[padId] : null;
  const open = useUI.getState().openPad;

  useEffect(() => {
    usePads.getState().setLast(conversationId, pad && !pad.locked ? pad._id : null);
  }, [conversationId, pad]);

  // "Last edited" is only as fresh as the last load.
  useEffect(() => {
    if (!padId) usePads.getState().load(conversationId).catch(() => {});
  }, [padId, conversationId]);

  if (pad && !pad.locked && pad.conversation === conversationId) {
    return <PadEditor key={pad._id} pad={pad} isNew={created === pad._id} onBack={() => open(null)} />;
  }

  async function create() {
    setBusy(true);
    try {
      const p = await usePads.getState().create(conversationId);
      setCreated(p._id);
      open(p._id);
    } catch (err) {
      toast.error("Couldn't create a notepad", err.message);
    }
    setBusy(false);
  }

  const title = conversationTitle(conv, me);
  return (
    <div className="panel pad-list">
      <header className="panel-head">
        <span>
          <h2>Notepads</h2>
          <small>{title}</small>
        </span>
        <button className="icon-btn" onClick={() => useUI.getState().closePad()} aria-label="Close notepads">
          <X size={19} />
        </button>
      </header>
      <div className="panel-scroll scroll">
        {status === "error" ? (
          <div className="empty">
            <p>Your notepads couldn't be loaded.</p>
            <button className="btn btn-soft btn-sm" onClick={() => usePads.getState().load(conversationId).catch(() => {})}>
              Try again
            </button>
          </div>
        ) : !pads.length ? (
          status === "ready" && (
            <div className="calls-empty">
              <div className="contour-mark" aria-hidden="true">
                <NotebookPen size={26} />
              </div>
              <h3>Write it down together</h3>
              <p>Type, draw or speak on a page next to this chat. It's yours alone until you show it to {conv.type === "group" ? "the group" : title.split(" ")[0]}.</p>
              <button className="btn btn-primary" onClick={create} disabled={busy}>
                <Plus size={17} /> New notepad
              </button>
            </div>
          )
        ) : (
          <>
            <button className="btn btn-primary btn-block" onClick={create} disabled={busy}>
              <Plus size={17} /> New notepad
            </button>
            <ul className="pad-rows">
              {pads.map((p) => (
                <li key={p._id}>
                  <button onClick={() => open(p._id)} disabled={p.locked}>
                    <span className={`pad-chip ${p.shared ? "is-shared" : ""}`}>{p.shared ? <Users size={18} /> : <Lock size={17} />}</span>
                    <span>
                      <strong>{p.locked ? "Notepad" : padTitle(p)}</strong>
                      <small>
                        {p.locked
                          ? `Opens once ${p.owner.displayName} is online`
                          : isOwner(p, me)
                            ? p.shared
                              ? "You're sharing this"
                              : "Only you"
                            : `${p.owner.displayName}, ${canEdit(p, me) ? "you can edit" : "view only"}`}
                        {!p.locked && `. Edited ${formatRelative(p.editedAt)}`}
                      </small>
                    </span>
                    {isNew(p, seen, me) ? <i className="pad-dot" aria-label="New" /> : <ChevronRight size={17} />}
                  </button>
                </li>
              ))}
            </ul>
          </>
        )}
      </div>
    </div>
  );
}
