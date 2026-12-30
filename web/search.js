const { begin, note, matched } = require('./progress');
const { randomUUID } = require('node:crypto');
const { groups, domainFor } = require('./catalog');
const { sources } = require('./sources');
const regions = require('./svg-regions');
const { inspect, output } = require('./external-media');

function plan(item, q) {
  const target = { ...q };
  const gaps = [],
    notes = [];
  if (q.matchVisual && q.matchVisual !== item.visual) {
    gaps.push('未能确认与原图完全一致');
    delete target.matchVisual;
  }
  if (q.variant && item.id !== q.variant) gaps.push('未核实指定版本');
  if (item.verified === false) gaps.push('品牌归属待核实');
  for (const key of ['form', 'layout']) {
    if (q[key] && q[key] !== item[key]) {
      gaps.push((item[key] || '未核实') + '，需要' + q[key]);
      delete target[key];
    }
  }
  if (q.english && !/[a-z]{2}/i.test(item.assessment?.lettering || item.lettering || '')) {
    gaps.push('未核实英文文字');
    delete target.english;
  }
  if (q.reverse && !item.reverse) {
    gaps.push('未核实官方反白版本');
    delete target.reverse;
  }
  const issue = regions.issue(item, q);
  if (issue) {
    gaps.push(issue);
    delete target.regions;
    delete target.regionAsset;
  }
  const exposed = regions.canvasExposed(item, target);
  if (item.mono === q.color) delete target.color;
  if (q.bg && q.bg !== 'transparent' && !exposed) {
    gaps.push('背景不可分离，建议保留原背景');
    delete target.bg;
  }
  if (item.reason && target.color) {
    (q.preferColor ? notes : gaps).push(
      item.reason + (item.regions?.length ? '，可选择独立区域改色' : '，仅可保留原色'),
    );
    delete target.color;
  }
  if (q.format === 'svg' && !item.vector) {
    const info = (item.embedded ? 'SVG 内含位图' : '原件为位图') + '，无纯矢量路径，建议 PNG';
    if (q.accepted?.includes('png') || q.prefer) notes.push(info);
    else gaps.push(info);
    target.format = 'png';
  }
  if (item.width && q.original) target.size = item.width;
  if (item.maxOutputWidth && q.size > item.maxOutputWidth && !(item.width && q.size > item.width)) {
    gaps.push('超过此原件的可验证宽度上限 ' + item.maxOutputWidth + ' px');
    target.size = item.maxOutputWidth;
  }
  if (item.width && q.size > item.width) {
    gaps.push('原图宽 ' + item.width + ' px，建议按原宽导出');
    target.size = item.width;
  }
  if (q.bg === 'transparent' && !exposed) {
    gaps.push('无法分离原背景，建议保留原图背景');
    delete target.bg;
  }
  if (q.format === 'jpg' && exposed && !item.removable && !q.bg) {
    gaps.push('JPG 需要底色，建议合成白底');
    target.bg = '#ffffff';
  }
  const edits = [];
  if (target.size || item.width || target.format !== 'svg') {
    const width = target.size || Math.min(item.width || 512, 512);
    if (width !== item.width) edits.push('宽 ' + width + ' px');
  }
  if (target.color) edits.push('改色 ' + target.color);
  edits.push(...regions.edits(item, target));
  if (target.bg && target.bg !== 'transparent') edits.push('底色 ' + target.bg);
  if (target.bg === 'transparent' && item.removable) edits.push('移除画布背景');
  if ((target.format || 'png') !== item.format)
    edits.push('导出 ' + (target.format || 'png').toUpperCase());

  return {
    item,
    target,
    gaps,
    notes,
    edits,
    rank: gaps.length
      ? 100 +
        gaps.length +
        Number(!!q.form && q.form !== item.form) * 4 +
        Number(!!q.layout && q.layout !== item.layout) * 3 +
        Number(item.verified === false) * 8
      : notes.length
        ? 10
        : 0,
  };
}

async function search(
  q,
  providers = sources,
  ai,
  requireVariant = false,
  { strategy, refinement } = {},
) {
  const trace = [];
  const results = [],
    warnings = [],
    seen = new Map();
  // Inference sees only small, decoded public previews. Cache duplicate images per search.
  const assessments = new Map();
  let duplicates = 0;
  async function addBatch(list, level, step, parent) {
    const review = level && list.length ? begin('identify', '识别素材', step.name, parent) : null;
    const beforeCount = results.length,
      priorDuplicates = duplicates;
    let invalid = 0,
      excluded = 0;
    const assets = [];
    for (const raw of list) {
      if (q.source && q.source !== raw.source && q.source !== '外部网站') {
        excluded++;
        continue;
      }
      try {
        const item = await inspect(raw);
        delete item.read;
        if (q.excludeVisuals?.includes(item.visual)) {
          excluded++;
          continue;
        }
        if (q.excludeColor && item.mono === q.excludeColor) {
          excluded++;
          continue;
        }
        if (q.officialOnly && !item.official) {
          excluded++;
          continue;
        }
        if (item.scene) {
          step.screened = (step.screened || 0) + 1;
          continue;
        }
        assets.push(item);
      } catch {
        invalid++;
        const warning = raw.source + ' 的部分文件无法安全解析或图像为空';
        step.parseWarnings ??= [];
        if (!step.parseWarnings.includes(warning)) step.parseWarnings.push(warning);
      }
    }
    if (ai?.vision && assets.length) {
      const pending = [
        ...new Map(
          assets.filter((a) => !a.local && !assessments.has(a.visual)).map((a) => [a.visual, a]),
        ).values(),
      ];
      for (let offset = 0; offset < pending.length; offset += 5) {
        const batch = pending.slice(offset, offset + 5);
        try {
          const rows = await ai.vision(
            q,
            batch.map((a) => a.thumb),
          );
          batch.forEach((asset, i) => {
            if (rows[i]) assessments.set(asset.visual, rows[i]);
          });
        } catch {
          /* An unreviewed candidate must not become an AI match. */
        }
      }
    }
    let missed = 0;
    for (const asset of assets) {
      if (!asset.local && (asset.requiresReview || ai?.vision)) {
        step.reviewed ??= 0;
        step.rejected ??= 0;
        const result = assessments.get(asset.visual);
        if (!result) {
          // Only trusted, exact icon-library vectors can bypass a vision outage.
          if (asset.requiresReview === false && asset.verified && asset.vector) {
            add(asset, level);
          } else {
            missed++;
          }
          continue;
        }
        step.reviewed++;
        if (result.kind !== 'logo' || result.match !== 'yes') {
          step.rejected++;
          continue;
        }
        asset.assessment = { ...result };
        if (asset.mono)
          asset.assessment.color = { '#ffffff': '纯白', '#000000': '纯黑' }[asset.mono] || '单色';
        if (result.form) asset.form = result.form;
      }
      add(asset, level);
    }
    if (missed) {
      step.status = 'partial';
      warnings.push('有 ' + missed + ' 个候选未完成 AI 看图，已隐藏。');
    }
    const merged = duplicates - priorDuplicates;
    const kept = results.length - beforeCount;
    const facts = [
      step.reviewed && '核验 ' + step.reviewed + ' 份',
      step.rejected && step.rejected + ' 份未通过品牌或图形核验',
      step.screened && '排除 ' + step.screened + ' 张实拍或复杂图片',
      invalid && invalid + ' 份无法解析',
      missed && missed + ' 份未完成核验',
      excluded && '按条件排除 ' + excluded + ' 份',
      merged && '合并 ' + merged + ' 份重复素材',
      '新增 ' + kept + ' 个候选',
    ]
      .filter(Boolean)
      .join('，');
    if (review)
      review.finish(facts, invalid || missed ? 'partial' : kept ? 'done' : 'empty', {
        input: list.length,
        output: kept,
        merged,
      });
    else if (!level && (invalid || merged || excluded))
      note('identify', '检查内部素材', facts, invalid ? 'partial' : 'done');
  }

  function add(asset, level) {
    const key = [
      asset.visual,
      asset.form,
      asset.layout,
      asset.reason,
      asset.verified !== false,
      !!asset.reverse,
      asset.transparent,
    ].join('|');
    const origin = {
      label: asset.source,
      url: asset.url,
      official: asset.official,
      acquired: asset.acquired,
    };
    const old = seen.get(key);
    if (old) {
      duplicates++;
      if (!old.origins.some((x) => x.url === origin.url)) old.origins.push(origin);
      if (old.items.some((x) => x.hash === asset.hash)) return;
      old.items.push(asset);
      return;
    }
    const group = { id: randomUUID(), items: [asset], origins: [origin], level };
    seen.set(key, group);
    results.push(group);
  }
  const complete = () => results.some((g) => g.items.some((x) => plan(x, q).rank === 0));
  if (!refinement && !q.only && (!q.source || q.source === '内部库')) {
    const start = performance.now();
    const local = begin('search', '查询内部素材库', q.brand);
    const step = {};
    const files = (groups.get(q.brand) || []).filter(
      (asset) => !q.variant || asset.id === q.variant,
    );
    await addBatch(files, 0, step, local);
    local.finish(
      q.brand + ' · ' + (files.length ? '找到 ' + files.length + ' 份素材' : '未找到相关素材'),
      files.length ? 'done' : 'empty',
      { input: files.length, output: results.length },
    );
    trace.push({
      ...step,
      name: '内部素材库',
      status: 'done',
      added: results.length,
      ms: Math.round(performance.now() - start),
    });
  }
  if (!complete() && q.source !== '内部库') {
    let profile = {};
    if (ai?.identify && !q.only) {
      const start = performance.now();
      const identifying = begin('identify', '识别品牌', q.brand);
      const step = { name: 'AI 品牌识别', status: 'done' };
      try {
        profile = await ai.identify(q);
        // Enrichment only sees an entity name, not the user's original intent.
        if (profile.outOfScope) profile = {};
        step.detail =
          [
            profile.names?.join(' / '),
            profile.company && '可能关联 ' + profile.company,
            profile.domain && '可能的官网 ' + profile.domain,
          ]
            .filter(Boolean)
            .join(' · ') || '未补充品牌信息，继续按原名查找';
      } catch {
        profile = {};
        step.status = 'failed';
        step.detail = '识别未完成，继续按原名查找';
      }
      identifying.finish(step.detail, step.status === 'failed' ? 'partial' : 'done');
      trace.push({ ...step, ms: Math.round(performance.now() - start) });
    }
    let queue = providers(
      refinement ? { ...q, retryIndex: (q.retryIndex || 0) + 1 } : q,
      undefined,
      ai,
      profile,
    );
    if (!q.only && ['commons', 'web'].includes(strategy)) {
      const preferred = (p) =>
        strategy === 'commons'
          ? p.name === 'Wikimedia Commons'
          : ['AI 公网检索', 'AI 扩展检索', '开放公网 · Bing'].includes(p.name);
      queue = refinement
        ? queue.filter(preferred)
        : [...queue].sort((a, b) => Number(preferred(b)) - Number(preferred(a)));
    }
    for (const [index, provider] of queue.entries()) {
      if (provider.skip) {
        trace.push({ name: provider.name, status: 'skipped', detail: provider.skip });
        continue;
      }
      const start = performance.now();
      const names = {
        'Simple Icons': '查询专业图标库',
        'Wikimedia Commons': '查询公共素材库',
        'AI 公网检索': '搜索公网',
        'AI 扩展检索': '扩展搜索',
        '开放公网 · Bing': '搜索公网',
      };
      const official = domainFor(q.brand);
      const title =
        names[provider.name] ||
        (q.site && index === 0
          ? '查询指定网站'
          : official && (provider.name === official || provider.name.endsWith('.' + official))
            ? '搜索品牌官网'
            : '查询素材网站');
      const lookup = begin('search', title, provider.name);
      const before = results.length;
      const step = { name: provider.name, status: 'done' };
      try {
        const list = await provider.run();
        step.files = list.length;
        if (list.warning) step.status = 'partial';
        if (list.warning) warnings.push(list.warning);
        const pages = provider.stats?.pages;
        const details = [
          provider.name,
          pages != null && '检索 ' + pages + ' 个页面',
          list.length ? '找到 ' + list.length + ' 份素材' : '未找到可用素材',
          list.warning &&
            (/候选页面未能读取/.test(list.warning) ? list.warning : '部分内容未能读取'),
        ].filter(Boolean);
        lookup.finish(
          details.join(' · '),
          list.warning ? 'partial' : list.length ? 'done' : 'empty',
          { output: list.length },
        );
        await addBatch(list, index + 1, step, lookup);
        if (q.site && index === 0 && !list.length) warnings.push(provider.name + ' 未找到匹配素材');
      } catch (e) {
        const reason = /超时|仅允许|页面不支持|不允许|搜索服务繁忙|HTTP \d+/.test(e.message)
          ? e.message
          : '暂时无法访问';
        warnings.push(provider.name + ' · ' + reason);
        step.status = 'failed';
        step.detail = reason;
        lookup.finish(
          provider.name +
            ' · ' +
            (reason === 'HTTP 429'
              ? '暂时限制访问'
              : reason === 'HTTP 403'
                ? '站点拒绝访问'
                : reason.startsWith('HTTP')
                  ? '暂时无法访问'
                  : reason),
          'partial',
        );
      }
      const detail = [
        step.detail,
        provider.stats?.detail,
        step.screened && '预检排除 ' + step.screened + ' 张疑似实拍或复杂背景图片',
      ]
        .filter(Boolean)
        .join(' · ');
      trace.push({
        ...step,
        ...provider.stats,
        detail,
        added: results.length - before,
        ms: Math.round(performance.now() - start),
      });
      if (complete()) break;
    }
  }
  const candidates = results
    .map((group) => {
      const plans = group.items
        .map((x) => plan(x, q))
        .sort(
          (a, b) =>
            a.rank - b.rank ||
            a.edits.length - b.edits.length ||
            Number(b.item.vector) - Number(a.item.vector) ||
            b.item.width - a.item.width,
        );
      return { ...group, ...plans[0] };
    })
    .sort(
      (a, b) =>
        a.rank - b.rank ||
        (q.dark && !q.color
          ? Number(b.item.mono === '#ffffff') - Number(a.item.mono === '#ffffff')
          : 0) ||
        a.level - b.level ||
        a.edits.length - b.edits.length ||
        Number(!!b.item.official) - Number(!!a.item.official) ||
        b.item.width - a.item.width,
    );
  const exact = candidates.filter((c) => c.rank === 0);
  const shown = (exact.length ? exact : candidates)
    .filter(
      (c) =>
        !requireVariant ||
        ((!q.form || c.item.form === q.form) && (!q.layout || c.item.layout === q.layout)),
    )
    .slice(0, 16);
  matched(candidates, shown);
  return {
    candidates: shown,
    warnings: [...new Set(warnings)],
    trace,
  };
}

async function deliver(c, preview = false, parent) {
  const format = (c.target.format || 'png').toUpperCase();
  const change = c.edits.filter((e) => !e.startsWith('导出 '));
  let stage = begin(
    'process',
    change.length ? '处理素材' : '生成 ' + format + ' 文件',
    change.join(' · ') || c.item.brand,
    parent,
  );
  let result;
  try {
    result = await output(c.item, c.target, () => {
      stage.finish();
      stage = begin('check', '校验文件', format, parent);
    });
    stage.finish(
      [
        format,
        c.target.color && '前景色 ' + c.target.color,
        ...regions.edits(c.item, c.target),
        c.target.bg === 'transparent' && '透明背景',
        c.target.size && result.width + ' px',
      ]
        .filter(Boolean)
        .join(' · ') + '，校验通过',
    );
  } catch (error) {
    stage.finish('未生成可交付文件', 'failed');
    throw error;
  }
  const slug = (c.item.id || c.item.brand).replace(/[^\p{L}\d_-]/gu, '-');
  if (!parent)
    note(
      'export',
      preview ? '生成预览' : '生成交付文件',
      preview ? '仅供预览' : slug + '.' + result.ext,
      'done',
    );
  return {
    type: 'image',
    name: slug + '.' + result.ext,
    source: c.item.source,
    ext: result.ext,
    mimeType: 'image/' + ({ jpg: 'jpeg', svg: 'svg+xml' }[result.ext] || result.ext),
    data: result.buffer.toString('base64'),
    preview: result.preview,
    width: result.width,
  };
}
module.exports = { plan, search, deliver };
