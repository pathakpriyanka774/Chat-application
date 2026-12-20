import { useEffect, useRef, useState } from "react";
import { isSelecting, toggleSelected } from "../store/selection";

const HOLD_MS = 450;
const SLOP = 10; // a finger is never quite still
const REPLY_AT = 52; // how far a message has to be pulled
const FARTHEST = 76;
const DOUBLE_CLICK_MS = 220;

const inside = (e) => e.currentTarget.contains(e.target); // React also passes on events from menus opened here
const buzz = () => navigator.vibrate?.(12);

/**
 * Picking and replying, as people know it from other chat apps.
 * Touch: tap or hold to select, pull to the right to reply.
 * Mouse: click to select, double-click beside a message to reply.
 * While something is selected, a tap anywhere on a message adds or removes it.
 */
export function useMessageGestures({ id, composerKey, enabled, onReply }) {
  const body = useRef(null); // the part that moves
  const icon = useRef(null);
  const g = useRef({}).current;
  const [pulling, setPulling] = useState(false);

  useEffect(
    () => () => {
      clearTimeout(g.hold);
      clearTimeout(g.click);
      clearTimeout(g.settle);
    },
    [g]
  );

  const toggle = () => toggleSelected(composerKey, id);

  function pull(dx) {
    g.dx = dx;
    if (body.current) body.current.style.transform = dx ? `translateX(${dx}px)` : "";
    if (icon.current) {
      const p = Math.min(1, dx / REPLY_AT);
      icon.current.style.opacity = p;
      icon.current.style.scale = 0.5 + p / 2;
    }
  }

  function end(e, completed) {
    if (g.pointer !== e.pointerId) return;
    g.pointer = null;
    clearTimeout(g.hold);
    if (!g.pulling) return;
    g.pulling = false;
    const reply = completed && g.dx >= REPLY_AT;
    if (body.current) body.current.style.transition = "transform 180ms var(--ease)";
    pull(0);
    g.settle = setTimeout(() => {
      if (body.current) body.current.style.transition = "";
      setPulling(false);
    }, 200);
    if (reply) onReply();
  }

  const rowProps = {
    onPointerDown(e) {
      g.touch = e.pointerType !== "mouse";
      g.skipClick = false;
      clearTimeout(g.hold);
      g.pointer = null;
      if (!enabled || !g.touch || !e.isPrimary || !inside(e) || e.target.closest("video, audio, .msg-react")) return;
      clearTimeout(g.settle);
      if (body.current) body.current.style.transition = "";
      Object.assign(g, { pointer: e.pointerId, x: e.clientX, y: e.clientY, dx: 0, pulling: false });
      g.hold = setTimeout(() => {
        g.pointer = null;
        g.skipClick = true; // lifting the finger isn't another tap
        toggle();
        buzz();
      }, HOLD_MS);
    },
    onPointerMove(e) {
      if (g.pointer !== e.pointerId) return;
      const dx = e.clientX - g.x;
      const dy = Math.abs(e.clientY - g.y);
      if (!g.pulling) {
        if (Math.hypot(dx, dy) < SLOP) return;
        clearTimeout(g.hold);
        if (!onReply || dx < dy * 1.5 || isSelecting(composerKey)) return void (g.pointer = null);
        g.pulling = g.skipClick = true;
        setPulling(true);
      }
      const before = g.dx;
      pull(Math.max(0, Math.min(FARTHEST, dx - SLOP)));
      if (before < REPLY_AT && g.dx >= REPLY_AT) buzz();
    },
    onPointerUp: (e) => end(e, true),
    onPointerCancel: (e) => end(e, false),
    // Keeps the keyboard open when a message is tapped while typing.
    onMouseDown: (e) => g.touch && inside(e) && !e.target.closest("video, audio") && e.preventDefault(),
    // Holding means selecting here, not the browser's own menu or dragging.
    onContextMenu: (e) => g.touch && inside(e) && e.preventDefault(),
    onDragStartCapture(e) {
      if (!g.touch) return;
      e.preventDefault();
      e.stopPropagation();
    },
    onClickCapture(e) {
      if (!enabled || !inside(e) || e.target.closest(".msg-react")) return;
      if (g.skipClick) g.skipClick = false;
      else if (isSelecting(composerKey) && (g.touch || getSelection().isCollapsed)) toggle();
      else return;
      e.preventDefault();
      e.stopPropagation();
    },
    onDoubleClick(e) {
      if (!enabled || !onReply || g.touch || !inside(e) || isSelecting(composerKey) || e.target.closest(".bubble, button, a")) return;
      getSelection().removeAllRanges();
      onReply();
    },
  };

  const bubbleProps = {
    onClick(e) {
      if (!enabled || !inside(e) || e.target.closest("a, button, video, audio, [role=slider]")) return;
      if (g.touch || e.detail === 0) return toggle();
      // Selecting words with the mouse still works: by dragging, and by double-click.
      clearTimeout(g.click);
      if (e.detail === 1 && getSelection().isCollapsed) g.click = setTimeout(() => getSelection().isCollapsed && toggle(), DOUBLE_CLICK_MS);
    },
    onKeyDown(e) {
      if (!enabled || e.target !== e.currentTarget || (e.key !== "Enter" && e.key !== " ")) return;
      e.preventDefault();
      toggle();
    },
  };

  return { body, icon, pulling, rowProps, bubbleProps };
}
