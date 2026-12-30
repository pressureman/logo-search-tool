// Reconstruct the continuous foreground field independently of the editable
// label map. Interpolation must pass through pixel centres, including thin
// strokes and counters which a canvas resize can blur out completely.
function interpolate(a: number, b: number, c: number, d: number, t: number) {
  const m = (c - a) / 2,
    n = (d - b) / 2;
  return b + t * (m + t * (3 * (c - b) - 2 * m - n + t * (m + n - 2 * (c - b))));
}

export function expandCoverage(samples: Float32Array, width: number, scale: number) {
  const height = samples.length / width,
    w = width * scale,
    h = height * scale;
  const rows = new Float32Array(w * height),
    field = new Float32Array(w * h);
  for (let y = 0; y < height; y++) {
    const at = (x: number) => samples[y * width + Math.max(0, Math.min(width - 1, x))];
    for (let x = 0; x < w; x++) {
      const u = (x + 0.5) / scale - 0.5,
        i = Math.floor(u);
      rows[y * w + x] = interpolate(at(i - 1), at(i), at(i + 1), at(i + 2), u - i);
    }
  }
  for (let y = 0; y < h; y++) {
    const v = (y + 0.5) / scale - 0.5,
      j = Math.floor(v);
    const row = (k: number) => Math.max(0, Math.min(height - 1, k)) * w;
    const a = row(j - 1),
      b = row(j),
      c = row(j + 1),
      d = row(j + 2);
    for (let x = 0; x < w; x++) {
      const s = interpolate(rows[a + x], rows[b + x], rows[c + x], rows[d + x], v - j);
      field[y * w + x] = Math.min(1, Math.max(0, s));
    }
  }

  // In closely spaced strokes both sides of a gap can fall inside a
  // single source pixel. Compare its observed opacity to the rendered
  // area, then distribute the residual continuously around that centre.
  if (scale >= 3) {
    for (let y = 1; y < height - 1; y++)
      for (let x = 1; x < width - 1; x++) {
        const i = y * width + x,
          v = samples[i];
        if (v < 0.05 || v > 0.95) continue;
        const ridge = (step: number) =>
          Math.min(Math.abs(samples[i - step] - v), Math.abs(samples[i + step] - v)) > 0.18 &&
          (samples[i - step] - v) * (samples[i + step] - v) > 0;
        if (!ridge(1) && !ridge(width)) continue;
        // Apply only in dense alternating strokes, not an isolated valley
        // at the junction of two long rays.
        let transitions = 0;
        for (let j = Math.max(0, y - 2); j <= Math.min(height - 1, y + 2); j++)
          for (let k = Math.max(0, x - 2); k <= Math.min(width - 1, x + 2); k++) {
            const p = j * width + k;
            if (k + 1 < width) transitions += Number(samples[p] >= 0.5 !== samples[p + 1] >= 0.5);
            if (j + 1 < height)
              transitions += Number(samples[p] >= 0.5 !== samples[p + width] >= 0.5);
          }
        if (transitions < 16) continue;
        let painted = 0;
        for (let j = 0; j < scale; j++)
          for (let k = 0; k < scale; k++)
            painted += Number(field[(y * scale + j) * w + x * scale + k] >= 0.5);
        const correction = Math.max(-0.18, Math.min(0.18, (v - painted / (scale * scale)) * 0.6));
        for (let j = 0; j < scale; j++)
          for (let k = 0; k < scale; k++) {
            const pos = (y * scale + j) * w + x * scale + k;
            const weight =
              Math.sin((Math.PI * (j + 0.5)) / scale) * Math.sin((Math.PI * (k + 0.5)) / scale);
            field[pos] = Math.max(0, Math.min(1, field[pos] + correction * weight));
          }
      }
  }
  // A 4-connected pinhole can actually be the end of an open diagonal
  // notch. Resolve ambiguous cells locally. Favour the gap when it connects
  // to a clear neighbour, without filling isolated enclosed counters.
  for (let y = 0; y < height - 1; y++)
    for (let x = 0; x < width - 1; x++) {
      const i = y * width + x;
      const a = samples[i],
        b = samples[i + 1],
        c = samples[i + width + 1],
        d = samples[i + width];
      if (a >= 0.5 !== c >= 0.5 || b >= 0.5 !== d >= 0.5 || a >= 0.5 === b >= 0.5) continue;
      const gaps = a < 0.5 ? [a, c] : [b, d];
      const ink = a < 0.5 ? [b, d] : [a, c];
      if (Math.min(...gaps) > 0.4 || (Math.min(...ink) > 0.6 && Math.max(...gaps) > 0.4)) continue;
      const start = Math.ceil((scale - 1) / 2);
      for (let dy = start; dy < start + scale; dy++)
        for (let dx = start; dx < start + scale; dx++) {
          const u = (dx + 0.5) / scale - 0.5,
            v = (dy + 0.5) / scale - 0.5;
          const distance = Math.abs(a < 0.5 ? u - v : u + v - 1);
          const k = (y * scale + dy) * w + x * scale + dx;
          const gap = gaps[0] * (1 - v) + gaps[1] * v;
          field[k] = Math.min(field[k], gap + distance);
        }
    }
  // Keep the sample on its intended side of the contour, including at
  // even scales where there is no exact pixel centre.
  for (let i = 0; i < samples.length; i++) {
    const center = scale >> 1;
    const p = (Math.floor(i / width) * scale + center) * w + (i % width) * scale + center;
    if (field[p] >= 0.5 !== samples[i] >= 0.5) field[p] = samples[i];
  }
  return field;
}
