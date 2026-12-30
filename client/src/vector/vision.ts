import { render, type Result } from "./render";

export function describeRegions(r: Result, selected: number[] = []) {
  const sorted = r.graph.regions.slice().sort((a, b) => b.area - a.area);
  const list = [...new Set([...selected, ...sorted.map((x) => x.id)])].slice(0, 80);
  const visible = new Set(list);
  return list.map((i) => {
    const x = r.graph.regions[i];
    return {
      id: i + 1,
      selected: selected.includes(i),
      role: x.role,
      state: r.states[i],
      bounds: x.bounds,
      color: x.color,
      area: x.area,
      parent: x.parent + 1,
      uncertain: x.uncertain,
      edge: x.edge,
      alpha: x.alpha,
      min: x.min,
      max: x.max,
      neighbors: Object.entries(x.neighbors)
        .filter(([k]) => visible.has(+k))
        .sort((a, b) => b[1] - a[1])
        .slice(0, 6)
        .map(([k, n]) => [+k + 1, n]),
      plate: r.graph.plate?.includes(i),
    };
  });
}
export function metrics(r: Result, width: number, height: number) {
  return {
    ...r.analysis,
    width,
    height,
    w: r.graph.w,
    h: r.graph.h,
    components: r.graph.regions.length,
    plateCandidate: !!r.graph.plate,
    palette: r.audit.palette,
    joined: r.joined,
  };
}

// Only called for a turn with explicit preview permission. Pack the original
// and the numbered map or finalists together to preserve spatial alignment.
export async function comparison(file: File, result: Result, svgs: string[] = []) {
  const { graph: g } = result;
  const img = await createImageBitmap(file);
  const c = document.createElement("canvas"),
    side = 256;
  const scale = side / Math.max(g.w, g.h);
  const w = Math.max(1, Math.round(g.w * scale)),
    h = Math.max(1, Math.round(g.h * scale));
  c.width = side * (1 + Math.max(1, svgs.length));
  c.height = side;
  const x = (side - w) / 2,
    y = (side - h) / 2;
  const ctx = c.getContext("2d")!;
  try {
    ctx.fillStyle = "#919599";
    ctx.fillRect(0, 0, c.width, c.height);
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(img, x, y, w, h);
    if (svgs.length) {
      for (const [i, svg] of svgs.entries()) {
        const frame = await render(svg, w, h);
        ctx.drawImage(frame.canvas, x + (i + 1) * side, y);
      }
    } else {
      const map = ctx.createImageData(w, h);
      for (let j = 0; j < h; j++)
        for (let i = 0; i < w; i++) {
          const id = g.labels[Math.floor((j * g.h) / h) * g.w + Math.floor((i * g.w) / w)];
          const o = 4 * (j * w + i);
          if (g.regions[id].alpha >= 128) {
            map.data[o] = 50 + ((id * 87) % 200);
            map.data[o + 1] = 50 + ((id * 133) % 200);
            map.data[o + 2] = 50 + ((id * 179) % 200);
          } else map.data.fill(145, o, o + 3);
          map.data[o + 3] = 255;
        }
      ctx.putImageData(map, side + x, y);
      ctx.font = "bold 12px sans-serif";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.strokeStyle = "#111";
      ctx.lineWidth = 3;
      ctx.fillStyle = "#fff";
      const placed: number[][] = [];
      for (const r of describeRegions(result)) {
        if (r.alpha < 128 || r.area * scale * scale < 50) continue;
        const [u, v] = g.regions[r.id - 1].at,
          px = side + x + u * w,
          py = y + v * h;
        if (placed.some(([a, b]) => Math.abs(a - px) < 22 && Math.abs(b - py) < 14)) continue;
        placed.push([px, py]);
        ctx.strokeText(String(r.id), px, py);
        ctx.fillText(String(r.id), px, py);
      }
    }
    for (const q of [0.92, 0.75, 0.5, 0.32]) {
      const url = c.toDataURL("image/webp", q);
      if (url.length <= 65000) return url;
    }
    throw Error("缩略图过大，请关闭图片共享后重试");
  } finally {
    img.close();
  }
}

export async function reviewScales(svg: string, r: Result, signal: AbortSignal) {
  const { landmarks, sourceWidth: w, sourceHeight: h } = r.audit;
  const levels = [];
  for (const side of new Set([Math.max(w, h), 128, 512, 2048])) {
    signal.throwIfAborted();
    const scale = side / Math.max(w, h);
    const width = Math.max(1, Math.round(w * scale)),
      height = Math.max(1, Math.round(h * scale));
    const ctx = await render(svg, width, height);
    const rgba = ctx.getImageData(0, 0, width, height).data;
    let missed = 0,
      filled = 0;
    for (let i = 3; i < rgba.length; i += 4) filled += rgba[i];
    for (const { u, v, solid } of landmarks) {
      const a = rgba[(Math.floor(v * height) * width + Math.floor(u * width)) * 4 + 3];
      if (solid ? a < 64 : a > 191) missed++;
    }
    levels.push({ side, missed, coverage: filled / (255 * width * height) });
    ctx.canvas.width = 0;
  }
  return levels;
}
