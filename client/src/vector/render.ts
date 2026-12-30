import type { Graph } from "./graph";
import type { analyze } from "./restore";
import type { State } from "./mono";
export type Result = {
  graph: Graph;
  audit: import("./quality").Audit;
  analysis: ReturnType<typeof analyze>;
  paths: string;
  mask: Uint8Array;
  states: State[];
  joined: number;
  warning: boolean;
};
export function layer(result: Result, ids?: Set<number>) {
  const {
    graph: { w, h, labels },
    mask,
  } = result;
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d")!,
    pixels = ctx.createImageData(w, h);
  const rgba = new Uint32Array(pixels.data.buffer);
  for (let i = 0; i < labels.length; i++)
    rgba[i] = ids ? (ids.has(labels[i]) ? 0xbbff6829 : 0) : mask[i] ? 0xff151515 : 0;
  ctx.putImageData(pixels, 0, 0);
  return canvas.toDataURL();
}
export async function render(svg: string, width: number, height: number) {
  if (width * height > 24000000 || Math.max(width, height) > 16384)
    throw Error("导出尺寸过大，请降低倍率");
  const url = URL.createObjectURL(new Blob([svg], { type: "image/svg+xml" }));
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d")!;
    ctx.drawImage(img, 0, 0, width, height);
    return ctx;
  } finally {
    URL.revokeObjectURL(url);
  }
}
export async function validate(svg: string, result: Result) {
  const { w, h } = result.graph,
    ctx = await render(svg, w, h),
    rgba = ctx.getImageData(0, 0, w, h).data;
  let common = 0,
    union = 0;
  for (let i = 0; i < result.mask.length; i++) {
    const a = result.mask[i],
      b = Number(rgba[i * 4 + 3] >= 128);
    common += a & b;
    union += a | b;
  }
  if (!common) throw Error("描摹结果为空，请调整区域");
  return common / union;
}
export async function encode(
  svg: string,
  format: string,
  width: number,
  height: number,
  quality: number,
) {
  let file: Blob;
  if (format === "svg") file = new Blob([svg], { type: "image/svg+xml" });
  else {
    const ctx = await render(svg, width, height);
    file = await new Promise<Blob>((resolve, reject) =>
      ctx.canvas.toBlob(
        (b) => (b?.type === "image/" + format ? resolve(b) : reject(Error("浏览器无法编码此格式"))),
        "image/" + format,
        quality,
      ),
    );
  }
  return file;
}
export async function download(
  svg: string,
  format: string,
  width: number,
  height: number,
  quality: number,
  name: string,
) {
  const file = await encode(svg, format, width, height, quality);
  const a = document.createElement("a");
  a.href = URL.createObjectURL(file);
  a.download = name.replace(/\.[^.]+$/, "") + "-描摹." + format;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 30000);
}
