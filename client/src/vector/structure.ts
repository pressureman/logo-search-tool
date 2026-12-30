import { segment, type Graph, type Stroke } from "./graph";
import type { Frame } from "./restore";
import { locate } from "./mono";

type RGB = number[];
const dist = (d: Uint8ClampedArray, i: number, c: RGB) =>
  (d[i] - c[0]) ** 2 + (d[i + 1] - c[1]) ** 2 + (d[i + 2] - c[2]) ** 2;

// Learn endpoints on the original only. Intermediate colours must be explainable
// as edge blends. Reject continuous gradients and artwork with a third pigment.
function pigments({ data: d, w, h }: Frame, tolerance: number) {
  if (w * h > 512 * 512 || tolerance < 12) return;
  const pixels: number[] = [];
  for (let i = 0; i < d.length; i += 4) if (d[i + 3] >= 128) pixels.push(i);
  if (pixels.length < 12) return;
  const far = (c: RGB) => {
    const i = pixels.reduce((a, b) => (dist(d, a, c) > dist(d, b, c) ? a : b));
    return [d[i], d[i + 1], d[i + 2]];
  };
  let a = far([128, 128, 128]),
    b = far(a);
  for (let n = 0; n < 10; n++) {
    const u = [0, 0, 0, 0],
      v = [0, 0, 0, 0];
    for (const i of pixels) {
      const t = dist(d, i, a) < dist(d, i, b) ? u : v;
      for (let j = 0; j < 3; j++) t[j] += d[i + j];
      t[3]++;
    }
    if (Math.min(u[3], v[3]) < 3) return;
    a = u.slice(0, 3).map((x) => x / u[3]);
    b = v.slice(0, 3).map((x) => x / v[3]);
  }
  const axis = b.map((x, j) => x - a[j]),
    length = axis.reduce((s, x) => s + x * x, 0);
  if (length < Math.max(85, 2 * tolerance) ** 2) return;
  let mixed = 0,
    outside = 0;
  for (const i of pixels) {
    const t = axis.reduce((s, x, j) => s + x * (d[i + j] - a[j]), 0) / length;
    if (t > 0.2 && t < 0.8) mixed++;
    if (axis.some((x, j) => Math.abs(d[i + j] - a[j] - x * t) > Math.max(42, tolerance))) outside++;
  }
  if (mixed > pixels.length * 0.22 || outside > pixels.length * 0.004) return;
  return [a, b];
}

function separate(frame: Frame, tolerance: number, palette?: RGB[]) {
  if (!palette) return segment(frame, tolerance);
  const { data, w, h } = frame;
  const labels = new Uint8Array(w * h);
  for (let i = 0; i < labels.length; i++)
    labels[i] = Number(dist(data, i * 4, palette[0]) > dist(data, i * 4, palette[1]));
  const graph = segment(frame, tolerance, [], labels);
  // A cropped mark can touch the canvas just like its backing plate.
  // Only suggest reverse/subject if the same backing colour surrounds
  // enclosed details and shares a boundary with a large contrasting mark.
  const opaque = graph.regions.filter((r) => r.alpha >= 128);
  const roots = opaque.filter((r) => r.edge);
  if (!roots.length || opaque.some((r) => r.role === "背景") || opaque.length > 120) return graph;
  const tone = (id: number) => {
    const [x, y] = graph.regions[id].at;
    return labels[Math.floor(y * h) * w + Math.floor(x * w)];
  };
  const major = roots.reduce((a, b) => (a.edge > b.edge ? a : b));
  const base = opaque.filter((r) => tone(r.id) === tone(major.id));
  const detail = opaque.filter((r) => tone(r.id) !== tone(major.id));
  const backing = base.reduce((s, r) => s + r.area, 0);
  const significant = detail.some(
    (r) =>
      r.area > w * h * 0.025 && Object.keys(r.neighbors).some((k) => base.some((b) => b.id === +k)),
  );
  const enclosed = detail.some(
    (r) => !r.edge && r.parent >= 0 && r.area >= 2 && base.some((b) => b.id === r.parent),
  );
  const fullIcon =
    major.edge > 0.35 * (2 * w + 2 * h - 4) &&
    opaque.reduce((s, r) => s + r.area, 0) > w * h * 0.75;
  if (backing > w * h * 0.45 && significant && (enclosed || fullIcon))
    graph.plate = base.map((r) => r.id);
  return graph;
}

// Check both the interior and the overlap of every original component.
// Multiple regions mapping to one would cause unrelated edits to overwrite each other.
function corresponds(a: Graph, b: Graph) {
  const hits = new Uint32Array(a.regions.length),
    seen = new Set<number>();
  const ids = a.regions.map((r) => locate(b, r.at));
  for (let y = 0; y < a.h; y++)
    for (let x = 0; x < a.w; x++) {
      const id = a.labels[y * a.w + x];
      const j = Math.floor(((y + 0.5) * b.h) / a.h) * b.w + Math.floor(((x + 0.5) * b.w) / a.w);
      if (b.labels[j] === ids[id]) hits[id]++;
    }
  for (const r of a.regions) {
    const target = ids[r.id];
    if (
      seen.has(target) ||
      hits[r.id] < 0.7 * r.area ||
      r.alpha >= 128 !== b.regions[target].alpha >= 128
    )
      return false;
    seen.add(target);
  }
  return b.regions.length <= a.regions.length + Math.max(2, a.regions.length * 0.1);
}

function scaleGraph(g: Graph, w: number, h: number): Graph {
  const sx = w / g.w,
    sy = h / g.h;
  const labels = new Int32Array(w * h);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++)
      labels[y * w + x] = g.labels[Math.floor(y / sy) * g.w + Math.floor(x / sx)];
  return {
    ...g,
    w,
    h,
    labels,
    regions: g.regions.map((r) => ({
      ...r,
      area: r.area * sx * sy,
      edge: r.edge * sx,
      bounds: r.bounds.map((v, i) => (v + Number(i >= 2)) * (i % 2 ? sy : sx) - Number(i >= 2)),
      neighbors: Object.fromEntries(Object.entries(r.neighbors).map(([id, n]) => [id, n * sx])),
    })),
  };
}

export function buildStructure(src: Frame, work: Frame, tolerance: number, splits: Stroke[]) {
  const palette = pigments(src, tolerance);
  const base = separate(src, tolerance, palette);
  let graph = base,
    fallback = false;
  if (work !== src) {
    let candidate: Graph | undefined;
    try {
      candidate = separate(work, tolerance, palette);
    } catch (e) {
      if (!(e instanceof Error && e.message.includes("碎片过多"))) throw e;
    }
    if (candidate && corresponds(base, candidate)) {
      graph = candidate;
      graph.plate = base.plate?.map((i) => locate(graph, base.regions[i].at));
    } else {
      graph = scaleGraph(base, work.w, work.h);
      fallback = true;
    }
  }
  if (splits.length) {
    const lines = segment(work, tolerance, splits, graph.labels);
    if (graph.plate)
      lines.plate = lines.regions
        .filter((r) => graph.plate!.includes(locate(graph, r.at)))
        .map((r) => r.id);
    graph = lines;
  }
  return { base, graph, fallback, palette: !!palette };
}
