export type Frame = { w: number; h: number; data: Uint8ClampedArray };
export function analyze({ data: d, w, h }: Frame) {
  let clear = 0,
    edges = 0,
    contrast = 0,
    noise = 0;
  const colors = new Set<number>();
  const lum = (i: number) =>
    ((d[i] * 0.299 + d[i + 1] * 0.587 + d[i + 2] * 0.114) * d[i + 3]) / 255;
  for (let i = 0; i < d.length; i += 4) {
    if (d[i + 3] < 128) clear++;
    else colors.add((d[i] >> 5) * 64 + (d[i + 1] >> 5) * 8 + (d[i + 2] >> 5));
    if (i < 4 * w || i % (4 * w) === 0) continue;
    const a = lum(i),
      b = lum(i - 4),
      c = lum(i - 4 * w),
      g = Math.max(
        Math.abs(a - b),
        Math.abs(a - c),
        Math.abs(d[i + 3] - d[i - 1]),
        Math.abs(d[i + 3] - d[i + 3 - 4 * w]),
      );
    if (g > 14) {
      edges++;
      contrast += g;
    }
    if (g > 4 && g < 30 && (a - b) * (a - c) > 0) noise++;
  }
  return {
    clear: clear / (w * h),
    colors: colors.size,
    edge: Math.round(contrast / Math.max(1, edges)),
    density: edges / (w * h),
    noise: noise / (w * h),
  };
}
export function restore(src: Frame, enhance: boolean) {
  if (!enhance) return src;
  const { w, h, data } = src;
  // Tiny uploads need enough working resolution for stable contour tracing.
  // Keep the enhanced raster bounded while allowing 36px marks to reach ~512px.
  const factor = Math.min(16, Math.max(1, Math.ceil(512 / Math.max(w, h))));
  const original = new OffscreenCanvas(w, h),
    ctx = original.getContext("2d")!;
  // Smooth only low-contrast noise within the same surface, before resampling.
  const clean = data.slice();
  for (let y = 1; y < h - 1; y++)
    for (let x = 1; x < w - 1; x++) {
      const i = (y * w + x) * 4;
      if (data[i + 3] < 128) continue;
      let weight = 4,
        r = 4 * data[i],
        g = 4 * data[i + 1],
        b = 4 * data[i + 2];
      for (const j of [i - 4, i + 4, i - w * 4, i + w * 4]) {
        const diff = Math.max(
          Math.abs(data[i] - data[j]),
          Math.abs(data[i + 1] - data[j + 1]),
          Math.abs(data[i + 2] - data[j + 2]),
          Math.abs(data[i + 3] - data[j + 3]),
        );
        if (diff > 30) continue;
        const k = 1 - diff / 31;
        r += k * data[j];
        g += k * data[j + 1];
        b += k * data[j + 2];
        weight += k;
      }
      clean[i] = r / weight;
      clean[i + 1] = g / weight;
      clean[i + 2] = b / weight;
    }
  ctx.putImageData(new ImageData(clean, w, h), 0, 0);
  const out = new OffscreenCanvas(w * factor, h * factor),
    dest = out.getContext("2d")!;
  dest.imageSmoothingQuality = "high";
  dest.drawImage(original, 0, 0, out.width, out.height);
  const raw = dest.getImageData(0, 0, out.width, out.height).data;
  const result = raw.slice(),
    stride = out.width * 4;
  for (let i = stride + 4; i < raw.length - stride - 4; i += 4) {
    if (i % stride === 0 || i % stride === stride - 4) continue;
    for (let j = i; j < i + 4; j++) {
      const diff = raw[j] - (raw[j - 4] + raw[j + 4] + raw[j - stride] + raw[j + stride]) / 4;
      result[j] = raw[j] + (Math.abs(diff) < 10 ? -0.7 : 0.65) * diff;
    }
  }
  return { w: out.width, h: out.height, data: result };
}

// Fit the outer alpha silhouette only if all four corners agree with a
// rounded rectangle. Leave interior holes and unmatched silhouettes alone.
export function refineAlpha(src: Frame, out: Frame) {
  if (src === out || Math.max(src.w, src.h) > 256) return;
  let missing = 0;
  for (let i = 3; i < src.data.length; i += 4) missing += 1 - src.data[i] / 255;
  const radius = Math.sqrt(missing / (4 - Math.PI));
  if (radius < 1.5 || radius > Math.min(src.w, src.h) * 0.51) return;
  const distance = (x: number, y: number) =>
    Math.hypot(
      Math.max(0, radius - Math.min(x, src.w - x)),
      Math.max(0, radius - Math.min(y, src.h - y)),
    ) - radius;
  let delta = 0;
  for (let y = 0; y < src.h; y++)
    for (let x = 0; x < src.w; x++) {
      const d = distance(x + 0.5, y + 0.5),
        alpha = src.data[(y * src.w + x) * 4 + 3] / 255;
      if (Math.abs(d) > 1.1 && alpha >= 0.5 !== d <= 0) return;
      delta += Math.abs(Math.max(0, Math.min(1, 0.5 - d)) - alpha);
    }
  if (delta > Math.max(3, radius * 2)) return;
  const scale = out.w / src.w;
  for (let y = 0; y < out.h; y++)
    for (let x = 0; x < out.w; x++) {
      const d = distance((x + 0.5) / scale, (y + 0.5) / scale);
      if (Math.abs(d) < 1.5) out.data[(y * out.w + x) * 4 + 3] = 255 * (0.5 - d * scale);
    }
}
