import { expandCoverage } from "./coverage";
import { locate, compose, type Config } from "./mono";
import type { Graph } from "./graph";
import type { Frame } from "./restore";

export type Landmark = { u: number; v: number; solid: boolean };
export type Audit = {
  landmarks: Landmark[];
  lost: number;
  originalRegions: number;
  fallback: boolean;
  learned: boolean;
  palette: boolean;
  geometry: boolean;
  shapes: number;
  straight: number;
  corners: number;
  details: number;
  continuous: boolean;
  sourceWidth: number;
  sourceHeight: number;
};

// The independent reference comes from the original image and requested strategy,
// before interpolation or tracing. Ignore explicitly redrawn or split pixels.
export function inspectStructure(base: Graph, work: Graph, mask: Uint8Array, c: Config) {
  const landmarks: Landmark[] = [];
  let lost = 0;
  if (!c.strokes.length && !c.morph && !c.dust && !c.gap) {
    const reference = compose(base, c).mask;
    for (const r of base.regions) {
      if (r.area < 2) continue;
      const [u, v] = r.at,
        solid = !!reference[locateIndex(base, u, v)];
      if (solid !== !!mask[locateIndex(work, u, v)]) lost++;
      if (landmarks.length < 512) landmarks.push({ u, v, solid });
    }
  }
  return { landmarks, lost };
}
function locateIndex(g: Graph, u: number, v: number) {
  return Math.floor(v * g.h) * g.w + Math.floor(u * g.w);
}

// Project edge colours onto the line between region means to estimate the
// subpixel crossing. Classification stays authoritative for edits and holes.
export function edgeCoverage(frame: Frame, g: Graph, mask: Uint8Array) {
  const { data, w, h } = frame;
  // For transparent artwork with no cutout edits the alpha channel is
  // direct evidence, including partially covered pixels away from a crossing.
  if (mask.every((value, i) => value === Number(data[4 * i + 3] >= 128)))
    return Float32Array.from(mask, (_, i) => data[4 * i + 3] / 255);
  const cover = Float32Array.from(mask);
  const colors = g.regions.map((r) => [1, 3, 5].map((i) => parseInt(r.color.slice(i, i + 2), 16)));
  for (let i = 0; i < mask.length; i++) {
    const j =
      i % w && mask[i - 1] !== mask[i]
        ? i - 1
        : i % w < w - 1 && mask[i + 1] !== mask[i]
          ? i + 1
          : i >= w && mask[i - w] !== mask[i]
            ? i - w
            : i + w < w * h && mask[i + w] !== mask[i]
              ? i + w
              : -1;
    if (j < 0) continue;
    const a = g.labels[mask[i] ? i : j],
      b = g.labels[mask[i] ? j : i];
    if (a === b) continue;
    let v = data[4 * i + 3] / 255;
    if (g.regions[b].alpha >= 128) {
      let dot = 0,
        norm = 0;
      for (let k = 0; k < 3; k++) {
        const delta = colors[a][k] - colors[b][k];
        dot += (data[4 * i + k] - colors[b][k]) * delta;
        norm += delta * delta;
      }
      if (norm < 1600) continue;
      v = dot / norm;
    }
    cover[i] = mask[i] ? Math.min(1, Math.max(0.501, v)) : Math.max(0, Math.min(0.499, v));
  }
  return cover;
}
export function assertAnchors(graph: Graph, c: Config) {
  const targets = new Map<number, string>();
  for (const a of c.changes) {
    const id = locate(graph, a.at),
      key = a.at.join(",");
    if (targets.has(id) && targets.get(id) !== key)
      throw Error("重新分区导致多个选区合并，请恢复容差或重新选择区域");
    targets.set(id, key);
  }
}

// Labels define editing identity. Never use nearest-neighbour labels as
// the automatic contour, even if enhanced segmentation was rejected.
export function restoreMask(
  samples: Float32Array,
  base: Graph,
  g: Graph,
  c: Config,
  mask: Uint8Array,
) {
  if (base.w === g.w || c.strokes.length || c.gap || c.morph || c.dust || !c.precision) return;

  const coverage = expandCoverage(samples, base.w, g.w / base.w);
  for (let i = 0; i < mask.length; i++) mask[i] = Number(coverage[i] >= 0.5);
  return coverage;
}
