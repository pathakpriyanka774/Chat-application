import { Plus } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { orgIdOf, useSide } from "../../lib/access";
import { useAuth } from "../../store/auth";
import { momentGroups, useMoments } from "../../store/moments";
import { MomentRing } from "./MomentRing";

const first = (u) => u.displayName?.split(" ")[0] || u.username;

/** "Now" that moves on each minute, so a moment leaves the row when its day is over. */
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

/** The row of moments at the top of Chats: mine first, then the people I chat with. */
export function MomentsBar() {
  const user = useAuth((s) => s.user);
  const side = useSide();
  const orgId = side === "org" ? orgIdOf(user) : null;
  const byId = useMoments((s) => s.byId);
  const now = useMinute();
  const { mine, others } = useMemo(() => momentGroups(byId, user._id, orgId, now), [byId, user._id, orgId, now]);
  const row = useRef(null);
  const { open, compose } = useMoments.getState();

  // A mouse wheel scrolls the row sideways.
  useEffect(() => {
    const el = row.current;
    const wheel = (e) => {
      if (Math.abs(e.deltaY) <= Math.abs(e.deltaX) || el.scrollWidth <= el.clientWidth) return;
      e.preventDefault();
      el.scrollLeft += e.deltaY;
    };
    el.addEventListener("wheel", wheel, { passive: false });
    return () => el.removeEventListener("wheel", wheel);
  }, []);

  const ownerIds = others.map((g) => g.owner._id);
  return (
    <section className="moments" aria-label="Moments">
      <ul className="moments-row" ref={row}>
        <li className="moment-tile is-mine">
          <button
            className="moment-open"
            onClick={() => (mine ? open([user._id], user._id, mine.items[0]._id) : compose())}
            aria-label={mine ? `Your moments, ${mine.items.length}` : "Share a moment"}
          >
            <MomentRing user={user} seen={mine ? mine.items.map(() => false) : []} />
            <span className="moment-name">{mine ? "Your moment" : "Add moment"}</span>
          </button>
          <button className="moment-add" onClick={() => compose()} aria-label="Share a new moment" title="Share a moment" tabIndex={mine ? 0 : -1}>
            <Plus size={14} strokeWidth={3} />
          </button>
        </li>
        {others.map((g) => (
          <li key={g.owner._id} className={`moment-tile ${g.unseen ? "is-new" : ""}`}>
            <button className="moment-open" onClick={() => open(ownerIds, g.owner._id)} aria-label={`${g.owner.displayName}'s moments${g.unseen ? `, ${g.unseen} new` : ""}`}>
              <MomentRing user={g.owner} seen={g.items.map((m) => m.seen)} />
              <span className="moment-name">{first(g.owner)}</span>
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}
