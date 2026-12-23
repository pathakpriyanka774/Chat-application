import { Ellipsis, LoaderCircle, Phone, PhoneIncoming, PhoneMissed, PhoneOutgoing, Trash2, Video } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { useNavigate } from "react-router";
import { api } from "../../lib/api";
import { callSummary } from "../../lib/call-text";
import { formatListTime } from "../../lib/format";
import { useCall } from "../../store/call";
import { useChat } from "../../store/chat";
import { toast } from "../../store/toast";
import { UserAvatar } from "../common/Avatar";
import { Confirm } from "../common/Confirm";
import { Menu } from "../common/Popover";

function CallRow({ c, onRemove }) {
  const navigate = useNavigate();
  const [menu, setMenu] = useState(null);
  const out = c.direction === "out";
  const { detail, missed } = callSummary(c, out);
  const Arrow = missed ? PhoneMissed : out ? PhoneOutgoing : PhoneIncoming;
  const kind = c.kind === "video" ? "video" : "voice";
  const open = () => {
    if (!useChat.getState().conversations[c.conversationId]) return toast.info("That chat isn't here any more");
    navigate(`/c/${c.conversationId}`);
  };
  return (
    <li className={`chat-item ${menu ? "menu-open" : ""}`}>
      <button className="chat-row call-row" onClick={open} onContextMenu={(e) => (e.preventDefault(), setMenu(e.currentTarget))}>
        <UserAvatar user={c.peer} size={46} />
        <span className="chat-row-main">
          <span className="chat-row-top">
            <strong className={missed ? "is-missed" : ""}>{c.peer?.displayName}</strong>
          </span>
          <span className="chat-row-bottom">
            <span className={`preview call-line${missed ? " is-missed" : ""}`}>
              <Arrow size={14} aria-hidden="true" />
              {missed
                ? `Missed ${kind} call`
                : c.status === "declined" && !out
                  ? `Declined ${kind} call`
                  : `${out ? "Outgoing" : "Incoming"} ${kind} call${detail ? `, ${detail}` : ""}`}
            </span>
          </span>
        </span>
        <time className="call-when" dateTime={c.createdAt}>
          {formatListTime(c.createdAt)}
        </time>
      </button>
      <button
        className="icon-btn call-again"
        onClick={() => useCall.getState().start({ userId: c.peer._id, peer: c.peer }, c.kind)}
        aria-label={`${c.kind === "video" ? "Video" : "Voice"} call ${c.peer?.displayName}`}
        title={c.kind === "video" ? "Video call" : "Voice call"}
      >
        {c.kind === "video" ? <Video size={19} /> : <Phone size={18} />}
      </button>
      <button className="icon-btn row-more" onClick={(e) => setMenu(e.currentTarget)} aria-label="More" aria-haspopup="menu">
        <Ellipsis size={18} />
      </button>
      {menu && <Menu anchor={menu} onClose={() => setMenu(null)} items={[{ icon: Trash2, label: "Remove from list", danger: true, onClick: () => onRemove(c) }]} />}
    </li>
  );
}

export function CallsPanel() {
  const [calls, setCalls] = useState(null);
  const [more, setMore] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [clearing, setClearing] = useState(false);
  const inCall = useCall((s) => Boolean(s.call));

  const load = useCallback(async (before) => {
    const r = await api(`/calls${api.qs({ before })}`);
    setCalls((list) => (before ? [...(list || []), ...r.items] : r.items));
    setMore(r.hasMore);
  }, []);

  // Again whenever a call ends, so it's at the top.
  useEffect(() => {
    if (!inCall) load().catch(() => setCalls((l) => l || []));
  }, [inCall, load]);

  const remove = (c) => {
    setCalls((list) => list.filter((x) => x._id !== c._id));
    api(`/calls/${c._id}`, { method: "DELETE" }).catch((err) => {
      toast.error("Not removed", err.message);
      load().catch(() => {});
    });
  };

  return (
    <div className="side">
      <header className="side-head">
        <h1>Calls</h1>
        {calls?.length > 0 && (
          <button className="btn btn-ghost btn-sm" onClick={() => setClearing(true)}>
            Clear
          </button>
        )}
      </header>
      {calls === null ? (
        <div className="side-scroll calls-empty">
          <LoaderCircle size={22} className="spinner" aria-label="Loading calls" />
        </div>
      ) : calls.length === 0 ? (
        <div className="side-scroll calls-empty">
          <div className="contour-mark" aria-hidden="true">
            <Phone size={26} />
          </div>
          <h3>No calls yet</h3>
          <p>Open a one-to-one chat and use the phone or camera button at the top to call.</p>
        </div>
      ) : (
        <div className="side-scroll scroll">
          <ul className="chat-rows calls-list">
            {calls.map((c) => (
              <CallRow key={c._id} c={c} onRemove={remove} />
            ))}
          </ul>
          {more && (
            <button
              className="btn btn-ghost btn-block"
              disabled={loadingMore}
              onClick={() => {
                setLoadingMore(true);
                load(calls.at(-1).createdAt)
                  .catch((err) => toast.error("Couldn't load more", err.message))
                  .finally(() => setLoadingMore(false));
              }}
            >
              {loadingMore && <LoaderCircle size={15} className="spinner" />} Show older calls
            </button>
          )}
        </div>
      )}
      {clearing && (
        <Confirm
          title="Clear your call list?"
          body="Calls are removed from your list only. The other people keep theirs, and the calls stay in your chats."
          confirmLabel="Clear list"
          onClose={() => setClearing(false)}
          onConfirm={async () => {
            try {
              await api("/calls", { method: "DELETE" });
            } catch (err) {
              toast.error("List not cleared", err.message);
              throw err;
            }
            setCalls([]);
            setMore(false);
          }}
        />
      )}
    </div>
  );
}
