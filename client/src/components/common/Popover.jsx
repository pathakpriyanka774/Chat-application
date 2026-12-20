import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

/**
 * Floating layer anchored to an element. Closes on outside click, Escape, resize.
 * placement: "bottom-start" | "bottom-end" | "top-start" | "top-end"
 */
export function Popover({ anchor, onClose, placement = "bottom-end", className = "menu", children, role = "menu" }) {
  const ref = useRef(null);
  const [pos, setPos] = useState({ top: -9999, left: -9999 });

  useLayoutEffect(() => {
    if (!anchor || !ref.current) return;
    const a = anchor.getBoundingClientRect();
    const m = ref.current.getBoundingClientRect();
    const gap = 6;
    let top = placement.startsWith("top") ? a.top - m.height - gap : a.bottom + gap;
    let left = placement.endsWith("end") ? a.right - m.width : a.left;
    if (top + m.height > innerHeight - 8) top = a.top - m.height - gap;
    if (top < 8) top = Math.min(a.bottom + gap, innerHeight - m.height - 8);
    left = Math.max(8, Math.min(left, innerWidth - m.width - 8));
    setPos({ top, left });
  }, [anchor, placement]);

  useEffect(() => {
    const onDown = (e) => {
      if (!ref.current?.contains(e.target) && !anchor?.contains(e.target)) onClose();
    };
    const onKey = (e) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        onClose();
        anchor?.focus?.();
      }
    };
    document.addEventListener("pointerdown", onDown, true);
    document.addEventListener("keydown", onKey, true);
    window.addEventListener("resize", onClose);
    // On touch screens that would close the keyboard, and its resizing would close this again.
    if (window.matchMedia("(hover: hover)").matches) ref.current?.querySelector("button, [tabindex]")?.focus({ preventScroll: true });
    return () => {
      document.removeEventListener("pointerdown", onDown, true);
      document.removeEventListener("keydown", onKey, true);
      window.removeEventListener("resize", onClose);
    };
  }, [anchor, onClose]);

  return createPortal(
    <div ref={ref} className={className} role={role} style={{ top: pos.top, left: pos.left }}>
      {children}
    </div>,
    document.body
  );
}

/** Convenience: <Menu> with items [{ icon, label, onClick, danger, divider }] */
export function Menu({ anchor, onClose, items, placement }) {
  return (
    <Popover anchor={anchor} onClose={onClose} placement={placement}>
      {items.filter(Boolean).map((it, i) =>
        it.divider ? (
          <hr key={i} />
        ) : (
          <button
            key={it.label}
            role="menuitem"
            className={it.danger ? "danger" : ""}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => {
              onClose();
              it.onClick();
            }}
          >
            {it.icon && <it.icon size={17} />}
            {it.label}
          </button>
        )
      )}
    </Popover>
  );
}
