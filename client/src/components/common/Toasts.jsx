import { CircleAlert, CircleCheck, Info, X } from "lucide-react";
import { useRef } from "react";
import { useToasts } from "../../store/toast";
import { UserAvatar } from "./Avatar";

const ICONS = { info: Info, success: CircleCheck, error: CircleAlert };
const SLOP = 6; // px before a touch counts as a drag rather than a tap
const FLY_MS = 200;

/**
 * A banner that follows the finger: swiped left, right or up far enough (or flicked) it
 * flies off and is gone; let go sooner and it springs back. Its countdown waits while it's
 * held (or while the mouse is over it), so it never vanishes from under the finger.
 */
function SwipeToast({ t, className, onClick, children }) {
  const ref = useRef(null);
  const drag = useRef(null);
  const dragged = useRef(false);
  const { hold, release, remove } = useToasts.getState();

  const place = (x, y, opacity) => {
    const el = ref.current;
    el.style.transform = x || y ? `translate(${x}px, ${y}px)` : "";
    el.style.opacity = opacity === 1 ? "" : String(opacity);
  };
  const animate = (on) => (ref.current.style.transition = on ? `transform ${FLY_MS}ms cubic-bezier(0.2, 0.8, 0.2, 1), opacity ${FLY_MS}ms ease` : "none");

  const down = (e) => {
    if (e.button !== 0 || t.leaving || e.target.closest(".toast-close")) return;
    const now = performance.now();
    drag.current = { id: e.pointerId, x0: e.clientX, y0: e.clientY, axis: null, dx: 0, dy: 0, vx: 0, vy: 0, lx: e.clientX, ly: e.clientY, lt: now };
    dragged.current = false;
    hold(t.id);
    animate(false);
  };

  const move = (e) => {
    const d = drag.current;
    if (!d || e.pointerId !== d.id) return;
    const dx = e.clientX - d.x0;
    const dy = e.clientY - d.y0;
    if (!d.axis) {
      if (Math.hypot(dx, dy) < SLOP) return;
      d.axis = Math.abs(dx) > Math.abs(dy) ? "x" : "y";
      dragged.current = true;
      ref.current.setPointerCapture?.(e.pointerId);
    }
    const now = performance.now();
    const dt = Math.max(1, now - d.lt);
    d.vx = (e.clientX - d.lx) / dt;
    d.vy = (e.clientY - d.ly) / dt;
    [d.lx, d.ly, d.lt] = [e.clientX, e.clientY, now];
    // Sideways or up it goes freely; down it only gives a little.
    d.dx = d.axis === "x" ? dx : 0;
    d.dy = d.axis === "y" ? (dy < 0 ? dy : dy * 0.25) : 0;
    const { offsetWidth: w, offsetHeight: h } = ref.current;
    const gone = d.axis === "x" ? Math.abs(d.dx) / w : Math.max(0, -d.dy) / (h * 1.2);
    place(d.dx, d.dy, 1 - Math.min(0.85, gone));
  };

  const up = (e, cancelled = false) => {
    const d = drag.current;
    if (!d || e.pointerId !== d.id) return;
    drag.current = null;
    const el = ref.current;
    const { offsetWidth: w, offsetHeight: h } = el;
    const flung =
      !cancelled &&
      (d.axis === "x"
        ? Math.abs(d.dx) > w * 0.35 || (Math.abs(d.vx) > 0.5 && Math.abs(d.dx) > 24 && Math.sign(d.vx) === Math.sign(d.dx))
        : d.axis === "y" && (-d.dy > h * 0.5 || (d.vy < -0.5 && -d.dy > 16)));
    animate(true);
    if (flung) {
      if (d.axis === "x") place(Math.sign(d.dx) * (w + 48), 0, 0);
      else place(0, -(el.getBoundingClientRect().bottom + 24), 0);
      setTimeout(() => remove(t.id), FLY_MS);
      return;
    }
    place(0, 0, 1);
    setTimeout(() => ref.current && animate(false), FLY_MS);
    release(t.id);
  };

  const props = {
    ref,
    className,
    onPointerDown: down,
    onPointerMove: move,
    onPointerUp: (e) => up(e),
    onPointerCancel: (e) => up(e, true),
    onPointerEnter: (e) => e.pointerType === "mouse" && !drag.current && hold(t.id),
    onPointerLeave: (e) => e.pointerType === "mouse" && !drag.current && release(t.id),
    // A drag isn't a tap: it mustn't open the chat (or press ×) when it ends.
    onClickCapture: (e) => {
      if (!dragged.current) return;
      dragged.current = false;
      e.preventDefault();
      e.stopPropagation();
    },
  };
  return onClick ? (
    <button type="button" {...props} onClick={onClick}>
      {children}
    </button>
  ) : (
    <div {...props}>{children}</div>
  );
}

export function Toasts() {
  const toasts = useToasts((s) => s.toasts);
  const dismiss = useToasts((s) => s.dismiss);
  return (
    <div className="toasts" role="status" aria-live="polite">
      {toasts.map((t) => {
        const Icon = ICONS[t.type];
        const className = `toast is-${t.type}${t.long ? " is-long" : ""}${t.leaving ? " is-leaving" : ""}`;
        const content = (
          <>
            {t.user ? <UserAvatar user={t.user} size={34} /> : Icon && <Icon size={19} />}
            <span className="toast-text">
              <strong>{t.title}</strong>
              {t.body && <span>{t.body}</span>}
            </span>
          </>
        );
        return t.onClick ? (
          <SwipeToast
            key={t.id}
            t={t}
            className={className}
            onClick={() => {
              t.onClick();
              dismiss(t.id);
            }}
          >
            {content}
          </SwipeToast>
        ) : (
          <SwipeToast key={t.id} t={t} className={className}>
            {content}
            <button className="icon-btn sm toast-close" onClick={() => dismiss(t.id)} aria-label="Dismiss">
              <X size={16} />
            </button>
          </SwipeToast>
        );
      })}
    </div>
  );
}
