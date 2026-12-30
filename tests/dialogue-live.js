// Opt in explicitly. Never read existing sessions or access live logo sources.
const assert = require('node:assert/strict');
const { createChat } = require('../web/chat');
const { modelIntent } = require('../web/intent');
const client = new (require('openai'))({
  apiKey: process.env.DEEPSEEK_API_KEY,
  baseURL: 'https://api.deepseek.com',
});
const plan = modelIntent(client);
let calls = 0;
const run = createChat({
  providers: () => [],
  ai: { labelRegions: require('../web/intelligence').intelligence(client).labelRegions },
  planner: async (data) => {
    assert(!JSON.stringify(data).includes('"bytes"'));
    const op = await plan(data);
    calls++;
    console.log(data.message, JSON.stringify(op));
    return op;
  },
});
async function ask(message, sessionId = 'live-context', action) {
  let response;
  await run({ body: { message, sessionId, action } }, { json: (r) => (response = r) });
  const panel = response.find((x) => x.type === 'results')?.data;
  const file = response.find((x) => x.type === 'image' || x.type === 'file');
  console.log(response[0].data.slice(0, 95), panel?.query.brand, panel?.query.color, file?.name);
  return { ...panel, file };
}
(async () => {
  const circle = await ask('3chat', 'circle');
  await ask('选择第 2 个版本', 'circle', {
    type: 'select',
    revision: circle.revision,
    id: circle.items[1].id,
  });
  const colors = await ask('底色蓝色，主体橙色，svg', 'circle');
  assert.equal(colors.file?.ext, 'svg');
  assert.ok(!colors.query.bg || colors.query.bg === 'transparent');
  assert.equal(colors.query.regions.r1, '#0066ff');
  assert.equal(colors.query.regions.r2, '#ff8800');
  const edited = await ask('只把圆里面的那几笔换成白色，其余照旧', 'circle');
  assert.equal(edited.query.regions.r2, '#ffffff');
  assert.equal(edited.query.regions.r1, colors.query.regions.r1);
  assert.equal(edited.file?.ext, 'svg');
  const first = await ask('Apple');
  const a = await ask('就沿用眼前这枚，把它染成番茄红，存为矢量文件');
  const b = await ask('能把它刷成雪白的吗？');
  const c = await ask('那就改吧');
  const list = await ask('3chat', 'other');
  const d = await ask('拿排在末尾的那枚，帮我弄成透明底的 PNG', 'other');
  const e = await ask('我想看看它最初没加工过的模样', 'other');
  assert.equal(a.selected, first.selected);
  assert.equal(a.file?.ext, 'svg');
  assert.match(a.query.color, /^#[a-f0-9]{6}$/i);
  assert(!b.file);
  assert.equal(c.query.color, '#ffffff');
  assert.equal(d.selected, list.items.at(-1).id);
  assert.equal(d.query.bg, 'transparent');
  assert.equal(e.selected, d.selected);
  assert(!e.query.bg);
  assert(calls >= 4);
  await ask('3chat SVG', 'new-subject');
  const switched = await ask('claude', 'new-subject');
  assert.equal(switched.query.brand, 'claude');
  assert(!switched.query.format && !switched.file);
  await ask('Apple', 'negative');
  const preview = await ask('先让我瞧瞧换成黑色的样子，暂时别给下载文件', 'negative');
  assert(!preview.file);
  const multiple = await ask('微信 SVG 和 PNG 都要', 'negative');
  assert.equal(multiple.query.brand, 'wechat');
  assert.equal(multiple.file.ext, 'zip');
})().catch((err) => {
  console.error(err.message);
  process.exitCode = 1;
});
