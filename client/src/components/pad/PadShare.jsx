import { useState } from "react";
import { canEdit, usePads } from "../../store/pads";
import { toast } from "../../store/toast";
import { UserAvatar } from "../common/Avatar";
import { Popover } from "../common/Popover";

function Switch({ checked, onChange, label, disabled }) {
  return <button type="button" role="switch" className="switch" aria-checked={checked} aria-label={label} disabled={disabled} onClick={() => onChange(!checked)} />;
}

/** Owner only: show the notepad to the chat, and decide who may write in it. */
export function PadShare({ anchor, pad, others, group, onClose }) {
  const asks = usePads((s) => s.asks[pad._id]) || [];
  const [busy, setBusy] = useState(false);
  const who = group ? "the group" : others[0]?.displayName?.split(" ")[0] || "them";

  const change = async (body) => {
    setBusy(true);
    try {
      await usePads.getState().share(pad._id, body);
    } catch (err) {
      toast.error("Couldn't change sharing", err.message);
    }
    setBusy(false);
  };
  const setEditor = (id, on) => change({ editors: on ? [...pad.editors, id] : pad.editors.filter((e) => e !== id) });

  return (
    <Popover anchor={anchor} onClose={onClose} className="menu pad-share" role="dialog">
      <div className="pad-share-row">
        <span>
          <strong>Show to {who}</strong>
          <small>{pad.shared ? "It's in their chat window, live as you write." : "Only you can see this notepad."}</small>
        </span>
        <Switch checked={pad.shared} disabled={busy} label={`Show to ${who}`} onChange={(shared) => change({ shared })} />
      </div>
      {pad.shared && (
        <ul className="pad-people scroll">
          {others.map((u) => {
            const edits = canEdit(pad, u._id);
            return (
              <li key={u._id} className="pad-share-row">
                <UserAvatar user={u} size={32} />
                <span>
                  <strong>{u.displayName}</strong>
                  <small>{!u.publicKeys ? "Needs to sign in once first" : asks.includes(u._id) && !edits ? "Asked to edit" : edits ? "Can write and draw" : "Can only watch"}</small>
                </span>
                <span className="pad-can" aria-hidden="true">
                  Can edit
                </span>
                <Switch checked={edits} disabled={busy || !u.publicKeys} label={`${u.displayName} can edit`} onChange={(on) => setEditor(u._id, on)} />
              </li>
            );
          })}
        </ul>
      )}
    </Popover>
  );
}
