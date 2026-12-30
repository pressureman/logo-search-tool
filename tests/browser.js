const { chromium } = require('playwright');
const express = require('express');
const assert = require('node:assert/strict');
const sharp = require('sharp');
const fs = require('node:fs');
const { createChat } = require('./fixtures/chat');
const dir = fs.mkdtempSync('/tmp/logoman-web-');
(async () => {
  const app = express();
  app.use(express.json(), express.static('client/dist'));
  let release;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  const chat = createChat({
    compose: async ({ mode }) =>
      mode === 'choose' ? '找到了 {count}。{v1}，{v2}。你想选哪款？' : null,
    providers: () => [
      {
        name: 'test.example',
        run: async () => {
          await gate;
          return [];
        },
      },
    ],
    directory: dir + '/sessions',
  });
  app.post('/chat', chat);
  app.delete('/chat', chat);
  const server = app.listen(0, '127.0.0.1');
  let browser;
  try {
    browser = await chromium.launch();
    const page = await browser.newPage({ viewport: { width: 1240, height: 880 } });
    page.setDefaultTimeout(7500);
    let sent = 0;
    page.on('request', (r) => {
      if (r.url().endsWith('/chat')) sent++;
    });
    page.on('pageerror', (e) => console.error('page error', e.message));
    page.on('response', async (r) => {
      if (r.url().endsWith('/chat')) console.log(r.request().method(), r.status());
    });
    await page.goto('http://127.0.0.1:' + server.address().port);
    const send = async (value) => {
      await page.getByLabel('Message input').fill(value);
      await page.getByLabel('Message input').press('Enter');
    };
    const latest = page.locator('[aria-label="Logo 搜索结果"]').last();
    const filters = latest.getByRole('group', { name: '筛选条件' });
    const save = async (name) => {
      const [file] = await Promise.all([
        page.waitForEvent('download'),
        latest.getByText('下载 PNG', { exact: true }).click(),
      ]);
      await file.saveAs(dir + '/' + name);
      return sharp(dir + '/' + name);
    };
    try {
      await send('UnknownLogoXYZ');
      const live = page.getByRole('button', { name: /正在查询素材网站/ });
      await live.click();
      await page.getByText('查询内部素材库', { exact: true }).waitFor();
      release();
      await latest.getByText('重试', { exact: true }).waitFor();
      assert.equal(await latest.locator('article').count(), 0);
      assert.equal(await filters.count(), 0);
      const progress = page.getByRole('button', { name: /处理过程.*用时/ }).last();
      assert.equal(await progress.getAttribute('aria-expanded'), 'false');
      await send('3chat 纯图形 SVG');
      await latest.locator('article').nth(1).waitFor();
      await page.getByText(/找到了 2 个版本.*你想选哪款/).waitFor();
      await progress.click();
      await page.getByText(/共 3 个版本，符合要求 2 个。排除 1 个.*图文组合/).waitFor();
      await page.screenshot({ path: dir + '/process.png' });
      await progress.click();
      await send('重新开始');
      await page.getByText(/已清空当前任务/).waitFor();
      await send('3chat 纯白');
      await latest.locator('article').nth(1).waitFor();
      await filters.waitFor();
      assert.equal(await latest.getByLabel('颜色').inputValue(), '#ffffff');
      await latest.getByLabel('颜色').selectOption('');
      await latest.getByText('确定', { exact: true }).click();
      await page.waitForFunction(
        () => document.querySelector('select[aria-label="颜色"]')?.value === '',
      );
      await latest.locator('article').nth(2).waitFor();
      assert.equal(await latest.getByText(/以下是相近方案/).count(), 0);
      await latest.getByText('透明背景').click();
      assert.equal(await latest.getByLabel('背景', { exact: true }).count(), 0);
      await latest.getByText('深色').click();
      await latest.getByText('浅色').click();
      await page.screenshot({ path: dir + '/results.png' });
      assert.deepEqual(await latest.getByLabel('布局').locator('option').allTextContents(), [
        '布局不限',
        '横版',
        '竖版',
        '方形',
      ]);
      const initial = sent;
      await latest.getByLabel('布局').selectOption('横版');
      await latest.getByLabel('构成').selectOption('图文组合');
      await latest.getByText('取消', { exact: true }).click();
      assert.equal(await latest.getByLabel('布局').inputValue(), '');
      assert.equal(await latest.getByLabel('构成').inputValue(), '');
      await latest.getByLabel('布局').selectOption('横版');
      await latest.getByLabel('构成').selectOption('图文组合');
      assert.equal(sent, initial);
      await latest.screenshot({ path: dir + '/draft.png' });
      await latest.getByText('确定', { exact: true }).click();
      await latest.getByText('下载 PNG').waitFor();
      assert.equal(sent, initial + 1);
      assert.equal(await filters.count(), 0);
      await send('改成纯白');
      await page.getByText('改色 #ffffff', { exact: false }).first().waitFor();
      assert.equal(await filters.count(), 0);
      await latest.getByText('原图', { exact: true }).waitFor();
      await latest.scrollIntoViewIfNeeded();
      await page.screenshot({ path: dir + '/comparison.png' });
      const white = await save('white.png');
      assert.equal((await white.metadata()).width, 512);
      const raw = await white.ensureAlpha().raw().toBuffer();
      assert(raw.some((v, i) => i % 4 === 3 && v > 128));
      for (let i = 0; i < raw.length; i += 4)
        if (raw[i + 3] > 128) assert(raw[i] === 255 && raw[i + 1] === 255 && raw[i + 2] === 255);
      await send('京东图标 SVG');
      await latest.getByText('确认使用 PNG').waitFor();
      await latest.getByText('未找到符合全部条件的 Logo。以下是相近方案。').waitFor();
      await filters.waitFor();
      const cardText = await latest.locator('article').first().innerText();
      assert.match(cardText, /无矢量版，建议 PNG/);
      assert.doesNotMatch(cardText, /可导出|AI 识别|可改色|无纯矢量路径/);
      assert.equal(await latest.locator('a[download]').count(), 0);
      await latest.getByText('确认使用 PNG').click();
      const png = await save('accepted.png');
      assert.equal((await png.metadata()).format, 'png');
      await page.setViewportSize({ width: 390, height: 844 });
      await page.screenshot({ path: dir + '/mobile.png' });
      assert(await page.evaluate(() => document.body.scrollWidth <= innerWidth));
      await send('3chat');
      const options = page.getByRole('group', { name: '确认任务' });
      await options.getByText('重新搜索').click();
      await latest.getByText('打包下载 ZIP').click();
      const [archive] = await Promise.all([
        page.waitForEvent('download'),
        page.locator('[data-slot="file-download"]').last().click(),
      ]);
      await archive.saveAs(dir + '/logos.zip');
      assert.equal(
        Object.keys((await require('jszip').loadAsync(fs.readFileSync(dir + '/logos.zip'))).files)
          .length,
        3,
      );
      await send('京东');
      await options.getByText('重新搜索').click();
      await latest.locator('article').nth(1).waitFor();
      const beforeSquare = sent;
      await latest.getByLabel('布局').selectOption('方形');
      await latest.getByLabel('构成').selectOption('图文组合');
      assert.equal(sent, beforeSquare);
      await latest.getByText('确定', { exact: true }).click();
      await latest.getByText('下载 PNG').waitFor();
      assert.equal(sent, beforeSquare + 1);
      assert.equal(await filters.count(), 0);
      assert.equal(await latest.locator('article').count(), 1);
      assert.match(await latest.locator('article').innerText(), /图文组合 · 方形/);
      const square = await (await save('square.png')).metadata();
      assert.equal(square.width, square.height);
      await latest.screenshot({ path: dir + '/square-preview.png' });
      await page.setViewportSize({ width: 1240, height: 880 });
      await send('Apple');
      await latest.locator('a[download="apple.png"]').waitFor();
      await latest.getByText('下载 PNG').waitFor();
      await send('改成红色 SVG');
      await latest.getByText('下载 SVG').waitFor();
      await page.reload();
      const previous = page.locator('.aui-thread-list-item-trigger').first();
      await previous.click();
      await latest.getByText('下载 SVG').waitFor();
      await progress.click();
      await page.getByText('沿用当前素材', { exact: true }).last().waitFor();
      await page.getByText('校验文件', { exact: true }).last().waitFor();
      await progress.click();
      await send('换成白色');
      await page
        .getByText(/改色 #ffffff · SVG/)
        .last()
        .waitFor();
      await page.getByText('继续编辑', { exact: true }).last().click();
      await page.getByText(/已定位到历史版本/).waitFor();
      await send('改成蓝色');
      await page
        .getByText(/改色 #0066ff · SVG/)
        .last()
        .waitFor();
      await send('黑白版本并排看看');
      await latest.locator('article').nth(1).waitFor();
      assert.equal(await latest.locator('a[download]').count(), 0);
      assert.equal(await filters.count(), 0);
      await send('微信');
      await latest.locator('a[download="wechat.png"]').waitFor();
      await send('Apple');
      await options.getByText('继续上次任务').click();
      await page.getByText(/已恢复 apple 的历史任务/).waitFor();
      assert.equal(await latest.locator('a[download]').count(), 0);
      await send('换成红色');
      await latest.getByText('下载 SVG').waitFor();
      await previous.hover();
      await page.getByRole('button', { name: 'More options' }).first().click();
      const removal = page.waitForResponse(
        (r) => r.request().method() === 'DELETE' && r.url().endsWith('/chat'),
      );
      await page.getByText('Delete', { exact: true }).click();
      assert.equal((await removal).status(), 200);
      assert.equal(fs.readdirSync(dir + '/sessions').length, 0);
      console.log('Web browser checks passed');
    } catch (e) {
      console.log((await page.locator('body').innerText()).slice(-600));
      await page.screenshot({ path: dir + '/error.png' });
      throw e;
    }
  } finally {
    console.log('Evidence:', dir);
    await browser?.close();
    server.close();
  }
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
