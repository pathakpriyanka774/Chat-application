import { useId } from "react";
import { UserAvatar } from "../common/Avatar";

const GAP = 5; // degrees between segments
const MAX_SEGMENTS = 30;

/**
 * An avatar inside a ring with one segment per moment: bright while unseen, quiet once seen.
 * `seen` is one boolean per moment, oldest first (the ring runs clockwise from the top).
 */
export function MomentRing({ user, size = 58, seen = [] }) {
  const id = useId();
  const box = size + 10;
  const r = box / 2 - 2;
  const c = 2 * Math.PI * r;
  const n = Math.min(seen.length, MAX_SEGMENTS);
  const gap = n > 1 ? (GAP / 360) * c : 0;
  const seg = n ? c / n - gap : 0;
  return (
    <span className="moment-ring" style={{ "--box": `${box}px` }}>
      {n > 0 && (
        <svg width={box} height={box} viewBox={`0 0 ${box} ${box}`} aria-hidden="true">
          <defs>
            <linearGradient id={id} x1="0" y1="0" x2="1" y2="1">
              <stop offset="0" stopColor="var(--moment-a)" />
              <stop offset="1" stopColor="var(--moment-b)" />
            </linearGradient>
          </defs>
          <g transform={`rotate(-90 ${box / 2} ${box / 2})`}>
            {seen.slice(-n).map((s, i) => (
              <circle
                key={i}
                cx={box / 2}
                cy={box / 2}
                r={r}
                fill="none"
                strokeLinecap={n > 1 ? "round" : "butt"}
                className={s ? "is-seen" : "is-new"}
                stroke={s ? undefined : `url(#${CSS.escape(id)})`}
                strokeDasharray={`${seg} ${c - seg}`}
                strokeDashoffset={-(i * (seg + gap) + gap / 2)}
              />
            ))}
          </g>
        </svg>
      )}
      <UserAvatar user={user} size={size} />
    </span>
  );
}
