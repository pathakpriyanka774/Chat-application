import { CircleFadingPlus, Eye, MessageCircle, Plus } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { orgIdOf, useSide } from "../../lib/access";
import { formatRelative, plural } from "../../lib/format";
import { useAuth } from "../../store/auth";
import { momentGroups, useMoments } from "../../store/moments";
import { UserAvatar } from "../common/Avatar";
import { Popover } from "../common/Popover";
import { MomentRing } from "./MomentRing";

const FACES = 3;

/** "Now" that moves on each minute, so a moment leaves when its day is over. */
function useMinute() {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => {
      setNow(Date.now());
      useMoments.getState().prune();
    }, 60_000);
    return () => clearInterval(t);
  }, []);
  return now;
}

/**
 * Moments, beside the Chats title: a few faces in their rings, and how many people have
 * something new. It opens a tray with everyone's moments; with none anywhere, it adds one.
 */
export function MomentsDock() {
  const user = useAuth((s) => s.user);
  const side = useSide();
  const orgId = side === "org" ? orgIdOf(user) : null;
  const byId = useMoments((s) => s.byId);
  const now = useMinute();
  const { mine, others } = useMemo(() => momentGroups(byId, user._id, orgId, now), [byId, user._id, orgId, now]);
  const [tray, setTray] = useState(null);

  const fresh = others.filter((g) => g.unseen).length;
  const faces = others.slice(0, FACES);
  if (faces.length < FACES && mine) faces.push(mine);
  const empty = faces.length === 0;
  const label = empty ? "Share a moment" : fresh ? `Moments, ${plural(fresh, "person", "people")} with something new` : "Moments";

  return (
    <>
      <button
        className={`moments-dock ${fresh ? "has-new" : ""} ${empty ? "is-empty" : ""}`}
        onClick={(e) => (empty ? useMoments.getState().compose() : setTray(tray ? null : e.currentTarget))}
        aria-label={label}
        title={empty ? "Share a moment" : "Moments"}
        aria-haspopup={empty ? undefined : "dialog"}
        aria-expanded={empty ? undefined : Boolean(tray)}
      >
        {empty ? (
          <CircleFadingPlus size={19} />
        ) : (
          <span className="dock-faces">
            {faces.map((g) => (
              <span key={g.owner._id} className={`dock-face ${g.unseen || g === mine ? "is-new" : ""}`}>
                <UserAvatar user={g.owner} size={24} />
              </span>
            ))}
          </span>
        )}
        {fresh > 0 && <span className="dock-count">{fresh}</span>}
      </button>
      {tray && <MomentsTray anchor={tray} onClose={() => setTray(null)} user={user} mine={mine} others={others} />}
    </>
  );
}

function MomentsTray({ anchor, onClose, user, mine, others }) {
  const { open, compose } = useMoments.getState();
  const ids = others.map((g) => g.owner._id);
  const fresh = others.filter((g) => g.unseen);
  const seen = others.filter((g) => !g.unseen);
  const go = (fn) => () => {
    onClose();
    fn();
  };
  const views = mine?.items.reduce((n, m) => n + (m.viewCount ?? 0), 0) ?? 0;
  const comments = mine?.items.reduce((n, m) => n + (m.commentCount ?? 0), 0) ?? 0;

  const row = (g) => (
    <button key={g.owner._id} className="tray-row" onClick={go(() => open(ids, g.owner._id))}>
      <MomentRing user={g.owner} size={40} seen={g.items.map((m) => m.seen)} />
      <span className="tray-text">
        <strong>{g.owner.displayName}</strong>
        <small>{formatRelative(g.latest)}</small>
      </span>
    </button>
  );

  return (
    <Popover anchor={anchor} onClose={onClose} placement="bottom-start" className="moments-tray" role="dialog">
      <div className="tray-head">
        <strong>Moments</strong>
        <button className="tray-add" onClick={go(compose)}>
          <Plus size={15} strokeWidth={2.6} /> New
        </button>
      </div>
      <div className="tray-scroll">
        <button className="tray-row" onClick={go(() => (mine ? open([user._id], user._id, mine.items[0]._id) : compose()))}>
          <MomentRing user={user} size={40} seen={mine ? mine.items.map(() => false) : []} />
          <span className="tray-text">
            <strong>My moment</strong>
            <small>{mine ? plural(mine.items.length, "moment") : "Share a photo, video or a few words"}</small>
          </span>
          {mine && (
            <span className="tray-stats">
              <span title="Views">
                <Eye size={14} /> {views}
              </span>
              <span title="Comments">
                <MessageCircle size={14} /> {comments}
              </span>
            </span>
          )}
        </button>
        {fresh.length > 0 && <h3>New</h3>}
        {fresh.map(row)}
        {seen.length > 0 && <h3>Seen</h3>}
        {seen.map(row)}
        {!others.length && <p className="tray-empty">Moments from people you chat with show up here.</p>}
      </div>
    </Popover>
  );
}
