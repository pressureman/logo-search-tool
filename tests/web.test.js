const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const sharp = require('sharp');
const JSZip = require('jszip');
const { createChat } = require('./fixtures/chat');
const { sources, publicAddress, fetchPublic } = require('../web/sources');
const { catalog } = require('../web/catalog');
const dir = fs.mkdtempSync('/tmp/logoman-acceptance-');
console.log('Evidence:', dir);
let sequence = 0;
function session(providers = () => [], model, ai) {
  const handler = createChat({ providers, model, ai });
  return async (message, action, sessionId = 'web') => {
    let reply;
    await handler({ body: { message, action, sessionId } }, { json: (r) => (reply = r) });
    const data = reply.find((x) => x.type === 'results')?.data;
    const image = reply.find((x) => x.type === 'image' || x.type === 'file');
    const buffer = image && Buffer.from(image.data, 'base64');
    const info = buffer && image.ext !== 'zip' ? await sharp(buffer).metadata() : null;
    const number = ++sequence;
    if (buffer) fs.writeFileSync(dir + '/' + number + '-' + image.name, buffer);
    fs.appendFileSync(
      dir + '/checks.jsonl',
      JSON.stringify({
        number,
        message,
        reply: reply[0].data,
        selected: data?.selected,
        format: info?.format,
        width: info?.width,
        height: info?.height,
      }) + '\n',
    );
    return { ...data, msg: reply[0].data, buffer, image, info };
  };
}
const svg = (body) =>
  Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 8 8">' + body + '</svg>');
const mark = svg('<path fill="#fff" d="M0 0H4V8H0Z"/>');
const wideMark = Buffer.from(mark.toString().replace('8 8', '16 8'));
const file = (bytes, props = {}) => ({
  brand: 'demo',
  source: '示例站',
  url: 'https://example.org',
  bytes,
  ...props,
});
const from =
  (...files) =>
  () => [{ name: '受控来源', run: async () => files }];
const png = async () =>
  sharp(Buffer.from([1, 2, 3, 255, 1, 2, 3, 128, 0, 0, 0, 0]), {
    raw: { width: 3, height: 1, channels: 4 },
  })
    .png()
    .toBuffer();

test('A01 ID、别名与现有素材', async () => {
  const ask = session();
  assert.equal(catalog.length, 77);
  for (const item of catalog) {
    const r = await ask(item.id, null, item.id);
    assert(
      r.items?.some((x) => x.name === item.id),
      item.id + ' ' + r.msg,
    );
    const alias = await ask(item.aliases[0], null, 'alias-' + item.id);
    assert(
      alias.items?.some((x) => x.name === item.id),
      item.aliases[0],
    );
  }
});
test('A02 别名和歧义', async () => {
  const ask = session();
  assert.equal((await ask('小米')).image.name, (await ask('Xiaomi')).image.name);
  assert.match((await ask('MI')).msg, /完整品牌名/);
});
test('A03 组合要求与展示背景', async () => {
  const r = await session()('3chat 横版完整版，纯白透明底 SVG，深色 PPT');
  assert.equal(r.image.ext, 'svg');
  assert.equal(r.items[0].form, '图文组合');
  assert.equal(r.query.bg, 'transparent');
  assert.equal(r.query.dark, true);
  assert.match(r.buffer.toString(), /#ffffff/);
});
test('A04 唯一命中不触发外部检索', async () => {
  let called = false;
  const r = await session(() => {
    called = true;
    return [];
  })('微信');
  assert.equal(r.image.source, '内部库');
  assert.equal(called, false);
});
test('A05 禁改和图标不阻断后续图文结果', async () => {
  const steps = [];
  const ask = session(() =>
    ['纯图形', '图文组合'].map((form) => ({
      name: form,
      run: async () => {
        steps.push(form);
        return [file(wideMark, { brand: 'microsoft', form })];
      },
    })),
  );
  const r = await ask('微软横版完整版 白色 SVG');
  assert.deepEqual(steps, ['纯图形', '图文组合']);
  assert.equal(r.image.source, '示例站');
});
test('A06 明示备选与严格格式', async () => {
  const ask = session(from(file(await png())));
  const r = await ask('demo 优先 SVG，PNG 也行');
  assert.equal(r.image.ext, 'png');
  const strict = await ask('demo 只要 SVG');
  assert(!strict.image && strict.pending);
});
test('A07 限定来源和优先来源', async () => {
  const calls = [];
  const get = async (u) => {
    calls.push(u);
    if (u.startsWith('https://example.org/'))
      return { url: u, type: 'text/html', bytes: Buffer.from('<html></html>') };
    return { url: u, bytes: mark, type: 'image/svg+xml' };
  };
  const ask = session((q) => sources(q, get));
  const a = await ask('只从 https://example.org/ 找 demo logo');
  assert(!a.image);
  assert.deepEqual(calls, ['https://example.org/']);
  const b = await session((q) => sources(q, get))('优先查 https://example.org/ 找 demo logo');
  assert.equal(b.image.source, 'Simple Icons');
});
test('A08 检索故障保留结果和重试信息', async () => {
  const r = await session(() => [
    {
      name: '测试站',
      run: async () => {
        throw Error('查询超时');
      },
    },
    { name: '公网', run: async () => [file(mark)] },
  ])('demo');
  assert(r.image);
  assert.match(r.warnings.join(), /超时/);
});
test('A09 去重、合并出处和格式、保留不同构成', async () => {
  const raster = await sharp(mark).resize(256).png().toBuffer();
  const r = await session(
    from(
      file(mark),
      file(mark, { url: 'https://example.net' }),
      file(raster),
      file(mark, { form: '图文组合' }),
    ),
  )('demo');
  assert.equal(r.items.length, 2);
  const merged = r.items.find((i) => !i.form);
  assert.equal(merged.origins.length, 2);
  assert.equal(merged.formats.length, 2);
});
test('A10 公开地址、外部脚本、超限输入与第三方来源', async () => {
  for (const host of [
    '127.0.0.1',
    '::1',
    '::ffff:10.0.0.1',
    '169.254.169.254',
    '192.168.1.1',
    '198.18.0.1',
  ])
    await assert.rejects(publicAddress(host));
  await assert.rejects(
    fetchPublic('https://other.example', AbortSignal.timeout(50), 'only.example'),
  );
  const r = await session(
    from(
      file(svg('<script>alert(0)</script>')),
      file(Buffer.alloc(3000001)),
      file(mark, { verified: false }),
    ),
  )('demo');
  assert.equal(r.items.length, 1);
  assert.deepEqual(r.trace.at(-1).parseWarnings, ['示例站 的部分文件无法安全解析或图像为空']);
  assert(!r.image && !r.warnings.length && !r.items[0].origins[0].official);
});
test('A11 修改筛选、自然语言撤销与过期选择', async () => {
  const ask = session();
  const r = await ask('3chat');
  const f = await ask('横版', {
    type: 'filter',
    revision: r.revision,
    key: 'layout',
    value: '横版',
  });
  assert.equal(f.items.length, 1);
  assert.equal((await ask('改成纯白')).query.color, '#ffffff');
  assert.equal((await ask('撤销颜色')).query.layout, '横版');
  assert.match(
    (await ask('过期', { type: 'select', revision: r.revision, id: r.items[1].id })).msg,
    /失效/,
  );
});
test('A12 选择第二项', async () => {
  const ask = session();
  const r = await ask('3chat');
  const c = await ask('第二个');
  assert.equal(c.selected, r.items[1].id);
  assert(c.image);
});
test('A13 SVG 中的 PNG', async () => {
  const r = await session()('京东图标 SVG');
  assert(!r.image && r.pending);
  assert.match(r.msg, /位图/);
});
test('A14 禁改、渐变与处理后的实际像素', async () => {
  const r = await session()('苹果 白色');
  const raw = await sharp(r.buffer).ensureAlpha().raw().toBuffer();
  for (let i = 0; i < raw.length; i += 4)
    if (raw[i + 3]) assert.equal(raw.readUIntBE(i, 3), 0xffffff);
  assert.match((await session()('小米 红色')).msg, /禁止改色/);
  const grad = svg(
    '<defs><linearGradient id="a"><stop stop-color="red"/><stop offset="1" stop-color="blue"/></linearGradient></defs><circle cx="4" cy="4" r="3" fill="url(#a)"/>',
  );
  assert.match((await session(from(file(grad)))('demo 白色')).msg, /渐变/);
});
test('A15 双色澄清后使用动态区域编号', async () => {
  const requests = [];
  const handler = createChat({
    planner: async (ctx) => {
      requests.push(ctx);
      if (!ctx.turns.length) return { kind: 'clarify', question: '哪个区域用蓝色？' };
      if (ctx.phase === 'asset')
        return {
          kind: 'edit',
          target: 'current',
          changes: { regions: { r1: '#0066ff', r2: '#ffffff' } },
        };
      return {
        kind: 'search',
        brand: '3chat',
        changes: { variant: '3chat-circle', format: 'svg' },
        editAfterSearch: true,
      };
    },
    providers: () => [],
  });
  const ask = async (message) => {
    let reply;
    await handler({ body: { sessionId: 'dual', message } }, { json: (r) => (reply = r) });
    return reply.find((r) => r.type === 'image');
  };
  assert(!(await ask('3chat圆形 蓝色和白色 SVG')));
  const result = await ask('3chat圆改成蓝色，图标改成白色');
  assert.equal(requests.at(-1).phase, 'asset');
  const xml = Buffer.from(result.data, 'base64').toString();
  assert.match(xml, /#0066ff/);
  assert.match(xml, /#ffffff/);
});
test('A16 PNG 透明度原样保留', async () => {
  const r = await session(from(file(await png())))('demo 纯白 PNG');
  const raw = await sharp(r.buffer).raw().toBuffer();
  assert.deepEqual([...raw.slice(0, 8)], [255, 255, 255, 255, 255, 255, 255, 128]);
  assert.equal(raw[11], 0);
});
test('A17 仅移除明确标记的独立背景', async () => {
  const art = svg(
    '<rect id="background" width="8" height="8" fill="red"/><circle cx="4" cy="4" r="2" fill="white"/>',
  );
  assert(!(await session(from(file(await sharp(art).png().toBuffer())))('demo 透明底')).image);
  const r = await session(from(file(art)))('demo 透明底 SVG');
  assert.doesNotMatch(r.buffer.toString(), /<rect/);
  assert.match(r.buffer.toString(), /white/);
});
test('A18 冲突与不支持格式', async () => {
  assert.match((await session()('Apple 透明 JPG')).msg, /JPG 不支持/);
  assert.match((await session()('Apple PDF')).msg, /暂不支持/);
});
test('A19 超出原宽时需要确认', async () => {
  const ask = session(from(file(await png())));
  assert.match((await ask('demo 1024px')).msg, /原图宽 3/);
  assert.equal((await ask('确认')).info.width, 3);
});
test('A20 四种格式独立解码', async () => {
  for (const ext of ['png', 'jpg', 'webp', 'svg']) {
    const q = await session()('Apple 256px ' + ext + (ext === 'jpg' ? ' 白底' : ''));
    assert.equal(q.info.format, ext === 'jpg' ? 'jpeg' : ext);
    assert.equal(q.info.width, 256);
  }
});
test('A21 无效输出、空白图和损坏文件', async () => {
  const bad = svg('<circle cx="4" cy="4" r="2" fill="red"/>');
  const r = await session(from(file(bad), file(svg('')), file(Buffer.from('oops'))))('demo 纯白');
  assert(!r.image && !r.warnings.length);
  assert.match(r.trace.at(-1).parseWarnings.join(), /无法安全解析/);
  assert.match(r.msg, /校验失败/);
});
test('A22 取消、跨会话与更换品牌', async () => {
  const ask = session();
  const r = await ask('京东图标 SVG');
  const action = { type: 'confirm', revision: r.revision, id: r.pending };
  assert(!(await ask('确认', action, 'other')).image);
  await ask('取消');
  assert(!(await ask('确认', action)).image);
  assert.equal((await ask('微信')).image.name, 'wechat.png');
  assert(!(await ask('确认', action)).image);
});
test('A23 加工与实际输出记录', async () => {
  const q = await session()('Apple 红色');
  assert.match(q.msg, /改色/);
  assert(q.preview && q.image.source === '内部库');
});
test('A24 默认输出与 ZIP', async () => {
  const ask = session();
  assert.equal((await ask('微信')).info.width, 512);
  await ask('3chat');
  const zip = await JSZip.loadAsync((await ask('全部')).buffer);
  assert.equal(Object.keys(zip.files).length, 3);
});

test('自然语言模型建议不可覆盖显式要求，失败时保留规则解析', async () => {
  const ask = session(
    () => [],
    async () => ({ brand: 'Google', layout: '横版', form: '图文组合', format: 'jpg' }),
  );
  const r = await ask('3Chat 的字和图请左右排列 SVG');
  assert.equal(r.query.brand, '3chat');
  assert.equal(r.image.ext, 'svg');
  assert.equal(r.query.layout, '横版');
  const fallback = session(
    () => [],
    async () => {
      throw Error('offline');
    },
  );
  assert.equal((await fallback('3chat 字和图横版 PNG')).image.ext, 'png');
});
test('选择后修改格式保留选择，拒绝重复确认', async () => {
  const ask = session();
  await ask('3chat');
  await ask('第三个');
  const result = await ask('改成 SVG');
  assert.equal(result.image.name, '3chat-horizontal.svg');
  await ask('京东图标 SVG');
  await ask('确认');
  assert(!(await ask('确认')).image);
});
test('仅从指定站搜索不采集站外资源或其他合作品牌', async () => {
  const requests = [];
  const get = async (url) => {
    requests.push(url);
    const html =
      '<html><img src="/partner-logo.svg"><img src="https://other.example/demo-logo.svg"><img src="/demo-logo.svg"></html>';
    return url.endsWith('.svg')
      ? { url, bytes: mark, type: 'image/svg+xml' }
      : { url, bytes: Buffer.from(html), type: 'text/html' };
  };
  const result = await session((q) => sources(q, get), null, {
    vision: async () => [{ kind: 'logo', match: 'yes' }],
  })('只从 https://example.org/ 找 demo logo');
  assert.deepEqual(requests, ['https://example.org/', 'https://example.org/demo-logo.svg']);
  assert.equal(result.items.length, 1);
});

test('中文品牌空结果区分跳过、无命中和故障，重试更换关键词', async () => {
  const terms = [];
  const ask = session((q) =>
    sources(q, async (url) => {
      const u = new URL(url);
      if (u.hostname === 'commons.wikimedia.org') return { bytes: Buffer.from('{"query":{}}') };
      if (u.hostname !== 'www.bing.com') throw Error('unexpected URL');
      terms.push(u.searchParams.get('q'));
      return {
        bytes: Buffer.from(
          '<rss><channel><item><title>无关页面</title><link>https://example.org/</link></item></channel></rss>',
        ),
      };
    }),
  );
  const r = await ask('小极之家');
  assert.deepEqual(
    r.trace.map((s) => s.status),
    ['done', 'skipped', 'done', 'done'],
  );
  assert.equal(r.trace[2].requests, 2);
  assert.equal(r.trace[3].pages, 1);
  assert.equal(r.trace[3].related, 0);
  assert.match(r.msg, /已联网/);
  const second = await ask('重试');
  assert.equal(second.trace[3].term, terms[1]);
  assert.notEqual(terms[0], terms[1]);
  assert(terms.every((t) => t.includes('小极之家')));
  const limited = await ask('只查内部库');
  assert.equal(limited.trace.length, 1);
  assert.doesNotMatch(limited.msg, /已联网/);
});
test('品牌页占位图片不能成为候选', async () => {
  const requests = [];
  const ask = session((q) =>
    sources(q, async (url) => {
      requests.push(url);
      return {
        url,
        type: 'text/html',
        bytes: Buffer.from('<img alt="小极之家-logo" src="/default-logo.abcd.svg">'),
      };
    }),
  );
  const r = await ask('只从 https://example.org/ 找小极之家');
  assert.equal(r.items.length, 0);
  assert.equal(requests.length, 1);
});

test('多项筛选原子应用，错误字段不污染原会话', async () => {
  const ask = session();
  const r = await ask('3chat');
  const invalid = await ask('无效筛选', {
    type: 'filters',
    revision: r.revision,
    values: { layout: '横版', brand: 'apple' },
  });
  assert.equal(invalid.query.brand, '3chat');
  assert(!invalid.query.layout);
  const filtered = await ask('多项筛选', {
    type: 'filters',
    revision: r.revision,
    values: { layout: '横版', form: '图文组合', color: '#ffffff', format: 'svg' },
  });
  assert.equal(filtered.image.name, '3chat-horizontal.svg');
  assert.equal(filtered.query.form, '图文组合');
  assert.match(filtered.buffer.toString(), /#ffffff/);
  assert.match(
    (await ask('重复提交', { type: 'filters', revision: r.revision, values: { layout: '竖版' } }))
      .msg,
    /失效/,
  );
});
test('AI 检索保留中文原名、根据结果换词、看图筛除无关品牌', async () => {
  const queries = [],
    requests = [],
    pictures = [];
  const ai = {
    identify: async (q) => ({
      names: [q.brand, 'Orchard'],
      company: '关联公司',
      domain: 'unverified.example',
    }),
    discover: async (term) => {
      queries.push(term);
      return [{ url: 'https://example.org/' + queries.length, title: '果园品牌', snippet: '说明' }];
    },
    rank: async (q, profile, term, pages) => {
      assert.equal(q.brand, '果园');
      assert.equal(profile.names[1], 'Orchard');
      assert.equal(pages[0].title, '果园品牌');
      return { indices: [0], next: '果园 标识手册' };
    },
    vision: async (q, images) => {
      pictures.push(...images);
      return images.map(() =>
        queries.length === 1
          ? { match: 'no' }
          : {
              kind: 'logo',
              match: 'yes',
              brand: '果园',
              form: '图文组合',
              layout: '竖版',
              color: '纯白',
            },
      );
    },
  };
  const get = async (url) => {
    requests.push(url);
    if (url.startsWith('https://cdn.jsdelivr.net/')) throw Error('HTTP 404');
    if (url.startsWith('https://commons.')) return { bytes: Buffer.from('{"query":{}}') };
    if (url.endsWith('.svg'))
      return {
        url,
        type: 'image/svg+xml',
        bytes: url.endsWith('1.svg') ? svg('<circle cx="4" cy="4" r="2" fill="red"/>') : wideMark,
      };
    return {
      url,
      type: 'text/html',
      bytes: Buffer.from(
        '<img class="company-logo" alt="果园" src="/asset' + queries.length + '.svg">',
      ),
    };
  };
  const ask = session((q, _, ai, profile) => sources(q, get, ai, profile), null, ai);
  const r = await ask('果园 横版 完整版');
  assert.deepEqual(queries, ['果园 logo 横版 图文组合', '果园 标识手册']);
  assert.equal(pictures.length, 2);
  for (const p of pictures)
    assert.equal((await sharp(Buffer.from(p, 'base64')).metadata()).format, 'png');
  assert.equal(r.trace.find((t) => t.name === 'AI 公网检索').rejected, 1);
  assert.equal(r.items[0].assessment.brand, '果园');
  assert.equal(r.items[0].layout, '横版');
  assert.equal(r.image.source, 'example.org');
  assert(!r.items[0].origins[0].official);
  assert(!requests.some((url) => url.includes('unverified.example') || url.includes('bing.com')));
});
test('内部图片不发送给 AI，限定站点不触发额外搜索', async () => {
  const calls = [];
  const ai = {
    identify: async () => calls.push('识别'),
    discover: async () => calls.push('搜索'),
    rank: async () => calls.push('排序'),
    vision: async () => {
      calls.push('看图');
      return [{ match: 'unsure' }];
    },
  };
  const ask = session(
    (q, _, ai, profile) =>
      sources(q, async (url) => ({ url, bytes: mark, type: 'image/svg+xml' }), ai, profile),
    null,
    ai,
  );
  assert((await ask('微信')).image);
  assert.deepEqual(calls, []);
  const r = await ask('只从 https://example.org/demo-logo.svg 找 demo logo');
  assert.deepEqual(calls, ['看图']);
  assert(!r.image && !r.pending && !r.items.length);
});
test('AI 视觉失败隐藏未经核实的图片，模型给出的非索引链接不可用于检索', async () => {
  const ai = require('../web/intelligence').intelligence({
    chat: {
      completions: {
        create: async () => ({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  indices: [0, 0, 2, -1, 'https://bad.example'],
                  results: [{ index: 0, match: 'yes', placeholder: true }],
                }),
              },
            },
          ],
        }),
      },
    },
  });
  const rank = await ai.rank({ brand: 'demo' }, {}, 'demo', [{ url: 'https://example.org' }]);
  assert.deepEqual(rank.indices, [0]);
  const [r] = await ai.vision({ brand: 'demo' }, ['test']);
  assert.equal(r.match, 'no');
  const ask = session(from(file(mark)), null, {
    vision: async () => {
      throw Error('timeout');
    },
  });
  const result = await ask('demo');
  assert(!result.image && !result.pending && !result.items.length);
  assert.match(result.warnings.join(), /未完成 AI 看图/);
});
test('AI 推断的英文别名可用于图标库查询，但不能替代中文原名直接交付', async () => {
  const urls = [];
  const ai = {
    identify: async () => ({ names: ['花园科技', 'GardenTech'] }),
    vision: async () => [{ kind: 'logo', match: 'yes', brand: 'GardenTech' }],
  };
  const ask = session(
    (q, _, ai, profile) =>
      sources(
        q,
        async (url) => {
          urls.push(url);
          return { url, bytes: mark };
        },
        ai,
        profile,
      ).filter((x) => x.name === 'Simple Icons'),
    null,
    ai,
  );
  const r = await ask('花园科技');
  assert(urls[0].endsWith('/gardentech.svg'));
  assert.equal(r.query.brand, '花园科技');
  assert(!r.image && r.pending);
});

test('特斯拉中英文同一可信品牌，普通需求在图标库停止，完整版继续到 Commons', async () => {
  const calls = [];
  const get = async (url) => {
    calls.push(url);
    if (url.includes('/tesla.svg')) return { url, bytes: mark };
    if (url.includes('/w/api.php')) {
      const titles = new URL(url).searchParams.get('titles');
      assert(titles.includes('File:Tesla Motors.svg') && titles.includes('特斯拉'));
      return {
        bytes: Buffer.from(
          JSON.stringify({
            query: {
              pages: {
                1: {
                  title: 'File:Tesla Motors.svg',
                  imageinfo: [{ url: 'https://upload.wikimedia.org/Tesla_Motors.svg' }],
                },
              },
            },
          }),
        ),
      };
    }
    if (url.includes('/Tesla_Motors.svg'))
      return {
        url,
        bytes: svg(
          '<g fill="#e82127"><circle cx="4" cy="4" r="3"/></g><metadata><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Bag><rdf:li>Tesla</rdf:li></rdf:Bag></rdf:RDF></metadata>',
        ),
      };
    throw Error('不应访问公网');
  };
  for (const input of ['特斯拉', 'Tesla', '特斯拉 完整版 白色 SVG']) {
    calls.length = 0;
    const ai = {
      identify: async () => ({ names: ['Tesla Corporation', 'Tesla'] }),
      vision: async () => [
        { kind: 'logo', match: 'yes', form: calls.length === 1 ? '纯图形' : '图文组合' },
      ],
    };
    const r = await session((q, _, ai, p) => sources(q, get, ai, p), null, ai)(input);
    assert.equal(r.image?.source, input.includes('完整版') ? 'Wikimedia Commons' : 'Simple Icons');
    assert.equal(calls.length, input.includes('完整版') ? 3 : 1);
    if (input.includes('完整版')) {
      assert.match(r.buffer.toString(), /#ffffff/);
      assert.match(r.buffer.toString(), /rdf:li/);
    }
  }
});
test('多个 AI 别名按次序去重，两个来源都能用第二个英文名', async () => {
  const terms = [];
  const get = async (url) => {
    const u = new URL(url);
    if (u.hostname === 'cdn.jsdelivr.net') {
      if (url.endsWith('/garden.svg')) return { url, bytes: mark };
      throw Error('HTTP 404');
    }
    if (u.hostname === 'commons.wikimedia.org') {
      const name = u.searchParams.get('gsrsearch');
      if (name) terms.push(name);
      return {
        bytes: Buffer.from(
          JSON.stringify({
            query: {
              pages:
                name === 'Garden logo'
                  ? [
                      {
                        title: 'File:Garden logo.png',
                        imageinfo: [{ url: 'https://upload.wikimedia.org/garden.png' }],
                      },
                    ]
                  : [],
            },
          }),
        ),
      };
    }
    return { url, bytes: await png() };
  };
  const [icons, commons] = sources({ brand: '花园科技' }, get, null, {
    names: ['Garden Tech', 'garden-tech', 'Garden'],
  });
  assert.equal((await icons.run())[0].verified, false);
  assert.equal(icons.stats.term, 'gardentech / garden');
  assert.equal((await commons.run())[0].verified, false);
  assert.deepEqual(terms, ['花园科技 logo', 'Garden Tech logo', 'Garden logo']);
});
test('仅提及品牌的新闻配图、车身照片和拼图不会作为 Logo 返回', async () => {
  const urls = [];
  const get = async (url) => {
    urls.push(url);
    if (url.endsWith('.svg')) return { url, bytes: mark };
    return {
      url,
      type: 'text/html',
      bytes: Buffer.from(
        '<img alt="特斯拉" src="/news.svg"><img alt="特斯拉 logo 车身照片" src="/badge.svg"><img alt="Tesla logo" src="/tesla-logo.svg">',
      ),
    };
  };
  const ai = {
    discover: async () => [
      { url: 'https://news.example/report', title: '特斯拉 Logo', snippet: '' },
    ],
    rank: async () => ({ indices: [0] }),
    vision: async () => [{ match: 'yes', kind: 'collage', brand: 'Tesla' }],
  };
  const r = await session(
    (q, _, ai, p) => sources(q, get, ai, p).filter((x) => x.name === 'AI 公网检索'),
    null,
    ai,
  )('特斯拉');
  assert.deepEqual(urls, ['https://news.example/report', 'https://news.example/tesla-logo.svg']);
  assert.equal(r.trace.at(-1).rejected, 1);
  assert(!r.items.length && !r.image && !r.pending);
});
test('视觉识别需同时通过整图类型和目标品牌校验，缺失判断也不放行', async () => {
  const kinds = [
    'photo',
    'mockup',
    'collage',
    'screenshot',
    'other',
    'uncertain',
    undefined,
    'logo',
    'logo',
  ];
  const ai = require('../web/intelligence').intelligence({
    chat: {
      completions: {
        create: async () => ({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  results: kinds.map((kind, index) => ({
                    kind,
                    index,
                    match: index === 7 ? 'unsure' : 'yes',
                    placeholder: false,
                  })),
                }),
              },
            },
          ],
        }),
      },
    },
  });
  const rows = await ai.vision(
    { brand: '特斯拉' },
    kinds.map(() => 'thumbnail'),
  );
  assert.deepEqual(
    rows.map((r) => r.match),
    [...Array(7).fill('no'), 'unsure', 'yes'],
  );
});
test('没有视觉核验时不展示普通网页图片，复杂实拍色调在看图前拒绝', async () => {
  const get = async (url) => ({ url, type: 'image/svg+xml', bytes: mark });
  const ask = session((q) => sources(q, get));
  const r = await ask('只从 https://example.org/demo-logo.svg 找 demo logo');
  assert(!r.items.length && !r.pending && !r.image);
  const data = Buffer.alloc(64 * 64 * 3);
  for (let i = 0; i < 4096; i++)
    data.writeUIntBE(((i & 15) << 20) | ((i & 240) << 8) | ((i >> 8) << 4), i * 3, 3);
  const bytes = await sharp(data, { raw: { width: 64, height: 64, channels: 3 } })
    .png()
    .toBuffer();
  let calls = 0;
  const result = await session(from(file(bytes)), null, {
    vision: async () => {
      calls++;
      return [{ kind: 'logo', match: 'yes' }];
    },
  })('demo');
  assert.equal(calls, 0);
  assert.equal(result.items.length, 0);
});
test('非 Logo 请求只提示范围，不影响已有选择', async () => {
  let calls = 0;
  const ask = session(
    () => {
      calls++;
      return [];
    },
    null,
    { identify: async () => ({ outOfScope: true }) },
  );
  const r = await ask('3Chat');
  for (const msg of ['特斯拉股价', '给我马斯克的照片', '讲个笑话', 'Tesla wallpaper']) {
    const answer = await ask(msg);
    assert.match(answer.msg, /只支持品牌 Logo/);
    assert(!answer.items && !answer.image);
  }
  assert.equal(calls, 0);
  assert((await ask('选择', { type: 'select', revision: r.revision, id: r.items[0].id })).image);
});
test('SVG 元数据只接受声明的静态词汇，拒绝脚本', async () => {
  const result = await session(
    from(file(svg('<metadata><script>alert(1)</script></metadata><circle cx="4" cy="4" r="3"/>'))),
  )('demo');
  assert(!result.items.length);
});

test('构成与布局分别筛选，纯图形可为横版，图文组合可为方形', async () => {
  const ask = session();
  const sap = await ask('SAP 纯图形 横版');
  assert.equal(sap.items[0].layout, '横版');
  assert.equal(sap.items[0].form, '纯图形');
  assert(sap.image);
  const jd = await ask('京东');
  const filtered = await ask('确认筛选', {
    type: 'filters',
    revision: jd.revision,
    values: { form: '图文组合', layout: '方形' },
  });
  assert.equal(filtered.items.length, 1);
  assert.equal(filtered.items[0].layout, '方形');
  assert.equal(filtered.items[0].form, '图文组合');
  assert.equal(filtered.info.width, filtered.info.height);
  assert.equal((await ask('取消方形')).query.layout, null);
  assert.equal((await ask('改成正方形')).query.layout, '方形');
  assert.equal((await ask('布局不限')).query.layout, null);
});
test('按原始画布宽高界定方形，临界值包含 10%，导出保留比例', async () => {
  for (const [w, h, layout] of [
    [110, 100, '方形'],
    [100, 110, '方形'],
    [111, 100, '横版'],
    [100, 111, '竖版'],
  ]) {
    const bytes = Buffer.from(mark.toString().replace('8 8', w + ' ' + h));
    const result = await session(from(file(bytes, { layout: '横版' })))('demo ' + layout + ' SVG');
    assert.equal(result.items[0].layout, layout);
    assert.equal(result.info.width, w);
    assert.equal(result.info.height, h);
  }
});
test('位图和外部 SVG 的原始比例优先于文件名和 AI 判断', async () => {
  const ai = {
    vision: async () => [{ kind: 'logo', match: 'yes', form: '纯图形', layout: '竖版' }],
  };
  const bitmap = await session(from(file(await png(), { layout: '方形' })), null, ai)('demo 横版');
  assert.equal(bitmap.items[0].layout, '横版');
  assert(bitmap.image);
  const result = await session(
    from(file(mark, { layout: '竖版' })),
    null,
    ai,
  )('特斯拉 纯图形 1:1 SVG');
  assert.equal(result.query.brand, '特斯拉');
  assert.equal(result.query.layout, '方形');
  assert.equal(result.items[0].layout, '方形');
  assert(result.image);
  const mismatch = await session(from(file(wideMark)))('demo 方形 SVG');
  assert(!mismatch.image && mismatch.pending);
  assert.match(mismatch.msg, /横版，需要方形/);
});

test('英文 square 布局与品牌 Square 分开解析，旧素材 ID 仍可直接使用', async () => {
  const { understand } = require('./fixtures/query');
  assert.deepEqual(await understand('square Tesla logo'), { brand: 'tesla', layout: '方形' });
  assert.deepEqual(await understand('Square logo'), { brand: 'square' });
  const legacy = await session()('wangyi-vertical');
  assert.equal(legacy.items[0].layout, '横版');
  assert.equal(legacy.image.name, 'wangyi-vertical.png');
});

test('小鹏官网带散列的黑白 Logo 优先检索，忽略语言链接和非品牌图片', async () => {
  const calls = [];
  const get = async (url) => {
    calls.push(url);
    if (url.endsWith('.svg')) return { url, bytes: mark, type: 'image/svg+xml' };
    return {
      url,
      bytes: Buffer.from(
        '<link rel="alternate" href="/zh/File:XPeng_logo.svg">' +
          '<img src="/black-logo.1234abcd.svg"><img src="/white-logo.abcd5678.svg">' +
          '<img src="/wangan_logo.01234567.png">',
      ),
    };
  };
  const ask = session((q) => sources(q, get), null, {
    vision: async (_, imgs) => imgs.map(() => ({ kind: 'logo', match: 'yes' })),
  });
  const r = await ask('小鹏');
  assert.equal(calls[0], 'https://www.xiaopeng.com/');
  assert.equal(calls.length, 3);
  assert(r.items[0].origins[0].official);
  assert.equal(r.items[0].gaps.length, 0);
  assert(r.image);
});

test('Commons 下载触发 429 时不再换词重复请求', async () => {
  const calls = [];
  const provider = sources({ brand: 'demo' }, async (url) => {
    calls.push(url);
    if (url.endsWith('.svg')) throw Error('HTTP 429');
    const page = {
      title: 'File:Demo logo.svg',
      imageinfo: [{ url: 'https://upload.wikimedia.org/demo.svg' }],
    };
    return { bytes: Buffer.from(JSON.stringify({ query: { pages: [page] } })) };
  }).find((p) => p.name === 'Wikimedia Commons');
  await assert.rejects(provider.run(), /HTTP 429/);
  assert.equal(calls.length, 2);
  assert.equal(provider.stats.failures[0].status, 429);
  assert.equal(provider.stats.failures[0].stage, '图片');
});

test('Commons 全文搜索繁忙后仅重试一次，记录 HTTP 200 中的 API 错误', async () => {
  let attempts = 0;
  const provider = sources({ brand: 'demo' }, async (url) => {
    const busy = url.includes('gsrsearch') && ++attempts === 1;
    return {
      status: 200,
      bytes: Buffer.from(
        busy ? '{"error":{"code":"cirrussearch-too-busy-error"}}' : '{"query":{}}',
      ),
    };
  }).find((p) => p.name === 'Wikimedia Commons');
  assert.deepEqual(await provider.run(), []);
  assert.equal(attempts, 2);
  assert.match(provider.stats.failures[0].reason, /cirrussearch-too-busy-error/);
  assert.equal(provider.stats.failures[0].status, 200);
});

test('检索记录区分页面 403 和图片 404，去除查询参数和片段', async () => {
  const ai = {
    discover: async () => [
      { url: 'https://example.org/a?token=secret#secret' },
      { url: 'https://example.org/b' },
    ],
    rank: async () => ({ indices: [0, 1] }),
  };
  const get = async (url) => {
    if (url.includes('token')) throw Error('HTTP 403');
    if (url.includes('.svg')) throw Error('HTTP 404');
    return { url, bytes: Buffer.from('<img src="/demo-logo.svg?secret">') };
  };
  const ask = session((q) => sources(q, get, ai).filter((p) => p.name === 'AI 公网检索'));
  const r = await ask('demo');
  const failures = r.trace.at(-1).failures;
  assert.deepEqual(
    failures.map((f) => [f.stage, f.status]),
    [
      ['页面', 403],
      ['图片', 404],
    ],
  );
  assert(failures.every((f) => f.ms >= 0 && !f.url.includes('secret')));
});

test('页面连接重置后重试一次，保留第一次失败的记录', async () => {
  let calls = 0;
  const [site] = sources({ site: 'example.org', only: true, brand: 'demo' }, async (url) => {
    if (++calls === 1) throw Object.assign(Error('reset'), { code: 'ECONNRESET' });
    return { url, type: 'image/svg+xml', bytes: mark };
  });
  await site.run();
  assert.equal(calls, 2);
  assert.equal(site.stats.failures[0].reason, 'ECONNRESET');
});

test('自动交付后改成红色 SVG 沿用同一横版原件，不重新检索', async () => {
  let searches = 0;
  const ask = session(() => {
    searches++;
    return from(file(searches === 1 ? wideMark : mark, { brand: '小鹏' }))();
  });
  const first = await ask('小鹏');
  assert.equal(first.image.ext, 'png');
  const second = await ask('改成红色 svg');
  assert.equal(searches, 1);
  assert.equal(second.selected, first.selected);
  assert.equal(second.items[0].layout, '横版');
  assert.equal(second.image.ext, 'svg');
  assert.match(second.buffer.toString(), /fill="#ff0000"/);
  assert.equal(second.trace.length, 0);
  await ask('重新搜索');
  assert.equal(searches, 2);
});

test('原件是位图时追问 SVG 先说明限制，不自动替换素材', async () => {
  let searches = 0;
  const bitmap = await png();
  const ask = session(() => from(file(++searches === 1 ? bitmap : mark))());
  const first = await ask('demo');
  const second = await ask('改成 SVG');
  assert.equal(searches, 1);
  assert.equal(second.pending, first.selected);
  assert.match(second.msg, /位图/);
  assert(!second.image);
});

test('询问带文字的版本直接查找图文组合，继续找时保留导出设置', async () => {
  const icon = file(mark, { form: '纯图形' });
  const lockup = file(wideMark, { form: '图文组合' });
  let available = false;
  const ask = session(() => from(...(available ? [icon, lockup] : [icon]))());
  const first = await ask('demo 蓝色 透明背景 SVG');
  assert.ok(first.image);
  const missing = await ask('有带文字的版本吗？');
  assert.match(missing.msg, /未找到.*图文组合/);
  assert.ok(!missing.image);
  available = true;
  const next = await ask('继续找其他版本');
  assert.equal(next.query.brand, first.query.brand);
  assert.equal(next.query.form, '图文组合');
  assert.equal(next.query.color, first.query.color);
  assert.equal(next.query.bg, 'transparent');
  assert.equal(next.image.ext, 'svg');
  assert.equal(next.items[0].form, '图文组合');
  const more = await ask('继续找其他版本');
  assert.equal(more.query.form, '图文组合');
  assert.deepEqual(more.items, []);
  assert.ok(!more.image);
});

test('在线规划读取答复和未满足条件，模型决定换用公网策略，不能改写原规格', async () => {
  const inputs = [],
    attempts = [];
  const handler = createChat({
    planner: async (data) => {
      if (data.phase === 'asset') return { kind: 'approve' };
      inputs.push(data);
      if (data.phase === 'review')
        return { kind: 'retry', strategy: 'web', changes: { color: '#ff0000' } };
      if (!data.brand)
        return {
          kind: 'search',
          brand: 'demo',
          changes: { color: '#123456', format: 'svg', bg: 'transparent' },
        };
      if (!data.unmet) return { kind: 'search', changes: { form: '图文组合' } };
      return { kind: 'more', different: true };
    },
    providers: (q) => [
      {
        name: '开放公网 · Bing',
        run: async () => {
          attempts.push(q);
          if (!q.form) return [file(mark, { form: '纯图形' })];
          return attempts.length === 5 ? [file(wideMark, { form: '图文组合' })] : [];
        },
      },
    ],
  });
  async function turn(message) {
    let result;
    await handler({ body: { message, sessionId: 'planned' } }, { json: (r) => (result = r) });
    return result;
  }
  const first = await turn('demo 请来一份矢量的');
  const missing = await turn('品牌名怎么不见了，我想连标识一起摆上去');
  assert.equal(inputs[1].turns.at(-1).result, first[0].data);
  assert.equal(inputs[2].phase, 'review');
  assert.equal(inputs[2].lastSearch.at(-1).added, 0);
  assert.equal(attempts.length, 3);
  assert.ok(!missing.some((r) => r.type === 'image'));
  const next = await turn('再到别处碰一下运气');
  assert.equal(inputs[3].unmet.form, '图文组合');
  assert.equal(inputs[3].turns.at(-1).result, missing[0].data);
  assert.equal(attempts.length, 5);
  assert.equal(attempts.at(-1).color, '#123456');
  assert.equal(next.find((r) => r.type === 'image')?.ext, 'svg');
  assert.equal(next.find((r) => r.type === 'results').data.items[0].form, '图文组合');
});

test('无标注外部 SVG 和内部 SVG 产生相同区域，按实际像素验证独立改色与隐藏', async () => {
  const { inspect, output } = require('../web/external-media');
  const original = catalog.find((i) => i.id === '3chat-circle');
  const item = await inspect({ bytes: original.read() });
  const internal = await inspect(original);
  assert.deepEqual(item.regions, internal.regions);
  assert.equal(item.regions.length, 2);
  const [outer, inner] = item.regions;
  const { buffer } = await output(item, {
    format: 'svg',
    regions: { [outer.id]: 'hidden', [inner.id]: '#ff8800' },
  });
  const data = await sharp(buffer).resize(64, 64).ensureAlpha().raw().toBuffer();
  assert.equal(data[(10 * 64 + 32) * 4 + 3], 0);
  assert.equal(data.readUInt32BE((32 * 64 + 32) * 4), 0xff8800ff);
  await assert.rejects(output(item, { regions: { r999: '#ffffff' } }), /未知/);
  await assert.rejects(output(item, { regions: { r1: 'url(#x)' } }), /颜色/);
  await assert.rejects(
    output(item, { regionAsset: 'different', regions: { r1: 'hidden' } }),
    /原素材/,
  );
});

test('同色路径、父级继承、行内样式和描边分别定位，忽略隐藏和定义节点', async () => {
  const { inspect, output } = require('../web/external-media');
  const bytes = Buffer.from(
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 40"><defs><rect width="30" height="30"/></defs><g fill="#112233" transform="translate(5 5)"><path d="M0 0h30v30H0z"/><rect x="40" width="30" height="30" style="fill:#112233;stroke:#123456;stroke-width:4"/><circle cx="95" cy="15" r="15"/><circle cx="15" cy="15" r="9" display="none"/></g></svg>',
  );
  const a = await inspect({ bytes });
  assert.equal(a.regions.length, 4);
  const [left, center, border, right] = a.regions;
  assert.equal(left.original, right.original);
  assert.equal(border.key, 'stroke');
  assert.equal(center.group, left.group);
  const { buffer } = await output(a, {
    format: 'svg',
    regions: { [center.id]: '#aa00cc', [border.id]: '#00aa55' },
  });
  const px = await sharp(buffer).ensureAlpha().raw().toBuffer();
  assert.deepEqual(
    [20, 45, 60, 100].map((x) => px.readUInt32BE((20 * 120 + x) * 4)),
    [0x112233ff, 0x00aa55ff, 0xaa00ccff, 0x112233ff],
  );
});

test('混合渐变文件只提供独立纯色节点，禁改色标记不可绕过', async () => {
  const { inspect, output } = require('../web/external-media');
  const bytes = svg(
    '<defs><linearGradient id="a"><stop stop-color="red"/><stop offset="1" stop-color="blue"/></linearGradient></defs><rect width="4" height="8" fill="url(#a)"/><circle cx="6" cy="4" r="2" fill="red"/>',
  );
  const item = await inspect({ bytes });
  assert.equal(item.regions.length, 1);
  const { buffer } = await output(item, { format: 'svg', regions: { r1: '#000000' } });
  assert.match(buffer.toString(), /fill="url\(#a\)"/);
  const blocked = await inspect({ bytes, colorEditable: false });
  assert.ok(!blocked.regions);
  await assert.rejects(output(blocked, { regions: { r1: '#ffff00' } }), /禁止改色/);
});

test('分区按钮绑定当前版本，恢复原色和跨版本防护', async () => {
  const { createChat } = require('../web/chat');
  const handler = createChat({
    providers: () => [],
    planner: async () => ({ kind: 'search', brand: '3chat' }),
  });
  async function ask(message, action) {
    let reply;
    await handler(
      { body: { message, action, sessionId: 'region-button' } },
      { json: (r) => (reply = r) },
    );
    return reply.find((r) => r.type === 'results')?.data;
  }
  const list = await ask('3chat');
  const id = list.items[1].id;
  const current = await ask('选择', { type: 'select', id, revision: list.revision });
  const action = {
    type: 'regions',
    id,
    revision: current.revision,
    values: { r1: '#aabbcc', r2: '#112233' },
  };
  const changed = await ask('分区', action);
  assert.deepEqual(
    changed.items[0].regions.map((r) => r.current),
    ['#aabbcc', '#112233'],
  );
  assert.equal(await ask('过期', action), undefined);
  const restored = await ask('恢复', {
    ...action,
    revision: changed.revision,
    values: { r1: null },
  });
  assert.deepEqual(
    restored.items[0].regions.map((r) => r.current),
    ['#000000', '#112233'],
  );
});

test('无背景标注的铺底路径必须实际试隐藏并验证，透明背景不能靠猜测', async () => {
  const { inspect, output } = require('../web/external-media');
  const { capabilities } = require('../web/capabilities');
  const { plan } = require('../web/search');
  const item = await inspect({
    bytes: svg('<path d="M0 0H8V8H0Z" fill="#abcdef"/><circle cx="4" cy="4" r="2"/>'),
  });
  assert.deepEqual(capabilities(item).canvas.hideForTransparency, ['r1']);
  assert.ok(plan(item, { bg: 'transparent' }).gaps.length);
  const q = { bg: 'transparent', format: 'svg', regions: { r1: 'hidden' } };
  assert.deepEqual(plan(item, q).gaps, []);
  const { buffer } = await output(item, q);
  const pixels = await sharp(buffer).resize(40, 40).ensureAlpha().raw().toBuffer();
  assert.equal(pixels[3], 0);
  assert.equal(pixels[(20 * 40 + 20) * 4 + 3], 255);
  const covered = await inspect({
    bytes: svg(
      '<rect width="8" height="8" fill="red"/><path d="M0 0H8V8H0Z" fill="#abcdef"/><circle cx="4" cy="4" r="2"/>',
    ),
  });
  assert.deepEqual(capabilities(covered).canvas.hideForTransparency, []);
});
