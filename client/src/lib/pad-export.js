import { LINE_H, PAD_TOP, PAGE_W } from "./ink";

const MAX_SIDE = 12_000; // browsers refuse much taller canvases

/** The text as laid out on the page: one entry per visual line, in page units. */
function linesOf(mirror, scale) {
  const node = mirror.firstChild;
  const text = node.data;
  const box = mirror.getBoundingClientRect();
  const range = document.createRange();
  const lines = [];
  let line = null;
  for (let i = 0; i < text.length - 1; i++) {
    if (text[i] === "\n") {
      line = null;
      continue;
    }
    range.setStart(node, i);
    range.setEnd(node, i + 1);
    const r = range.getClientRects()[0];
    if (!r || (!r.width && !line)) continue;
    const top = (r.top - box.top) / scale;
    if (!line || (r.width && Math.abs(top - line.top) > LINE_H / 2)) {
      line = { x: (r.left - box.left) / scale, top, height: r.height / scale, text: "" };
      lines.push(line);
    }
    line.text += text[i];
  }
  return lines;
}

/** The page as a PNG: white paper, whatever theme is on screen. */
export async function padPicture(session, sheet, name) {
  await document.fonts.ready;
  const height = sheet.height();
  const k = Math.min(2.5, MAX_SIDE / height);
  const canvas = Object.assign(document.createElement("canvas"), { width: Math.round(PAGE_W * k), height: Math.round(height * k) });
  const ctx = canvas.getContext("2d");
  ctx.scale(k, k);
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, PAGE_W, height);
  ctx.fillStyle = "#eceaf6";
  for (let y = PAD_TOP + LINE_H - 4; y < height; y += LINE_H) ctx.fillRect(0, y, PAGE_W, 1);

  const mirror = sheet.mirror();
  const css = getComputedStyle(mirror);
  ctx.font = `${css.fontWeight} ${css.fontSize} ${css.fontFamily}`;
  ctx.fillStyle = "#24213f";
  for (const l of linesOf(mirror, sheet.scale())) {
    const m = ctx.measureText(l.text);
    const ascent = m.fontBoundingBoxAscent;
    ctx.fillText(l.text, l.x, l.top + (l.height - ascent - m.fontBoundingBoxDescent) / 2 + ascent);
  }

  ctx.lineCap = ctx.lineJoin = "round";
  for (const s of session.strokes()) {
    ctx.strokeStyle = s.ink.print;
    ctx.lineWidth = s.width;
    ctx.globalAlpha = s.opacity;
    ctx.stroke(new Path2D(s.d));
  }
  const blob = await new Promise((resolve) => canvas.toBlob(resolve, "image/png"));
  if (!blob) throw new Error("The picture couldn't be created");
  return new File([blob], `${fileName(name)}.png`, { type: "image/png" });
}

export const fileName = (name) => name.replace(/[\\/:*?"<>|]+/g, " ").trim().slice(0, 80) || "Notepad";
