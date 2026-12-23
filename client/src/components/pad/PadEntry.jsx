import { NotebookPen, X } from "lucide-react";
import { useEffect, useMemo } from "react";
import { useAuth } from "../../store/auth";
import { isNew, padTitle, usePads } from "../../store/pads";
import { useUI } from "../../store/ui";

/** Notepads someone has shown me in this chat that I haven't looked at yet, newest first. */
function useNewPads(convId) {
  const me = useAuth((s) => s.user._id);
  const byId = usePads((s) => s.byId);
  const seen = usePads((s) => s.seen);
  return useMemo(
    () => Object.values(byId).filter((p) => p.conversation === convId && !p.locked && isNew(p, seen, me)).sort((a, b) => Date.parse(b.sharedAt) - Date.parse(a.sharedAt)),
    [byId, seen, convId, me]
  );
}

/** Notepad button in the chat header. Opens what's new, else the one used last, else the list. */
export function PadButton({ conv }) {
  const fresh = useNewPads(conv._id);
  const open = useUI((s) => s.panel === "pad");
  const members = conv.participants.length;
  useEffect(() => {
    usePads.getState().loadOnce(conv._id, members).catch(() => {});
  }, [conv._id, members]);

  return (
    <button
      className="icon-btn pad-button"
      aria-pressed={open}
      aria-label={fresh.length ? "Notepad, something new" : "Notepad"}
      title="Notepad"
      onClick={() => {
        if (open) return useUI.getState().closePad();
        const { last, byId } = usePads.getState();
        useUI.getState().openPad(fresh[0]?._id || (byId[last[conv._id]] && last[conv._id]) || null);
      }}
    >
      <NotebookPen size={19} />
      {fresh.length > 0 && <i className="pad-dot" />}
    </button>
  );
}

export function PadBanner({ convId }) {
  const [pad] = useNewPads(convId);
  const padId = useUI((s) => (s.panel === "pad" ? s.padId : null));
  if (!pad || padId === pad._id) return null;
  return (
    <div className="pad-banner">
      <NotebookPen size={18} />
      <span>
        <strong>{pad.owner.displayName.split(" ")[0]} is showing a notepad</strong>
        <small>{padTitle(pad)}</small>
      </span>
      <button className="btn btn-primary btn-sm" onClick={() => useUI.getState().openPad(pad._id)}>
        Open
      </button>
      <button className="icon-btn sm" onClick={() => usePads.getState().markSeen(pad._id)} aria-label="Dismiss">
        <X size={16} />
      </button>
    </div>
  );
}
