// Explicit opt-in integration checks. Never run during the deterministic suite.
const assert = require('node:assert/strict');
const { modelIntent } = require('../web/intent');
const { createChat } = require('../web/chat');
const { sources, fetchPublic } = require('../web/sources');
const { intelligence } = require('../web/intelligence');
const client =
  process.env.DEEPSEEK_API_KEY &&
  new (require('openai'))({
    apiKey: process.env.DEEPSEEK_API_KEY,
    baseURL: 'https://api.deepseek.com',
  });
const ai = client && intelligence(client);
const sharp = require('sharp');
const fs = require('node:fs');
const dir = fs.mkdtempSync('/tmp/logoman-live-');
async function verify(label, message, providers) {
  const chat = createChat({ providers, ai, planner: modelIntent(client) });
  let response;
  await chat({ body: { message, sessionId: label } }, { json: (r) => (response = r) });
  const result = response.find((r) => r.type === 'results')?.data;
  assert(result?.items.length, label + ': ' + JSON.stringify(result?.warnings));
  const choice = result.items[0];
  if (!result.selected) {
    await chat(
      {
        body: {
          message: '选择',
          sessionId: label,
          action: { type: 'select', id: choice.id, revision: result.revision },
        },
      },
      { json: (r) => (response = r) },
    );
  }
  if (response.find((r) => r.type === 'results')?.data.pending) {
    await chat({ body: { message: '确认', sessionId: label } }, { json: (r) => (response = r) });
  }
  const file = response.find((r) => r.type === 'image');
  assert(file, '没有取得可验证的下载文件');
  const img = Buffer.from(file.data, 'base64');
  const info = await sharp(img).metadata();
  fs.writeFileSync(dir + '/' + label + '.' + info.format, img);
  const record = {
    label,
    origin: result.items[0].origins,
    delivered: !!file,
    format: info.format,
    width: info.width,
    warnings: result.warnings,
  };
  fs.writeFileSync(dir + '/' + label + '.json', JSON.stringify(record, null, 2));
  console.log(record);
}
(async () => {
  console.log(dir);
  const only = (name) => (q, _, ai, profile) =>
    sources(q, undefined, ai, profile).filter((p) => p.name === name);

  if (!ai) {
    console.log('未配置 AI，跳过需要视觉核验的联网用例');
    return;
  }
  await verify('icon', '特斯拉 SVG', only('Simple Icons'));
  await verify('commons', 'Tesla 完整版 SVG', only('Wikimedia Commons'));
  await verify('site', '只从 https://github.githubassets.com/favicons/favicon.svg 找 GitHub logo');
  let searched = false,
    read = false;
  await verify('internet', 'GitHub logo', (q) => [
    sources(q, async (...args) => {
      const result = await fetchPublic(...args);
      if (new URL(result.url).hostname === 'www.bing.com') searched = true;
      else if (searched && /github\.com/.test(result.url)) read = true;
      return result;
    }).at(-1),
  ]);
  assert(searched && read, '必须实际读取公网搜索及结果页');
  const parse = modelIntent(client);
  const raw = await parse({
    message: '帮我找微软的标志，图案和文字左右排列，纯白透明底，SVG 格式',
  });
  const result = { brand: raw.brand, ...raw.changes };
  console.log('Intent:', result.brand, result.form, result.layout, result.color, result.format);
  assert(
    /Microsoft|微软/i.test(result.brand) && result.layout === '横版' && result.format === 'svg',
  );
})().catch((e) => {
  console.error(
    e.name,
    e.status || '',
    e instanceof assert.AssertionError ? e.message : '联网验证失败',
  );
  process.exitCode = 1;
});
