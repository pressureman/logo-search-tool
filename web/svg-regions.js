// A region is a visible paint channel on a concrete shape, never a global RGB value.
// Work only on XML that has already passed the SVG loader's checks.
const { Resvg } = require('@resvg/resvg-js');
const { XMLSerializer } = require('@xmldom/xmldom');
const sharp = require('sharp');
const serializer = new XMLSerializer();
const shapeNames = {
  rect: '矩形',
  path: '路径',
  circle: '圆形',
  ellipse: '椭圆',
  line: '直线',
  polygon: '多边形',
  polyline: '折线',
};
const containers = new Set(['svg', 'g', 'a']);
const limit = 48;
const colorPattern = /^#[0-9a-f]{6}$/i;
function property(node, key, base) {
  let value = node.getAttribute(key) || base;
  for (const decl of (node.getAttribute('style') || '').split(';')) {
    const [name, v] = decl.split(':');
    if (name.trim().toLowerCase() === key && v) value = v.trim();
  }
  return value === 'inherit' ? base : value;
}
function paint(node, key, value) {
  const inline = node.getAttribute('style');
  if (inline && inline.split(';').some((d) => d.split(':')[0].trim().toLowerCase() === key)) {
    node.setAttribute(
      'style',
      inline
        .split(';')
        .map((d) => (d.split(':')[0].trim().toLowerCase() === key ? key + ':' + value : d))
        .join(';'),
    );
  } else node.setAttribute(key, value);
}
function withPaint(node, key, value, fn) {
  const saved = [key, 'style'].map((k) => [k, node.hasAttribute(k) ? node.getAttribute(k) : null]);
  try {
    paint(node, key, value);
    return fn();
  } finally {
    for (const [k, v] of saved) v === null ? node.removeAttribute(k) : node.setAttribute(k, v);
  }
}
function channels(root, background) {
  const nodes = Array.from(root.getElementsByTagName('*'));
  const indices = new Map(nodes.map((node, i) => [node, i]));
  const referenced = new Set(
    nodes
      .filter((n) => n.tagName === 'use')
      .map((n) => (n.getAttribute('href') || n.getAttribute('xlink:href') || '').slice(1))
      .filter(Boolean),
  );
  const list = [];
  function visit(node, base, group) {
    if (node === background || referenced.has(node.getAttribute('id'))) return;
    const name = node.tagName;
    const styles = {
      fill: property(node, 'fill', base.fill),
      stroke: property(node, 'stroke', base.stroke),
    };
    const label = (node.getAttribute('id') || '').replace(/[^\p{L}\d_.-]/gu, '').slice(0, 36);
    if (containers.has(name)) {
      const parent = name === 'g' ? label || 'g' + indices.get(node) : group;
      for (const child of Array.from(node.childNodes))
        if (child.nodeType === 1) visit(child, styles, parent);
    } else if (Object.hasOwn(shapeNames, name)) {
      for (const [key, v] of Object.entries(styles)) {
        if (v.toLowerCase() === 'none' || (name === 'line' && key === 'fill')) continue;
        list.push({
          node,
          index: indices.get(node),
          key,
          shape: name,
          group,
          label: label || undefined,
          solid: !/^url\s*\(/i.test(v),
        });
      }
    }
  }
  visit(root, { fill: 'black', stroke: 'none' });
  return list;
}
function raster(root, mode) {
  const r = new Resvg(serializer.serializeToString(root), {
    font: { loadSystemFonts: false },
    fitTo: { mode, value: 160 },
  }).render();
  return { data: r.pixels, w: r.width, h: r.height };
}
// Two probes measure coverage through transforms, clips, inherited paint and occlusion.
// Color is recovered in premultiplied space, so antialiased edges do not count as colors.
function measure(base, black, white) {
  const { data, w, h } = base;
  let x0 = w,
    y0 = h,
    x1 = -1,
    y1 = -1,
    total = 0;
  const sums = [0, 0, 0];
  const mask = Buffer.alloc(w * h);
  for (let p = 0; p < mask.length; p++) {
    const i = p * 4,
      a = white.data[i] - black.data[i];
    if (a < 8 || Math.abs(data[i + 3] - black.data[i + 3]) > 1) continue;
    const x = p % w,
      y = Math.floor(p / w);
    x0 = Math.min(x, x0);
    x1 = Math.max(x, x1);
    y0 = Math.min(y, y0);
    y1 = Math.max(y, y1);
    mask[p] = a;
    total += a;
    for (let c = 0; c < 3; c++) sums[c] += data[i + c] - black.data[i + c];
  }
  if (total < 255) return null;
  const rgb = sums.map((v) => Math.max(0, Math.min(255, Math.round((v * 255) / total))));
  const original = '#' + Buffer.from(rgb).toString('hex');
  const bounds = [x0 / w, y0 / h, (x1 + 1) / w, (y1 + 1) / h].map((v) => +v.toFixed(3));
  const coverage = +(total / (255 * w * h)).toFixed(4);
  return { mask, original, bounds, coverage };
}
async function sheet(base, masks) {
  const { w, h, data } = base;
  const cols = Math.min(5, masks.length),
    gap = 6,
    width = cols * (w + gap),
    height = Math.ceil(masks.length / cols) * (h + gap);
  const canvas = Buffer.alloc(width * height * 3, 235);
  masks.forEach((mask, k) => {
    const left = (k % cols) * (w + gap),
      top = Math.floor(k / cols) * (h + gap);
    for (let p = 0; p < mask.length; p++) {
      const at = ((top + Math.floor(p / w)) * width + left + (p % w)) * 3,
        gray = 255 - Math.round(data[p * 4 + 3] * 0.26);
      const t = Math.min(1, mask[p] / 120);
      for (let c = 0; c < 3; c++)
        canvas[at + c] = Math.round(gray * (1 - t) + [229, 20, 75][c] * t);
    }
  });
  return (
    await sharp(canvas, { raw: { width, height, channels: 3 } })
      .png()
      .toBuffer()
  ).toString('base64');
}
async function analyze(root, meta, background, length) {
  const paints = channels(root, background);
  if (!paints.length) return {};
  if (paints.length > limit || length * paints.length > 8_000_000)
    return { regionLimit: '图形过多或过于复杂，未拆分区域' };
  const mode = meta.width >= meta.height ? 'width' : 'height';
  const base = raster(root, mode),
    regions = [],
    masks = [];
  for (const { node, solid, ...info } of paints) {
    if (!solid) continue;
    const probe = (v) => withPaint(node, info.key, v, () => raster(root, mode));
    const measured = measure(base, probe('#000000'), probe('#ffffff'));
    if (!measured) continue;
    const { mask, ...facts } = measured;
    const id = 'r' + (regions.length + 1);
    const [l, t, r, b] = facts.bounds;
    // A full-size path may be artwork. Only expose evidence from an actual hide probe.
    const corners = [0, base.w - 1, base.w * (base.h - 1), base.w * base.h - 1];
    if (corners.every((p) => mask[p] === 255)) {
      const hidden = probe('none');
      if (
        corners.every((p) => hidden.data[4 * p + 3] === 0) &&
        hidden.data.some((v, i) => i % 4 === 3 && v > 8)
      )
        facts.clearsCanvas = true;
    }
    const pos =
      ((l + r) / 2 < 0.36 ? '左' : (l + r) / 2 > 0.64 ? '右' : '') +
      ((t + b) / 2 < 0.36 ? '上' : (t + b) / 2 > 0.64 ? '下' : '');
    const role =
      (pos || '居中') + ' ' + shapeNames[info.shape] + (info.key === 'fill' ? '填充' : '描边');
    regions.push({ id, ...info, ...facts, role, position: pos });
    masks.push(mask);
  }
  if (!regions.length) return {};
  return {
    regions,
    regionAspect: (base.w + 6) / (base.h + 6),
    regionSheet: await sheet(base, masks),
  };
}
function canvasExposed(item, q) {
  return !!(
    item.transparent ||
    item.removable ||
    item.regions?.some((r) => r.clearsCanvas && q.regions?.[r.id] === 'hidden')
  );
}
function regionPatch(item, values, baseColor) {
  if (
    !item ||
    !values ||
    typeof values !== 'object' ||
    Array.isArray(values) ||
    !Object.keys(values).length
  )
    throw Error('缺少目标区域');
  const regions = {};
  for (const [id, value] of Object.entries(values)) {
    const region = item.regions?.find((r) => r.id === id);
    if (
      !region ||
      !(
        value === null ||
        value === 'hidden' ||
        (typeof value === 'string' && colorPattern.test(value))
      )
    )
      throw Error('区域或颜色无效');
    regions[id] = value === null && baseColor ? region.original : value;
  }
  return { regions, regionAsset: item.hash };
}
function issue(item, q) {
  if (!q.regions || !Object.keys(q.regions).length) return;
  if (q.regionAsset && q.regionAsset !== item.hash) return '区域只适用于原素材，请重新选择目标区域';
  if (!item.vector || item.colorEditable === false) return item.reason || '素材不允许区域编辑';
  for (const [id, value] of Object.entries(q.regions)) {
    if (!item.regions?.some((r) => r.id === id)) return '未知或不可独立编辑的区域 ' + id;
    if (value !== 'hidden' && (typeof value !== 'string' || !colorPattern.test(value)))
      return '无效区域颜色';
  }
}
function apply(root, item, q) {
  const error = issue(item, q);
  if (error) throw Error(error);
  const nodes = Array.from(root.getElementsByTagName('*'));
  for (const region of item.regions || []) {
    const value = q.regions?.[region.id];
    if (!value) continue;
    const node = nodes[region.index];
    if (node?.tagName !== region.shape) throw Error('区域与原文件不匹配');
    paint(node, region.key, value === 'hidden' ? 'none' : value);
  }
}
function edits(item, q) {
  return Object.entries(q.regions || {}).map(([id, v]) => {
    const region = item.regions?.find((r) => r.id === id);
    return (region?.role || id) + (v === 'hidden' ? ' 隐藏' : ' 改色 ' + v);
  });
}
// Verify the actual visible paint, not just the presence of a color somewhere in the SVG.
function verify(root, item, q) {
  if (!q.regions || !Object.keys(q.regions).length) return;
  const nodes = Array.from(root.getElementsByTagName('*'));
  const mode = item.layout === '竖版' ? 'height' : 'width';
  const base = raster(root, mode);
  for (const r of item.regions) {
    const wanted = q.regions[r.id];
    if (!wanted || wanted === 'hidden') continue;
    const probe = (v) => withPaint(nodes[r.index], r.key, v, () => raster(root, mode));
    const measured = measure(base, probe('#000000'), probe('#ffffff'));
    if (
      !measured ||
      [1, 3, 5].some(
        (i) =>
          Math.abs(
            parseInt(wanted.slice(i, i + 2), 16) - parseInt(measured.original.slice(i, i + 2), 16),
          ) > 4,
      )
    )
      throw Error('目标颜色未生效');
  }
}
module.exports = { canvasExposed, analyze, issue, apply, edits, verify, limit, regionPatch };
