import type { Point } from "./graph";

export const length = (p: Point, q: Point) => Math.hypot(p[0] - q[0], p[1] - q[1]);
export const offset = (p: Point, v: Point, t: number): Point => [p[0] + v[0] * t, p[1] + v[1] * t];
const dot = (u: Point, v: Point) => u[0] * v[0] + u[1] * v[1];
const cross = (u: Point, v: Point) => u[0] * v[1] - u[1] * v[0];
const delta = (a: Point, b: Point): Point => [b[0] - a[0], b[1] - a[1]];
type Line = { i: number; j: number; a: Point; b: Point; dir: Point };
type Join = { vertex: Point; radius: number; turn: number; sweep: number };

// Segment before smoothing. Start at a diameter endpoint so a contour's
// arbitrary marching origin cannot split the middle of a straight edge.
export function straightRuns(points: Point[], scale: number) {
  const n = points.length,
    at = (i: number) => points[i % n];
  const far = (p: Point) =>
    points.reduce((i, q, j) => (length(q, p) > length(points[i], p) ? j : i), 0);
  const first = far(points[0]),
    opposite = far(points[first]);
  const mid = opposite < first ? opposite + n : opposite;
  const runs: Line[] = [];
  function split(i: number, j: number, depth: number) {
    const p = at(i),
      q = at(j),
      size = length(p, q);
    if (j - i < 6 || depth > 32) return;
    const d = delta(p, q);
    let peak = 0,
      pos = i;
    for (let k = i + 1; k < j; k++) {
      const dist = Math.abs(cross(d, delta(p, at(k)))) / (size || 1);
      if (dist > peak) {
        peak = dist;
        pos = k;
      }
    }
    if (peak > 0.49 * scale) {
      split(i, pos, depth + 1);
      split(pos, j, depth + 1);
      return;
    }
    if (size < 2.5 * scale) return;
    // Regress on the interior samples only. The endpoints include the
    // blurred corner and bias the direction of short segments.
    const trim = Math.max(1, Math.round((j - i) * 0.18));
    const center: Point = [0, 0];
    const count = j - i - 2 * trim + 1;
    for (let k = i + trim; k <= j - trim; k++) {
      center[0] += at(k)[0] / count;
      center[1] += at(k)[1] / count;
    }
    let xx = 0,
      yy = 0,
      xy = 0;
    for (let k = i + trim; k <= j - trim; k++) {
      const [x, y] = delta(center, at(k));
      xx += x * x;
      yy += y * y;
      xy += x * y;
    }
    const angle = Math.atan2(2 * xy, xx - yy) / 2;
    let dir: Point = [Math.cos(angle), Math.sin(angle)];
    if (dot(dir, d) < 0) dir = [-dir[0], -dir[1]];
    let residual = 0;
    for (let k = i + trim; k <= j - trim; k++)
      residual = Math.max(residual, Math.abs(cross(dir, delta(center, at(k)))));
    if (residual > scale * 0.16) return;
    const project = (k: number) => offset(center, dir, dot(dir, delta(center, at(k))));
    runs.push({
      i: (i + trim) % n,
      j: (j - trim) % n,
      a: project(i + trim),
      b: project(j - trim),
      dir,
    });
  }
  split(first, mid, 0);
  split(mid, first + n, 0);
  return runs;
}

// Pool directions of repeated, parallel edges, but only when the implied
// movement is subpixel. This also handles repeated rotated sub-shapes.
export function alignRuns(runs: Line[], scale: number) {
  if (runs.length > 400) return;
  const directions = runs.map(({ dir, a, b }) => {
    let sum = 0,
      weight = 0;
    for (const other of runs) {
      const angle =
        Math.asin(Math.max(-1, Math.min(1, cross(dir, other.dir)))) *
        Math.sign(dot(dir, other.dir));
      if (Math.abs(angle) > 0.055) continue;
      const w = length(other.a, other.b) ** 2;
      sum += w * angle;
      weight += w;
    }
    const turn = sum / (weight || 1);
    let angle = Math.atan2(dir[1], dir[0]) + turn;
    const axis = (Math.round(angle / (Math.PI / 2)) * Math.PI) / 2;
    if (Math.abs(angle - axis) < 0.022) angle = axis;
    const u: Point = [Math.cos(angle), Math.sin(angle)];
    return Math.abs(cross(u, dir)) * length(a, b) < scale * 0.22 ? u : dir;
  });
  runs.forEach((r, i) => {
    const center: Point = [(r.a[0] + r.b[0]) / 2, (r.a[1] + r.b[1]) / 2];
    const half = length(r.a, r.b) / 2;
    r.dir = directions[i];
    r.a = offset(center, r.dir, -half);
    r.b = offset(center, r.dir, half);
  });
}

// Estimate the radius from the setback of the measured contour relative
// to the intersection of the two supporting lines. Reject long or
// irregular transitions: those need a free curve, not an extrapolated tip.
export function connectRuns(
  runs: Line[],
  points: Point[],
  scale: number,
  bias: number,
  repeated = false,
) {
  const joins = runs.map((r, i): Join | undefined => {
    const s = runs[(i + 1) % runs.length],
      det = cross(r.dir, s.dir);
    const angle = Math.atan2(Math.abs(det), dot(r.dir, s.dir));
    if (angle < 0.5 || angle > 2.85) return;
    const gap = delta(r.b, s.a);
    const t = cross(gap, s.dir) / det,
      u = cross(r.dir, gap) / det;
    if (Math.min(t, u) < 0 || Math.max(t, u) > scale * 8) return;
    const vertex = offset(r.b, r.dir, t);
    let dist = Infinity;
    const n = points.length;
    for (let k = r.j; k !== s.i; k = (k + 1) % n) dist = Math.min(dist, length(vertex, points[k]));
    if (dist > scale * 0.86) return;
    // Do not bridge a concavity, counter or neighbouring stroke.
    for (let k = r.j; k !== s.i; k = (k + 1) % n) {
      const p = points[k];
      const left = delta(r.b, p),
        right = delta(p, s.a);
      const e = Math.min(Math.abs(cross(left, r.dir)), Math.abs(cross(right, s.dir)));
      if (e > scale * 0.65 || dot(left, r.dir) < -scale * 0.25 || dot(right, s.dir) < -scale * 0.25)
        return;
    }
    const turn = Math.tan(angle / 2);
    const radius = Math.max(0, dist - scale * bias) / (1 / Math.cos(angle / 2) - 1);
    if (!repeated && radius * turn > Math.min(t, u) + 0.6 * scale) return;
    return { vertex, turn, radius, sweep: Number(det > 0) };
  });
  // Repeated corners with comparable support share a robust radius.
  const radii = joins.map((j) => j?.radius ?? 0);
  joins.forEach((j, i) => {
    if (!j) return;
    const r = runs[i],
      s = runs[(i + 1) % runs.length];
    const peers =
      joins.length > 400
        ? []
        : radii.filter(
            (v, k) =>
              (repeated || Math.abs(v - j.radius) < scale * 0.75) &&
              joins[k] &&
              Math.abs(joins[k]!.turn - j.turn) < 0.08,
          );
    if (peers.length >= 3) j.radius = peers.sort((a, b) => a - b)[peers.length >> 1];
    if (j.radius < 0.25 * scale) j.radius = 0;
    const t = Math.min(
      j.radius * j.turn,
      repeated ? length(j.vertex, r.a) * 0.42 : length(j.vertex, r.b),
      repeated ? length(j.vertex, s.b) * 0.42 : length(j.vertex, s.a),
    );
    j.radius = t / j.turn;
    r.b = offset(j.vertex, r.dir, -t);
    s.a = offset(j.vertex, s.dir, t);
  });
  return joins;
}

// Infer an orientation vocabulary only when several independent contours
// consistently use the same few directions. Freehand shapes opt out.
export function repeatedEdges(groups: Line[][], scale: number) {
  const all = groups.flat();
  if (groups.length < 2 || all.length > 160 || all.length < 8) return;
  const size = (r: Line) => length(r.a, r.b);
  const strong = all.filter((r) => size(r) > scale * 2);
  const axes: Point[] = [];
  for (const r of [...strong].sort((a, b) => size(b) - size(a))) {
    if (axes.some((u) => Math.abs(cross(u, r.dir)) < 0.08)) continue;
    const parallel = strong.filter((q) => Math.abs(cross(q.dir, r.dir)) < 0.05);
    if (parallel.length >= 3) axes.push(r.dir);
  }
  if (axes.length < 2 || axes.length > 6) return;
  const closest = (r: Line) =>
    axes.reduce((best, u) => (Math.abs(cross(r.dir, u)) < Math.abs(cross(best, r.dir)) ? u : best));
  const total = (rs: Line[]) => rs.reduce((a, r) => a + size(r), 0);
  const matches = (r: Line) => Math.abs(cross(r.dir, closest(r))) * size(r) < 0.36 * scale;
  if (total(strong.filter(matches)) < 0.88 * total(strong)) return;
  return groups.map((runs) =>
    runs
      .filter((r) => matches(r) || size(r) > scale * 2)
      .map((r) => {
        const u = closest(r);
        const dir: Point = dot(u, r.dir) < 0 ? [-u[0], -u[1]] : u;
        if (!matches(r)) return r;
        const center: Point = [(r.a[0] + r.b[0]) / 2, (r.a[1] + r.b[1]) / 2];
        return {
          ...r,
          dir,
          a: offset(center, dir, -size(r) / 2),
          b: offset(center, dir, size(r) / 2),
        };
      }),
  );
}
