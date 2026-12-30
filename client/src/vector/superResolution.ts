import type { Frame } from "./restore";

// A small, image-specific 2x residual predictor. Train on half-size -> original
// patches in the worker. Only accept the prediction on held-out evidence.
// No external weights, server or hallucinated textures.
const clamp = (n: number, hi: number) => Math.min(hi, Math.max(0, n));
function luma(src: Frame) {
  const y = new Float32Array(src.w * src.h);
  for (let i = 0; i < y.length; i++)
    y[i] =
      (src.data[4 * i] * 0.299 + src.data[4 * i + 1] * 0.587 + src.data[4 * i + 2] * 0.114) / 255;
  return y;
}
function features(y: Float32Array, w: number, i: number) {
  const p = [1];
  for (const j of [-w - 1, -w, -w + 1, -1, 1, w - 1, w, w + 1]) {
    const d = y[i + j] - y[i];
    p.push(d, Math.abs(d));
  }
  for (let k = 0; k < 16; k++) {
    let z = 0;
    for (let j = 0; j < 8; j++) z += p[2 * j + 1] * Math.sin((k + 1) * (j + 2) * 17);
    p.push(Math.tanh(3 * z));
  }
  return p;
}
const positions = [0, 1, 2, 3];
function bilinear(y: Float32Array, w: number, i: number, q: number) {
  const dx = q & 1 ? 1 : -1,
    dy = q & 2 ? w : -w;
  return (9 * y[i] + 3 * y[i + dx] + 3 * y[i + dy] + y[i + dy + dx]) / 16;
}
function solve(rows: { p: number[]; target: number[] }[]) {
  const n = rows[0].p.length;
  const a = Array.from({ length: n }, () => new Float64Array(n + 4));
  for (const { p, target } of rows) {
    for (let i = 0; i < n; i++) {
      for (let j = 0; j < n; j++) a[i][j] += p[i] * p[j];
      for (let q = 0; q < 4; q++) a[i][n + q] += p[i] * target[q];
    }
  }
  for (let i = 0; i < n; i++) a[i][i] += 0.05;
  for (let i = 0; i < n; i++) {
    const pivot = a[i][i];
    for (let j = i; j < n + 4; j++) a[i][j] /= pivot;
    for (let k = 0; k < n; k++)
      if (k !== i) {
        const m = a[k][i];
        for (let j = i; j < n + 4; j++) a[k][j] -= m * a[i][j];
      }
  }
  return (p: number[], q: number) => p.reduce((s, x, i) => s + x * a[i][n + q], 0);
}

export function learn2x(src: Frame): Frame | undefined {
  const { w, h, data } = src;
  if (Math.max(w, h) > 192 || Math.min(w, h) < 16) return;
  const sw = w >> 1,
    sh = h >> 1,
    full = luma(src),
    small = new Float32Array(sw * sh);
  for (let y = 0; y < sh; y++)
    for (let x = 0; x < sw; x++) {
      const i = 2 * y * w + 2 * x;
      small[y * sw + x] = (full[i] + full[i + 1] + full[i + w] + full[i + w + 1]) / 4;
    }
  const rows = [];
  for (let y = 1; y < sh - 1; y++)
    for (let x = 1; x < sw - 1; x++) {
      const i = y * sw + x,
        j = 2 * y * w + 2 * x;
      if (positions.some((q) => data[(j + (q & 1) + (q >> 1) * w) * 4 + 3] < 250)) continue;
      const p = features(small, sw, i);
      if (p.slice(1, 17).every((d) => Math.abs(d) < 0.025)) continue;
      const target = positions.map(
        (q) => full[j + (q & 1) + (q >> 1) * w] - bilinear(small, sw, i, q),
      );
      rows.push({ p, target });
    }
  if (rows.length < 80) return;
  const predict = solve(rows.filter((_, i) => i % 5 !== 0));
  const residual = (p: number[], q: number) => clamp(predict(p, q) + 0.12, 0.24) - 0.12;
  let before = 0,
    after = 0;
  for (let i = 0; i < rows.length; i += 5) {
    const { p, target } = rows[i];
    for (const q of positions) {
      before += target[q] ** 2;
      after += (target[q] - residual(p, q)) ** 2;
    }
  }
  if (!before || after >= 0.93 * before) return;
  const ctx = new OffscreenCanvas(2 * w, 2 * h).getContext("2d")!;
  const original = new OffscreenCanvas(w, h);
  original.getContext("2d")!.putImageData(new ImageData(data.slice(), w, h), 0, 0);
  ctx.drawImage(original, 0, 0, 2 * w, 2 * h);
  const out = ctx.getImageData(0, 0, 2 * w, 2 * h).data;
  for (let y = 1; y < h - 1; y++)
    for (let x = 1; x < w - 1; x++) {
      const i = y * w + x;
      if (data[i * 4 + 3] < 250) continue;
      const p = features(full, w, i);
      for (const q of positions) {
        const j = ((y * 2 + (q >> 1)) * w * 2 + x * 2 + (q & 1)) * 4;
        if (out[j + 3] < 250) continue;
        const d = 255 * residual(p, q);
        for (let k = 0; k < 3; k++) out[j + k] += d;
      }
    }
  return { w: w * 2, h: h * 2, data: out };
}
