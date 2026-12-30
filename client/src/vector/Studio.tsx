import { useEffect, useState, useRef, useMemo, type PointerEvent } from "react";
import {
  ArrowDownToLine,
  Undo2,
  Redo2,
  RotateCcw,
  X,
  ImagePlus,
  ScanLine,
  ChevronRight,
} from "lucide-react";
import { openBitmap, type Source } from "./open";
import { defaults, modes, locate, type Config, type State, type Mode } from "./mono";
import { type Point, type Stroke } from "./graph";
import { documentSVG } from "./svg";
import { type Result, validate, layer, download } from "./render";
import { describeRegions, metrics, reviewScales } from "./vision";
import "./studio.css";

export function VectorHost() {
  const [source, set] = useState<Source & { keyId: number }>();
  const id = useRef(0);
  useEffect(() => {
    const open = (e: Event) => set({ ...(e as CustomEvent<Source>).detail, keyId: ++id.current });
    window.addEventListener("logo:bitmap", open);
    return () => {
      window.removeEventListener("logo:bitmap", open);
    };
  }, []);
  return source ? <Studio key={source.keyId} {...source} close={() => set(undefined)} /> : null;
}
const titles = { solid: "实色", cutout: "镂空", ignore: "忽略", merge: "合并" };
type Tool = "select" | "pan" | Stroke["mode"];
const tools: Record<Tool, string> = {
  select: "点选",
  pan: "平移",
  draw: "画笔",
  erase: "橡皮",
  split: "分割",
};
function Studio({ file, settings, close }: Source & { close: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const original = useRef<HTMLImageElement>(null);
  const pendingAI = useRef(0);
  const [history, setHistory] = useState<Config[]>([
    {
      ...defaults,
      ...settings,
      mode: settings?.mode ?? defaults.mode,
      precision: settings?.precision ?? defaults.precision,
      enhance: !!settings?.enhance,
      color:
        settings?.color && /^#[0-9a-f]{6}$/i.test(settings.color) ? settings.color : defaults.color,
    },
  ]);
  const [cursor, move] = useState(0),
    c = history[cursor];
  const [format, setFormat] = useState(
      ["svg", "png", "webp"].includes(settings?.format || "") ? settings!.format! : "svg",
    ),
    [scale, setScale] = useState(settings?.scale || 1),
    [quality, setQuality] = useState(0.95);
  const [size, resize] = useState([0, 0]),
    [result, show] = useState<Result>(),
    [selected, select] = useState<number[]>([]),
    [multi, setMulti] = useState(false);
  const [completed, mark] = useState("");
  const [detailWarning, setDetailWarning] = useState(false);
  const [busy, wait] = useState(true),
    [error, fail] = useState(""),
    [score, check] = useState(0);
  const [tool, setTool] = useState<Tool>("select"),
    [brush, setBrush] = useState(9),
    [zoom, magnify] = useState(1),
    [pan, slide] = useState([0, 0]),
    [board, setBoard] = useState("透明"),
    [view, setView] = useState("对照");
  const [filter, search] = useState(""),
    [limit, more] = useState(80);
  const [instruction, say] = useState(""),
    [note, inform] = useState(""),
    [asking, ask] = useState(false);
  const turns = useRef<string[]>([]),
    worker = useRef<Worker | null>(null),
    version = useRef(0),
    gesture = useRef<{ points: Point[]; start: number[] } | null>(null);
  const [line, draw] = useState<Point[]>([]),
    [run, restart] = useState(0);
  const change = (patch: Partial<Config>) => {
    pendingAI.current++;
    setHistory([...history.slice(0, cursor + 1), { ...c, ...patch }].slice(-65));
    move(Math.min(cursor + 1, 64));
    fail("");
  };
  useEffect(() => {
    dialog.current?.showModal();
    return () => {
      worker.current?.terminate();
    };
  }, [file]);
  const key = JSON.stringify({ ...c, color: undefined });
  useEffect(() => {
    const id = ++version.current;
    const timer = setTimeout(() => {
      if (id !== version.current) return;
      wait(true);
      fail("");
      check(0);
      const first = !worker.current;
      const task = (worker.current ??= new Worker(
        new URL("./processor.worker.ts", import.meta.url),
        { type: "module" },
      ));
      task.onmessage = ({ data }) => {
        if (data.id !== version.current) return;
        wait(false);
        if (data.error) {
          fail(data.error);
          return;
        }
        if (data.width) resize([data.width, data.height]);
        select((old) => old.filter((i) => data.graph.regions[i]));
        mark(key);
        show(data);
      };
      task.onerror = (e) => {
        fail(e.message || "处理器启动失败，请重新导入");
        wait(false);
        task.terminate();
        worker.current = null;
      };
      task.postMessage({ id, config: JSON.parse(key), file: first ? file : undefined });
    }, 80);
    return () => clearTimeout(timer);
  }, [key, file, run]);
  const g = result?.graph;
  const outputWidth = Math.max(size[0], g?.w || 0),
    outputHeight = Math.max(size[1], g?.h || 0);
  const svg = useMemo(
    () =>
      result?.paths
        ? documentSVG(
            result.paths,
            result.graph.w,
            result.graph.h,
            c.color,
            outputWidth,
            outputHeight,
          )
        : "",
    [result, c.color, outputWidth, outputHeight],
  );
  const preview = useRef<HTMLImageElement>(null);
  useEffect(() => {
    if (!original.current) return;
    const url = URL.createObjectURL(file);
    original.current.src = url;
    return () => URL.revokeObjectURL(url);
  }, [file, view, g]);
  useEffect(() => {
    if (!svg || !result || busy || completed !== key) return;
    const controller = new AbortController();
    const url = URL.createObjectURL(new Blob([svg], { type: "image/svg+xml" }));
    if (preview.current) preview.current.src = url;
    validate(svg, result)
      .then(async (n) => {
        const levels = await reviewScales(svg, result, controller.signal);
        if (controller.signal.aborted) return;
        const side = Math.max(result.audit.sourceWidth, result.audit.sourceHeight);
        setDetailWarning(levels.some((x) => x.side >= side && x.missed > 0));
        check(n);
      })
      .catch((e) => {
        if (!controller.signal.aborted) fail(e.message);
      });
    return () => {
      controller.abort();
      URL.revokeObjectURL(url);
    };
  }, [svg, result, busy, view, completed, key]);
  const overlay = useMemo(
    () => (result && selected.length ? layer(result, new Set(selected)) : undefined),
    [result, selected],
  );
  const mask = useMemo(
    () => (result && view === "蒙版" ? layer(result) : undefined),
    [view, result],
  );
  const regions = useMemo(
    () =>
      g?.regions
        .slice()
        .sort((a, b) => b.area - a.area)
        .filter((r) => !filter || [r.id + 1, r.color, r.role].join(" ").includes(filter)) || [],
    [g, filter],
  );
  function choose(id: number, add = false) {
    select((old) =>
      add || multi ? (old.includes(id) ? old.filter((x) => x !== id) : [...old, id]) : [id],
    );
  }
  const coord = (e: PointerEvent): Point => {
    const box = e.currentTarget.getBoundingClientRect();
    return [
      Math.min(0.999999, Math.max(0, (e.clientX - box.left) / box.width)),
      Math.min(0.999999, Math.max(0, (e.clientY - box.top) / box.height)),
    ];
  };
  function begin(e: PointerEvent) {
    if (!g || busy || asking) return;
    const p = coord(e);
    if (tool === "select") {
      choose(g.labels[Math.floor(p[1] * g.h) * g.w + Math.floor(p[0] * g.w)], e.shiftKey);
      return;
    }
    e.currentTarget.setPointerCapture(e.pointerId);
    gesture.current = { points: [p], start: [e.clientX - pan[0], e.clientY - pan[1]] };
  }
  function drag(e: PointerEvent) {
    if (!gesture.current) return;
    const { points, start } = gesture.current;
    if (tool === "pan") slide([e.clientX - start[0], e.clientY - start[1]]);
    else {
      points.push(coord(e));
      draw([...points]);
    }
  }
  function end() {
    if (gesture.current && g && tool !== "pan" && tool !== "select") {
      change({
        strokes: [...c.strokes, { mode: tool, points: gesture.current.points, size: brush / g.w }],
      });
      if (tool === "split") select([]);
    }
    gesture.current = null;
    draw([]);
  }
  // Coordinate anchors let edits survive relabelling after tolerance changes.
  const anchors = useMemo(() => {
    const map = new Map<number, Point>();
    if (g) for (const r of g.regions) map.set(r.id, r.at);
    return map;
  }, [g]);
  function apply(state: State) {
    if (!g) return;
    const ids = state === "merge" ? selected.slice(1) : selected;
    change({
      changes: [
        ...c.changes.filter((a) => !ids.includes(locate(g, a.at))),
        ...ids.map((id) => ({
          at: anchors.get(id)!,
          state,
          to: state === "merge" ? anchors.get(selected[0]) : undefined,
        })),
      ],
    });
  }
  async function plan() {
    if (!instruction.trim() || !g || !result || busy) return;
    const request = ++pendingAI.current;
    ask(true);
    inform("");
    try {
      const resp = await fetch("/chat/vector-plan", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          message: instruction,
          history: turns.current,
          current: { ...c, changes: undefined, strokes: undefined, format, scale },
          analysis: metrics(result, size[0], size[1]),
          regions: describeRegions(result, selected),
        }),
      });
      if (!resp.ok) throw Error("DeepSeek 暂不可用，可继续手动处理");
      const { format: f, scale: s, note: n, changes, ...patch } = await resp.json();
      if (pendingAI.current !== request) {
        inform("参数已更新，未套用旧建议");
        return;
      }
      if (f) setFormat(f);
      if (s) setScale(s);
      if (changes.length)
        patch.changes = [
          ...c.changes.filter(
            (a) => !changes.some((x: { id: number }) => x.id === locate(g, a.at) + 1),
          ),
          ...changes.map((a: { id: number; state: State }) => ({
            at: anchors.get(a.id - 1),
            state: a.state,
          })),
        ];
      if (Object.keys(patch).length) {
        select([]);
        change(patch);
      }
      turns.current = [...turns.current, instruction].slice(-5);
      say("");
      inform(n || "已更新参数，请检查预览");
    } catch (e) {
      inform((e as Error).message);
    } finally {
      ask(false);
    }
  }
  const region = selected.length ? g?.regions[selected[0]] : undefined;
  const a = result?.analysis;
  const ambiguity = g?.regions.filter((r) => r.uncertain).length;
  const suggestion = g?.regions.some((r) => r.role === "内部")
    ? "内部色块可能需要镂空，可对比主体优先与底板反白。"
    : result?.joined
      ? "相邻色块会合并。可在轮廓与蒙版中启用分隔。"
      : "建议保留结构，核对文字和透明边界。";
  const cancel = () => {
    version.current++;
    worker.current?.terminate();
    worker.current = null;
    wait(false);
    fail("已取消处理");
  };
  return (
    <dialog ref={dialog} className="vx" onCancel={close} aria-label="Logo 位图工作台">
      <header>
        <strong>
          <ScanLine size={19} /> 位图工作台
        </strong>
        <span className="vx-name">{file.name}</span>
        <label className="vx-btn">
          <ImagePlus size={15} />
          替换
          <input
            hidden
            type="file"
            accept=".png,.webp,.bmp,.jpg,.jpeg"
            onChange={(e) => {
              if (e.target.files?.[0]) openBitmap(e.target.files[0]);
            }}
          />
        </label>
        <button
          title="撤销"
          disabled={!cursor}
          onClick={() => {
            pendingAI.current++;
            select([]);
            move(cursor - 1);
          }}
        >
          <Undo2 size={16} />
        </button>
        <button
          title="重做"
          disabled={cursor + 1 >= history.length}
          onClick={() => {
            pendingAI.current++;
            select([]);
            move(cursor + 1);
          }}
        >
          <Redo2 size={16} />
        </button>
        <button
          onClick={() => {
            change(defaults);
            select([]);
            magnify(1);
            slide([0, 0]);
            setFormat("svg");
            setScale(1);
            turns.current = [];
            inform("");
            setQuality(0.95);
            setTool("select");
            setView("对照");
          }}
        >
          <RotateCcw size={14} />
          重置
        </button>
        <button
          className="vx-primary"
          disabled={!score || !svg || busy || !!error || asking || completed !== key}
          onClick={() =>
            download(
              svg,
              format,
              outputWidth * scale,
              outputHeight * scale,
              quality,
              file.name,
            ).catch((e) => inform(e.message))
          }
        >
          <ArrowDownToLine size={15} />
          导出 {format.toUpperCase()}
        </button>
        <button aria-label="关闭工作台" onClick={close}>
          <X size={17} />
        </button>
      </header>
      <section>
        <aside className="vx-left">
          <strong>图形区域 · {g?.regions.length || 0}</strong>
          {g && (
            <small>
              {g.regions.some((r) => r.role === "背景")
                ? "已分离边缘连通背景"
                : a?.clear
                  ? "使用原图透明度"
                  : "背景未确定，可点选后镂空"}
              {ambiguity ? " · " + ambiguity + " 个待核对" : ""}
            </small>
          )}
          <input
            type="search"
            placeholder="编号、颜色或类型"
            value={filter}
            onChange={(e) => search(e.target.value)}
          />
          <div className="vx-row">
            <button aria-pressed={multi} onClick={() => setMulti(!multi)}>
              多选
            </button>
            <button
              disabled={!region}
              onClick={() =>
                select(
                  g!.regions
                    .filter(
                      (r) =>
                        region &&
                        (region.alpha < 128
                          ? r.alpha < 128
                          : r.alpha >= 128 &&
                            [1, 3, 5].every(
                              (i) =>
                                Math.abs(
                                  parseInt(r.color.slice(i, i + 2), 16) -
                                    parseInt(region.color.slice(i, i + 2), 16),
                                ) <= c.tolerance,
                            )),
                    )
                    .map((r) => r.id),
                )
              }
            >
              选同色
            </button>
            <button onClick={() => select([])}>清除</button>
          </div>
          <div className="vx-list">
            {regions.slice(0, limit).map((r) => (
              <button
                key={r.id}
                aria-pressed={selected.includes(r.id)}
                onClick={(e) => choose(r.id, e.shiftKey)}
              >
                <i style={{ background: r.alpha >= 128 ? r.color : undefined }} />
                <span>
                  {r.id + 1} · {r.role}
                  {r.uncertain ? " ?" : ""}
                  <small>
                    {r.alpha >= 128 ? r.color : "透明"} · {r.area} px
                  </small>
                </span>
                <small>{titles[result!.states[r.id]]}</small>
              </button>
            ))}
            {limit < regions.length && <button onClick={() => more(limit + 80)}>显示更多</button>}
          </div>
          <small>
            {region
              ? "已选 " +
                selected.length +
                " 个 · " +
                (region.parent >= 0 ? "外层 " + (region.parent + 1) : "外层未确定") +
                " · 相邻 " +
                Object.keys(region.neighbors)
                  .slice(0, 6)
                  .map((i) => +i + 1)
                  .join("、")
              : "点击任一画布选择区域，Shift 多选"}
          </small>
          <div className="vx-grid">
            {(Object.keys(titles) as State[]).map((s) => (
              <button
                key={s}
                disabled={!region || busy || (s === "merge" && selected.length < 2)}
                onClick={() => apply(s)}
              >
                {titles[s]}
              </button>
            ))}
          </div>
          {region && (
            <button
              disabled={busy}
              onClick={() =>
                change({ changes: c.changes.filter((a) => !selected.includes(locate(g!, a.at))) })
              }
            >
              恢复所选区域
            </button>
          )}
          <small>忽略继承外层，合并跟随首选区域。问号表示需要核对。</small>
        </aside>
        <main>
          <nav>
            {["对照", "原图", "蒙版", "矢量"].map((v) => (
              <button key={v} aria-pressed={view === v} onClick={() => setView(v)}>
                {v}
              </button>
            ))}
            <select aria-label="画布背景" value={board} onChange={(e) => setBoard(e.target.value)}>
              {["透明", "浅色", "深色"].map((v) => (
                <option key={v}>{v}</option>
              ))}
            </select>
            <button onClick={() => magnify(Math.max(0.5, zoom / 1.25))}>−</button>
            <button
              onClick={() => {
                magnify(1);
                slide([0, 0]);
              }}
            >
              {Math.round(zoom * 100)}%
            </button>
            <button onClick={() => magnify(Math.min(20, zoom * 1.25))}>+</button>
          </nav>
          <div className="vx-stage">
            {(view === "对照" ? ["原图", "矢量"] : [view]).map((v) => (
              <div key={v} className="vx-pane" data-board={board}>
                <b>{v === "矢量" ? "描摹预览" : v}</b>
                {g && (
                  <div
                    className="vx-picture"
                    style={{
                      aspectRatio: g.w / g.h,
                      width: "min(92cqw, " + (87 * g.w) / g.h + "cqh)",
                      transform: "translate(" + pan[0] + "px," + pan[1] + "px) scale(" + zoom + ")",
                      cursor: tool === "pan" ? "grab" : "crosshair",
                    }}
                    onPointerDown={begin}
                    onPointerMove={drag}
                    onPointerUp={end}
                    onPointerCancel={() => {
                      gesture.current = null;
                      draw([]);
                    }}
                  >
                    {v === "蒙版" ? (
                      <img draggable={false} src={mask || undefined} alt={v} />
                    ) : v === "原图" ? (
                      <img key="source" draggable={false} ref={original} alt={v} />
                    ) : svg ? (
                      <img key="preview" draggable={false} ref={preview} alt={v} />
                    ) : null}
                    {overlay && <img draggable={false} src={overlay} alt="所选区域" />}
                    {line.length > 0 && (
                      <svg viewBox={"0 0 " + g.w + " " + g.h}>
                        <polyline
                          fill="none"
                          stroke="#3072f6"
                          strokeLinecap="round"
                          strokeWidth={brush}
                          points={line.map((p) => [p[0] * g.w, p[1] * g.h].join(",")).join(" ")}
                        />
                      </svg>
                    )}
                  </div>
                )}
              </div>
            ))}
          </div>
          <nav>
            {(Object.keys(tools) as Tool[]).map((t) => (
              <button key={t} aria-pressed={tool === t} onClick={() => setTool(t)}>
                {tools[t]}
              </button>
            ))}
            {!["select", "pan"].includes(tool) && (
              <label>
                笔宽 {brush}
                <input
                  type="range"
                  min="1"
                  max="60"
                  value={brush}
                  onChange={(e) => setBrush(+e.target.value)}
                />
              </label>
            )}
          </nav>
          <div className="vx-status" role="status">
            {busy ? (
              <>
                <span>分析与描摹中…</span>
                <button onClick={cancel}>取消</button>
              </>
            ) : error ? (
              <>
                {error}
                <button onClick={() => restart(run + 1)}>重试</button>
              </>
            ) : !svg ? (
              "蒙版为空，请调整区域或撤销。"
            ) : (
              <>
                {score ? "蒙版重合度 " + (score * 100).toFixed(1) + "%" : "核对轮廓中…"} ·{" "}
                {result?.warning
                  ? "孔洞或连通数量有变化，请核对轮廓"
                  : result?.joined
                    ? c.gap
                      ? "已新增透明分隔，请核对轮廓"
                      : result.joined + " 处相邻实色可能连成一片"
                    : "请核对孔洞和文字"}
                {tool === "split" ? " · 分割线会形成透明间隙" : ""}
              </>
            )}
          </div>
        </main>
        <aside className="vx-right">
          <strong>单色描摹</strong>
          <small>
            {size[0]} × {size[1]} · {(file.size / 1024).toFixed(1)} KB ·{" "}
            {a?.clear ? "含透明区域" : "不透明"}
          </small>
          {a && (
            <small>
              边缘对比 {a.edge} / 255 · {a.colors} 个色组 ·{" "}
              {a.noise > 0.04 ? "噪点偏多" : "噪点较少"}
              <br />
              {Math.max(...size) > 2048 ? "按长边 2048 采样。" : ""}
              {Math.min(...size) < 65 || a.edge < 48
                ? c.enhance
                  ? "小图增强后请核对轮廓和细线。"
                  : "细节有限，可尝试增强，无法保证精确还原。"
                : suggestion}
            </small>
          )}
          {g?.plate && (
            <small>检测到底板和对比图案。保留结构会镂空标记，主体优先只提取标记。</small>
          )}
          {(!!result?.audit.lost || detailWarning) && (
            <small>部分原图区域发生变化，请核对细节。</small>
          )}
          {result?.audit.fallback && (
            <small>
              {result.audit.continuous
                ? "已保留原图分区并重建亚像素边缘。"
                : "增强后部分区域合并，已保留原图分区。"}
            </small>
          )}
          {result?.audit.geometry && (
            <small>
              已拟合平滑轮廓
              {result.audit.straight ? " · 直线 " + result.audit.straight + " 段" : ""}
              {result.audit.corners ? " · 转角 " + result.audit.corners + " 处" : ""}
              {result.audit.shapes ? " · 规则形状 " + result.audit.shapes + " 个" : ""}
            </small>
          )}
          <div className="vx-grid">
            {(Object.keys(modes) as Mode[]).map((m) => (
              <button key={m} aria-pressed={c.mode === m} onClick={() => change({ mode: m })}>
                {modes[m]}
              </button>
            ))}
          </div>
          <label>
            输出颜色
            <input
              aria-label="输出颜色"
              type="color"
              value={c.color}
              onChange={(e) => change({ color: e.target.value })}
            />
            {c.color}
          </label>
          <label>
            <input
              type="checkbox"
              checked={c.enhance}
              onChange={(e) => {
                select([]);
                change({ enhance: e.target.checked });
              }}
            />
            常规增强 · 插值与去噪
          </label>
          {c.enhance && Math.max(...size) <= 192 && Math.min(...size) >= 16 && (
            <>
              <label>
                <input
                  type="checkbox"
                  checked={!!c.learn}
                  onChange={(e) => {
                    select([]);
                    change({ learn: e.target.checked });
                  }}
                />
                尝试本地学习放大
              </label>
              {c.learn && (
                <small>
                  {result?.audit.learned
                    ? "已应用本图学习的 2 倍细节预测。"
                    : "样本不足或误差未改善，使用常规增强。"}
                </small>
              )}
            </>
          )}
          <label>
            分割容差 {c.tolerance}
            <input
              aria-label="分割容差"
              type="range"
              min="2"
              max="125"
              value={c.tolerance}
              onChange={(e) => {
                select([]);
                change({ tolerance: +e.target.value });
              }}
            />
          </label>
          <details>
            <summary>轮廓与蒙版</summary>
            <label>
              自动几何拟合
              <input
                type="checkbox"
                checked={c.geometry !== false}
                disabled={!c.precision}
                onChange={(e) => change({ geometry: e.target.checked })}
              />
            </label>
            <label>
              分开相邻实色
              <input
                type="checkbox"
                checked={!!c.gap}
                onChange={(e) => change({ gap: e.target.checked })}
              />
            </label>
            <small>开启后会新增约 1 像素透明间隙，改变原有轮廓。</small>
            <label>
              路径
              <select value={c.precision} onChange={(e) => change({ precision: +e.target.value })}>
                <option value="1">保真曲线</option>
                <option value="2">平滑曲线</option>
                <option value="0">简化折线</option>
              </select>
            </label>
            <label>
              去杂点 {c.dust}
              <input
                type="range"
                min="0"
                max="80"
                value={c.dust}
                onChange={(e) => change({ dust: +e.target.value })}
              />
            </label>
            <label>
              边界
              <select value={c.morph} onChange={(e) => change({ morph: +e.target.value })}>
                <option value="0">保持</option>
                <option value="1">膨胀</option>
                <option value="-1">腐蚀</option>
                <option value="2">平滑</option>
              </select>
            </label>
            <button
              onClick={() => {
                change({ changes: [], strokes: [] });
                select([]);
              }}
            >
              清除手动修改
            </button>
          </details>
          <hr />
          <strong>导出设置</strong>
          <div className="vx-row">
            {["svg", "png", "webp"].map((f) => (
              <button
                key={f}
                aria-pressed={format === f}
                onClick={() => {
                  pendingAI.current++;
                  setFormat(f);
                }}
              >
                {f.toUpperCase()}
              </button>
            ))}
          </div>
          {format !== "svg" && (
            <label>
              等比尺寸
              <select value={scale} onChange={(e) => setScale(+e.target.value)}>
                {[1, 2, 4].map((x) => (
                  <option key={x} value={x}>
                    {x}× · {outputWidth * x} px
                  </option>
                ))}
              </select>
            </label>
          )}
          {format === "webp" && (
            <label>
              质量 {Math.round(100 * quality)}
              <input
                type="range"
                min=".1"
                max="1"
                step=".01"
                value={quality}
                onChange={(e) => setQuality(+e.target.value)}
              />
            </label>
          )}
          <hr />
          <strong>用文字调整</strong>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void plan();
            }}
          >
            <textarea
              aria-label="图片处理要求"
              placeholder="例如，改成蓝色，保留孔洞，导出两倍 PNG"
              maxLength={800}
              value={instruction}
              onChange={(e) => say(e.target.value)}
            />
            <button disabled={asking || busy || !instruction.trim() || !g}>
              {asking ? "分析中…" : "应用要求"}
              <ChevronRight size={14} />
            </button>
          </form>
          {note && <p>{note}</p>}
          <small>
            图片在浏览器处理。点击应用时仅向 DeepSeek 提交文字、区域属性和参数，不发送原图。
          </small>
        </aside>
      </section>
    </dialog>
  );
}
