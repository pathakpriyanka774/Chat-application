/**
 * Drawing on a notepad page. Coordinates are page units (the page is always PAGE_W wide,
 * whatever the window size), stored as integers in tenths: [x0, y0, dx1, dy1, dx2, dy2, …].
 */
export const PAGE_W = 480;
export const LINE_H = 30;
export const PAD_X = 28;
export const PAD_TOP = 20;

// `css` follows the theme on screen; `print` is used for pictures, which are always light.
export const INKS = [
  { name: "Ink", css: "var(--text)", print: "#24213f" },
  { name: "Violet", css: "var(--iris)", print: "#5b4cf0" },
  { name: "Red", css: "#e5484d", print: "#e5484d" },
  { name: "Green", css: "#1f9e6e", print: "#1f9e6e" },
  { name: "Amber", css: "#e8912d", print: "#e8912d" },
];
export const WIDTHS = [2, 4, 7];
export const MAX_POINTS = 3000;
const MARKER = { scale: 4.5, opacity: 0.32 };

/** stroke: { t: "pen" | "marker", c: ink index, w: width, p: points } */
export const strokeStyle = (s) => ({
  width: s.t === "marker" ? s.w * MARKER.scale : s.w,
  opacity: s.t === "marker" ? MARKER.opacity : 1,
  ink: INKS[s.c] || INKS[0],
});

export function toPoints(p) {
  const out = [];
  let x = 0;
  let y = 0;
  for (let i = 0; i + 1 < p.length; i += 2) {
    x += p[i];
    y += p[i + 1];
    out.push([x / 10, y / 10]);
  }
  return out;
}

/** Smooth SVG path: curves through the midpoints, so slow mouse input doesn't look jagged. */
export function pathOf(points) {
  if (!points.length) return "";
  const [[x, y]] = points;
  if (points.length < 3) return `M${x} ${y}${points.length === 2 ? `L${points[1][0]} ${points[1][1]}` : "h0.01"}`;
  let d = `M${x} ${y}`;
  for (let i = 1; i < points.length - 1; i++) {
    const [ax, ay] = points[i];
    const [bx, by] = points[i + 1];
    d += `Q${ax} ${ay} ${+((ax + bx) / 2).toFixed(2)} ${+((ay + by) / 2).toFixed(2)}`;
  }
  const [lx, ly] = points.at(-1);
  return `${d}L${lx} ${ly}`;
}

/** Records one stroke: skips points that barely moved and keeps the compact form alongside. */
export class StrokeRecorder {
  constructor({ id, t, c, w }) {
    Object.assign(this, { id, t, c, w });
    this.p = [];
    this.points = [];
    this.last = [0, 0];
  }
  add(x, y) {
    const ix = Math.round(x * 10);
    const iy = Math.round(y * 10);
    const dx = ix - this.last[0];
    const dy = iy - this.last[1];
    if (this.p.length && dx * dx + dy * dy < 100) return; // under 1 unit
    this.p.push(dx, dy);
    this.last = [ix, iy];
    this.points.push([ix / 10, iy / 10]);
  }
  toStroke() {
    return { t: this.t, c: this.c, w: this.w, p: this.p };
  }
}

function distanceToSegment(px, py, [ax, ay], [bx, by]) {
  const dx = bx - ax;
  const dy = by - ay;
  const len = dx * dx + dy * dy;
  const k = len ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / len)) : 0;
  return Math.hypot(px - ax - k * dx, py - ay - k * dy);
}

/** Does an eraser at (x, y) touch this stroke? */
export function touches({ points, width }, x, y, radius = 7) {
  const r = radius + width / 2;
  if (points.length === 1) return Math.hypot(points[0][0] - x, points[0][1] - y) <= r;
  for (let i = 1; i < points.length; i++) if (distanceToSegment(x, y, points[i - 1], points[i]) <= r) return true;
  return false;
}
