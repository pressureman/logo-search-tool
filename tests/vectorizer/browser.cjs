const { chromium } = require('playwright');
const express = require('express'),
  fs = require('node:fs'),
  path = require('node:path'),
  assert = require('node:assert/strict'),
  sharp = require('sharp');
const { createChat } = require('../../web/chat');
const samples = require('./samples.cjs');
(async () => {
  const dir = fs.mkdtempSync('/tmp/logoman-trace-');
  console.log('Evidence', dir);
  const cases = await samples(dir);
  const bytes = fs.readFileSync(path.join(dir, 'nested.png'));
  const app = express();
  app.use(express.json(), express.static('client/dist'));
  const chat = createChat({
    providers: () => [
      {
        name: 'fixture',
        run: async () => [
          {
            brand: 'demo',
            source: 'Example',
            url: 'https://example.org/mark.png',
            bytes,
            verified: true,
          },
        ],
      },
    ],
    planner: async (d) =>
      d.phase === 'asset'
        ? { kind: 'approve' }
        : d.message === 'demo'
          ? { kind: 'search', brand: 'demo' }
          : { kind: 'vectorize', target: 'current', settings: { color: '#ff5500' } },
  });
  const plans=[]
  app.post('/chat/vector-plan',(req,res)=>{
   plans.push(req.body)
   if(req.body.message==='demo')return res.json({action:'search'})
   if(req.body.message==='蓝色 SVG')return res.json({action:'apply',color:'#0066ff',format:'svg'})
   if(req.body.message==='小图黑色 SVG')return res.json({action:'apply',color:'#000000',format:'svg',enhance:true})
   if(req.body.message==='再做两倍')return res.json({action:'apply',format:'png',scale:2})
   res.json({action:'ask',note:'你希望如何处理这张位图？'})
  })
  app.post('/chat', chat);
  const server = app.listen(0, '127.0.0.1');
  const browser = await chromium.launch();
  const p = await browser.newPage({ viewport: { width: 1340, height: 850 } });
  p.setDefaultTimeout(9000);
  // Observe the real worker messages so every regression run can be inspected offline.
  await p.addInitScript(() => {
    window.Worker = class extends Worker {
      constructor(...args) {
        super(...args);
        this.addEventListener('message', ({ data }) => {
          window.traceResult = data;
        });
      }
      postMessage(message, ...args) {
        window.traceConfig = message.config;
        super.postMessage(message, ...args);
      }
    };
  });
  const errors = [];
  p.on('pageerror', (e) => errors.push(e.message));
  const button = (name) => p.getByRole('button', { name, exact: true });
  const ready = async () => p.waitForFunction(() => document.querySelector('.vx-primary:enabled'));
  const save = async (format, name) => {
    const [dl] = await Promise.all([p.waitForEvent('download'), button('导出 ' + format).click()]);
    const out = path.join(dir, name + '.' + format.toLowerCase());
    await dl.saveAs(out);
    return out;
  };
  try {
    await p.goto('http://127.0.0.1:' + server.address().port);
    let calls = 0;
    p.on('request', (r) => {
      if (r.method() === 'POST') calls++;
    });
    for (const [key] of cases) {
      const input = path.join(dir, key + (key === 'compressed' ? '.jpg' : '.png'));
      await p.getByLabel('导入 Logo 位图').first().setInputFiles(input);
      await button('手动调整').waitFor()
      assert.equal(await p.locator('dialog.vx').count(),0)
      await button('手动调整').click()
      await ready();
      const evidence = await p.evaluate(() => {
        const {
          graph: { w, h, labels, regions },
          states,
          mask,
          warning,
        } = window.traceResult;
        function image(color) {
          const c = document.createElement('canvas');
          c.width = w;
          c.height = h;
          const ctx = c.getContext('2d'),
            data = ctx.createImageData(w, h);
          const words = new Uint32Array(data.data.buffer);
          for (let i = 0; i < words.length; i++) words[i] = color(i);
          ctx.putImageData(data, 0, 0);
          return c.toDataURL().split(',')[1];
        }
        return {
          graph: { w, h, regions, states, warning, config: window.traceConfig },
          mask: image((i) => (mask[i] ? 0xff000000 : 0)),
          labels: image((i) => 0xff000000 | (((labels[i] + 1) * 2654435761) & 0xffffff)),
        };
      });
      fs.writeFileSync(
        path.join(dir, key + '-regions.json'),
        JSON.stringify(evidence.graph, null, 2),
      );
      for (const k of ['mask', 'labels'])
        fs.writeFileSync(
          path.join(dir, key + '-' + k + '.png'),
          Buffer.from(evidence[k], 'base64'),
        );
      const svg = await save('SVG', key + '-output'),
        text = fs.readFileSync(svg, 'utf8');
      assert.match(text, /<path /);
      assert.match(text, /viewBox=/);
      assert.doesNotMatch(text, /base64|<image|<text/);
      const { data, info } = await sharp(svg)
        .ensureAlpha()
        .raw()
        .toBuffer({ resolveWithObject: true });
      const { width, height } = await sharp(input).metadata();
      assert.equal(info.width, width);
      assert.equal(info.height, height);
      const alpha = (x, y) => data[(info.width * y + x) * 4 + 3];
      assert(data.some((x, i) => i % 4 === 3 && x === 0));
      await button('PNG').click();
      await save('PNG', key + '-output');
      await button('SVG').click();
      if (key === 'favicon') {
        await p.getByLabel('常规增强', { exact: false }).check();
        await ready();
        assert.equal(await p.evaluate(() => window.traceResult.graph.w), width * Math.ceil(512 / width));
      }
      if (key === 'light') {
        await p.screenshot({ path: path.join(dir, 'preview.png') });
        assert.equal(alpha(192, 192), 0);
        assert.equal(alpha(192, 60), 255);
        await p.locator('.vx-list button').nth(2).click();
        await button('忽略').click();
        await p.locator('.vx-list button').nth(2).getByText('忽略').waitFor();
        await ready();
        assert.equal(
          await p.locator('.vx-list button').nth(2).locator('small').last().innerText(),
          '忽略',
        );
        await p.getByTitle('撤销').click();
        await ready();
        await p.getByTitle('重做').click();
        await ready();
        await p.getByTitle('撤销').click();
        await ready();
        await p.locator('.vx-picture').first().click();
        assert.equal(await p.getByAltText('所选区域').count(), 2);
        await button('清除').click();
        await button('PNG').click();
        const png = await save('PNG', 'download');
        const buf = await sharp(png).ensureAlpha().raw().toBuffer();
        assert.equal(buf[(192 * 384 + 192) * 4 + 3], 0);
        await button('WEBP').click();
        const webp = await save('WEBP', 'download');
        assert((await sharp(webp).metadata()).hasAlpha);
      }
      console.log(key, (await p.locator('.vx-status').innerText()).slice(0, 50));
      await button('关闭工作台').click();
    }
    // A 32-bit BMP assembled from real pixels and a WebP copied from the exported logo.
    const source = await sharp(bytes).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    const { width: w, height: h } = source.info,
      bmp = Buffer.alloc(54 + w * h * 4);
    bmp.write('BM');
    bmp.writeUInt32LE(bmp.length, 2);
    bmp.writeUInt32LE(54, 10);
    bmp.writeUInt32LE(40, 14);
    bmp.writeInt32LE(w, 18);
    bmp.writeInt32LE(-h, 22);
    bmp.writeUInt16LE(1, 26);
    bmp.writeUInt16LE(32, 28);
    for (let i = 0; i < source.data.length; i += 4) {
      const [r, g, b, a] = source.data.subarray(i, i + 4);
      bmp.set(a ? [b, g, r, 255] : [255, 255, 255, 255], 54 + i);
    }
    for (const [event, ext, data] of [
      ['drop', 'bmp', bmp],
      ['paste', 'webp', fs.readFileSync(path.join(dir, 'download.webp'))],
    ]) {
      await p.evaluate(
        ({ event, ext, buf }) => {
          const transfer = new DataTransfer();
          transfer.items.add(
            new File([Uint8Array.from(atob(buf), (c) => c.charCodeAt(0))], 'sample.' + ext, {
              type: 'image/' + ext,
            }),
          );
          window.dispatchEvent(
            event === 'paste'
              ? new ClipboardEvent('paste', { clipboardData: transfer })
              : new DragEvent('drop', { dataTransfer: transfer }),
          );
        },
        { event, ext, buf: data.toString('base64') },
      );
      await p.getByText('sample.'+ext,{exact:true}).first().waitFor()
      assert.equal(await p.locator('dialog.vx').count(),0)
      await button('手动调整').click()
      await ready();
      assert.equal(await p.locator('.vx-name').innerText(), 'sample.' + ext);
      await button('关闭工作台').click();
    }
    assert.equal(calls, 0);
    // Independent high-resolution fixture. The worker sees only the
    // downsampled upload. A malformed ellipse arc used to truncate all
    // subsequent contours, including the angular stroke on the right.
    const sample = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="384" height="256">
      <ellipse cx="76" cy="65" rx="51" ry="34"/>
      <path fill-rule="evenodd" d="M20 130H136V232H20Z M52 158H106V204H52Z"/>
      <path d="M170 18H214V153L339 56L364 88L190 226L170 206Z"/>
    </svg>`);
    const low = await sharp(sample).resize(48, 32).png().toBuffer();
    await p.getByLabel('导入 Logo 位图').first().setInputFiles({
      name:'corners.png', mimeType:'image/png', buffer:low
    });
    await button('手动调整').click();
    await ready();
    await p.getByLabel('常规增强', { exact: false }).check();
    await ready();
    const result = await p.evaluate(() => window.traceResult.audit);
    assert(result.geometry && result.straight >= 3 && result.corners >= 2);
    const traced = await save('SVG','corners');
    const xml = fs.readFileSync(traced,'utf8');
    assert.doesNotMatch(xml, /NaN|Infinity|undefined|<image/);
    const opacity = async image => sharp(image).resize(384,256)
      .ensureAlpha().extractChannel(3).raw().toBuffer();
    const before = await opacity(sample), after = await opacity(traced);
    let intersection = 0, union = 0;
    for (let i=0; i<after.length; i++) {
      intersection += Math.min(before[i],after[i]);
      union += Math.max(before[i],after[i]);
    }
    assert(intersection / union > .93);
    assert(after[65*384+76] > 245 && after[170*384+80] === 0 && after[80*384+190] > 245);
    await button('关闭工作台').click();
    const input = p.getByLabel('Message input');
    await p.locator('.aui-attachment-tile-remove').click()
    await input.fill('蓝色 SVG')
    await p.getByLabel('导入 Logo 位图').first().setInputFiles(path.join(dir,'light.png'))
    await p.getByText('允许 AI 查看缩略图').waitFor()
    assert.equal(await input.inputValue(),'蓝色 SVG')
    assert.equal(calls,0)
    await input.press('Enter')
    await p.getByRole('link',{name:'下载 SVG'}).waitFor()
    assert.equal(plans[0].preview,undefined)
    assert.equal(plans[0].regions.length,5)
    assert.equal(await p.locator('dialog.vx').count(),0)
    await input.fill('再做两倍')
    await input.press('Enter')
    const [dl]=await Promise.all([p.waitForEvent('download'),p.getByRole('link',{name:'下载 PNG'}).click()])
    await dl.saveAs(path.join(dir,'chat.png'))
    const {data:rgba,info}=await sharp(path.join(dir,'chat.png')).ensureAlpha().raw().toBuffer({resolveWithObject:true})
    assert.equal(info.width,768)
    assert.equal(rgba.readUInt32BE(4*(120*768+384)),0x0066ffff)
    assert.equal(rgba[(384*768+384)*4+3],0)
    assert.deepEqual(plans[1].history,['蓝色 SVG'])
    await button('手动调整').last().click()
    await ready()
    assert.equal(await p.getByLabel('输出颜色').inputValue(),'#0066ff')
    await button('关闭工作台').click()
    const tiny=path.join(dir,'tiny.png')
    await sharp(bytes).resize(36,36).png().toFile(tiny)
    await p.getByLabel('导入 Logo 位图').first().setInputFiles(tiny)
    await input.fill('小图黑色 SVG')
    await input.press('Enter')
    await p.getByText(/SVG · 540 × 540/).waitFor()
    const card=p.locator('[aria-label="图片处理结果"]').last()
    await card.locator('img').waitFor()
    await p.waitForFunction(()=>{
      const img=document.querySelector('[aria-label="图片处理结果"]:last-of-type img')
      return img instanceof HTMLImageElement && img.complete && img.naturalWidth>0
    })
    const preview=await card.locator('img').evaluate(img=>{
      const c=document.createElement('canvas'); c.width=img.naturalWidth;c.height=img.naturalHeight
      const x=c.getContext('2d');x.drawImage(img,0,0)
      const d=x.getImageData(0,0,c.width,c.height).data
      return {w:c.width,h:c.height,visible:Array.from(d).some((_,i)=>i%4===3&&d[i]>0)}
    })
    assert.equal(preview.w,540)
    assert.equal(preview.h,540)
    assert.equal(preview.visible,true)
    await p.getByLabel('导入 Logo 位图').first().setInputFiles(path.join(dir,'nested.png'))
    await p.getByLabel('允许 AI 查看缩略图').check()
    await p.getByRole('button',{name:'Send message'}).click()
    await p.getByText('你希望如何处理这张位图？').waitFor()
    assert.match(plans[3].preview,/^data:image\/webp/)
    assert.equal(await p.locator('dialog.vx').count(),0)
    await input.fill('demo');
    await input.press('Enter');
    await button('位图处理 · 描摹 SVG').click();
    await ready();
    assert.equal(
      await p
        .locator('.vx-right small')
        .first()
        .innerText()
        .then((x) => x.split(' ·')[0]),
      '256 × 256',
    );
    await button('关闭工作台').click();
    await input.fill('将这个位图转成橙色矢量');
    await input.press('Enter');
    await p.getByText(/#ff5500/).last().waitFor()
    assert.equal(await p.locator('dialog.vx').count(),0)
    await button('手动调整').last().click()
    await ready()
    assert.equal(await p.getByLabel('输出颜色').inputValue(), '#ff5500');
    assert.deepEqual(errors, []);
    console.log('Local and public source checks passed');
  } catch (e) {
    console.log((await p.locator('body').innerText()).slice(-520), errors);
    throw e;
  } finally {
    await browser.close();
    server.close();
  }
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
