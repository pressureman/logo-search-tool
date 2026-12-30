import { paint, type Graph, type Point, type Stroke } from "./graph";
export const modes = {
  structure: "保留结构",
  all: "整体单色",
  subject: "主体优先",
  holes: "内部镂空",
  reverse: "底板反白",
  silhouette: "实心剪影",
};
export type Mode = keyof typeof modes;
export type State = "solid" | "cutout" | "ignore" | "merge";
export type Change = { at: Point; state: State; to?: Point };
export type Config = {
  mode: Mode;
  gap: boolean;
  enhance: boolean;
  geometry?: boolean;
  learn?: boolean;
  tolerance: number;
  precision: number;
  dust: number;
  changes: Change[];
  strokes: Stroke[];
  morph: number;
  color: string;
};
export const defaults: Config = {
  gap: false,
  mode: "structure",
  enhance: false,
  tolerance: 34,
  precision: 1,
  dust: 0,
  changes: [],
  strokes: [],
  morph: 0,
  color: "#000000",
};
export function locate(g: Graph, [u, v]: Point) {
  return g.labels[
    Math.min(g.h - 1, Math.floor(v * g.h)) * g.w + Math.min(g.w - 1, Math.floor(u * g.w))
  ];
}
export function compose(g: Graph, c: Config) {
  const { regions, w, h, labels } = g;
  const largest = regions.filter((r) => r.role === "图形").sort((a, b) => b.area - a.area)[0];
  const changes = new Map(c.changes.map((a) => [locate(g, a.at), a]));
  const states: State[] = [],
    values = new Uint8Array(regions.length),
    done = new Uint8Array(regions.length);
  function solve(id: number, depth = 0): number {
    if (id < 0) return 0;
    if (done[id] === 2) return values[id];
    if (done[id] || depth > 200) throw Error("区域不能循环合并，请撤销本次操作");
    done[id] = 1;
    const r = regions[id],
      parent = regions[r.parent],
      a = changes.get(id);
    const under = () => solve(r.parent, depth + 1);
    let state: State = "solid";
    if (r.role === "背景" || r.role === "分割线") state = "cutout";
    else if (r.role === "透明") state = c.mode === "silhouette" && !r.edge ? "solid" : "cutout";
    else if (r.area < c.dust) state = "ignore";
    else if (
      g.plate &&
      (c.mode === "structure" || c.mode === "reverse" || c.mode === "subject" || c.mode === "holes")
    ) {
      const base = g.plate.includes(id);
      state = base === (c.mode === "subject") ? "cutout" : "solid";
    } else if (
      c.mode === "subject" &&
      r === largest &&
      regions.some((x) => x.parent === id && x.alpha >= 128)
    )
      state = "cutout";
    else if (c.mode === "reverse" && largest && r !== largest && r.role === "图形")
      state = "cutout";
    else if (!a && r.role === "内部" && parent && c.mode !== "all" && c.mode !== "silhouette") {
      const thin =
        r.area < Math.max(3, (r.bounds[2] - r.bounds[0] + r.bounds[3] - r.bounds[1]) * 0.6);
      const contrast = Math.max(
        ...[1, 3, 5].map((i) =>
          Math.abs(
            parseInt(parent.color.slice(i, i + 2), 16) - parseInt(r.color.slice(i, i + 2), 16),
          ),
        ),
      );
      if (c.mode === "holes") state = "cutout";
      else if (c.mode === "structure" && (contrast < 36 || (thin && contrast < 95)))
        state = "ignore";
      else state = under() ? "cutout" : "solid";
    }
    if (a) state = a.state;
    if (state === "merge" && a?.to && locate(g, a.to) === id) state = "solid";
    states[id] = state;
    const target = a?.to ? locate(g, a.to) : -1;
    values[id] =
      state === "solid"
        ? 1
        : state === "ignore"
          ? under()
          : state === "merge" && target !== id
            ? solve(target, depth + 1)
            : 0;
    done[id] = 2;
    return values[id];
  }
  let joined = 0;
  for (const r of regions) solve(r.id);
  for (const r of regions)
    if (values[r.id] && r.area > 8)
      for (const k in r.neighbors)
        if (
          +k > r.id &&
          values[+k] &&
          regions[+k].area > 8 &&
          r.neighbors[k] > 2 &&
          states[r.id] === "solid" &&
          states[+k] === "solid"
        )
          joined++;
  const mask = Uint8Array.from(labels, (id) => values[id]);
  if (c.gap && joined) {
    for (let i = 0; i < mask.length; i++) {
      const id = labels[i];
      if (!values[id] || states[id] !== "solid") continue;
      for (const j of [i % w ? i - 1 : -1, i - w]) {
        const peer = labels[j];
        if (
          peer !== id &&
          values[peer] &&
          states[peer] === "solid" &&
          regions[peer].area > 8 &&
          regions[id].area > 8
        )
          mask[regions[peer].area > regions[id].area ? j : i] = 0;
      }
    }
  }
  if (c.morph) {
    const src = mask.slice();
    for (let i = w; i < mask.length - w; i++)
      if (i % w && i % w !== w - 1) {
        const count = src[i] + src[i - w] + src[i + w] + src[i - 1] + src[i + 1];
        mask[i] = Number(count >= (c.morph === 1 ? 1 : c.morph === -1 ? 5 : 3));
      }
  }
  for (const s of c.strokes)
    if (s.mode !== "split") paint(mask, w, h, s, Number(s.mode === "draw"));
  return { mask, states, joined };
}
