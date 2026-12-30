import type { Frame } from "./restore";
export type Region = {
  id: number;
  at: Point;
  area: number;
  color: string;
  bounds: number[];
  edge: number;
  neighbors: Record<number, number>;
  parent: number;
  depth: number;
  role: string;
  uncertain: boolean;
  alpha: number;
  min: number[];
  max: number[];
};
export type Graph = {
  w: number;
  h: number;
  labels: Int32Array;
  regions: Region[];
  plate?: number[];
};
export type Point = [number, number];
export type Stroke = { points: Point[]; size: number; mode: "draw" | "erase" | "split" };
export function paint(mask: Uint8Array, w: number, h: number, stroke: Stroke, value: number) {
  const radius = Math.max(0.5, (stroke.size * w) / 2);
  stroke.points.forEach(([u, v], i) => {
    const [a, b] = stroke.points[i - 1] || [u, v];
    const steps = Math.ceil(Math.max(Math.abs((a - u) * w), Math.abs((b - v) * h))) || 1;
    for (let j = 0; j <= steps; j++) {
      const x = Math.floor((a + ((u - a) * j) / steps) * w),
        y = Math.floor((b + ((v - b) * j) / steps) * h);
      for (
        let row = Math.max(0, Math.ceil(y - radius));
        row <= Math.min(h - 1, y + radius);
        row++
      ) {
        const dx = Math.floor(Math.sqrt(radius ** 2 - (row - y) ** 2));
        mask.fill(value, row * w + Math.max(0, x - dx), row * w + Math.min(w, x + dx + 1));
      }
    }
  });
}
// On flat artwork, antialias blends can connect otherwise distant colors
// through a chain of small differences. Snap only to a well supported palette.
function plateaus(data: Uint8ClampedArray, tolerance: number) {
  const hist = new Map<number, number>();
  let count = 0;
  for (let i = 0; i < data.length; i += 4) {
    if (data[i + 3] < 128) continue;
    const key = (data[i] >> 3) * 1024 + (data[i + 1] >> 3) * 32 + (data[i + 2] >> 3);
    hist.set(key, (hist.get(key) || 0) + 1);
    count++;
  }
  const peaks = [...hist]
    .sort((a, b) => b[1] - a[1])
    .filter(([, n]) => n >= Math.max(3, count * 0.002))
    .slice(0, 16);
  const diffuse = peaks.reduce((n, p) => n + p[1], 0) < count * 0.82;
  // Compression spreads uniform fills over many bins. Quantize again at
  // coarser resolution only when a dominant, opaque field supports it.
  if (diffuse && (count < data.length / 4 || !peaks.length || peaks[0][1] < count * 0.32))
    return data;
  const palette: number[][] = [];
  const bins = new Map<number, number>();
  if (diffuse)
    for (const [k, n] of hist) {
      const bin = (k >> 11) * 256 + ((k >> 6) & 15) * 16 + ((k >> 1) & 15);
      bins.set(bin, (bins.get(bin) || 0) + n);
    }
  const seeds = diffuse
    ? [...bins]
        .sort((a, b) => b[1] - a[1])
        .filter(([, n]) => n >= count * 0.012)
        .slice(0, 12)
    : peaks;
  for (const [k] of seeds) {
    const rgb = diffuse
      ? [k >> 8, (k >> 4) & 15, k & 15].map((x) => x * 16 + 8)
      : [k >> 10, (k >> 5) & 31, k & 31].map((x) => x * 8 + 4);
    if (!palette.some((p) => p.every((v, i) => Math.abs(v - rgb[i]) <= tolerance)))
      palette.push(rgb);
  }
  if (palette.length < 2) return data;
  const hasNeutral = palette.some((p) => Math.max(...p) - Math.min(...p) <= 32);
  const out = new Uint8ClampedArray(data);
  for (let i = 0; i < data.length; i += 4) {
    if (data[i + 3] < 128) continue;
    let best = Infinity,
      nearest = palette[0];
    const neutral =
      diffuse &&
      hasNeutral &&
      Math.max(data[i], data[i + 1], data[i + 2]) - Math.min(data[i], data[i + 1], data[i + 2]) <
        15;
    for (const rgb of palette) {
      if (neutral && Math.max(...rgb) - Math.min(...rgb) > 32) continue;
      const d = (rgb[0] - data[i]) ** 2 + (rgb[1] - data[i + 1]) ** 2 + (rgb[2] - data[i + 2]) ** 2;
      if (d < best) {
        nearest = rgb;
        best = d;
      }
    }
    // Keep rare solid detail when it isn't an interpolation between two peaks.
    if (
      diffuse ||
      best <= 3 * (tolerance + 5) ** 2 ||
      palette.some((p) => {
        let ratio = 0,
          length = 0;
        for (let j = 0; j < 3; j++) {
          ratio += (data[i + j] - nearest[j]) * (p[j] - nearest[j]);
          length += (p[j] - nearest[j]) ** 2;
        }
        ratio /= length;
        return (
          ratio >= 0 &&
          ratio <= 1 &&
          p.every(
            (v, j) =>
              Math.abs(nearest[j] + (v - nearest[j]) * ratio - data[i + j]) <=
              Math.min(20, tolerance),
          )
        );
      })
    )
      out.set(nearest, i);
  }
  return out;
}
// Local edge thresholds let a continuous gradient stay connected. Label pixels once.
export function segment(
  { w, h, data: d }: Frame,
  tolerance: number,
  splits: Stroke[] = [],
  classes?: Uint8Array | Int32Array,
): Graph {
  const colors = classes ? d : plateaus(d, tolerance);
  const n = w * h,
    labels = new Int32Array(n).fill(-1),
    queue = new Int32Array(n),
    lines = new Uint8Array(n),
    regions: Region[] = [];
  for (const stroke of splits) paint(lines, w, h, stroke, 1);
  const distance = (a: number, b: number) =>
    Math.max(
      Math.abs(colors[a] - colors[b]),
      Math.abs(colors[a + 1] - colors[b + 1]),
      Math.abs(colors[a + 2] - colors[b + 2]),
    );
  for (let i = 0; i < n; i++) {
    if (labels[i] >= 0) continue;
    const id = regions.length;
    if (id >= 24000) throw Error("碎片过多，请提高分割容差或启用增强");
    const clear = d[i * 4 + 3] < 128;
    let head = 0,
      end = 1,
      left = w,
      right = 0,
      top = h,
      bottom = 0,
      edge = 0;
    const sums = [0, 0, 0, 0],
      min = [255, 255, 255],
      max = [0, 0, 0];
    queue[0] = i;
    labels[i] = id;
    while (head < end) {
      const p = queue[head++],
        x = p % w,
        y = Math.floor(p / w),
        a = p * 4;
      left = Math.min(left, x);
      right = Math.max(right, x);
      top = Math.min(top, y);
      bottom = Math.max(bottom, y);
      if (!x || !y || x === w - 1 || y === h - 1) edge++;
      for (let k = 0; k < 4; k++) {
        sums[k] += d[a + k];
        if (k < 3) {
          min[k] = Math.min(min[k], d[a + k]);
          max[k] = Math.max(max[k], d[a + k]);
        }
      }
      for (const q of [x ? p - 1 : -1, x < w - 1 ? p + 1 : -1, p - w, p + w]) {
        if (
          q < 0 ||
          q >= n ||
          labels[q] >= 0 ||
          lines[q] !== lines[p] ||
          d[q * 4 + 3] < 128 !== clear
        )
          continue;
        if (!clear && (classes ? classes[p] !== classes[q] : distance(a, q * 4) > tolerance))
          continue;
        labels[q] = id;
        queue[end++] = q;
      }
    }
    const color =
      "#" +
      sums
        .slice(0, 3)
        .map((v) =>
          Math.round(v / end)
            .toString(16)
            .padStart(2, "0"),
        )
        .join("");
    // Prefer an interior anchor, so a small tolerance change doesn't select an edge blend.
    let anchor = i,
      best = Infinity;
    for (let k = 0; k < end; k++) {
      const p = queue[k],
        x = p % w,
        y = Math.floor(p / w);
      const dist = (2 * x - left - right) ** 2 + (2 * y - top - bottom) ** 2;
      const interior =
        x > 0 &&
        x < w - 1 &&
        labels[p - 1] === id &&
        labels[p + 1] === id &&
        labels[p - w] === id &&
        labels[p + w] === id;
      const score = dist + (interior ? 0 : 4 * (w * w + h * h));
      if (score < best) {
        best = score;
        anchor = p;
      }
    }
    regions.push({
      id,
      at: [((anchor % w) + 0.5) / w, (Math.floor(anchor / w) + 0.5) / h],
      area: end,
      color,
      bounds: [left, top, right, bottom],
      edge,
      neighbors: {},
      parent: -1,
      depth: -1,
      alpha: Math.round(sums[3] / end),
      role: lines[i] ? "分割线" : clear ? "透明" : "图形",
      uncertain: false,
      min,
      max,
    });
  }
  function link(a: number, b: number) {
    if (a === b) return;
    const x = regions[a].neighbors,
      y = regions[b].neighbors;
    x[b] = (x[b] || 0) + 1;
    y[a] = (y[a] || 0) + 1;
  }
  for (let i = 0; i < n; i++) {
    if (i % w) link(labels[i - 1], labels[i]);
    if (i >= w) link(labels[i - w], labels[i]);
  }
  const roots = regions.filter((r) => r.edge);
  const dominant = roots.reduce((a, b) => (a.edge > b.edge ? a : b));
  const alphaOutside = roots.some((x) => x.role === "透明");
  const todo = roots.slice();
  for (const r of roots) {
    r.depth = 0;
    if (
      !alphaOutside &&
      r.role === "图形" &&
      r === dominant &&
      r.edge >= 0.55 * (2 * w + 2 * h - 4) &&
      r.area < n
    )
      r.role = "背景";
  }
  // Count graph distance from the exterior. A single enclosing predecessor
  // is a plausible underlay; peers sharing an edge do not imply containment.
  for (let j = 0; j < todo.length; j++) {
    const r = todo[j];
    for (const key in r.neighbors) {
      const s = regions[+key];
      if (s.depth < 0) {
        s.depth = r.depth + 1;
        todo.push(s);
      }
    }
  }
  for (const r of todo) {
    const [l, t, x, y] = r.bounds;
    const adjacent = Object.keys(r.neighbors).map((k) => regions[+k]);
    const outer = adjacent
      .filter(
        (o) =>
          o.depth < r.depth &&
          o.bounds[0] <= l &&
          o.bounds[1] <= t &&
          o.bounds[2] >= x &&
          o.bounds[3] >= y,
      )
      .sort((a, b) => r.neighbors[b.id] - r.neighbors[a.id]);
    if (outer.length) r.parent = outer[0].id;
    if (r.role === "图形") {
      if (outer[0]?.role === "图形" || outer[0]?.role === "内部") r.role = "内部";
      r.uncertain =
        r.role === "内部" ||
        adjacent.some((o) => o.depth === r.depth && o.alpha >= 128 && o.role !== "背景") ||
        r.max.some((v, k) => v - r.min[k] > 80);
    }
  }
  return { w, h, regions, labels };
}
