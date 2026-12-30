import type { Point } from "./graph";
import { topology } from "./trace";

export type Candidate = {
  path: string;
  regular?: boolean;
  lines?: number;
  corners?: number;
  detail?: boolean;
};

// Evaluate a single boundary in context. Re-render its neighbours with
// the same even-odd fill as the exported SVG to protect narrow gaps.
export function reviewer(
  w: number,
  h: number,
  scale: number,
  source: Float32Array,
  outlines: string[],
  loops: Point[][],
) {
  const boundaries = outlines.map((d) => new Path2D(d));
  const canvas = new OffscreenCanvas(w, h).getContext("2d", { willReadFrequently: true })!;
  // Bound the total area inspected on pathological nested artwork.
  let budget = 12 * w * h;
  const boxes = loops.map((loop) => {
    let l = w,
      r = 0,
      t = h,
      b = 0;
    for (const [x, y] of loop) {
      l = Math.min(l, x);
      r = Math.max(r, x);
      t = Math.min(t, y);
      b = Math.max(b, y);
    }
    l = Math.max(0, Math.floor(l / scale) - 2) * scale;
    r = Math.min(w / scale, Math.ceil(r / scale) + 2) * scale;
    t = Math.max(0, Math.floor(t / scale) - 2) * scale;
    b = Math.min(h / scale, Math.ceil(b / scale) + 2) * scale;
    return { l, r, t, b };
  });
  return (index: number, choices: Candidate[]) => {
    const { l, r, t, b } = boxes[index];
    const width = r - l,
      height = b - t,
      size = width * height;
    budget -= size;
    const original: Candidate = { path: outlines[index], detail: true };
    if (budget < 0 || !size) return original;
    canvas.save();
    canvas.setTransform(1, 0, 0, 1, -l, -t);
    canvas.beginPath();
    canvas.rect(l, t, width, height);
    canvas.clip();
    const surrounding = new Path2D();
    boundaries.forEach((path, i) => {
      const box = boxes[i];
      if (i !== index && box.r >= l && box.l <= r && box.b >= t && box.t <= b)
        surrounding.addPath(path);
    });
    function raster(boundary: Path2D) {
      const path = new Path2D(surrounding);
      path.addPath(boundary);
      canvas.clearRect(l, t, width, height);
      canvas.fill(path, "evenodd");
      return canvas.getImageData(0, 0, width, height).data;
    }
    const initial = raster(boundaries[index]);
    const local = new Uint8Array(size);
    for (let i = 0; i < size; i++) local[i] = Number(initial[4 * i + 3] >= 128);
    const target = topology(local, width);
    const trial = new Uint8Array(size);
    const perimeter = loops[index].length / scale;
    let best = Infinity,
      result = original;
    for (const candidate of choices) {
      const rgba = raster(new Path2D(candidate.path));
      let difference = 0,
        peak = 0,
        loss = 0;
      // Integrate the rendered coverage over each original pixel footprint.
      // Compare to the actual source samples, not enlarged integer labels.
      for (let y = 0; y < height; y += scale)
        for (let x = 0; x < width; x += scale) {
          let sum = 0,
            previous = 0;
          for (let j = 0; j < scale; j++)
            for (let k = 0; k < scale; k++) {
              const i = (y + j) * width + x + k;
              const a = initial[4 * i + 3],
                v = rgba[4 * i + 3];
              trial[i] = Number(v >= 128);
              difference += trial[i] ^ local[i];
              sum += v;
              previous += a;
            }
          const sample = source[((t + y) / scale) * (w / scale) + (l + x) / scale];
          const err = Math.abs(sum / (255 * scale * scale) - sample);
          peak = Math.max(peak, err - Math.abs(previous / (255 * scale * scale) - sample));
          loss += err * err;
        }
      // In particular, don't erase a one-pixel stroke or bridge a counter
      // just because the changed area is small relative to the whole logo.
      if (
        difference > Math.max(3, perimeter * scale * scale * 0.25) ||
        peak > 0.55 ||
        topology(trial, width) !== target
      )
        continue;
      const score =
        loss +
        (0.035 * difference) / (scale * scale) +
        (candidate.detail ? 0.014 : 0.002) * (candidate.path.match(/[CLA]/g)?.length ?? 0);
      if (score < best) {
        best = score;
        result = candidate;
        boundaries[index] = new Path2D(result.path);
      }
    }
    canvas.restore();
    return result;
  };
}
