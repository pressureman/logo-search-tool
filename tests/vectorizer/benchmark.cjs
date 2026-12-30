const req = require('module').createRequire(process.cwd() + '/index.js'),
  sharp = req('sharp'),
  v = require('@visioncortex/vtracer'),
  p = require('potrace-wasm');
(async () => {
  for (const name of [
    '3chat-circle',
    '3chat-horizontal',
    'apple',
    'wordpress',
    'wechat',
    'microsoft-horizontal',
  ]) {
    let a = req('./web/catalog').catalog.find((i) => i.id === name);
    if (!a) continue;
    let {
      data,
      info: { width: w, height: h },
    } = await sharp(a.read())
      .resize(256, 192, { fit: 'inside' })
      .ensureAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });
    for (let i = 0; i < data.length; i += 4) {
      let c = data[i + 3] > 127 && data[i + 1] < 228 ? 0 : 255;
      data.fill(c, i, i + 3);
      data[i + 3] = 255;
    }
    for (let mode of ['vtracer', 'potrace']) {
      let t = performance.now();
      let svg =
        mode === 'vtracer'
          ? v.convertPixels(data, w, h, { clustering: 'bw', filterSpeckle: 0, mode: 'spline' })
          : await p.loadFromCanvas({
              width: w,
              height: h,
              getContext: () => ({ getImageData: () => ({ data }) }),
            });
      let ms = performance.now() - t;
      if (name === '3chat-circle') console.log(svg.slice(0, 280));
      let px = await sharp(Buffer.from(svg))
        .resize(w, h, { fit: 'fill' })
        .ensureAlpha()
        .raw()
        .toBuffer();
      let u = 0,
        o = 0;
      for (let i = 0; i < data.length; i += 4) {
        let x = !data[i],
          y = px[i + 3] > 127 && px[i] < 128;
        u += x || y;
        o += x && y;
      }
      console.log(name, mode, ms.toFixed(1), svg.length, (o / u).toFixed(4));
    }
  }
})();
