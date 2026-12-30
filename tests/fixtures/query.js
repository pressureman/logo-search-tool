const { catalog, groups } = require('../../web/catalog');
const { hex } = require('../../web/media');
const { webUrl } = require('../../web/sources');
const layouts = ['横版', '竖版', '方形'];
const squarePattern = /(?<!长)(?:正)?方形|(?<!\d)1\s*[:：]\s*1(?!\d)/;
const colors = {
  白: '#ffffff',
  黑: '#000000',
  红: '#ff0000',
  蓝: '#0066ff',
  绿: '#00aa55',
  黄: '#ffff00',
  紫: '#800080',
  橙: '#ff8800',
  灰: '#808080',
  粉: '#ff69b4',
};
const colorPattern = /#(?:[\da-f]{6}|[\da-f]{3})(?!\w)|[白黑红蓝绿黄紫橙灰粉]色?/gi;
const normalize = (s) => (s.startsWith('#') ? hex(s) : colors[s[0]]);
const sitePattern = /(?:https?:\/\/)?(?:[a-z0-9-]+\.)+[a-z]{2,}(?:\/[^\s，。！？、]*)?/i;
const brandAliases = catalog
  .flatMap((x) => x.aliases.map((a) => ({ brand: x.brand, alias: a.toLowerCase() })))
  .sort((a, b) => b.alias.length - a.alias.length);
function matchBrand(text) {
  const s = text.toLowerCase();
  const hits = brandAliases.filter(({ alias }) => {
    if (['网站', '官网'].includes(alias) && s !== alias && !s.includes(alias + '图标'))
      return false;
    const i = s.indexOf(alias);
    return (
      i >= 0 &&
      !(/[a-z0-9]/.test(alias[0]) && /[a-z0-9]/.test(s[i - 1] || '')) &&
      !(/[a-z0-9]$/.test(alias) && /[a-z0-9]/.test(s[i + alias.length] || ''))
    );
  });
  return hits[0]?.brand;
}

function params(text) {
  const p = {};
  const formats = [
    ...text.toLowerCase().matchAll(/svg|png|jpe?g|webp|pdf|gif|eps|tiff|ico\b/g),
  ].map((m) => m[0].replace('jpeg', 'jpg'));
  if (formats.length) {
    p.format = formats[0];
    p.accepted = /也行|也可|可以|均可|备选|或|不行就|没有就|退而/.test(text)
      ? formats.slice(1)
      : [];
    p.prefer = /(?:优先|最好|尽量)(?:要|用|是)?\s*(?:svg|png|jpg|webp)/i.test(text);
  }
  if (/纯矢量|可编辑矢量/.test(text)) p.format = 'svg';
  if (/横版|横向|水平|horizontal/i.test(text)) p.layout = '横版';
  else if (/竖版|纵向|堆叠|竖排|vertical|stacked/i.test(text)) p.layout = '竖版';
  else if (squarePattern.test(text)) p.layout = '方形';
  if (/完整版|图文|带文?字|图标加文字|lockup|图案和文字|图形和文字|图标和文字/i.test(text))
    p.form = '图文组合';
  else if (/纯文字|字标|wordmark/i.test(text)) p.form = '纯文字';
  else if (/图标|纯图形|icon\b/i.test(text)) p.form = '纯图形';
  if (/京东图标/.test(text)) {
    p.variant = 'jingdong';
    delete p.form;
  }
  if (/圆形|圆版|3chat圆|3chat-circle/i.test(text)) p.variant = '3chat-circle';
  if (/默认版/.test(text)) p.variant = '3chat';
  if (/反白/.test(text)) p.reverse = true;
  if (/\bwhite\b/i.test(text)) p.color = '#ffffff';
  if (/\bblack\b/i.test(text)) p.color = '#000000';
  const bg = text.match(
    /(?:背景色?|画布)(?:改成|用|为|是)?\s*(#[\da-f]{3,6}|[白黑红蓝绿黄紫橙灰粉]色?)|(#[\da-f]{3,6}|[白黑红蓝绿黄紫橙灰粉]色?)(?:底|背景)/i,
  );
  if (bg) p.bg = normalize(bg[1] || bg[2]);
  if (/透明|去底/.test(text)) p.bg = 'transparent';
  if (/深色|暗色/.test(text)) p.dark = true;
  const foreground = text.replace(bg?.[0] || '', '').replace(/反白|小红书|黑白|灰度/g, '');
  const matches = [...foreground.matchAll(colorPattern)].filter((m) =>
    !m[0].startsWith('#') ? !/^\s*#/.test(foreground.slice(m.index + m[0].length)) : true,
  );
  if (matches.length) {
    const first = normalize(matches[0][0]),
      second = matches[1] && normalize(matches[1][0]);
    const before = foreground.slice(0, matches[0].index);
    const iconFirst = /(图标|主体|图案)[^，、]{0,6}$/.test(before);
    if (iconFirst && /圆形|底形|圆用|圆改/.test(text)) {
      p.icon = first;
      if (second) p.color = second;
    } else {
      p.color = first;
      if (second) p.icon = second;
    }
    if (second) p.ambiguous = !/(主体|图标|图案|底形|圆的|圆改|圆用)/.test(foreground);
  }
  if (p.color)
    p.preferColor = /(?:最好|优先|尽量)(?:是|要|用)?\s*(?:纯?[白黑红蓝绿黄紫橙灰粉]|#)/.test(text);
  const size = text.match(/(\d+)\s*(?:px|像素)/i) || text.match(/宽(?:度)?(?:为)?\s*(\d+)/);
  if (size) p.size = Number(size[1]);
  if (/原色|取消改色|撤销颜色|颜色不限/.test(text))
    Object.assign(p, { color: null, icon: null, reverse: false, ambiguous: false });
  if (/取消(?:横版|竖版|正?方形)|布局不限/.test(text)) p.layout = null;
  if (/构成不限/.test(text)) p.form = null;
  if (/格式不限/.test(text)) p.format = null;
  if (/背景不限/.test(text)) p.bg = null;
  if (/原尺寸|原始宽度/.test(text)) p.original = true;
  return p;
}

async function understand(message, previous, model) {
  const site = message.match(sitePattern)?.[0];
  const text = message.replace(site || '', '').trim();
  if (
    !/logo|标志|商标|标识|图标|字标|徽标|wordmark/i.test(text) &&
    /股价|行情|股票|多少钱|新闻|壁纸|照片|实拍|写[一首篇个]*[诗文]|讲(?:个|一个)?(?:笑话|故事)|天气预报|(?:今天|明天).*天气|\b(?:stocks?|news|photos?|wallpapers?|weather|price)\b/i.test(
      text,
    )
  )
    return { outOfScope: true };
  let brand = matchBrand(text);
  const fields = params(text);
  if (site) {
    fields.site = webUrl(site).href;
    fields.only = /仅|只(?:从|查|在|用|搜)|限定/.test(message);
  }
  if (/取消来源|所有来源|不限来源|放宽来源/.test(text))
    Object.assign(fields, { site: null, only: false, source: null });
  if (/只查内部|只从内部|仅内部/.test(text)) fields.source = '内部库';
  const exact = catalog.find((x) => x.id === text.toLowerCase());
  if (exact && (exact.id.includes('-horizontal') || exact.id.includes('-vertical'))) {
    // A legacy file ID may describe the arrangement rather than the canvas.
    fields.variant = exact.id;
    fields.layout = null;
  }
  let residual = text
    .replace(squarePattern, ' ')
    .replace(
      /(?:给我|我要|想要|来个|帮我|请|找一下|搜索|搜一下|找|一个|品牌|标志|优先查|只从|只查|的|改为|改成|换成|改|用|版式|格式|透明底?|背景|深色|浅色|纯白|原色|黑色|白色|红色|蓝色|横版|圆形|竖版|纯图形|纯文字|字标|图文组合|完整版|图标|logo|png|svg|jpe?g|webp|\d+px|#[a-f0-9]+|[，。、！？,])/gi,
      ' ',
    )
    .trim();
  // "Square logo" can refer to the brand Square.
  if (/\bsquare\b/i.test(residual)) {
    const rest = residual.replace(/\bsquare\b/i, '').trim();
    if (brand || rest || (previous && /^square$/i.test(text))) {
      fields.layout ??= '方形';
      residual = rest;
    }
  }
  const follow =
    previous &&
    (Object.keys(fields).length || /^(重试|继续搜索|重新搜索|再试一次|默认|简版)$/.test(text));
  const token = residual
    .match(/[a-z][\w-]+/gi)
    ?.find(
      (t) =>
        !/^(ppt|px|the|please|in|for|dark|white|black|horizontal|vertical|background|icon|full)$/i.test(
          t,
        ),
    );
  if (
    !brand &&
    token &&
    (!follow ||
      /logo|找|换成|搜索|给我/i.test(text) ||
      text.toLowerCase().startsWith(token.toLowerCase() + ' '))
  )
    brand = token.toLowerCase();
  if (
    !brand &&
    follow &&
    residual &&
    /^[\u4e00-\u9fff]{2,20}$/.test(residual) &&
    /logo|找|换成|给我/i.test(text)
  )
    brand = residual;
  if (!brand && follow) brand = previous.brand;
  if (!brand && residual && /^[\p{L}\d-]{1,40}$/u.test(residual)) brand = residual.toLowerCase();
  if (!brand && site)
    brand = webUrl(site)
      .hostname.replace(/^www\./, '')
      .split('.')[0];

  // Unstructured requests can use the existing model. Network access, confirmations
  // and actual file capabilities are never delegated to model output.
  // Keep a literal Chinese brand available even if the model proposes a translation.
  const originalName = !groups.has(brand) && /^[\u4e00-\u9fff]{2,30}$/.test(brand) ? brand : null;
  const needsModel =
    !originalName &&
    !groups.has(brand) &&
    (!brand || /[\u4e00-\u9fff]/.test(residual) || /\s/.test(residual));
  const nuanced =
    /并排|左右排列|上下排列|只留|去掉文字|不要字|带上名字|字和图|英文全称|英文名|简化|深蓝|浅蓝|海军蓝|呈现|色调|\b(?:mark|stack|emblem)\b/i.test(
      text,
    );
  if (model && ((needsModel && (!follow || brand !== previous?.brand)) || nuanced)) {
    try {
      const ai = await model(text);
      if (ai?.outOfScope === true) return { outOfScope: true };
      if (ai && typeof ai.brand === 'string' && /^[\p{L}\d .&-]{1,60}$/u.test(ai.brand)) {
        if (!groups.has(brand) && !originalName)
          brand = matchBrand(ai.brand) || ai.brand.trim().toLowerCase();
        for (const [key, values] of Object.entries({
          form: ['纯图形', '图文组合', '纯文字'],
          layout: layouts,
          format: ['svg', 'png', 'jpg', 'webp'],
        })) {
          if (!Object.hasOwn(fields, key) && values.includes(ai[key])) fields[key] = ai[key];
        }
        if ((!fields.color || nuanced) && !text.includes('#') && /^#[a-f0-9]{6}$/i.test(ai.color))
          fields.color = ai.color.toLowerCase();
      }
    } catch {
      /* Retain literal brand and explicit constraints on model outage. */
    }
  }
  const base = brand === previous?.brand ? { ...previous } : {};
  if (fields.layout || fields.form) delete base.variant;
  if (brand !== '3chat' && fields.variant?.startsWith('3chat')) delete fields.variant;
  if (brand === '3chat' && fields.variant && !fields.layout) {
    delete base.layout;
    delete base.form;
  }
  if (fields.size) delete base.original;
  if (fields.original) delete base.size;
  if (fields.site) delete base.source;
  if (fields.color && !fields.icon && !base.ambiguous) delete base.icon;
  if (fields.color && !fields.icon && base.ambiguous) fields.ambiguous = true;
  if (fields.color && !fields.icon && !fields.ambiguous && /圆改|底形|圆的/.test(text))
    fields.partOnly = true;
  if (/^(?:主体|图标)(?:改|用)/.test(text) && base.variant === '3chat-circle') {
    fields.icon = fields.color;
    delete fields.color;
    delete fields.form;
    fields.partOnly = true;
    base.variant = '3chat-circle';
  }
  return { ...base, ...fields, brand };
}
module.exports = { understand, matchBrand, layouts, params, colors };
