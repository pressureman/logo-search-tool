import * as api from "wasm_vtracer/wasm_vtracer_bg.js";
import url from "wasm_vtracer/wasm_vtracer_bg.wasm?url";
let ready: Promise<void>;
async function init() {
  const { instance } = await WebAssembly.instantiate(await (await fetch(url)).arrayBuffer(), {
    "./wasm_vtracer_bg.js": api,
  });
  api.__wbg_set_wasm(instance.exports);
  (instance.exports.__wbindgen_start as () => void)();
}
export async function trace(
  mask: Uint8Array,
  w: number,
  h: number,
  precision: number,
  scale = Math.max(w, h) <= 96 ? 3 : 1,
): Promise<{ paths: string; warning: boolean }> {
  if (!mask.includes(1)) return { paths: "", warning: true };
  await (ready ??= init());
  const config = new api.TracerConfig();
  config.presetLineArt();
  config.setColorMode(1);
  config.setFilterSpeckle(0);
  config.setPathSimplifyMode(precision === 0 ? 0 : 1);
  config.setLengthThreshold(precision === 2 ? 8 : 4);
  config.setCornerThreshold(precision === 2 ? 110 : 75);
  // White margin protects paths that touch the image edge.

  const width = w * scale + 2,
    height = h * scale + 2;
  const src = new OffscreenCanvas(w, h),
    ctx = src.getContext("2d")!;
  const image = ctx.createImageData(w, h);
  const pixels = new Uint32Array(image.data.buffer);
  for (let i = 0; i < mask.length; i++) pixels[i] = mask[i] ? 0xff000000 : 0xffffffff;
  ctx.putImageData(image, 0, 0);
  const dest = new OffscreenCanvas(width, height).getContext("2d")!;
  dest.fillStyle = "white";
  dest.fillRect(0, 0, width, height);
  dest.imageSmoothingQuality = "high";
  dest.drawImage(src, 1, 1, width - 2, height - 2);
  const rgba = new Uint8Array(dest.getImageData(0, 0, width, height).data.buffer);
  let raw: string;
  try {
    raw = api.convertImageToSvg(rgba, width, height, config);
  } finally {
    config.free();
  }
  raw = raw.replace(/<path d=""[^>]*\/>/g, "");
  const compare = new OffscreenCanvas(w, h).getContext("2d")!;
  const paths = Array.from(
    raw.matchAll(
      /<path d="([MmLlHhVvCcSsQqTtAaZz0-9eE., +-]+)"[^>]*?transform="(translate\([0-9., eE+-]+\))"/g,
    ),
    ([, d, t], i) => {
      const [x, y] = t.slice(10, -1).split(",").map(Number);
      compare.setTransform(1 / scale, 0, 0, 1 / scale, (x - 1) / scale, (y - 1) / scale);
      compare.fill(new Path2D(d), "evenodd");
      return '<path id="part-' + (i + 1) + '" transform="' + t + '" d="' + d + '"/>';
    },
  );
  const painted = compare.getImageData(0, 0, w, h).data;
  const binary = new Uint8Array(mask.length);
  for (let i = 0; i < mask.length; i++) binary[i] = Number(painted[4 * i + 3] >= 128);
  const delta = topology(mask, w) - topology(binary, w);
  if ((delta || !paths.length) && scale === 1 && w * h <= 1050000 && precision === 1)
    return trace(mask, w, h, precision, 3);
  if (!paths.length || paths.length !== (raw.match(/<path\b/g) || []).length)
    throw Error("无法拟合轮廓，请调整分割或精度");
  return {
    warning: !!delta,
    paths: '<g transform="scale(' + 1 / scale + ') translate(-1 -1)">' + paths.join("\n") + "</g>",
  };
}

// Count foreground components and bounded background holes separately.
export function topology(mask: Uint8Array, w: number) {
  const seen = new Uint8Array(mask.length),
    queue = new Int32Array(mask.length);
  let components = 0,
    holes = 0;
  for (let i = 0; i < mask.length; i++) {
    if (seen[i]) continue;
    let a = 0,
      b = 1,
      edge = false;
    seen[i] = 1;
    queue[0] = i;
    while (a < b) {
      const p = queue[a++],
        x = p % w;
      if (!x || x === w - 1 || p < w || p >= mask.length - w) edge = true;
      for (const j of [x ? p - 1 : -1, x < w - 1 ? p + 1 : -1, p - w, p + w]) {
        if (j < 0 || j >= mask.length || seen[j] || mask[j] !== mask[i]) continue;
        queue[b++] = j;
        seen[j] = 1;
      }
    }
    if (mask[i]) components++;
    else if (!edge) holes++;
  }
  return components * (mask.length + 1) + holes;
}
