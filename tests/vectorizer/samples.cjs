// Rebuild from the local catalog. Never download test material or send it to AI.
const { catalog } = require('../../web/catalog');
const sharp = require('sharp');
const fs = require('node:fs/promises');
const path = require('node:path');
async function samples(dir) {
  await fs.mkdir(dir, { recursive: true });
  const cases = [
    ['transparent', 'apple', 384],
    ['light', '3chat-circle', 384, '#ffffff'],
    ['dark', '3chat-horizontal', 540, '#121212'],
    ['isolated', 'microsoft', 320],
    ['touching', 'gmail', 360],
    ['holes', 'wordpress', 420],
    ['gradient', 'instagram', 400],
    ['favicon', 'wechat', 32],
    ['compressed', 'shopify-horizontal', 260, '#ffffff'],
    ['type', 'newcore-horizontal', 640],
    ['strokes', 'amazon-horizontal', 550],
    ['nested', 'discord', 256],
  ];
  for (const [key, id, width, bg] of cases) {
    const file = catalog.find((x) => x.id === id);
    let src = sharp(file.read(), { density: 192 }).resize(width).ensureAlpha();
    if (key === 'dark') src = src.negate({ alpha: false });
    if (bg) src = sharp(await src.png().toBuffer()).flatten({ background: bg });
    if (key === 'compressed') src = src.blur(1.1).jpeg({ quality: 26 });
    else src = src.png();
    await src.toFile(path.join(dir, key + (key === 'compressed' ? '.jpg' : '.png')));
  }
  return cases;
}
module.exports = samples;
if (require.main === module) samples(process.argv[2]).then((c) => console.log(c.length, 'samples'));
