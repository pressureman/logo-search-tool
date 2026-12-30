import { reviewer, type Candidate } from "./verification";
import type { Point } from "./graph";
import { topology } from "./trace";
import { straightRuns, repeatedEdges, alignRuns, connectRuns, length, offset } from "./segments";

const round = (n: number) => +n.toFixed(3);
const xy = ([x, y]: Point) => round(x) + " " + round(y);
function unit(a: Point, b: Point): Point {
  const d = length(a, b) || 1;
  return [(b[0] - a[0]) / d, (b[1] - a[1]) / d];
}

// March the half-coverage isocontour. Edge IDs are shared by neighbouring
// cells, so holes close exactly even with fractional intersection positions.
function contours(mask: Uint8Array, w: number, h: number, coverage?: Float32Array) {
  const stride = w + 2,
    points = new Map<number, Point>(),
    links = new Map<number, number[]>();
  const value = (x: number, y: number) => {
    if (x < 0 || x >= w || y < 0 || y >= h) return 0;
    const i = y * w + x;
    return coverage?.[i] ?? mask[i];
  };
  function connect(a: number, b: number) {
    if (!links.has(a)) links.set(a, []);
    if (!links.has(b)) links.set(b, []);
    links.get(a)!.push(b);
    links.get(b)!.push(a);
  }
  for (let y = -1; y < h; y++)
    for (let x = -1; x < w; x++) {
      const a = value(x, y),
        b = value(x + 1, y),
        c = value(x + 1, y + 1),
        d = value(x, y + 1);
      const code = +(a >= 0.5) + 2 * +(b >= 0.5) + 4 * +(c >= 0.5) + 8 * +(d >= 0.5);
      if (!code || code === 15) continue;
      const i = 2 * ((y + 1) * stride + x + 1),
        l = x + 0.5,
        t = y + 0.5;
      const edges: number[] = [];
      if (a >= 0.5 !== b >= 0.5) {
        edges.push(i);
        points.set(i, [l + (0.5 - a) / (b - a), t]);
      }
      if (b >= 0.5 !== c >= 0.5) {
        edges.push(i + 3);
        points.set(i + 3, [l + 1, t + (0.5 - b) / (c - b)]);
      }
      if (d >= 0.5 !== c >= 0.5) {
        edges.push(i + 2 * stride);
        points.set(i + 2 * stride, [l + (0.5 - d) / (c - d), t + 1]);
      }
      if (a >= 0.5 !== d >= 0.5) {
        edges.push(i + 1);
        points.set(i + 1, [l, t + (0.5 - a) / (d - a)]);
      }
      if (code === 5) edges.unshift(edges.pop()!);
      connect(edges[0], edges[1]);
      if (edges.length === 4) connect(edges[2], edges[3]);
      if (points.size > 80000) return [];
    }
  const loops: Point[][] = [];
  for (const start of links.keys()) {
    let at = start,
      prev = -1;
    const loop: Point[] = [];
    do {
      const pair = links.get(at);
      if (!pair || pair.length !== 2) return [];
      loop.push(points.get(at)!);
      links.delete(at);
      const next = pair[0] === prev ? pair[1] : pair[0];
      prev = at;
      at = next;
    } while (at !== start);
    loops.push(loop);
    if (loops.length > 256) return [];
  }
  return loops;
}

// Resample by arc length so diagonal and axial edges have equal weight.
function resample(loop: Point[], step: number) {
  const points: Point[] = [];
  let cursor = 0;
  const perimeter = loop.reduce((s, p, i) => s + length(p, loop[(i + 1) % loop.length]), 0);
  if (perimeter < 2) return loop;
  step = perimeter / Math.max(16, Math.ceil(perimeter / step));
  for (let i = 0; i < loop.length; i++) {
    const a = loop[i],
      b = loop[(i + 1) % loop.length],
      d = length(a, b);
    while (d > 1e-8 && cursor < d) {
      const t = cursor / d;
      points.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
      cursor += step;
    }
    cursor = Math.max(0, cursor - d);
  }
  if (length(points[0], points.at(-1)!) < step * 0.3) points.pop();
  return points;
}

function primitive(points: Point[], error: number) {
  const n = points.length;
  const mx = points.reduce((s, p) => s + p[0], 0) / n,
    my = points.reduce((s, p) => s + p[1], 0) / n;
  let xy2 = 0,
    diff = 0,
    area = 0;
  points.forEach(([x, y], i) => {
    xy2 += 2 * (x - mx) * (y - my);
    diff += (x - mx) ** 2 - (y - my) ** 2;
    const q = points[(i + 1) % n];
    area += x * q[1] - y * q[0];
  });
  let best = Infinity,
    path = "";
  for (const angle of [0, Math.atan2(xy2, diff) / 2]) {
    const co = Math.cos(angle),
      si = Math.sin(angle);
    const local = points.map(([x, y]) => [x * co + y * si, y * co - x * si]);
    let l = Infinity,
      r = -Infinity,
      t = Infinity,
      b = -Infinity;
    for (const [x, y] of local) {
      l = Math.min(l, x);
      r = Math.max(r, x);
      t = Math.min(t, y);
      b = Math.max(b, y);
    }
    const a = (r - l) / 2,
      h = (b - t) / 2,
      short = Math.min(a, h);
    if (short < 1.5) continue;
    const cx = (r + l) / 2,
      cy = (b + t) / 2;
    const pt = (x: number, y: number) =>
      xy([(cx + x) * co - (cy + y) * si, (cx + x) * si + (cy + y) * co]);
    const radius = Math.sqrt(Math.max(0, 4 * a * h - Math.abs(area) / 2) / (4 - Math.PI));
    for (const rad of [-1, short, Math.min(short, radius), 0]) {
      let sum = 0,
        peak = 0;
      for (const [x, y] of local) {
        const u = Math.abs(x - cx),
          v = Math.abs(y - cy),
          dx = u - a + rad,
          dy = v - h + rad;
        const e =
          rad < 0
            ? Math.abs(Math.hypot(u / a, v / h) - 1) * short
            : Math.abs(
                Math.hypot(Math.max(dx, 0), Math.max(dy, 0)) + Math.min(Math.max(dx, dy), 0) - rad,
              );
        sum += e * e;
        peak = Math.max(peak, e);
      }
      if (
        peak > Math.min(error * 2, short * 0.19) ||
        Math.sqrt(sum / n) > Math.min(error, short * 0.085) ||
        sum >= best
      )
        continue;
      best = sum;
      const arc = " A" + round(rad) + " " + round(rad) + " 0 0 1 ";
      const ellipse =
        " A" + round(a) + " " + round(h) + " " + round((angle * 180) / Math.PI) + " 0 1 ";
      path =
        rad < 0
          ? "M" + pt(a, 0) + ellipse + pt(-a, 0) + ellipse + pt(a, 0) + "Z"
          : "M" +
            pt(-a + rad, -h) +
            " L" +
            pt(a - rad, -h) +
            arc +
            pt(a, -h + rad) +
            " L" +
            pt(a, h - rad) +
            arc +
            pt(a - rad, h) +
            " L" +
            pt(-a + rad, h) +
            arc +
            pt(-a, h - rad) +
            " L" +
            pt(-a, -h + rad) +
            arc +
            pt(-a + rad, -h) +
            "Z";
    }
  }
  return path;
}

// Fit cubic handles by least squares. Shared tangents keep smooth joins;
// sharp turns and contact with the crop boundary have independent tangents.
function cubic(
  points: Point[],
  eps: number,
  w: number,
  h: number,
  runs: ReturnType<typeof straightRuns> = [],
  joins: ReturnType<typeof connectRuns> = [],
) {
  const n = points.length,
    at = (i: number) => points[(i + n) % n];
  const corners = new Set<number>();
  const turn = points.map((p, i) => {
    const a = unit(at(i - 2), p),
      b = unit(p, at(i + 2));
    return a[0] * b[0] + a[1] * b[1];
  });
  for (let i = 0; i < n; i++) {
    const [x, y] = at(i),
      edge = Math.min(x, y, w - x, h - y) < 0.6;
    if (
      turn[i] < (edge ? 0.75 : 0.34) &&
      turn[i] < turn[(i + 1) % n] &&
      turn[i] <= turn[(i + n - 1) % n]
    )
      corners.add(i);
  }
  const fixed = new Map<number, string>(),
    tangents = new Map<number, Point>();
  runs.forEach((r, idx) => {
    const s = runs[(idx + 1) % runs.length],
      join = joins[idx];
    for (let k = r.i; k !== r.j; k = (k + 1) % n) corners.delete(k);
    corners.add(r.i);
    corners.add(r.j);
    points[r.i] = r.a;
    points[r.j] = r.b;
    tangents.set(r.i, r.dir);
    tangents.set(r.j, r.dir);
    fixed.set(r.i, " L" + xy(r.b));
    if (join) {
      for (let k = (r.j + 1) % n; k !== s.i; k = (k + 1) % n) corners.delete(k);
      const radius = round(join.radius);
      fixed.set(
        r.j,
        radius ? " A" + radius + " " + radius + " 0 0 " + join.sweep + " " + xy(s.a) : "",
      );
    }
  });
  const knots = [...corners].sort((a, b) => a - b);
  const start = knots[0] ?? 0;
  if (!knots.length) knots.push(0);
  knots.push(start + n);
  function fit(i: number, j: number, depth = 0): string {
    if (!depth && fixed.has(i % n)) return fixed.get(i % n)!;
    const a = at(i),
      b = at(j),
      d = length(a, b);
    if (j - i === 1 || depth > 16) return " L" + xy(b);
    if (d < eps || j - i > 96) {
      const m = (i + j) >> 1;
      return fit(i, m, depth + 1) + fit(m, j, depth + 1);
    }
    const u =
      tangents.get(i % n) ?? (corners.has(i % n) ? unit(a, at(i + 1)) : unit(at(i - 1), at(i + 1)));
    const end = tangents.get(j % n);
    const v: Point = end
      ? [-end[0], -end[1]]
      : corners.has(j % n)
        ? unit(b, at(j - 1))
        : unit(at(j + 1), at(j - 1));
    let aa = 0,
      ab = 0,
      bb = 0,
      ar = 0,
      br = 0;
    const samples = [];
    for (let k = i + 1; k < j; k++) {
      const t = (k - i) / (j - i),
        s = 1 - t,
        f = 3 * s * s * t,
        g = 3 * s * t * t,
        p = at(k);
      const x = p[0] - (s * s * s + f) * a[0] - (t * t * t + g) * b[0],
        y = p[1] - (s * s * s + f) * a[1] - (t * t * t + g) * b[1];
      aa += f * f;
      bb += g * g;
      ab += f * g * (u[0] * v[0] + u[1] * v[1]);
      ar += f * (u[0] * x + u[1] * y);
      br += g * (v[0] * x + v[1] * y);
      samples.push({ k, x, y, f, g });
    }
    const det = aa * bb - ab * ab;
    const guard = (x: number) => (x > 0.06 * d && x < 0.9 * d ? x : d / 3);
    const l = guard((ar * bb - br * ab) / det),
      r = guard((br * aa - ar * ab) / det);
    let max = 0,
      split = i + 1;
    for (const { k, x, y, f, g } of samples) {
      const err = Math.hypot(x - l * f * u[0] - r * g * v[0], y - l * f * u[1] - r * g * v[1]);
      if (err > max) {
        max = err;
        split = k;
      }
    }
    if (max > eps) return fit(i, split, depth + 1) + fit(split, j, depth + 1);
    return " C" + xy(offset(a, u, l)) + " " + xy(offset(b, v, r)) + " " + xy(b);
  }
  return (
    "M" +
    xy(at(start)) +
    knots
      .slice(1)
      .map((j, i) => fit(knots[i], j))
      .join("") +
    "Z"
  );
}

function smooth(points: Point[], passes: number) {
  for (let pass = 0; pass < passes; pass++)
    points = points.map(([x, y], i): Point => {
      const p = points[(i + points.length - 1) % points.length],
        q = points[(i + 1) % points.length];
      const k = length(p, q) < 1.55 * length(p, [x, y]) ? 0 : 0.24;
      return [x + k * (p[0] + q[0] - 2 * x), y + k * (p[1] + q[1] - 2 * y)];
    });
  return points;
}

function fitLocal(
  loops: Point[][],
  mask: Uint8Array,
  w: number,
  h: number,
  scale: number,
  precision: number,
  source: Float32Array,
) {
  const outlines = loops.map((loop) => "M" + loop.map(xy).join(" L") + "Z");
  const review = reviewer(w, h, scale, source, outlines, loops);
  const samples = loops.map((loop) => resample(loop, Math.max(1, scale * 0.26)));
  const lines = samples.map((points) => straightRuns(points, scale));
  alignRuns(lines.flat(), scale);
  const repeated = repeatedEdges(lines, scale);
  let shapes = 0,
    straight = 0,
    corners = 0,
    details = 0;
  const paths = samples
    .map((points, idx) => {
      const choices: Candidate[] = [];
      const factor = precision === 2 ? 1.35 : 1;
      const regular = primitive(points, Math.max(0.6, scale * 0.16) * factor);
      if (regular) choices.push({ path: regular, regular: true });
      const template = (repeated ?? lines)[idx];
      if (template.length) {
        for (const bias of [0.13, 0.055, 0.28]) {
          const runs = template.map((r) => ({ ...r }));
          const joins = connectRuns(runs, points, scale, bias, !!repeated);
          const supported = runs.filter((r) => length(r.a, r.b) > scale * 4).length;
          const turns = joins.filter((j) => j && j.turn > 0.42).length;
          if (!repeated && supported + turns < runs.length * 0.65) break;
          const path = cubic(
            smooth(points, 3),
            Math.max(0.55, scale * 0.17) * factor,
            w,
            h,
            runs,
            joins,
          );
          choices.push({ path, lines: runs.length, corners: joins.filter(Boolean).length });
          if (!joins.some(Boolean)) break;
        }
      }
      // A tighter fit for thin counters. Only this boundary can fall back
      // to the subpixel isoline if all smooth candidates destroy structure.
      choices.push({
        path: cubic(smooth(points, 5), Math.max(0.48, scale * 0.16) * factor, w, h),
        detail: choices.length > 0,
      });
      const fine = resample(loops[idx], Math.max(0.5, scale * 0.12));
      choices.push({
        path: cubic(smooth(fine, 1), Math.max(0.18, scale * 0.055), w, h),
        detail: true,
      });
      const base = outlines[idx];
      const best = review(idx, choices);
      shapes += Number(!!best.regular);
      straight += best.lines ?? 0;
      corners += best.corners ?? 0;
      details += Number(best.path === base);
      return best.path;
    })
    .join(" ");
  const canvas = new OffscreenCanvas(w, h).getContext("2d")!;
  canvas.fill(new Path2D(paths), "evenodd");
  const rgba = canvas.getImageData(0, 0, w, h).data;
  const binary = Uint8Array.from(mask, (_, i) => Number(rgba[4 * i + 3] >= 128));
  return {
    paths: '<path id="contours" fill-rule="evenodd" d="' + paths + '"/>',
    warning: topology(binary, w) !== topology(mask, w),
    shapes,
    straight,
    corners,
    details,
  };
}

export function reconstruct(
  mask: Uint8Array,
  w: number,
  h: number,
  scale: number,
  precision: number,
  coverage?: Float32Array,
  source?: Float32Array,
) {
  if (!precision || w * h > 1100000 || !mask.includes(1)) return;
  const loops = contours(mask, w, h, coverage);
  if (!loops.length) return;
  if (
    source &&
    scale >= 2 &&
    Number.isInteger(scale) &&
    source.length * scale * scale === mask.length
  )
    return fitLocal(loops, mask, w, h, scale, precision, source);
  const ctx = new OffscreenCanvas(w, h).getContext("2d")!;
  const expected = topology(mask, w);
  for (const strength of [1, 0.55]) {
    let shapes = 0;
    const paths = loops
      .map((loop) => {
        const factor = strength * (precision === 2 ? 1.4 : 1);
        const points = resample(loop, Math.max(1, scale * 0.32) * factor);
        const regular = primitive(points, Math.max(0.6, scale * 0.19) * factor);
        if (regular) {
          shapes++;
          return regular;
        }
        return cubic(smooth(points, 1), Math.max(0.58, scale * 0.195) * factor, w, h);
      })
      .join(" ");
    ctx.clearRect(0, 0, w, h);
    ctx.fill(new Path2D(paths), "evenodd");
    const rgba = ctx.getImageData(0, 0, w, h).data;
    const binary = new Uint8Array(mask.length);
    let common = 0,
      union = 0;
    for (let i = 0; i < mask.length; i++) {
      binary[i] = Number(rgba[i * 4 + 3] >= 128);
      common += mask[i] & binary[i];
      union += mask[i] | binary[i];
    }
    if (common / union >= 0.965 && topology(binary, w) === expected)
      return {
        paths: '<path id="contours" fill-rule="evenodd" d="' + paths + '"/>',
        warning: false,
        shapes,
        straight: 0,
        corners: 0,
        details: 0,
      };
  }
}
