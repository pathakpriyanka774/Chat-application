import { useRef, useState } from "react";
import { create } from "zustand";

/**
 * Drag and drop inside the app. The dragged items (which include file keys) stay in this
 * module; the browser's drag data only carries a marker, so dropping on another site or
 * app by accident gives nothing away.
 *
 * payload: { from: "saved", items } or { from: "chat", attachments, source }
 */
const MARKER = "application/x-chitchat";
let payload = null;

/** Where the current in-app drag started ("saved" | "chat"), for drop hints. */
export const useDragging = create(() => ({ from: null }));
export const dragPayload = () => payload;

export function endDrag() {
  payload = null;
  useDragging.setState({ from: null });
}

/** Props that make an element draggable. */
export const dragSource = (getPayload) => ({
  draggable: true,
  onDragStart: (e) => {
    e.stopPropagation();
    payload = getPayload();
    e.dataTransfer.setData(MARKER, payload.from);
    e.dataTransfer.effectAllowed = "copy";
    // Changing the page during dragstart cancels the drag in Chrome, so show hints after it.
    setTimeout(() => payload && useDragging.setState({ from: payload.from }));
  },
  onDragEnd: endDrag,
});

const hasFiles = (e) => !payload && [...e.dataTransfer.types].includes("Files");

/**
 * Drop target for in-app drags from one place and, if onFiles is given, files from the computer.
 * Returns whether something acceptable is over it, plus the props to spread.
 */
export function useDropTarget({ from, onItems, onFiles }) {
  const [over, setOver] = useState(null); // null | "items" | "files"
  const depth = useRef(0);
  const accepts = (e) => (payload?.from === from && onItems ? "items" : onFiles && hasFiles(e) ? "files" : null);
  return {
    over,
    dropProps: {
      onDragEnter: (e) => {
        const kind = accepts(e);
        if (!kind) return;
        e.preventDefault();
        depth.current++;
        setOver(kind);
      },
      onDragLeave: (e) => {
        if (!accepts(e)) return;
        depth.current = Math.max(0, depth.current - 1);
        if (!depth.current) setOver(null);
      },
      onDragOver: (e) => {
        if (!accepts(e)) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = "copy";
      },
      onDrop: (e) => {
        const kind = accepts(e);
        depth.current = 0;
        setOver(null);
        if (!kind) return;
        e.preventDefault();
        e.stopPropagation();
        if (kind === "files") return onFiles(e.dataTransfer.files);
        const dropped = payload;
        endDrag();
        onItems(dropped);
      },
    },
  };
}
