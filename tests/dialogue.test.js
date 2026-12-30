const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const JSZip = require('jszip');
const sharp = require('sharp');
const { createChat } = require('./fixtures/chat');

function chat(options = {}) {
  const handler = createChat({ providers: () => [], ...options });
  return async (message, { owner = 'a', method = 'POST', ...extra } = {}) => {
    let result;
    await handler(
      {
        method,
        headers: { 'x-logo-owner': owner },
        body: { sessionId: 'test', message, ...extra },
      },
      { json: (items) => (result = items) },
    );
    if (method === 'DELETE') return result;
    const data = result.find((x) => x.type === 'results')?.data;
    const file = result.find((x) => x.type === 'image' || x.type === 'file');
    return { ...data, text: result[0].data, file, bytes: file && Buffer.from(file.data, 'base64') };
  };
}
async function foreground(result, color) {
  assert(result.bytes, result.text);
  const pixels = await sharp(result.bytes).ensureAlpha().raw().toBuffer();
  let count = 0;
  for (let i = 0; i < pixels.length; i += 4)
    if (pixels[i + 3] > 200) {
      count++;
      assert.equal(pixels.subarray(i, i + 3).toString('hex'), color);
    }
  assert(count > 0);
}
test('M01–02 原件修改、背景和连续导出', async () => {
  const ask = chat();
  const a = await ask('Apple');
  const b = await ask('改成红色 SVG');
  assert.equal(b.selected, a.selected);
  await foreground(b, 'ff0000');
  assert.equal(b.file.ext, 'svg');
  await ask('换成白色');
  await ask('再给我一份 PNG');
  await ask('1024px');
  await ask('加个黑底');
  const last = await ask('还是透明底吧');
  assert.equal(last.query.bg, 'transparent');
  assert.equal(last.file.ext, 'png');
  assert.equal((await sharp(last.bytes).metadata()).width, 1024);
  await foreground(last, 'ffffff');
});
test('M03–05 多项澄清、历史列表及省略操作', async () => {
  const ask = chat();
  const first = await ask('3chat');
  assert(!(await ask('改成红色')).file);
  assert(!(await ask('左边那个')).file);
  const picked = await ask('第三个');
  assert.equal(picked.selected, first.items[2].id);
  assert.equal(picked.query.color, '#ff0000');
  const svg = await ask('改成 SVG');
  assert.equal(svg.file.ext, 'svg');
  const other = await ask('第一个也这样做');
  assert.equal(other.selected, first.items[0].id);
  assert.equal(other.query.format, 'svg');
  assert.equal(other.query.color, '#ff0000');
});
test('M08、M18 待确认目标保留，旧确认失效', async () => {
  const ask = chat();
  const a = await ask('京东图标 SVG');
  const b = await ask('那要黑色');
  assert.equal(b.pending, a.pending);
  assert.equal(b.query.format, 'svg');
  assert(!b.file);
  const stale = await ask('确认', {
    action: { type: 'confirm', revision: a.revision, id: a.pending },
  });
  assert(!stale.file);
  assert((await ask('确认')).file);
  assert(!(await ask('确认')).file);
});
test('M10 能力询问只记录建议，确认后执行', async () => {
  const ask = chat();
  const orig = await ask('Apple');
  const query = await ask('这个可以改成红色吗？');
  assert(!query.file);
  const yes = await ask('那就改吧');
  assert.equal(yes.selected, orig.selected);
  await foreground(yes, 'ff0000');
  assert(!(await ask('可以')).file);
});
test('M11 透明 JPEG 冲突修正后继续处理', async () => {
  const ask = chat();
  await ask('Apple');
  assert(!(await ask('透明 JPG')).file);
  const ok = await ask('用白底');
  assert.equal(ok.file.ext, 'jpg');
  assert.equal(ok.query.bg, '#ffffff');
});
test('M13–14 撤销、历史分支、原色和原图', async () => {
  const ask = chat();
  const first = await ask('Apple');
  await ask('改成红色');
  await ask('换成蓝色');
  await ask('改成白色');
  assert.equal((await ask('撤销')).query.color, '#0066ff');
  assert.equal((await ask('用之前红色的再做绿色')).query.color, '#00aa55');
  await ask('加白底');
  const plain = await ask('恢复原色');
  assert(!plain.query.color);
  assert.equal(plain.query.bg, '#ffffff');
  const original = await ask('恢复原图');
  assert.equal(original.selected, first.selected);
  assert(!original.query.bg);
});
test('M16 切品牌后按历史引用恢复，跨品牌复用不串来源', async () => {
  const ask = chat();
  const first = await ask('Apple 红色 SVG');
  const next = await ask('微信');
  assert(!next.query.color);
  const restore = await ask('回到刚才的Apple');
  assert.equal(restore.selected, first.selected);
  assert.equal(restore.query.color, '#ff0000');
  const same = await ask('微信也来一个');
  assert.equal(same.query.brand, 'wechat');
  assert.equal(same.query.color, '#ff0000');
});
test('M19–23 跨实例恢复、顺序、幂等、历史选择、删除隔离', async (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'phx-turns-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  let ask = chat({ directory });
  const a = await ask('Apple', { requestId: 'a' });
  const [red, white, svg] = await Promise.all(
    ['改红色', '换白色', '导出 SVG'].map((m, i) => ask(m, { requestId: 'x' + i })),
  );
  assert.equal(red.query.color, '#ff0000');
  assert.equal(white.query.color, '#ffffff');
  assert.equal(svg.query.color, '#ffffff');
  assert.equal(svg.file.ext, 'svg');
  ask = chat({ directory });
  const again = await ask('导出 SVG', { requestId: 'x2' });
  assert.equal(again.revision, svg.revision);
  const action = { type: 'restore', revision: a.revision, id: a.selected };
  assert(!(await ask('历史', { action, owner: 'b' })).items);
  const restored = await ask('历史', { action });
  assert(!restored.file);
  const follow = await ask('改红色');
  assert.equal(follow.selected, a.selected);
  assert.equal(follow.file.ext, 'png');
  await ask('Apple', { owner: 'b' });
  await ask('', { method: 'DELETE' });
  assert(!(await ask('历史', { action })).items);
  assert((await ask('改红色', { owner: 'b' })).file);
});
test('M21 模型可解析陌生表达，但不能伪造目标或直接确认', async () => {
  let raw = { kind: 'search', brand: '3chat' };
  const ask = chat({ planner: async () => raw });
  const a = await ask('3chat');
  raw = { kind: 'edit', target: 'c2', changes: { regions: { r1: '#123abc' } } };
  const b = await ask('我相中了排在中间的，给它一点靛蓝');
  assert.equal(b.selected, a.items[1].id);
  assert.equal(b.query.regions.r1, '#123abc');
  raw = { kind: 'edit', target: 'v999' };
  assert(!(await ask('先前那一份')).file);
  raw = { kind: 'accept' };
  assert(!(await ask('没想好呢')).file);
});
test('M24–26 多目标指令、独立规格和多格式文件包', async () => {
  const ask = chat();
  await ask('3chat');
  const pair = await ask('第一个白色 PNG，第三个原色 SVG，第二个不要');
  const zip = await JSZip.loadAsync(pair.bytes);
  const files = Object.keys(zip.files);
  assert.equal(files.length, 2);
  assert(files.some((f) => f.endsWith('.svg')));
  assert(files.some((f) => f.endsWith('.png')));
  await ask('Apple');
  const two = await ask('PNG 和 SVG 都要');
  assert.equal(Object.keys((await JSZip.loadAsync(two.bytes)).files).length, 2);
});
test('M27 预览比较不改变活动对象', async () => {
  const ask = chat();
  const apple = await ask('Apple');
  const both = await ask('黑白版本并排看看');
  assert(!both.file);
  assert.equal(both.items.length, 2);
  assert.equal((await ask('改成红色')).selected, apple.selected);
});

test('M06–07 同品牌更换构成、布局、清除颜色时保留格式，英文须有依据', async () => {
  const ask = chat();
  await ask('Apple 黑色 SVG');
  const a = await ask('有没有带文字的');
  assert.equal(a.query.form, '图文组合');
  const b = await ask('上下排列');
  assert.equal(b.query.layout, '竖版');
  const c = await ask('颜色不限');
  assert(!c.query.color);
  assert.equal(c.query.format, 'svg');
  const d = await ask('不要图标，只要英文字母');
  assert.equal(d.query.form, '纯文字');
  assert(!d.file);
  assert.match(d.text, /英文/);
});
test('M15 限定范围内查找并允许明确放宽', async () => {
  const ask = chat();
  await ask('Apple');
  const locked = await ask('只从官网找');
  assert(locked.query.only);
  assert(!locked.file);
  const free = await ask('其他来源也可以');
  assert(!free.query.only);
  assert.equal(free.query.brand, 'apple');
  assert(free.file);
});
test('M24 跨品牌共用同一规格且文件互相独立', async () => {
  const ask = chat();
  await ask('Apple 白色透明底 PNG 1024px');
  await ask('微信也来一个');
  const third = await ask('Discord也要');
  assert.equal(third.query.size, 1024);
  assert.equal(third.query.color, '#ffffff');
  const all = await ask('这三个打包');
  const zip = await JSZip.loadAsync(all.bytes);
  assert.equal(Object.keys(zip.files).length, 3);
  for (const f of Object.values(zip.files)) {
    const bytes = await f.async('nodebuffer');
    assert.equal((await sharp(bytes).metadata()).width, 1024);
    await foreground({ bytes }, 'ffffff');
  }
});
test('M28 多品牌统一预览，限定前两张', async () => {
  const ask = chat();
  const a = await ask('Apple、微信、飞书，统一一下放在一行');
  assert.equal(a.items.length, 3);
  assert(!a.file);
  const pair = await ask('只下载前两张');
  assert.deepEqual(Object.keys((await JSZip.loadAsync(pair.bytes)).files), [
    'apple.png',
    'wechat.png',
  ]);
});

test('M26 受限项不得混入打包交付，允许单独重试', async () => {
  const ask = chat();
  await ask('Apple 白色透明底 PNG 1024px');
  await ask('微信也来一个');
  const third = await ask('飞书也要');
  assert(third.pending);
  const all = await ask('这三个打包');
  assert.match(all.text, /未完成 1 项/);
  assert.match(all.text, /禁止改色/);
  assert.equal(Object.keys((await JSZip.loadAsync(all.bytes)).files).length, 2);
  const failed = await ask('只重试失败项');
  assert.match(failed.text, /禁止改色/);
  assert(!failed.file);
});

test('M09 同款检索遇到不一致的新矢量图时，保留差异等待确认', async () => {
  let calls = 0;
  const raster = await sharp({
    create: { width: 12, height: 8, channels: 4, background: '#00000000' },
  })
    .composite([
      {
        input: Buffer.from(
          '<svg width="12" height="8"><rect width="8" height="7" fill="#000"/></svg>',
        ),
      },
    ])
    .png()
    .toBuffer();
  const different = Buffer.from(
    '<svg width="12" height="8"><circle cx="6" cy="4" r="3" fill="#000"/></svg>',
  );
  const ask = chat({
    providers: () => [
      {
        name: '示例来源',
        run: async () => [
          {
            source: '示例来源',
            brand: 'demo',
            url: 'https://example.org',
            bytes: ++calls === 1 ? raster : different,
          },
        ],
      },
    ],
  });
  assert((await ask('demo')).file);
  const alt = await ask('这张转 SVG');
  assert(alt.pending);
  const next = await ask('帮我找同款矢量');
  assert(!next.file);
  assert.match(next.text, /未能确认与原图完全一致/);
  assert.equal(calls, 2);
});
test('M12 校验失败不入历史，继续使用原件而非失败版本', async () => {
  const bytes = Buffer.from(
    '<svg width="14" height="8"><circle cx="6" cy="4" r="3" fill="red"/></svg>',
  );
  const ask = chat({
    providers: () => [
      {
        name: '示例来源',
        run: async () => [{ source: '示例来源', brand: 'test', url: 'https://example.org', bytes }],
      },
    ],
  });
  const first = await ask('test');
  assert(first.file);
  const no = await ask('改成白色 SVG');
  assert.match(no.text, /校验失败/);
  assert(!no.file);
  const ok = await ask('恢复原色');
  assert.equal(ok.selected, first.selected);
  assert.equal(ok.file.ext, 'svg');
  assert.equal((await ask('撤销')).file.ext, 'png');
});
test('M19 外部文件在重启后复用已保存字节，原网址变化不替换原件', async (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'logo-restore-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const bytes = Buffer.from(
    '<svg width="14" height="8"><rect width="9" height="8" fill="#000"/></svg>',
  );
  const ask = chat({
    directory,
    providers: () => [
      {
        name: '受控站',
        run: async () => [{ source: '受控站', brand: 'demo', url: 'https://example.org', bytes }],
      },
    ],
  });
  const first = await ask('demo');
  assert(first.file);
  const after = chat({
    directory,
    providers: () => {
      throw Error('不应重新检索');
    },
  });
  const changed = await after('改成红色 SVG');
  assert.equal(changed.selected, first.selected);
  assert.equal(changed.trace.length, 0);
  await foreground(changed, 'ff0000');
});
test('M21 澄清上下文不带原件或下载数据，模型故障保留历史', async () => {
  let calls = 0;
  const ask = chat({
    planner: async (ctx) => {
      calls++;
      assert.doesNotMatch(JSON.stringify(ctx), /bytes|base64|thumb|fileUrl|download/);
      if (calls === 1) return { kind: 'search', brand: 'Apple' };
      if (calls === 2)
        return {
          kind: 'ask',
          answer: '可以改色。',
          target: 'current',
          changes: { color: '#ff0000' },
        };
      if (calls === 4) return { kind: 'edit', target: 'current', changes: { color: '#ff0000' } };
      throw Error('offline');
    },
  });
  const original = await ask('Apple');
  assert(!(await ask('把眼前这枚换个色行不行')).file);
  const no = await ask('上次那个呢');
  assert(!no.file);
  assert.match(no.text, /DeepSeek 暂不可用/);
  assert.equal(calls, 3);
  assert.equal((await ask('改成红色')).selected, original.selected);
  assert.equal(calls, 4);
});
test('M27 换预览画布不改变文件背景，清除条件不自动交付', async () => {
  const ask = chat();
  await ask('Apple 红色 SVG');
  const preview = await ask('放在深色背景上看看');
  assert.equal(preview.board, '深色');
  assert(!preview.file);
  const clear = await ask('颜色不限');
  assert(!clear.file);
  assert(!clear.query.color);
  assert(!clear.query.bg);
});
test('M05 左右指代必须有同一轮单行排列证据', async () => {
  const ask = chat();
  const a = await ask('3chat');
  const view = { revision: a.revision, ids: a.items.map((c) => c.id) };
  const b = await ask('右边那个', { view });
  assert.equal(b.selected, view.ids.at(-1));
  const stale = await ask('左边那个', { view });
  assert(!stale.file);
  assert.match(stale.text, /编号/);
});

function streamChat(options = {}) {
  const run = createChat({ providers: () => [], ...options });
  return async (message, requestId) => {
    const frames = [];
    await run(
      {
        headers: { accept: 'application/x-ndjson' },
        body: { message, requestId, sessionId: 'events' },
      },
      {
        set() {},
        write(line) {
          frames.push(JSON.parse(line));
        },
        end() {},
      },
    );
    const final = frames.pop();
    assert.equal(final.type, 'result');
    return { ...final, frames };
  };
}
test('处理过程逐步更新，复用同一原件，重复请求保留原始用时', async () => {
  const ask = streamChat();
  const first = await ask('Apple', 'a');
  assert(first.frames.some((e) => e.step.status === 'running' && e.step.kind === 'search'));
  const edit = await ask('改成红色 SVG', 'b');
  assert.deepEqual(
    edit.process.steps.map((s) => s.kind),
    ['intent', 'locate', 'process', 'check', 'export'],
  );
  assert(edit.process.steps.every((s) => s.status === 'done' && s.ms >= 0));
  assert(edit.process.ms >= 0);
  const replay = await ask('改成红色 SVG', 'b');
  assert.deepEqual(replay.process, edit.process);
  assert.equal(replay.frames.length, 0);
  assert(!(await ask('这个能改颜色吗')).process);
});
test('处理过程标注受限站点，合并重复文件，不泄露诊断网址，排除不重复计数', async () => {
  const svg = Buffer.from(
    '<svg width="16" height="8"><rect width="8" height="8" fill="#000"/></svg>',
  );
  const item = {
    source: '示例库',
    brand: 'demo',
    url: 'https://example.org/',
    bytes: svg,
    form: '纯文字',
  };
  const ask = streamChat({
    providers: () => [
      {
        name: '受限站点',
        stats: { failures: [{ url: 'https://secret.example/a' }] },
        run: async () => {
          throw Error('HTTP 429');
        },
      },
      {
        name: '示例库',
        run: async () => [
          item,
          item,
          {
            ...item,
            form: '纯图形',
            bytes: Buffer.from('<svg width="8" height="8"><rect width="4" height="8"/></svg>'),
          },
        ],
      },
    ],
  });
  const result = await ask('demo 方形 纯图形');
  assert(!JSON.stringify(result).includes('secret.example'));
  assert(result.process.steps.some((s) => s.status === 'partial' && s.detail.includes('限制访问')));
  assert(result.process.steps.some((s) => s.counts?.merged === 1));
  const step = result.process.steps.find((s) => s.kind === 'filter');
  assert.deepEqual(step.counts, { input: 2, output: 1, excluded: 1, limited: 0 });
  assert(result.process.steps.every((s) => s.status !== 'running'));
});

test('动态回复只使用可见候选，重复请求复用原回复，后续修改保留原序号', async () => {
  const calls = [];
  const ask = chat({
    compose: async (facts) => {
      calls.push(facts);
      return facts.mode === 'choose'
        ? '找到了 {count}，{v1}，{v2}。你更喜欢哪款？'
        : '已为你将{subject}导出为 {output}。';
    },
  });
  const first = await ask('3chat 纯图形 SVG', { requestId: 'pick' });
  assert.equal(first.items.length, 2);
  assert.match(first.text, /找到了 2 个版本，第 1 个.*第 2 个.*你更喜欢哪款/);
  assert.equal((await ask('3chat 纯图形 SVG', { requestId: 'pick' })).text, first.text);
  assert.equal(calls.length, 1);
  assert.doesNotMatch(JSON.stringify(calls), /thumb|base64|bytes|https?:|revision/);
  const picked = await ask('第一个');
  assert.equal(picked.selected, first.items[0].id);
  assert.match(picked.text, /第 1 个版本/);
  const edit = await ask('改成红色 SVG');
  assert.equal(edit.selected, picked.selected);
  assert.match(edit.text, /第 1 个版本导出为 红色、SVG/);
  assert.equal(calls.at(-1).sameAsset, true);
  await foreground(edit, 'ff0000');
});

test('回复保留待确认差异，确认后才描述实际交付格式', async () => {
  const ask = chat({
    compose: async ({ mode }) =>
      mode === 'confirm'
        ? '{limit}。你是否接受 {offer} 方案？'
        : '已为你准备好{subject}的 {output} 文件。',
  });
  const preview = await ask('京东图标 SVG');
  assert.match(preview.text, /位图.*你是否接受 PNG 方案/);
  assert(!preview.file);
  const accepted = await ask('确认');
  assert.equal(accepted.file.ext, 'png');
  assert.match(accepted.text, /准备好.*PNG 文件/);
});

test('拒绝虚构完成、错序号和错误颜色，回复故障不影响导出', async () => {
  for (const bad of [
    '{count}，已生成文件，请选择。',
    '{count}，请选{v9}。',
    '{count}，请选择红色版本。',
  ]) {
    const ask = chat({ compose: async () => bad });
    assert.match((await ask('3chat')).text, /^请选择一个版本/);
  }
  for (const compose of [
    async () => {
      throw Error('timeout');
    },
    async () => '{subject}已导出蓝色{output}。',
  ]) {
    const result = await chat({ compose })('Apple 红色 SVG');
    assert.doesNotMatch(result.text, /蓝色|timeout/);
    await foreground(result, 'ff0000');
  }
});

test('同格式候选用识别到的主色区分，模型只收到结构化事实', async () => {
  const { modelReply } = require('../web/reply');
  const { intelligence } = require('../web/intelligence');
  const create = async (body) => {
    if (body.response_format) {
      const results = ['彩色', '纯黑'].map((color, index) => ({
        index,
        color,
        tone: '绿色渐变',
        kind: 'logo',
        placeholder: false,
        match: 'yes',
        form: '纯图形',
      }));
      return { choices: [{ message: { content: JSON.stringify({ results }) } }] };
    }
    const facts = JSON.parse(body.messages[1].content);
    assert.equal(facts.slots.format, 'PNG');
    assert.equal(facts.slots.v1, '第 1 个是绿色渐变');
    assert.equal(facts.slots.v2, '第 2 个是黑色');
    return {
      choices: [{ message: { content: '找到了 {count}，都是 {format}。{v1}，{v2}。想选哪款？' } }],
    };
  };
  const client = { chat: { completions: { create } } };
  const files = await Promise.all(
    ['#00aa55', '#000000'].map(async (fill, i) => ({
      brand: 'demo',
      source: '示例站',
      url: 'https://example.org/' + i,
      bytes: await sharp(
        Buffer.from(
          '<svg width="16" height="16"><rect width="8" height="16" fill="' +
            fill +
            '"/>' +
            (i ? '' : '<rect x="8" width="4" height="16" fill="#00cc66"/>') +
            '</svg>',
        ),
      )
        .png()
        .toBuffer(),
    })),
  );
  const ask = chat({
    providers: () => [{ name: '示例站', run: async () => files }],
    ai: { vision: intelligence(client).vision },
    compose: modelReply(client),
  });
  const result = await ask('demo');
  assert.equal(
    result.text,
    '找到了 2 个版本，都是 PNG。第 1 个是绿色渐变，第 2 个是黑色。想选哪款？',
  );
});

test('M29 新主体优先于未选、已选、待确认、空结果，错误引用交回规划器', async () => {
  for (const [first, brand] of [
    ['3chat SVG', '3chat'],
    ['Apple 红色 SVG', 'Apple'],
    ['京东图标 SVG', '京东'],
    ['UnknownXY', 'UnknownXY'],
  ]) {
    const ask = chat({
      planner: async (ctx) => {
        if (ctx.phase === 'asset') return { kind: 'approve' };
        if (ctx.phase === 'review') return { kind: 'finish' };
        if (ctx.message === first) return { kind: 'search', brand, changes: { format: 'svg' } };
        if (ctx.message === '确认') return { kind: 'accept', confirmation: '确认' };
        if (!ctx.feedback) return { kind: 'search', brand: 'claude', target: 'unknown' };
        return { kind: 'search', brand: 'claude' };
      },
    });
    await ask(first);
    const r = await ask('claude');
    assert.equal(r.query.brand, 'claude');
    assert(!r.file && !r.query.format && !r.query.color);
    assert(!(await ask('确认')).file);
  }
});
test('M30 品牌与格式、官网、跨品牌批次不抢占主体', async () => {
  const ask = chat({
    planner: async ({ message, phase }) =>
      phase === 'asset'
        ? { kind: 'approve' }
        : phase === 'review'
          ? { kind: 'finish' }
          : {
              'Apple 红色 SVG': {
                kind: 'search',
                brand: 'Apple',
                changes: { color: '#ff0000', format: 'svg' },
              },
              'claude SVG PNG': { kind: 'search', brand: 'claude', formats: ['svg', 'png'] },
              '微信 SVG PNG': { kind: 'search', brand: '微信', formats: ['svg', 'png'] },
              'claude 只从官网找': {
                kind: 'search',
                brand: 'claude',
                changes: { officialOnly: true },
              },
            }[message],
  });
  await ask('Apple 红色 SVG');
  const r = await ask('claude SVG PNG');
  assert(!r.file);
  assert.equal(r.query.brand, 'claude');
  await ask('Apple 红色 SVG');
  const b = await ask('微信 SVG PNG');
  assert.deepEqual(Object.keys((await JSZip.loadAsync(b.bytes)).files).sort(), [
    'wechat.png',
    'wechat.svg',
  ]);
  const site = await ask('claude 只从官网找');
  assert(!site.file && !site.text.includes('Apple'));
  assert.match(site.text, /官网/);
});
test('M31 否定、比较、询问、仅预览在模型超时时不得交付', async () => {
  for (const message of [
    '第一个能改成白色吗？',
    '第一个不要',
    '第一个先别下载',
    '第一个和第二个有什么区别？',
    '第一个和第二个并排看看',
    '第一个改成红色，不要导出',
    '第一个还是第二个更合适？',
  ]) {
    const ask = chat({
      planner: async (ctx) => {
        if (ctx.message === '3chat') return { kind: 'search', brand: '3chat' };
        throw Error('offline');
      },
    });
    const a = await ask('3chat');
    const r = await ask(message);
    assert(!r.file, message);
    assert.match(r.text, /DeepSeek 暂不可用/);
    const selected = await ask('选择', {
      action: { type: 'select', revision: a.revision, id: a.items[0].id },
    });
    assert.equal(selected.selected, a.items[0].id);
  }
});
test('M32 组合序号交付与取消隔离', async () => {
  const ask = chat();
  await ask('Apple');
  await ask('3chat');
  const both = await ask('第一个和第二个都给我');
  assert.equal(Object.keys((await JSZip.loadAsync(both.bytes)).files).length, 2);
  await ask('改红色');
  await ask('取消');
  for (const m of ['第一个', '改红色', '可以', '全部打包']) {
    const r = await ask(m);
    assert(!r.file && !r.query, m);
  }
});
test('M33 换品牌、歧义继承和历史恢复', async () => {
  const ask = chat();
  const a = await ask('Apple 红色 SVG');
  const b = await ask('换成微信');
  assert.equal(b.query.format, 'svg');
  await foreground(b, 'ff0000');
  const c = await ask('Discord 的呢');
  assert(!c.file);
  assert.match(c.text, /沿用/);
  const d = await ask('沿用规格');
  assert.equal(d.query.brand, 'discord');
  assert.equal(d.query.color, '#ff0000');
  const history = await ask('Apple');
  assert.match(history.text, /重新搜索/);
  assert(!history.file);
  const resume = await ask('继续上次任务');
  assert.equal(resume.items[0].id, a.selected);
  assert.equal(resume.query.color, '#ff0000');
  assert(!resume.file);
});
test('M34 接受替代不等于跨品牌授权', async () => {
  for (const fmt of ['svg', 'png']) {
    const ask = chat();
    await ask('京东图标 SVG');
    await ask('确认');
    const next = await ask('微信也来一个');
    assert.match(next.text, /SVG.*PNG/);
    assert(!next.file);
    const output = await ask(fmt);
    assert.equal(output.file.ext, fmt);
    assert.equal(output.query.brand, 'wechat');
  }
});
test('M35 从未选的历史列表按品牌与编号定位', async () => {
  const ask = chat();
  const a = await ask('3chat');
  await ask('Apple');
  const r = await ask('刚才3chat第二个');
  assert.equal(r.selected, a.items[1].id);
});

test('M36 连接词、历史规格和多格式候选不混用品牌', async () => {
  const ask = chat();
  await ask('Apple 红色 SVG');
  const other = await ask('微信 SVG 和 PNG 都要');
  assert.deepEqual(Object.keys((await JSZip.loadAsync(other.bytes)).files).sort(), [
    'wechat.png',
    'wechat.svg',
  ]);
  const from = await ask('按之前 Apple 的规格做 Discord');
  assert.equal(from.query.brand, 'discord');
  assert.equal(from.file.ext, 'svg');
  assert.match(from.bytes.toString(), /fill="#ff0000"/);
  assert.equal((await sharp(from.bytes).metadata()).format, 'svg');
  const pick = await ask('3chat SVG 和 PNG 都要');
  assert(!pick.file);
  const chosen = await ask('第一个');
  assert.deepEqual(Object.keys((await JSZip.loadAsync(chosen.bytes)).files).sort(), [
    '3chat.png',
    '3chat.svg',
  ]);
});
test('M37 预览延迟选定，不交付直到明确确认', async () => {
  const ask = chat();
  await ask('3chat');
  assert(!(await ask('改成红色看看')).file);
  const preview = await ask('第一个');
  assert(!preview.file && preview.readOnly);
  await foreground(await ask('确认'), 'ff0000');
  assert(!(await ask('确认')).file);
});
test('M38 批量范围不明时先选范围，排除项不再交付', async () => {
  const ask = chat();
  await ask('Apple');
  await ask('微信也来一个');
  await ask('3chat也来一个');
  const pending = await ask('全部打包');
  assert(!pending.file);
  assert.match(pending.text, /当前列表/);
  const zip = await ask('多个品牌');
  assert.deepEqual(Object.keys((await JSZip.loadAsync(zip.bytes)).files).sort(), [
    'apple.png',
    'wechat.png',
  ]);
  const fresh = chat();
  await fresh('3chat');
  const remaining = await fresh('除了第二个');
  assert.equal(remaining.items.length, 2);
  const others = await fresh('剩下两个');
  assert.deepEqual(Object.keys((await JSZip.loadAsync(others.bytes)).files).sort(), [
    '3chat-horizontal.png',
    '3chat.png',
  ]);
});
test('M39 任务选项不能跨轮复用，历史选择不等于新授权', async () => {
  const ask = chat();
  await ask('京东图标 SVG');
  await ask('Apple');
  const h = await ask('京东');
  assert.match(h.text, /继续上次任务/);
  assert(!(await ask('可以')).file);
  const resume = await ask('继续上次任务');
  assert(!resume.file && !resume.pending);
  assert(!(await ask('确认')).file);
  const fresh = await ask('重新找 Apple');
  assert(!fresh.query.format);
  assert(
    !(await ask('继续上次任务', { action: { type: 'decision', revision: resume.revision } })).file,
  );
});

test('M40 新品牌的序号先绑定新列表再改色，不回退到上一个品牌', async () => {
  const ask = chat();
  await ask('Apple');
  const missing = await ask('微信第二个');
  assert(!missing.file);
  assert.match(missing.text, /没有第 2 个/);
  assert.equal(missing.query.brand, 'wechat');
  const preview = await ask('3chat也要，第二个改红，先看看，不要下载');
  assert.equal(preview.query.brand, '3chat');
  assert(!preview.file);
  assert.match(preview.text, /第 2 个.*多色前景/);
});

test('品牌补充识别误判时按原名检索，进度正常结束并交付可用文件', async () => {
  const lookups = [];
  const ask = streamChat({
    ai: {
      identify: async () => ({ outOfScope: true, names: ['错误别名'], domain: 'wrong.example' }),
    },
    providers: (q, _, ai, profile) => {
      lookups.push([q.brand, profile]);
      return [
        {
          name: '受控来源',
          run: async () => [
            {
              brand: q.brand,
              source: '受控来源',
              url: 'https://example.org/logo.svg',
              bytes: Buffer.from(
                '<svg width="16" height="16"><rect width="8" height="16" fill="#000"/></svg>',
              ),
            },
          ],
        },
      ];
    },
  });
  for (const name of ['chatgpt', 'AnotherBrand']) {
    const r = await ask(name);
    assert.deepEqual(lookups.at(-1), [name.toLowerCase(), {}]);
    assert(r.items.some((x) => x.type === 'image'));
    const step = r.process.steps.find((s) => s.title === '识别品牌');
    assert.match(step.detail, /原名/);
    assert(!r.process.steps.some((s) => s.detail === '本次操作未完成'));
  }
});

test('明确指定颜色、透明背景和格式时直接沿用当前版本', async () => {
  const calls = [];
  const ask = chat({
    planner: async (ctx) => {
      calls.push(ctx.message);
      return ctx.brand
        ? {
            kind: 'edit',
            target: 'current',
            changes: { color: '#0066ff', bg: 'transparent', format: 'svg' },
          }
        : { kind: 'search', brand: 'Apple' };
    },
  });
  const first = await ask('Apple');
  const edit = await ask('改成蓝色透明背景 SVG');
  assert.deepEqual(calls, ['Apple', '改成蓝色透明背景 SVG']);
  assert.equal(edit.selected, first.selected);
  assert.equal(edit.query.color, '#0066ff');
  assert.equal(edit.query.bg, 'transparent');
  assert.equal(edit.file.ext, 'svg');
});

test('规划器可纠正冲突计划，历史规格不能通过裸品牌带入新任务', async () => {
  const inputs = [];
  const ask = chat({
    planner: async (ctx) => {
      if (ctx.phase === 'asset') return { kind: 'approve' };
      inputs.push(ctx);
      if (ctx.message === 'Apple 红色')
        return { kind: 'search', brand: 'Apple', changes: { color: '#ff0000' } };
      if (!ctx.feedback) return { kind: 'edit', target: 'v999' };
      return { kind: 'search', brand: '微信' };
    },
  });
  await ask('Apple 红色');
  const next = await ask('微信');
  assert.equal(inputs.length, 3);
  assert.ok(inputs[2].feedback.reason);
  assert.equal(next.query.brand, 'wechat');
  assert.ok(!next.query.color && !next.query.format);
});
test('无权限的计划或错误目标不能触发交付，模型可以要求澄清', async () => {
  const ask = chat({
    planner: async ({ message }) => {
      if (message === 'Apple') return { kind: 'search', brand: 'Apple' };
      if (message === '试试更柔和的') return { kind: 'clarify', question: '希望用哪一种颜色？' };
      if (message === '处理它')
        return { kind: 'edit', target: 'current', changes: { site: 'https://example.org' } };
      return { kind: 'edit', target: 'v999', changes: { color: '#ff0000' } };
    },
  });
  await ask('Apple');
  assert.equal((await ask('试试更柔和的')).text, '希望用哪一种颜色？');
  assert.ok(!(await ask('处理它')).file);
  assert.ok(!(await ask('上次那个')).file);
});
test('内部来源限制阻止自动扩大搜索范围', async () => {
  let plans = 0,
    external = 0;
  const ask = chat({
    planner: async () => {
      plans++;
      return { kind: 'search', brand: 'noasset', changes: { source: '内部库' } };
    },
    providers: () => {
      external++;
      return [];
    },
  });
  const r = await ask('只查内部的 noasset');
  assert.ok(!r.file);
  assert.equal(plans, 1);
  assert.equal(external, 0);
});

test('多格式计划字段可归一化，非法格式不交付', async () => {
  const ask = chat({
    planner: async ({ message }) =>
      message === 'Apple'
        ? { kind: 'search', brand: 'Apple' }
        : {
            kind: 'edit',
            target: 'current',
            changes: { formats: message === '导出两份' ? ['svg', 'png'] : ['exe'] },
          },
  });
  await ask('Apple');
  const both = await ask('导出两份');
  assert.equal(Object.keys((await JSZip.loadAsync(both.bytes)).files).length, 2);
  assert.ok(!(await ask('导出其它的')).file);
});

test('新品牌明确指定多格式时，拒绝沿用上一个预览对象的错误计划', async () => {
  const { modelIntent } = require('../web/intent');
  const phases = [];
  const planner = modelIntent({
    chat: {
      completions: {
        create: async (req) => {
          const ctx = JSON.parse(req.messages.at(-1).content);
          phases.push(ctx.phase);
          const plan =
            ctx.phase === 'asset'
              ? { kind: 'approve' }
              : ctx.message === 'Apple'
                ? { kind: 'search', brand: 'Apple' }
                : ctx.phase === 'verify'
                  ? { kind: 'search', brand: '微信', formats: ['svg', 'png'] }
                  : {
                      kind: 'edit',
                      target: 'current',
                      changes: { color: '#000000' },
                      formats: ['svg', 'png'],
                    };
          return { choices: [{ message: { content: JSON.stringify(plan) } }] };
        },
      },
    },
  });
  const ask = chat({ planner });
  await ask('Apple');
  const result = await ask('微信 SVG 和 PNG 都要');
  assert.ok(phases.includes('verify'));
  assert.equal(result.query.brand, 'wechat');
  assert.ok(!result.query.color);
  assert.deepEqual(Object.keys((await JSZip.loadAsync(result.bytes)).files).sort(), [
    'wechat.png',
    'wechat.svg',
  ]);
});

test('生产入口没有模型时不能用品牌名、颜色、序号猜测操作', async () => {
  const { createChat } = require('../web/chat');
  const serve = createChat({
    providers: () => {
      throw Error('不应触发检索');
    },
  });
  for (const message of ['Apple', '3chat', '第二个', '改成蓝色', 'MI', '确认']) {
    let reply;
    await serve({ body: { message, sessionId: 'no-model' } }, { json: (r) => (reply = r) });
    assert.match(reply[0].data, /DeepSeek 暂不可用/);
    assert.equal(reply.length, 1);
  }
});

test('错误分区交回模型修正，导出透明画布、蓝圆底、橙主体，后续分区互不覆盖', async () => {
  const requests = [];
  const ask = chat({
    planner: async (ctx) => {
      requests.push(ctx);
      if (!ctx.brand) return { kind: 'search', brand: '3chat' };
      if (ctx.phase === 'repair')
        return {
          kind: 'edit',
          target: 'current',
          changes: { regions: { r1: '#0066ff', r2: '#ff8800' }, format: 'svg' },
        };
      if (ctx.message === '外圈改绿')
        return { kind: 'edit', target: 'current', changes: { regions: { r1: '#00aa55' } } };
      return {
        kind: 'edit',
        target: 'current',
        changes: { color: '#ff8800', bg: '#0066ff', format: 'svg' },
      };
    },
  });
  const first = await ask('3chat');
  const id = first.items[1].id;
  await ask('选择第 2 个版本', { action: { type: 'select', revision: first.revision, id } });
  const out = await ask('底色蓝色，主体橙色，svg');
  assert.equal(requests.length, 3);
  const caps = requests[1].records.current.capabilities;
  assert.equal(caps.regions.r1.original, '#000000');
  assert.equal(caps.regions.r2.original, '#ffffff');
  assert.equal(caps.canvas.current, 'transparent');
  assert.equal(caps.maxWidth, 3464);
  assert.equal(requests[2].phase, 'repair');
  assert.equal(requests[2].feedback.previous.plan.changes.bg, '#0066ff');
  assert.equal(requests[2].query.bg, undefined);
  assert.equal(out.file.ext, 'svg');
  assert.equal(out.selected, id);
  const rgba = await sharp(out.bytes).resize(64, 64).ensureAlpha().raw().toBuffer();
  const at = (x, y) => rgba.subarray((64 * y + x) * 4, (64 * y + x + 1) * 4).toString('hex');
  assert.equal(at(0, 0), '00000000');
  assert.equal(at(32, 10), '0066ffff');
  assert.equal(at(32, 32), 'ff8800ff');
  const green = await ask('外圈改绿');
  assert.equal(green.query.regions.r2, '#ff8800');
  assert.equal(green.query.regions.r1, '#00aa55');
  assert.equal(requests.at(-1).records.current.capabilities.regions.r2.current, '#ff8800');
});

test('禁改色原件向模型提供限制，修复失败保留素材，后续可继续改尺寸', async () => {
  const requests = [];
  const ask = chat({
    planner: async (ctx) => {
      requests.push(ctx);
      if (!ctx.brand) return { kind: 'search', brand: '飞书' };
      if (ctx.message === '宽度256')
        return { kind: 'edit', target: 'current', changes: { size: 256 } };
      return { kind: 'edit', target: 'current', changes: { color: '#0099ff' } };
    },
  });
  const first = await ask('飞书');
  assert.ok(first.file);
  const failed = await ask('换成蓝色');
  assert.ok(!failed.file);
  assert.equal(requests.length, 4);
  assert.equal(requests[1].records.current.capabilities.regions.foreground.editable, false);
  assert.match(requests[2].feedback.reason, /禁止改色/);
  assert.equal(requests[2].feedback.previous.merged.color, '#0099ff');
  const next = await ask('宽度256');
  assert.equal(next.selected, first.selected);
  assert.ok(!next.query.color);
  assert.equal(next.query.size, 256);
});

test('用户明确文字由规划器决定，旧关键词不篡改模型的澄清', async () => {
  const calls = [];
  const ask = chat({
    planner: async (data) => {
      calls.push(data.message);
      return { kind: 'clarify', question: '具体是哪个对象？' };
    },
  });
  for (const message of [
    'MI',
    'Apple',
    '取消',
    '改成蓝色',
    '确认',
    '选第一个',
    '有带文字的版本吗？',
    '继续找其他版本',
  ]) {
    const result = await ask(message);
    assert.equal(result.text, '具体是哪个对象？');
    assert.ok(!result.file);
  }
  assert.equal(calls.length, 8);
});

test('单轮查找加改色先向规划器展示实际原件能力，不能绕过禁止改色', async () => {
  const phases = [];
  const ask = chat({
    planner: async (ctx) => {
      phases.push(ctx);
      if (ctx.phase === 'review') return { kind: 'finish' };
      if (ctx.phase === 'asset') return { kind: 'ask', answer: '这份原件禁止改色，可以保留原色。' };
      return { kind: 'search', brand: '飞书', changes: { color: '#0066ff' } };
    },
  });
  const no = await ask('帮我找飞书，换成蓝色');
  assert.match(no.text, /禁止改色/);
  assert.ok(!no.file);
  assert.equal(phases.at(-1).phase, 'asset');
  assert.equal(phases.at(-1).asset.regions.foreground.editable, false);
  assert.match(phases.at(-1).asset.restriction, /禁止改色/);
});
