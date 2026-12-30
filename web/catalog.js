const fs = require('node:fs');
const path = require('node:path');
const { logos } = require('../logos/manifest.json');

// Curated visual metadata. Layout is independent of the brand's mark type.
const forms = {
  图文组合:
    '3chat-horizontal newcore-horizontal qianliema yixinli yuxiaoer kangenbei huida xiaomi-horizontal microsoft-horizontal azada-horizontal jingdong shopee shopee-horizontal shopify-horizontal whatsapp-horizontal wordpress-horizontal zendesk-vertical',
  纯文字:
    'wailkingpad insta360 hengli zeiss amazon-horizontal facebook-horizontal hubspot-horizontal instagram-horizontal jingdong-horizontal shopline-horizontal siemens-horizontal wangyi-vertical zoho-horizontal',
};
const domains = {
  xpeng: 'xiaopeng.com',
  tesla: 'tesla.com',
  microsoft: 'microsoft.com',
  apple: 'apple.com',
  google: 'google.com',
  xiaomi: 'mi.com',
  figma: 'figma.com',
  github: 'github.com',
  wechat: 'wechat.com',
  amazon: 'amazon.com',
  discord: 'discord.com',
  jingdong: 'jd.com',
  wordpress: 'wordpress.org',
  '3chat': '3chatai.cn',
};
const extra = {
  'azada-horizontal': ['Lazada'],
  wailkingpad: ['WalkingPad'],
  'microsoft-outlook': ['微软邮箱'],
};
const catalog = logos.map((item) => {
  const id = item.id;
  const brand = id.replace(/-(horizontal|vertical|circle)$/, '');
  const form = Object.keys(forms).find((k) => forms[k].split(' ').includes(id)) || '纯图形';
  const aliases = [...item.aliases, ...(extra[id] || []), id];
  return {
    ...item,
    brand,
    form,
    aliases,
    source: '内部库',
    local: true,
    read: () => fs.readFileSync(path.join(__dirname, '../logos', item.path)),
  };
});
const groups = new Map();
for (const logo of catalog) {
  if (!groups.has(logo.brand)) groups.set(logo.brand, []);
  groups.get(logo.brand).push(logo);
}
// Known identities do not imply that an asset is available locally.
const identities = new Map();
for (const names of [['XPeng', '小鹏', '小鹏汽车', 'Xiaopeng'], ['Tesla', '特斯拉', 'Tesla Motors', 'Tesla Inc.']]) {
  for (const name of names) identities.set(name.toLowerCase(), names);
}
function domainFor(brand) {
  const id = identities.get(brand.toLowerCase())?.[0].toLowerCase() || brand;
  return Object.hasOwn(domains, id) ? domains[id] : null;
}
function aliases(brand) {
  return [
    ...new Set([
      brand,
      ...(identities.get(brand.toLowerCase()) || []),
      ...(groups.get(brand) || []).flatMap((x) => x.aliases),
    ]),
  ];
}
module.exports = { catalog, groups, domainFor, aliases };
