import { useEffect, useMemo, useState } from "react";
import { orgIdOf, useSide } from "../../lib/access";
import { useAuth } from "../../store/auth";
import { momentGroups, useMoments } from "../../store/moments";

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

/** The moments on the side shown, by person: { user, mine, others } (see momentGroups). */
export function useMomentGroups() {
  const user = useAuth((s) => s.user);
  const side = useSide();
  const orgId = side === "org" ? orgIdOf(user) : null;
  const byId = useMoments((s) => s.byId);
  const now = useMinute();
  const groups = useMemo(() => momentGroups(byId, user?._id, orgId, now), [byId, user?._id, orgId, now]);
  return { user, ...groups };
}
