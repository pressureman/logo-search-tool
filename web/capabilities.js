const vectorizer = require('./vectorizer');
const { canvasExposed } = require('./svg-regions');
const { hex } = require('./media');
const { catalog } = require('./catalog');

const layouts = ['横版', '竖版', '方形'];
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
const names = new Map(
  catalog.flatMap((i) => i.aliases.map((alias) => [alias.toLowerCase(), i.brand])),
);
const canonicalBrand = (name) => names.get(name.toLowerCase()) || name.toLowerCase();

// Use inspected assets, including the same restrictions enforced by media.output.
function capabilities(item, q = {}) {
  const exposed = canvasExposed(item, q);
  const editable = !item.reason;
  const regions = item.regions?.length
    ? Object.fromEntries(
        item.regions.map(({ id, role, shape, key, group, original, bounds, coverage }) => [
          id,
          {
            role,
            shape,
            channel: key,
            group,
            original,
            bounds,
            coverage,
            editable: true,
            current: q.regions?.[id] || q.color || original,
          },
        ]),
      )
    : {
        foreground: {
          role: '整幅前景',
          editable,
          original: item.mono && hex(item.mono),
          current: q.color || item.mono,
        },
      };
  return {
    regions,
    canTrace: vectorizer.allowed(item),
    wholeForegroundEditable: editable,
    wholeForegroundRestriction: item.reason || undefined,
    restriction: item.regionLimit || (!item.regions?.length ? item.reason : undefined),
    canvas: {
      role: '图形外的矩形画布',
      editable: exposed,
      hideForTransparency: item.regions?.filter((r) => r.clearsCanvas).map((r) => r.id),
      current: q.bg || (exposed && !item.removable ? 'transparent' : 'original'),
      supportsTransparency: exposed,
      transparentFormats: ['png', 'webp', ...(item.vector ? ['svg'] : [])],
    },
    formats: item.vector ? ['png', 'svg', 'jpg', 'webp'] : ['png', 'jpg', 'webp'],
    maxWidth: item.maxOutputWidth ?? (item.width ? Math.min(8192, item.width) : undefined),
    maxPixels: 12000000,
    sourceFormat: item.format,
    fixed: ['layout', 'form', 'lettering'],
  };
}
module.exports = { capabilities, canonicalBrand, colors, layouts };
