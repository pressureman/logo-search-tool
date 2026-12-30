const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const ts = require('../../client/node_modules/typescript');
const sharp = require('sharp');
require.extensions['.ts'] = (m, f) =>
  m._compile(
    ts.transpile(fs.readFileSync(f, 'utf8'), {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.CommonJS,
    }),
    f,
  );
const { analyze, restore } = require('../../client/src/vector/restore.ts');
const { segment } = require('../../client/src/vector/graph.ts');
const { compose, defaults } = require('../../client/src/vector/mono.ts');
const { documentSVG } = require('../../client/src/vector/svg.ts');
function frame(w, h, color) {
  const data = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < w * h; i++) data.set(color(i % w, Math.floor(i / w)), i * 4);
  return { data, w, h };
}
const white = [255, 255, 255, 255],
  black = [0, 0, 0, 255],
  clear = [0, 0, 0, 0];
const nested = frame(32, 32, (x, y) => {
  const d = Math.max(Math.abs(x - 16), Math.abs(y - 16));
  return d > 13 ? white : d > 8 ? black : d > 3 ? white : black;
});
test('基础分析不会覆盖原图，低对比图与锐利图可区分', () => {
  const copy = structuredClone(nested);
  assert(analyze(nested).edge > analyze(frame(32, 32, (x) => [x, x, x, 255])).edge);
  assert.equal(restore(nested, false), nested);
  assert.deepEqual(nested, copy);
});
test('外背景与内同色独立，记录面积、包含关系和对称共享边界', () => {
  const g = segment(nested, 34),
    r = g.regions;
  assert.deepEqual(
    r.map((x) => x.parent),
    [-1, 0, 1, 2],
  );
  assert.equal(r[0].color, r[2].color);
  assert.equal(r[0].role, '背景');
  assert.equal(r[0].neighbors[1], 108);
  assert.equal(r[1].neighbors[0], 108);
  assert.equal(
    r.reduce((n, x) => n + x.area, 0),
    1024,
  );
  assert.deepEqual([...compose(g, defaults).states], ['cutout', 'solid', 'cutout', 'solid']);
});
test('忽略继承外层，镂空清除，合并跟随指定区域，循环合并拒绝', () => {
  const g = segment(nested, 34),
    at = (i) => g.regions[i].at;
  const read = (state, to) =>
    compose(g, { ...defaults, changes: [{ at: at(2), state, to }] }).mask[16 * 32 + 10];
  assert.equal(read('ignore'), 1);
  assert.equal(read('cutout'), 0);
  assert.equal(read('merge', at(0)), 0);
  assert.equal(read('merge', at(1)), 1);
  assert.throws(
    () =>
      compose(g, {
        ...defaults,
        changes: [
          { at: at(0), state: 'merge', to: at(1) },
          { at: at(1), state: 'merge', to: at(0) },
        ],
      }),
    /循环/,
  );
});
test('渐变连续，透明孔洞和一像素线默认保留，剪影允许填孔', () => {
  const g = segment(
    frame(64, 64, (x, y) =>
      x > 5 && x < 58 && y > 5 && y < 58 && !(x > 6 && x < 57 && y > 6 && y < 57)
        ? [x * 4, 30, 80, 255]
        : clear,
    ),
    34,
  );
  assert.equal(g.regions.length, 3);
  const mask = compose(g, defaults).mask;
  assert.equal(mask[32 * 64 + 6], 1);
  assert.equal(mask[32 * 64 + 32], 0);
  assert.equal(compose(g, { ...defaults, mode: 'silhouette' }).mask[32 * 64 + 32], 1);
});
test('相邻实色粘连提示，间隙须主动开启，手绘分割后两边独立', () => {
  const img = frame(64, 64, (x, y) =>
    x < 4 || x > 60 || y < 4 || y > 60 ? clear : x < 32 ? black : white,
  );
  const g = segment(img, 34);
  const normal = compose(g, defaults);
  assert.equal(normal.joined, 1);
  assert.equal(normal.mask[32 * 64 + 32], 1);
  assert(
    compose(g, { ...defaults, gap: true }).mask.reduce((n, x) => n + x) <
      normal.mask.reduce((n, x) => n + x),
  );
  const split = segment(img, 34, [
    {
      mode: 'split',
      points: [
        [0.25, 0],
        [0.25, 0.99],
      ],
      size: 1 / 64,
    },
  ]);
  assert.notEqual(split.labels[32 * 64 + 8], split.labels[32 * 64 + 24]);
  const fixed = compose(g, {
    ...defaults,
    strokes: [{ mode: 'erase', points: [[0.25, 0.5]], size: 1 / 64 }],
  });
  assert.equal(fixed.mask[32 * 64 + 16], 0);
  assert.equal(normal.mask[32 * 64 + 16], 1);
});
test('SVG 路径同一份几何可换色，孔洞真实透明', async () => {
  const svg = documentSVG('<path d="M0 0H10V10H0ZM2 2H8V8H2Z"/>', 10, 10, '#123456', 100, 100);
  const rgba = await sharp(Buffer.from(svg)).ensureAlpha().raw().toBuffer();
  assert.equal(rgba.readUInt32BE(0), 0x123456ff);
  assert.equal(rgba[(50 * 100 + 50) * 4 + 3], 0);
  assert.throws(() => documentSVG('<path/>', 10, 10, 'url(#x)', 10, 10));
});
test('跨会话、过期版本、错误候选无法读取，原件逐字节一致', async () => {
  const { createChat } = require('../../web/chat');
  const bytes = await sharp({
    create: { width: 16, height: 16, channels: 4, background: 'transparent' },
  })
    .composite([
      { input: Buffer.from('<svg width="16" height="16"><circle cx="8" cy="8" r="5"/></svg>') },
    ])
    .png()
    .toBuffer();
  const chat = createChat({
    providers: () => [
      {
        name: 'sample',
        run: async () => [{ source: 'Sample', brand: 'example', bytes, verified: true }],
      },
    ],
    planner: async () => ({ kind: 'search', brand: 'example' }),
  });
  async function request(action, owner = 'one', sessionId = 'trace') {
    let data,
      code = 200;
    const res = {
      set() {
        return res;
      },
      type() {
        return res;
      },
      send(v) {
        data = v;
      },
      json(v) {
        data = v;
      },
      status(n) {
        code = n;
        return res;
      },
    };
    await chat(
      { headers: { 'x-logo-owner': owner }, body: { sessionId, message: 'example', action } },
      res,
    );
    return { data, code };
  }
  const panel = (await request()).data.find((x) => x.type === 'results').data;
  const action = { type: 'raster-source', revision: panel.revision, id: panel.items[0].id };
  assert.deepEqual((await request(action)).data, bytes);
  for (const r of [
    await request(action, 'two'),
    await request(action, 'one', 'other'),
    await request({ ...action, revision: 'bad' }),
    await request({ ...action, id: 'bad' }),
  ])
    assert.equal(r.code, 409);
});
test('小尺寸嵌套角色图形中，两眼和瞳孔同色但独立，反白后仍能单眼修正', () => {
  const g = segment(
    frame(64, 64, (x, y) => {
      if (x < 2 || x > 61 || y < 2 || y > 61) return clear;
      for (const cx of [21, 43]) {
        const d = Math.hypot(x - cx, y - 26);
        if (d < 3) return black;
        if (d < 7) return white;
      }
      if (Math.hypot(x - 32, y - 32) <= 22) return [158, 222, 72, 255];
      return [4, 129, 50, 255];
    }),
    34,
  );
  const id = (x) => g.labels[26 * 64 + x];
  const left = g.regions[id(21)],
    right = g.regions[id(43)];
  assert.notEqual(left.id, right.id);
  assert.equal(left.color, right.color);
  assert.equal(left.depth, 4);
  const first = compose(g, { ...defaults, mode: 'subject' });
  assert.equal(first.mask[26 * 64 + 21], 1);
  assert.equal(first.mask[26 * 64 + 25], 0);
  const second = compose(g, {
    ...defaults,
    mode: 'subject',
    changes: [{ at: left.at, state: 'cutout' }],
  });
  assert.equal(second.mask[26 * 64 + 21], 0);
  assert.equal(second.mask[26 * 64 + 43], 1);
});

const { expandCoverage } = require('../../client/src/vector/coverage.ts');
const { straightRuns, connectRuns, alignRuns } = require('../../client/src/vector/segments.ts');

test('只在局部打开斜向缺口，保留独立字腔和一像素笔画', () => {
  const source = Float32Array.from([
    0, 1, 1, 1, 1, 1, 0, 1, 1, 0, 1, 1, 0, 1, 0, 1, 1, 1, 1, 1, 1, 1, 0, 1,
  ]);
  for (const scale of [2, 5, 8, 15]) {
    const a = expandCoverage(source, 8, scale);
    const at = (x, y) =>
      a[Math.floor((y + 0.5) * scale) * 8 * scale + Math.floor((x + 0.5) * scale)];
    assert(a.every((v) => v >= 0 && v <= 1));
    assert(a.some((v) => v > 0 && v < 1));
    for (let i = 0; i < source.length; i++)
      assert.equal(+(at(i % 8, Math.floor(i / 8)) >= 0.5), source[i]);
    assert(at(0.5, 0.5) < 0.5);
    assert(at(4, 1) < 0.5 && at(4, 0) > 0.5 && at(4, 2) > 0.5);
    assert(at(6, 1) < 0.5 && at(7, 1) > 0.5);
  }
});

test('尖角保留两侧交点，短圆角按实测退距拟合，起点不影响直边', () => {
  const scale = 10;
  for (const radius of [0, 12]) {
    const points = [];
    for (let i = 0; i < 4; i++) {
      const angle = ((i - 1) * Math.PI) / 2;
      const center = [
        Math.sign(Math.cos(angle + Math.PI / 4)) * (80 - radius),
        Math.sign(Math.sin(angle + Math.PI / 4)) * (80 - radius),
      ];
      const point = (t) => [center[0] + radius * Math.cos(t), center[1] + radius * Math.sin(t)];
      const a = point(angle);
      for (let j = 160 - 2 * radius; j > 0; j -= 2)
        points.push([a[0] + j * Math.sin(angle), a[1] - j * Math.cos(angle)]);
      if (radius) for (let j = 0; j < 10; j++) points.push(point(angle + (j * Math.PI) / 20));
    }
    const shifted = points.slice(21).concat(points.slice(0, 21));
    const runs = straightRuns(shifted, scale);
    alignRuns(runs, scale);
    const joins = connectRuns(runs, shifted, scale, 0);
    assert.equal(runs.length, 4);
    for (const j of joins) assert(j && Math.abs(j.radius - radius) < 2);
  }
});
