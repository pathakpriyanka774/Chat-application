/**
 * Generates public/topo.svg — seamless topographic contour lines.
 * The height field is a sum of sines with integer frequencies over the tile,
 * so it is periodic and the tile repeats without seams. Contours come from
 * marching squares. Re-run with: node scripts/gen-topo.mjs [seed]
 */
import fs from "node:fs";

const T = 900, N = 180, LEVELS = 16, step = T / N;
let s = Number(process.argv[2] || 20231);
const rnd = () => ((s = (s * 16807) % 2147483647) / 2147483647);
const waves = Array.from({ length: 7 }, () => ({
  kx: Math.floor(rnd() * 4) - 1, ky: Math.floor(rnd() * 4) - 1,
  a: 0.4 + rnd(), p: rnd() * Math.PI * 2,
})).filter((w) => w.kx || w.ky);
const f = (x, y) => waves.reduce((acc, w) => acc + w.a * Math.sin((2 * Math.PI * (w.kx * x + w.ky * y)) / T + w.p), 0);

const grid = [];
let min = Infinity, max = -Infinity;
for (let j = 0; j <= N; j++) {
  grid[j] = [];
  for (let i = 0; i <= N; i++) {
    const v = f(i * step, j * step);
    grid[j][i] = v; min = Math.min(min, v); max = Math.max(max, v);
  }
}

const r = (v) => Math.round(v * 10) / 10;

/** Ramer–Douglas–Peucker: drop points that sit within `eps` px of the line. */
function simplify(pts, eps = 0.9) {
  if (pts.length < 3) return pts;
  const [ax, ay] = pts[0], [bx, by] = pts.at(-1);
  const len = Math.hypot(bx - ax, by - ay) || 1;
  let far = 0, idx = 0;
  for (let i = 1; i < pts.length - 1; i++) {
    const d = Math.abs((by - ay) * pts[i][0] - (bx - ax) * pts[i][1] + bx * ay - by * ax) / len;
    if (d > far) { far = d; idx = i; }
  }
  if (far <= eps) return [pts[0], pts.at(-1)];
  return [...simplify(pts.slice(0, idx + 1), eps).slice(0, -1), ...simplify(pts.slice(idx), eps)];
}
const toPath = (pts) => {
  let d = `M${pts[0][0]} ${pts[0][1]}l`;
  for (let i = 1; i < pts.length; i++) d += `${r(pts[i][0] - pts[i - 1][0])} ${r(pts[i][1] - pts[i - 1][1])} `;
  return d.trim().replace(/ -/g, "-");
};
const paths = [];
for (let l = 1; l < LEVELS; l++) {
  const t = min + ((max - min) * l) / LEVELS;
  const segs = [];
  for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) {
    const c = [grid[j][i], grid[j][i + 1], grid[j + 1][i + 1], grid[j + 1][i]];
    const x = i * step, y = j * step;
    const lerp = (a, b) => (t - a) / (b - a);
    const e = [
      [x + step * lerp(c[0], c[1]), y], [x + step, y + step * lerp(c[1], c[2])],
      [x + step * lerp(c[3], c[2]), y + step], [x, y + step * lerp(c[0], c[3])],
    ];
    const idx = (c[0] > t) | ((c[1] > t) << 1) | ((c[2] > t) << 2) | ((c[3] > t) << 3);
    const table = { 1: [[3, 0]], 2: [[0, 1]], 3: [[3, 1]], 4: [[1, 2]], 5: [[3, 0], [1, 2]], 6: [[0, 2]], 7: [[3, 2]],
      8: [[2, 3]], 9: [[0, 2]], 10: [[0, 1], [2, 3]], 11: [[1, 2]], 12: [[1, 3]], 13: [[0, 1]], 14: [[3, 0]] };
    for (const [a, b] of table[idx] || []) segs.push([e[a].map(r), e[b].map(r)]);
  }
  // Join segments into polylines
  const key = (p) => p.join(",");
  const ends = new Map();
  for (const sg of segs) for (const p of sg) { const k = key(p); (ends.get(k) || ends.set(k, []).get(k)).push(sg); }
  const used = new Set();
  for (const sg of segs) {
    if (used.has(sg)) continue;
    used.add(sg);
    const line = [...sg];
    for (const dir of [1, -1]) {
      for (;;) {
        const tip = dir === 1 ? line.at(-1) : line[0];
        const next = (ends.get(key(tip)) || []).find((o) => !used.has(o));
        if (!next) break;
        used.add(next);
        const other = key(next[0]) === key(tip) ? next[1] : next[0];
        dir === 1 ? line.push(other) : line.unshift(other);
      }
    }
    if (line.length < 4) continue;
    paths.push(toPath(simplify(line)));
  }
}
const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${T} ${T}" width="${T}" height="${T}"><path fill="none" stroke="#000" stroke-width="1.1" stroke-linejoin="round" d="${paths.join("")}"/></svg>`;
fs.writeFileSync(new URL("../public/topo.svg", import.meta.url), svg);
console.log(`topo.svg: ${paths.length} lines, ${(svg.length / 1024).toFixed(1)} KB`);
