import { analyze, restore, refineAlpha, type Frame } from "./restore";
import { buildStructure } from "./structure";
import { reconstruct } from "./geometry";
import { assertAnchors, edgeCoverage, inspectStructure, restoreMask } from "./quality";
import { compose, type Config } from "./mono";
import { learn2x } from "./superResolution";
import { trace } from "./trace";

let width = 0,
  height = 0;
let src: Frame,
  restored: Frame | undefined,
  learned: Frame | null | undefined,
  structure: ReturnType<typeof buildStructure>,
  key = "",
  analysis: ReturnType<typeof analyze>;
async function process({
  file,
  config,
  id,
  inspect,
}: {
  inspect?: boolean;
  file?: File;
  config: Config;
  id: number;
}) {
  if (file) {
    if (file.size > 20 * 1024 * 1024) throw Error("图片大小请控制在 20 MB 内");
    const sig = new Uint8Array(await file.slice(0, 12).arrayBuffer());
    const head = String.fromCharCode(...sig);
    if (
      !(
        head.startsWith("BM") ||
        head.startsWith("\xff\xd8\xff") ||
        head.startsWith("\x89PNG") ||
        /^RIFF....WEBP/s.test(head)
      )
    )
      throw Error("请选择 PNG、JPEG、WebP 或 BMP 位图");
    const img = await createImageBitmap(file);
    width = img.width;
    height = img.height;
    if (width * height > 48000000 || !width || !height) {
      img.close();
      throw Error("图片超过 4800 万像素");
    }
    const ratio = Math.min(1, 2048 / Math.max(width, height));
    const w = Math.max(1, Math.round(width * ratio)),
      h = Math.max(1, Math.round(height * ratio));
    const ctx = new OffscreenCanvas(w, h).getContext("2d")!;
    ctx.drawImage(img, 0, 0, w, h);
    img.close();
    src = { w, h, data: ctx.getImageData(0, 0, w, h).data };
    restored = undefined;
    learned = undefined;
    analysis = analyze(src);
    key = "";
  }
  if (!src) throw Error("请重新导入图片");
  const splits = config.strokes.filter((s) => s.mode === "split");
  const next = JSON.stringify([config.enhance, config.learn, config.tolerance, splits]);
  if (config.enhance && !restored) {
    restored = restore(src, true);
    refineAlpha(src, restored);
  }
  if (config.enhance && config.learn && learned === undefined) {
    const up = learn2x(src);
    learned = up ? restore(up, true) : null;
    if (learned) refineAlpha(src, learned);
  }
  const improved = config.enhance && config.learn && learned;
  const frame = config.enhance ? restored! : src;
  if (next !== key) {
    structure = buildStructure(src, improved || frame, config.tolerance, splits);
    if (improved && structure.fallback) {
      learned = null;
      structure = buildStructure(src, frame, config.tolerance, splits);
    }
    key = next;
  }
  const { graph, base, palette, fallback } = structure;
  assertAnchors(graph, config);
  const { mask, states, joined } = compose(graph, config);
  const scale = graph.w / src.w;
  const samples =
    !inspect &&
    scale > 1 &&
    config.precision &&
    !config.gap &&
    !config.strokes.length &&
    !config.morph &&
    !config.dust
      ? edgeCoverage(src, base, compose(base, config).mask)
      : undefined;
  const restoredCoverage =
    fallback && samples ? restoreMask(samples, base, graph, config, mask) : undefined;
  const checks = inspectStructure(base, graph, mask, config);
  const fit =
    !inspect &&
    config.precision &&
    Math.max(src.w, src.h) <= 768 &&
    config.geometry !== false &&
    !config.gap &&
    !config.strokes.length &&
    !config.morph
      ? reconstruct(
          mask,
          graph.w,
          graph.h,
          scale,
          config.precision,
          restoredCoverage ??
            edgeCoverage((config.enhance && config.learn && learned) || frame, graph, mask),
          samples,
        )
      : undefined;
  const { paths, warning } = inspect
    ? { paths: "", warning: false }
    : (fit ?? (await trace(mask, graph.w, graph.h, config.precision)));
  const audit = {
    ...checks,
    learned: !!(config.enhance && config.learn && learned),
    originalRegions: base.regions.length,
    palette,
    fallback,
    geometry: !!fit,
    shapes: fit?.shapes ?? 0,
    straight: fit?.straight ?? 0,
    corners: fit?.corners ?? 0,
    details: fit?.details ?? 0,
    continuous: !!restoredCoverage,
    sourceWidth: src.w,
    sourceHeight: src.h,
  };
  self.postMessage({
    id,
    graph,
    analysis,
    audit,
    mask,
    states,
    joined,
    paths,
    warning,
    width,
    height,
  });
}
let chain = Promise.resolve();
self.onmessage = ({ data }) => {
  chain = chain
    .then(() => process(data))
    .catch((e) => self.postMessage({ id: data.id, error: e.message || "处理失败，请换一张图片" }));
};
