import { openResult, type Settings } from "@/vector/open";
import { useState } from "react";
import { useAui, useAuiState } from "@assistant-ui/react";
import { ArrowDownToLine, Check, ExternalLink, RotateCcw } from "lucide-react";

type Candidate = {
  raster?: string;
  id: string;
  name: string;
  caption?: string;
  regions?: { id: string; role: string; original: string; current: string }[];
  regionSheet?: string;
  regionAspect?: number;
  regionLimit?: string;
  thumb: string;
  assessment?: { match: string; brand?: string; color?: string; note?: string };
  form?: string;
  layout?: string;
  origins: { label: string; url?: string; official?: boolean }[];
  formats: string[];
  width?: number;
  color?: string;
  reason?: string;
  transparent: boolean;
  embedded: boolean;
  exportFormats: string;
  gaps: string[];
  notes: string[];
  edits: string[];
  format: string;
};
export type Results = {
  sessionId?: string;
  vectorRequest?: { id: string; settings: Settings };
  revision: string;
  readOnly?: boolean;
  canRetry?: boolean;
  hasProcess?: boolean;
  board?: keyof typeof boards;
  query: Record<string, string>;
  items: Candidate[];
  selected?: string;
  pending?: string;
  preview?: string;
  warnings: string[];
  trace?: {
    name: string;
    status: string;
    detail?: string;
    parseWarnings?: string[];
    failures?: { url: string; stage: string; status?: number; reason: string; ms: number }[];
    term?: string;
    ms?: number;
    requests?: number;
    pages?: number;
    related?: number;
    files?: number;
    reviewed?: number;
    rejected?: number;
    added?: number;
  }[];
  download?: { name: string; href: string };
};
const layouts = ["横版", "竖版", "方形"];
const filters = [
  ["form", "构成", "纯图形", "纯文字", "图文组合"],
  ["layout", "布局", ...layouts],
  ["color", "颜色", "#ffffff", "#000000"],
  ["format", "格式", "svg", "png", "jpg", "webp"],
  ["source", "来源", "内部库", "外部网站"],
];
const names: Record<string, string> = { "#ffffff": "白色", "#000000": "黑色", transparent: "透明" };
const boards = {
  浅色: "#ffffff",
  深色: "#23262d",
  透明背景: "repeating-conic-gradient(#e0e3e8 0% 25%, #fff 0% 50%) 0 0/18px 18px",
};
const png = (data: string) => "data:image/png;base64," + data;
const button =
  "inline-flex items-center justify-center gap-1.5 rounded-lg border px-3 py-2 text-xs font-medium enabled:cursor-pointer enabled:hover:bg-muted disabled:opacity-50";

function shortDifference(line: string) {
  if (line.endsWith("，仅可保留原色")) return "仅可保留原色";
  if (line.endsWith("，无纯矢量路径，建议 PNG")) return "无矢量版，建议 PNG";
  return line.replace(/^.+，需要(纯文字|纯图形|图文组合|横版|竖版|方形)$/, "不符合「$1」要求");
}

function RegionEditor({
  item,
  apply,
}: {
  item: Candidate;
  apply: (values: Record<string, string | null>) => void;
}) {
  const [changes, setChanges] = useState<Record<string, string | null>>({});
  const list = item.regions || [];
  const cols = Math.min(5, list.length),
    rows = Math.ceil(list.length / cols);
  function set(id: string, value: string | null) {
    setChanges((old) => ({ ...old, [id]: value }));
  }
  return (
    <details className="rounded-lg border text-xs">
      <summary className="cursor-pointer px-3 py-2 font-medium">
        编辑 SVG 区域 · {list.length}
      </summary>
      <div className="max-h-72 overflow-y-auto px-3">
        {list.map((r, i) => {
          const v = r.id in changes ? (changes[r.id] ?? r.original) : r.current;
          const hidden = v === "hidden";
          return (
            <div key={r.id} className="flex flex-wrap items-center gap-2 border-t py-2">
              {item.regionSheet && (
                <div className="grid size-12 place-items-center rounded bg-neutral-100">
                  <span
                    role="img"
                    aria-label={r.role + " 高亮位置"}
                    style={{
                      aspectRatio: item.regionAspect,
                      width: (item.regionAspect || 1) >= 1 ? "100%" : undefined,
                      height: (item.regionAspect || 1) < 1 ? "100%" : undefined,
                      backgroundImage: "url(" + png(item.regionSheet) + ")",
                      backgroundSize: cols * 100 + "% " + rows * 100 + "%",
                      backgroundPosition:
                        ((i % cols) / Math.max(1, cols - 1)) * 100 +
                        "% " +
                        (Math.floor(i / cols) / Math.max(1, rows - 1)) * 100 +
                        "%",
                    }}
                  />
                </div>
              )}
              <div className="min-w-20 flex-1 break-words">
                <div>
                  {r.id} · {r.role}
                </div>
                <div className="mt-0.5 font-mono text-muted-foreground">
                  {hidden ? "已隐藏" : v.toUpperCase()}
                </div>
              </div>
              <input
                aria-label={r.id + " 颜色"}
                type="color"
                value={hidden ? r.original : v}
                className="size-7 cursor-pointer rounded border"
                onChange={(e) => set(r.id, e.target.value)}
              />
              <button
                type="button"
                className="cursor-pointer px-1 py-2 hover:underline"
                onClick={() =>
                  set(r.id, hidden ? (r.current === "hidden" ? null : r.current) : "hidden")
                }
              >
                {hidden ? "显示" : "隐藏"}
              </button>
              <button
                type="button"
                className="cursor-pointer px-1 py-2 hover:underline"
                onClick={() => set(r.id, null)}
              >
                原色
              </button>
            </div>
          );
        })}
      </div>
      <div className="flex items-center justify-between gap-2 border-t p-2">
        <span className="text-muted-foreground">
          {item.regionSheet ? "红色标出对应区域" : "可单独修改填充颜色"}
        </span>
        <button
          type="button"
          className={button}
          disabled={!Object.keys(changes).length}
          onClick={() => apply(changes)}
        >
          应用修改
        </button>
      </div>
    </details>
  );
}

export function LogoResults({ result }: { result: Results }) {
  const aui = useAui();
  const latest = useAuiState((s) => s.message.isLast);
  const running = useAuiState((s) => s.thread.isRunning);
  const active = latest && !running && !result.readOnly;
  const { query: q, items, selected, pending, preview, download } = result;
  const [board, setBoard] = useState<keyof typeof boards>(
    result.board ??
      (q.dark || q.color === "#ffffff" || items.some((x) => x.color === "#ffffff")
        ? "深色"
        : "浅色"),
  );
  const [draft, setDraft] = useState<Record<string, string>>({});
  const applied = (key: string) => {
    if (key === "layout" && !layouts.includes(q[key])) return "";
    return q[key] || (key === "source" && q.site ? "site" : "");
  };
  const changes = filters.filter(([key]) => key in draft && draft[key] !== applied(key));
  const canChoose = active && items.some((item) => item.id !== selected || !download);
  const dirty = canChoose && changes.length > 0;
  const labelOf = (title: string, value: string) =>
    !value ? title + "不限" : value === "site" ? "指定站点" : names[value] || value.toUpperCase();

  function submit() {
    if (!dirty) return;
    const label = changes
      .map(([key, title]) => title + " · " + labelOf(title, draft[key]))
      .join("，");
    const values = Object.fromEntries(changes.map(([key]) => [key, draft[key]]));
    send(label, { type: "filters", values });
    setDraft({});
  }
  function send(label: string, action: Record<string, unknown>) {
    aui.thread().append({
      role: "user",
      content: [{ type: "text", text: label }],
      metadata: { custom: { action: { ...action, revision: result.revision } } },
    });
  }
  return (
    <section
      data-logo-revision={result.readOnly ? undefined : result.revision}
      aria-label="Logo 搜索结果"
      className="my-4 space-y-3 text-sm leading-normal"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 font-semibold">
          {result.readOnly ? "处理结果" : q.originalName || q.brand}
          <span className="text-muted-foreground text-xs font-normal">{items.length} 个版本</span>
        </div>
        {items.length > 0 && (
          <div
            role="group"
            aria-label="预览画布"
            title="仅切换预览，不改变下载文件的背景"
            className="flex rounded-lg bg-muted p-0.5"
          >
            {(Object.keys(boards) as (keyof typeof boards)[]).map((key) => (
              <button
                key={key}
                aria-pressed={key === board}
                onClick={() => setBoard(key)}
                className="cursor-pointer rounded-md px-2 py-1 text-xs aria-pressed:bg-background aria-pressed:shadow-sm"
              >
                {key}
              </button>
            ))}
          </div>
        )}
      </div>
      {!result.hasProcess && !!result.trace?.length && (
        <details className="text-xs text-muted-foreground">
          <summary className="cursor-pointer">处理过程 · 历史记录</summary>
          {result.trace.map((step, i) => (
            <p className="mt-2" key={i}>
              {step.name} ·{" "}
              {step.status === "skipped"
                ? "未执行"
                : step.status === "failed"
                  ? "未完成"
                  : step.added == null
                    ? "已处理"
                    : "新增 " + step.added + " 个候选"}
            </p>
          ))}
          <p className="mt-2">本轮展示 {items.length} 个版本</p>
        </details>
      )}
      {q.site && (
        <div className="text-muted-foreground text-xs break-all">
          {q.only ? "仅搜索" : "优先搜索"} {q.site}
        </div>
      )}
      {canChoose && (
        <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="筛选条件">
          {filters.map(([key, title, ...values]) => {
            const current = applied(key);
            const options = current && !values.includes(current) ? [current, ...values] : values;
            return (
              <select
                key={key}
                aria-label={title}
                title={
                  key === "layout" ? "按原图宽高判断，长边比短边最多长 10% 归为方形" : undefined
                }
                value={draft[key] ?? current}
                className="cursor-pointer rounded-md border bg-background px-1.5 py-1.5 text-xs"
                onChange={(e) => setDraft({ ...draft, [key]: e.currentTarget.value })}
              >
                <option value="">{title}不限</option>
                {options.map((value) => (
                  <option key={value} value={value}>
                    {labelOf(title, value)}
                  </option>
                ))}
              </select>
            );
          })}
          {dirty && (
            <div className="ml-auto flex items-center gap-1.5">
              <button className={button} type="button" onClick={() => setDraft({})}>
                取消
              </button>
              <button
                className="cursor-pointer rounded-lg bg-foreground px-3 py-2 text-xs font-medium text-background hover:opacity-85"
                type="button"
                onClick={submit}
              >
                确定
              </button>
            </div>
          )}
        </div>
      )}
      {q.bg && <p className="text-xs text-muted-foreground">导出背景 · {names[q.bg] || q.bg}</p>}
      {(!items.length || !result.trace?.length) && result.warnings.length > 0 && (
        <p role="status" className="text-xs text-amber-700 dark:text-amber-300">
          {result.warnings.join(" · ")}
        </p>
      )}
      {!download && items.length > 0 && items.every((item) => item.gaps.length > 0) && (
        <p role="status" className="text-sm font-medium">
          未找到符合全部条件的 Logo。以下是相近方案。
        </p>
      )}
      <div
        className={
          items.length === 3
            ? "grid gap-3 sm:grid-cols-3"
            : items.length > 1
              ? "grid gap-3 sm:grid-cols-2"
              : "grid gap-3"
        }
      >
        {items.map((c, i) => {
          const chosen = c.id === selected;
          const compare =
            chosen && preview && c.edits.some((edit) => /改色|底形|主体|底色|移除|隐藏/.test(edit));
          return (
            <article
              data-logo-id={c.id}
              key={c.id}
              className="min-w-0 overflow-hidden rounded-xl border"
            >
              <div className="flex h-40 border-b" style={{ background: boards[board] }}>
                {compare && (
                  <figure
                    className="relative min-w-0 flex-1 border-r border-neutral-400/40 p-5"
                    style={{
                      background:
                        board === "深色" && c.color === "#000000" ? boards["浅色"] : undefined,
                    }}
                  >
                    <img
                      className="size-full object-contain"
                      src={png(c.thumb)}
                      alt={c.name + " 原图"}
                    />
                    <figcaption className="absolute bottom-1 left-2 rounded bg-neutral-500/80 px-1 text-[10px] text-white">
                      原图
                    </figcaption>
                  </figure>
                )}
                <figure className="relative min-w-0 flex-1 p-5">
                  <img
                    className="size-full object-contain"
                    src={png(chosen && preview ? preview : c.thumb)}
                    alt={c.name + " 预览"}
                  />
                  {compare && (
                    <figcaption className="absolute right-2 bottom-1 rounded bg-neutral-500/80 px-1 text-[10px] text-white">
                      输出
                    </figcaption>
                  )}
                </figure>
              </div>
              <div className="space-y-2 p-3">
                <div className="flex flex-wrap items-center gap-1.5 font-medium">
                  <span className="text-muted-foreground text-xs">{i + 1}.</span>
                  {c.caption ||
                    [c.form || "构成待核实", c.layout && layouts.includes(c.layout) && c.layout]
                      .filter(Boolean)
                      .join(" · ")}
                  <span className="text-muted-foreground text-xs font-normal">
                    {!c.caption && c.format.toUpperCase()}
                  </span>
                  {chosen && !pending && download && <Check size={15} />}
                </div>
                <div className="text-muted-foreground flex flex-wrap gap-2 text-xs">
                  {c.origins.map((o) =>
                    o.url ? (
                      <a
                        className="inline-flex items-center gap-1 hover:underline"
                        key={o.url}
                        href={o.url}
                        target="_blank"
                        rel="noreferrer"
                      >
                        {o.official && "官方 · "}
                        {o.label}
                        <ExternalLink size={11} />
                      </a>
                    ) : (
                      <span key={o.label}>{o.label}</span>
                    ),
                  )}
                </div>
                {!(chosen && download) && (c.gaps.length > 0 || c.notes.length > 0) && (
                  <p className="text-xs text-amber-700 dark:text-amber-300">
                    {[...c.gaps, ...c.notes].map(shortDifference).join(" · ")}
                  </p>
                )}
                {active && c.raster && result.sessionId && (
                  <button
                    className={button}
                    onClick={() =>
                      openResult(
                        result.sessionId!,
                        c.id,
                        result.revision,
                        c.name,
                        c.raster!,
                        result.vectorRequest?.id === c.id
                          ? result.vectorRequest.settings
                          : { color: q.color, format: q.format },
                      ).catch((e) => window.alert(e.message))
                    }
                  >
                    位图处理 · 描摹 SVG
                  </button>
                )}
                {active && chosen && !pending && !!c.regions?.length && (
                  <RegionEditor
                    key={result.revision}
                    item={c}
                    apply={(values) =>
                      send("修改 SVG 区域 · " + Object.keys(values).join("、"), {
                        type: "regions",
                        id: c.id,
                        values,
                      })
                    }
                  />
                )}
                {active && chosen && c.regionLimit && (
                  <p className="text-xs text-muted-foreground">{c.regionLimit}</p>
                )}
                {!latest && !running && !result.readOnly && (
                  <button
                    className={button}
                    onClick={() => send("继续编辑这个历史版本", { type: "restore", id: c.id })}
                  >
                    继续编辑
                  </button>
                )}
                {active && !dirty && (!chosen || (!download && !pending)) && (
                  <button
                    className={button}
                    onClick={() =>
                      send("选择第 " + (i + 1) + " 个版本", { type: "select", id: c.id })
                    }
                  >
                    {c.gaps.length ? "选择相近方案" : "选择此版本"}
                  </button>
                )}
                {active && !dirty && c.id === pending && (
                  <button
                    className={button}
                    onClick={() => send("接受替代方案", { type: "confirm", id: c.id })}
                  >
                    确认使用 {c.format.toUpperCase()}
                  </button>
                )}
                {chosen && download && (
                  <a
                    download={download.name}
                    href={download.href}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-foreground px-4 py-2 text-xs font-medium text-background hover:opacity-80"
                  >
                    <ArrowDownToLine size={14} />
                    下载 {c.format.toUpperCase()}
                  </a>
                )}
              </div>
            </article>
          );
        })}
      </div>
      {active && !dirty && (
        <div className="flex flex-wrap gap-2">
          {items.length > 1 &&
            items.every((c) => c.origins[0].label === "内部库" && !c.gaps.length) && (
              <button className={button} onClick={() => aui.thread().append("全部下载")}>
                打包下载 ZIP
              </button>
            )}
          {(!items.length ||
            result.canRetry ||
            result.warnings.length > 0 ||
            result.trace?.some((step) => step.parseWarnings?.length)) && (
            <button className={button} onClick={() => aui.thread().append("重试")}>
              <RotateCcw size={12} />
              重试
            </button>
          )}
          {pending && (
            <button className={button} onClick={() => aui.thread().append("取消")}>
              取消
            </button>
          )}
        </div>
      )}
    </section>
  );
}

export function TaskOptions({ options }: { options: { revision: string; labels: string[] } }) {
  const aui = useAui();
  const latest = useAuiState((s) => s.message.isLast);
  const running = useAuiState((s) => s.thread.isRunning);
  if (!latest) return null;
  return (
    <div role="group" aria-label="确认任务" className="my-3 flex flex-wrap gap-2 text-sm">
      {options.labels.map((label) => (
        <button
          key={label}
          type="button"
          className={button}
          disabled={running}
          onClick={() =>
            aui.thread().append({
              role: "user",
              content: [{ type: "text", text: label }],
              metadata: { custom: { action: { type: "decision", revision: options.revision } } },
            })
          }
        >
          {label}
        </button>
      ))}
    </div>
  );
}
