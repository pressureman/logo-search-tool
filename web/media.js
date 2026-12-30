const sharp = require('sharp');
const regions = require('./svg-regions');
const { Resvg } = require('@resvg/resvg-js');
const { DOMParser, XMLSerializer } = require('@xmldom/xmldom');
const { createHash } = require('node:crypto');
const PIXELS = 12_000_000;
const limit = { limitInputPixels: PIXELS, failOn: 'error' };
const xml = new XMLSerializer();
const hex = (s) =>
  s
    .toLowerCase()
    .replace(/^black$/, '#000000')
    .replace(/^white$/, '#ffffff')
    .replace(/^#(.)(.)(.)$/, '#$1$1$2$2$3$3');
const rgb = (c) => Buffer.from(c.slice(1), 'hex');
const hash = (bytes) => createHash('sha256').update(bytes).digest('hex');
const tags = new Set(
  'svg title desc defs g path rect line polyline polygon circle ellipse clipPath mask linearGradient radialGradient stop pattern use image symbol'.split(
    ' ',
  ),
);
const metadataTags = new Map([
  ['http://www.w3.org/1999/02/22-rdf-syntax-ns#', new Set(['RDF', 'Bag', 'li', 'Description'])],
  ['http://creativecommons.org/ns#', new Set(['Work', 'license'])],
  [
    'http://purl.org/dc/elements/1.1/',
    new Set(['subject', 'title', 'creator', 'description', 'format', 'type']),
  ],
]);

function svgDocument(str, local) {
  if (/<!DOCTYPE|<!ENTITY|<\?(?!xml\s)|<\!\[CDATA/i.test(str)) throw Error('不支持的 SVG 声明');
  const root = new DOMParser({
    onError() {
      throw Error('SVG 结构错误');
    },
  }).parseFromString(str, 'image/svg+xml').documentElement;
  if (root.tagName !== 'svg' || root.namespaceURI !== 'http://www.w3.org/2000/svg')
    throw Error('无效 SVG');
  let count = 0;
  function check(node, depth, inMetadata = false) {
    const metadata = node.namespaceURI === root.namespaceURI && node.tagName === 'metadata';
    const allowed = inMetadata
      ? metadataTags.get(node.namespaceURI)?.has(node.localName)
      : metadata || (tags.has(node.tagName) && node.namespaceURI === root.namespaceURI);
    if (++count > 5000 || depth > 48 || !allowed) throw Error('SVG 含不支持的元素');
    for (const attr of Array.from(node.attributes)) {
      const key = attr.localName.toLowerCase(),
        value = attr.value.trim();
      if (
        /^(on|base|src)/i.test(key) ||
        /[\\@]|\/\*|url\s*\((?!#[\w:.-]+\))/i.test(value) ||
        (key === 'href' &&
          !/^#[\w:.-]+$/.test(value) &&
          !(
            node.tagName === 'image' &&
            /^data:image\/(?:png|jpeg);base64,[a-z0-9+/=\s]+$/i.test(value)
          ))
      )
        throw Error('SVG 包含外部或动态资源');
    }
    for (const child of Array.from(node.childNodes)) {
      if (child.nodeType === 1) check(child, depth + 1, inMetadata || metadata);
      if (child.nodeType === 7) throw Error('SVG 含处理指令');
    }
  }
  if (!local) check(root, 0);
  return root;
}

// Use the original canvas, before thumbnail padding or export resizing.
function layoutOf({ width, height }) {
  if (Math.max(width, height) * 10 <= Math.min(width, height) * 11) return '方形';
  return width > height ? '横版' : '竖版';
}

const renderOptions = { font: { loadSystemFonts: false } };
// The preview renderer also verifies SVG downloads, so its pixel limit applies to every format.
function outputWidthLimit(meta, width) {
  let lo = 0,
    hi = Math.min(8192, Math.floor(width || 8192));
  while (lo < hi) {
    const w = Math.ceil((lo + hi) / 2);
    const h = Math.round((w * meta.height) / meta.width);
    if (h > 10000 || w * h > PIXELS) hi = w - 1;
    else lo = w;
  }
  return lo;
}
function render(svg, width, original = new Resvg(svg, renderOptions)) {
  const height = Math.round((width * original.height) / original.width);
  if (!(height > 0 && width > 0 && height * width <= PIXELS && height <= 10000 && width <= 8192))
    throw Error('输出尺寸超限');
  return new Resvg(svg, { ...renderOptions, fitTo: { mode: 'width', value: width } })
    .render()
    .asPng();
}

async function pixels(bytes) {
  const { data, info } = await sharp(bytes, limit)
    .toColourspace('srgb')
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  let color,
    transparent = false,
    multi = false,
    visible = false;
  for (let i = 0; i < data.length; i += 4) {
    if (data[i + 3] === 0) {
      transparent = true;
      continue;
    }
    const sample = data.readUIntBE(i, 3);
    if (color === undefined) color = sample;
    if (sample !== color) multi = true;
    if (data[i + 3] > 8) visible = true;
  }
  if (!visible || (!transparent && !multi)) throw Error('图像空白或没有可辨认的图形');
  return {
    data,
    info,
    transparent,
    mono: multi ? null : '#' + color.toString(16).padStart(6, '0'),
  };
}

// Reject continuous-tone, opaque scenes even if recognition finds a logo in
// one corner. Quantize to tolerate antialiasing and JPEG noise.
function sceneLike(data) {
  const counts = new Uint32Array(4096);
  const stride = 4 * Math.max(1, Math.floor(data.length / (4 * 32768)));
  let total = 0;
  for (let i = 0; i < data.length; i += stride) {
    counts[((data[i] >> 4) << 8) | (data[i + 1] & 240) | (data[i + 2] >> 4)]++;
    total++;
  }
  counts.sort();
  return counts.slice(-4).reduce((n, x) => n + x, 0) < total * 0.5;
}

// Rendered SVG edges have rounded RGB values. Verify the one declared
// color against every visible pixel in premultiplied space.
function solidFill(root, data) {
  const colors = new Set();
  for (const n of [root, ...Array.from(root.getElementsByTagName('*'))]) {
    if (n.hasAttribute('style')) return null;
    for (const key of ['fill', 'stroke']) {
      const value = n.getAttribute(key);
      if (value && value !== 'none') colors.add(hex(value));
    }
  }
  const [color] = colors;
  if (colors.size !== 1 || !/^#[a-f0-9]{6}$/.test(color)) return null;
  const target = rgb(color);
  for (let i = 0; i < data.length; i += 4) {
    const alpha = data[i + 3];
    if (!alpha) continue;
    for (let j = 0; j < 3; j++) {
      if (Math.abs(data[i + j] - target[j]) * alpha > 254) return null;
    }
  }
  return color;
}

function background(root) {
  const first = Array.from(root.childNodes).find(
    (n) => n.nodeType === 1 && !['defs', 'title', 'desc'].includes(n.tagName),
  );
  if (first?.tagName !== 'rect' || !/^(background|canvas)$/i.test(first.getAttribute('id'))) return;
  const box = root
    .getAttribute('viewBox')
    ?.trim()
    .split(/[\s,]+/)
    .map(Number);
  if (!box || first.hasAttribute('transform') || first.hasAttribute('rx')) return;
  if (['x', 'y', 'width', 'height'].every((k, i) => Number(first.getAttribute(k) || 0) === box[i]))
    return first;
}

async function inspect(item) {
  const bytes = item.bytes || item.read();
  if (bytes.length > 3000000) throw Error('素材超限');
  const isSvg =
    /<svg[\s>]/i.test(bytes.subarray(0, 2048).toString().trimStart()) &&
    bytes.toString('utf8', 0, 100).trimStart().startsWith('<');
  const root = isSvg && svgDocument(bytes.toString(), item.local);
  if (root && !item.local) {
    const images = Array.from(root.getElementsByTagName('image'));
    if (images.length > 1) throw Error('不支持多重嵌入位图');
    for (const i of images) {
      const data = i.getAttribute('href') || i.getAttribute('xlink:href') || '';
      const payload = Buffer.from(data.split(',')[1] || '', 'base64');
      if (!(payload.readUInt16BE(0) === 0xffd8 || payload.readUInt32BE(0) === 0x89504e47))
        throw Error('无效位图');
      await sharp(payload, limit).metadata();
    }
  }
  const svg = root && xml.serializeToString(root);
  const embedded = isSvg && /<image\b/i.test(svg);
  if (
    !isSvg &&
    !(
      bytes.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex')) ||
      bytes.readUInt16BE(0) === 0xffd8 ||
      (bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP')
    )
  )
    throw Error('未知编码');
  const meta = isSvg ? new Resvg(svg, renderOptions) : await sharp(bytes, limit).metadata();
  if (!isSvg && (!['png', 'jpeg', 'webp'].includes(meta.format) || meta.pages > 1))
    throw Error('不支持的文件');
  const format = isSvg ? 'svg' : meta.format.replace('jpeg', 'jpg');
  const vector = isSvg && !embedded;
  let width = vector ? null : meta.width;
  if (embedded) {
    const image = root.getElementsByTagName('image')[0];
    const href = image.getAttribute('href') || image.getAttribute('xlink:href') || '';
    if (!/^data:image\/(png|jpeg);base64,/i.test(href)) throw Error('位图资源无法验证');
    const embeddedInfo = await sharp(Buffer.from(href.split(',')[1], 'base64'), limit).metadata();
    width = Math.min(embeddedInfo.width, Number(image.getAttribute('width')) || embeddedInfo.width);
  }
  const raster = isSvg ? render(svg, width || 256, meta) : bytes;
  const sample = await pixels(raster);
  const removable = !!root && !!background(root);
  const complex = /<(?:linearGradient|radialGradient|pattern|mask)\b/i.test(svg);
  if (vector && !complex && !item.local && !sample.mono) sample.mono = solidFill(root, sample.data);
  const restricted = item.colorEditable === false;
  const parts =
    vector && !restricted
      ? await regions
          .analyze(root, meta, background(root), bytes.length)
          .catch(() => ({ regionLimit: '无法验证区域结构' }))
      : {};
  const reason = restricted
    ? '素材标记为禁止改色'
    : embedded
      ? 'SVG 内含位图'
      : !item.local && complex
        ? '渐变、蒙版或图案无法可靠改色'
        : item.colorNodes?.length
          ? ''
          : !vector && (format !== 'png' || !sample.transparent)
            ? '需要单色透明 PNG'
            : !sample.mono
              ? '无法可靠分离多色前景'
              : '';
  const thumb = await sharp(raster, limit).resize(224, 136, { fit: 'inside' }).png().toBuffer();
  return {
    ...item,
    ...parts,
    regionVersion: 1,
    layout: layoutOf(meta),
    maxOutputWidth: outputWidthLimit(meta, width),
    bytes,
    svg,
    format,
    vector,
    width,
    embedded,
    scene: !item.local && !vector && !sample.transparent && sceneLike(sample.data),
    reason,
    removable,
    mono: sample.mono,
    transparent: sample.transparent,
    thumb: thumb.toString('base64'),
    hash: hash(bytes),
    visual: hash(
      await sharp(raster)
        .resize(256, 256, { fit: 'contain', background: '#00000000' })
        .ensureAlpha()
        .raw()
        .toBuffer(),
    ),
  };
}

function editSvg(item, q) {
  const root = svgDocument(item.svg, item.local);
  if (q.color) {
    if (item.reason) throw Error(item.reason);
    const replacements = new Map();
    for (const c of item.colorNodes || [item.mono]) replacements.set(hex(c), q.color);
    const change = (c) => replacements.get(hex(c)) || c;
    for (const n of [root, ...Array.from(root.getElementsByTagName('*'))]) {
      for (const key of ['fill', 'stroke', 'color']) {
        if (n.hasAttribute(key)) n.setAttribute(key, change(n.getAttribute(key)));
      }
      if (n.hasAttribute('style'))
        n.setAttribute(
          'style',
          n
            .getAttribute('style')
            .replace(
              /((?:^|;)\s*(?:fill|stroke|color)\s*:\s*)([^;]+)/gi,
              (_, prefix, c) => prefix + change(c.trim()),
            ),
        );
    }
    if (!root.hasAttribute('fill') && q.color) root.setAttribute('fill', q.color);
  }
  if (q.regions) {
    regions.apply(root, item, q);
    regions.verify(root, item, q);
  }
  if (q.bg && item.removable) root.removeChild(background(root));
  if (q.bg && q.bg !== 'transparent') {
    const rect = root.ownerDocument.createElementNS(root.namespaceURI, 'rect');
    const dims = root.getAttribute('viewBox')?.split(/[\s,]+/) || ['0', '0', '100%', '100%'];
    ['x', 'y', 'width', 'height'].forEach((k, i) => rect.setAttribute(k, dims[i]));
    rect.setAttribute('fill', q.bg);
    root.insertBefore(rect, root.firstChild);
  }
  if (q.size) {
    const view = new Resvg(item.svg, { font: { loadSystemFonts: false } });
    if (!root.hasAttribute('viewBox'))
      root.setAttribute('viewBox', '0 0 ' + view.width + ' ' + view.height);
    root.setAttribute('width', String(q.size));
    root.setAttribute('height', String((q.size * view.height) / view.width));
  }
  return xml.serializeToString(root);
}

async function output(item, q, onCheck) {
  const problem = regions.issue(item, q);
  if (problem) throw Error(problem);
  const ext = q.format || 'png';
  const width = q.size || Math.min(item.width || 512, 512);
  if (width > 8192 || width < 1 || (item.width && width > item.width)) throw Error('超出可用宽度');
  if (ext === 'svg' && !item.vector) throw Error('缺少纯矢量路径');
  if (ext === 'jpg' && q.bg === 'transparent') throw Error('JPG 不支持透明背景');
  let input, buffer;
  if (item.svg) {
    const edited = editSvg(item, q);
    input = render(edited, width);
    if (ext === 'svg') buffer = Buffer.from(edited);
  } else {
    input = item.bytes;
    if (q.color) {
      if (item.reason) throw Error(item.reason);
      const { data, info } = await pixels(input);
      const target = rgb(q.color);
      for (let i = 0; i < data.length; i += 4) if (data[i + 3]) target.copy(data, i);
      input = await sharp(data, { raw: info }).png().toBuffer();
    }
  }
  if (!buffer) {
    const meta = await sharp(input, limit).metadata();
    if ((width * width * meta.height) / meta.width > PIXELS) throw Error('输出像素超限');
    let pipeline = sharp(input, limit).resize({ width, withoutEnlargement: true });
    if (q.bg && q.bg !== 'transparent') pipeline = pipeline.flatten({ background: q.bg });
    buffer = await pipeline
      .toFormat(ext === 'jpg' ? 'jpeg' : ext, { quality: 96, lossless: true })
      .toBuffer();
  }
  onCheck?.();
  const check = ext === 'svg' ? render(buffer, width) : buffer;
  const sample = await pixels(check);
  if (sample.info.width !== width || (q.bg === 'transparent' && !sample.transparent))
    throw Error('尺寸或透明度校验失败');
  if (ext !== 'svg' && (await sharp(buffer).metadata()).format.replace('jpeg', 'jpg') !== ext)
    throw Error('文件编码不符');
  for (const c of [!Object.keys(q.regions || {}).length && q.color].filter(Boolean)) {
    const target = rgb(c);
    let matches = 0,
      count = 0;
    for (let i = 0; i < sample.data.length; i += 4) {
      if (sample.data[i + 3] < 120) continue;
      count++;
      if (target.every((v, j) => Math.abs(v - sample.data[i + j]) <= (ext === 'jpg' ? 25 : 3)))
        matches++;
    }
    if (
      !matches ||
      (item.mono && !q.regions && (!q.bg || q.bg === 'transparent') && matches < count * 0.97)
    )
      throw Error('目标颜色未生效');
  }
  return {
    buffer,
    ext,
    width,
    preview: (await sharp(check).resize(320, 180, { fit: 'inside' }).png().toBuffer()).toString(
      'base64',
    ),
  };
}
module.exports = { inspect, output, hex };
