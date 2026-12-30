import { defaults, locate } from "./mono";
import { readFile, saveFile } from "./files";
import { type Settings } from "./open";
import { encode, validate, type Result } from "./render";
import { comparison, describeRegions, metrics, reviewScales } from "./vision";
import { documentSVG } from "./svg";
export type Variant = { settings: Settings; output?: string; info?: string; warning?: string };
export type BitmapCard = Variant & {
  source: string;
  name: string;
  history: string[];
  alternate?: Variant;
};
export type Input = {
  source: string;
  name: string;
  settings?: Settings;
  history?: string[];
  sharePreview?: boolean;
  output?: string;
};
export const viewedVariants = new Map<string, Settings>();
type Options = typeof defaults & { format: string; scale: number };
type Plan = {
  action?: string;
  note?: string;
  changes?: { id: number; state: "solid" | "cutout" | "ignore" }[];
} & Omit<Partial<Options>, "changes">;
export function bitmapPart(card: BitmapCard) {
  return { type: "data" as const, name: "bitmap", data: card };
}
export async function processBitmap(
  input: Input,
  message: string,
  signal: AbortSignal,
  fresh: boolean,
  preset = false,
) {
  const settings: Options = {
    ...defaults,
    format: "svg",
    scale: 1,
    ...input.settings,
    ...(input.output ? viewedVariants.get(input.output) : undefined),
  };
  const history = [...(input.history || []), message].slice(-6);
  const card: BitmapCard = { source: input.source, name: input.name, settings, history };
  const reply = (text: string) => ({
    content: [{ type: "text" as const, text }, bitmapPart(card)],
  });
  const task = new Worker(new URL("./processor.worker.ts", import.meta.url), { type: "module" });
  function run(file?: File, inspect = false, config = settings) {
    signal.throwIfAborted();
    return new Promise<Result & { width: number; height: number }>((resolve, reject) => {
      const cancel = () => reject(signal.reason);
      signal.addEventListener("abort", cancel, { once: true });
      task.onerror = () => {
        signal.removeEventListener("abort", cancel);
        reject(Error("图片处理器启动失败"));
      };
      task.onmessage = ({ data }) => {
        signal.removeEventListener("abort", cancel);
        if (data.error) reject(Error(data.error));
        else resolve(data);
      };
      task.postMessage({ file, config, inspect, id: 1 });
    });
  }
  try {
    const file = (await readFile(card.source)) as File;
    const initial = await run(file, true);
    const { width, height } = initial;
    const request = {
      chat: true,
      preset,
      fresh,
      message: message || "（本轮只附加图片，未指定要求）",
      history: input.history,
      regions: describeRegions(initial),
      analysis: metrics(initial, width, height),
    };
    async function ask(extra: Record<string, unknown>) {
      const res = await fetch("/chat/vector-plan", {
        method: "POST",
        signal,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...request,
          current: { ...settings, strokes: undefined, changes: undefined },
          ...extra,
        }),
      });
      if (!res.ok) throw Error("DeepSeek 暂不可用");
      return res.json();
    }
    const plan: Plan = await ask({
      preview: input.sharePreview ? await comparison(file, initial) : undefined,
    }).catch(() => {
      signal.throwIfAborted();
      return {
        action: "ask",
        note: "DeepSeek 暂时无法判断处理方式，原图已保留。可以重试或手动调整。",
      };
    });
    const { action, note, changes, ...patch } = plan;
    if (action === "search" && !fresh) return null;
    if (action !== "apply" && !preset)
      return reply(note || "你希望怎样处理这张图片？可以指定单色、透明背景或导出格式。");
    if (action === "apply") Object.assign(settings, patch, preset ? input.settings : {});
    if (
      settings.enhance === false &&
      patch.enhance === undefined &&
      input.settings?.enhance === undefined &&
      Math.max(width, height) < 128
    )
      settings.enhance = true;
    if (action === "apply")
      for (const { id, state } of changes || []) {
        const region = initial.graph.regions[id - 1];
        if (region)
          settings.changes = [
            ...settings.changes.filter((a) => locate(initial.graph, a.at) !== region.id),
            { at: region.at, state },
          ];
      }
    const editable = !settings.changes.length && !settings.strokes.length && !settings.gap;
    const preserve = editable && settings.mode === "structure";
    async function build(options: Options) {
      const r = await run(undefined, false, options);
      const { graph: g, audit } = r;
      if (
        !r.paths ||
        (preserve &&
          initial.graph.plate &&
          !r.states.some((v, i) => v === "cutout" && g.regions[i].alpha >= 128))
      )
        throw Error("未能保留图案，请调整主体与底板");
      const w = Math.max(width, g.w),
        h = Math.max(height, g.h);
      const svg = documentSVG(r.paths, g.w, g.h, options.color, w, h);
      const score = await validate(svg, r);
      const levels = await reviewScales(svg, r, signal);
      const missing = Math.max(
        audit.lost,
        ...levels
          .filter((x) => x.side >= Math.max(audit.sourceWidth, audit.sourceHeight))
          .map((x) => x.missed),
      );
      const tinyHoles = initial.graph.regions.some((x) => !x.edge && x.alpha < 128 && x.area <= 2);
      const warnings = [
        tinyHoles && Math.max(width, height) < 128 && options.mode !== "silhouette"
          ? "原图含极小透明缺口，请放大核对。"
          : "",
        missing ? "部分原图区域未保留，请核对细节。" : "",
        r.warning ? "孔洞或连通区域数量发生变化，请核对细节。" : "",
        score < 0.93 ? "轮廓与蒙版差异较大，请核对细节。" : "",
        r.joined && !options.gap && options.mode === "structure"
          ? "有相邻色块在单色化后连成一片，可手动分隔。"
          : "",
        audit.details ? "部分细节已沿原图的亚像素边缘保留，请放大核对。" : "",
        audit.fallback && !audit.continuous ? "增强后分区不稳定，已沿用原图分区。" : "",
      ].filter(Boolean);
      const risk = missing * 4 + Number(r.warning) * 2 + Number(score < 0.93) + (1 - score);
      return {
        options,
        svg,
        w,
        h,
        warnings,
        risk,
        summary: {
          mode: options.mode,
          learned: audit.learned,
          geometry: audit.geometry,
          shapes: audit.shapes,
          straight: audit.straight,
          corners: audit.corners,
          details: audit.details,
          originalRegions: audit.originalRegions,
          regions: g.regions.length,
          score,
          missing,
          levels,
        },
      };
    }
    type Candidate = Awaited<ReturnType<typeof build>>;
    async function best(options: Options) {
      const attempts = [options];
      if (options.enhance && options.learn) attempts.push({ ...options, learn: false });
      // A perfect match to block-expanded labels can beat every smooth
      // candidate on IoU alone. Retry fine fitting before giving up scale.
      const fitSmall =
        options.enhance &&
        editable &&
        options.precision &&
        options.geometry !== false &&
        Math.max(width, height) < 512;
      if (fitSmall) {
        attempts.push({ ...options, learn: false, precision: options.precision === 1 ? 2 : 1 });
      } else {
        if (options.geometry !== false && options.precision)
          attempts.push({ ...options, geometry: false });
        if (options.enhance && editable) attempts.push({ ...options, enhance: false });
      }
      let candidate: Candidate | undefined, failure;
      for (const opt of attempts) {
        try {
          const out = await build(opt);
          if (!candidate || out.risk < candidate.risk) candidate = out;
          if (candidate.risk < 0.1) break;
        } catch (e) {
          signal.throwIfAborted();
          failure = e;
        }
      }
      if (!candidate) throw failure;
      if (
        candidate.summary.score < 0.7 ||
        candidate.summary.missing > Math.max(1, initial.audit.landmarks.length * 0.25)
      )
        throw Error("轮廓与原图差异过大，请手动核对分区。");
      return candidate;
    }
    let primary = await best({ ...settings });
    let alternate: Candidate | undefined;
    if (preserve && initial.graph.plate) {
      alternate = await best({ ...settings, mode: "subject" }).catch(() => {
        signal.throwIfAborted();
        return undefined;
      });
      if (alternate && primary.risk > alternate.risk + 0.1)
        [primary, alternate] = [alternate, primary];
    }
    if (input.sharePreview) {
      for (let pass = 0; pass < 2; pass++) {
        const candidates = alternate ? [primary, alternate] : [primary];
        try {
          const verdict = await ask({
            review: true,
            regions: [],
            analysis: { candidates: candidates.map((x) => x.summary) },
            preview: await comparison(
              file,
              initial,
              candidates.map((x) => x.svg),
            ),
          });
          if (verdict.index === 2 && alternate && alternate.risk <= primary.risk + 0.1)
            [primary, alternate] = [alternate, primary];
          if (verdict.decision === "accept") break;
          if (verdict.decision === "retry" && !pass && editable && primary.options.precision) {
            const fixes: Record<string, Partial<Options>> = {
              source: { enhance: false, learn: false },
              learn: { enhance: true, learn: true },
              smooth: { precision: 2, geometry: true },
              detail: { precision: 1, geometry: true },
            };
            const retry = await best({
              ...primary.options,
              ...(fixes[verdict.repair] ?? fixes.smooth),
            });
            if (retry.risk <= primary.risk + 0.1 && retry.svg !== primary.svg) {
              primary = retry;
              continue;
            }
          }
          primary.warnings.push(verdict.note || "视觉复核存在不确定区域，请对照原图。");
        } catch {
          signal.throwIfAborted();
          primary.warnings.push("视觉复核暂不可用，已完成本地检查。");
        }
        break;
      }
    }
    async function save(c: Candidate): Promise<Variant> {
      const { options: o, w, h, summary } = c;
      const scale = o.format === "svg" ? 1 : o.scale;
      const blob = await encode(c.svg, o.format, w * scale, h * scale, 0.95);
      signal.throwIfAborted();
      const info = [
        o.format.toUpperCase(),
        w * scale + " × " + h * scale,
        o.color,
        "透明画布",
        summary.learned ? "本地学习放大" : o.enhance ? "常规增强" : "",
        summary.geometry ? "几何拟合" : "",
      ]
        .filter(Boolean)
        .join(" · ");
      return { output: await saveFile(blob), settings: o, info, warning: c.warnings.join(" ") };
    }
    Object.assign(card, await save(primary));
    if (alternate)
      card.alternate = await save(alternate).catch(() => {
        signal.throwIfAborted();
        return undefined;
      });
    return reply(
      card.alternate
        ? "已生成两种单色方案，可切换查看底板和标记。"
        : "已生成单色描摹结果。可以继续告诉我改哪里。",
    );
  } catch (e) {
    signal.throwIfAborted();
    return reply(
      "这次未生成文件。" +
        (e instanceof Error ? e.message : "请检查原图。") +
        " 可以重试或手动调整。",
    );
  } finally {
    task.terminate();
  }
}
