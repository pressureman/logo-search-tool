const vectorizer = require('./vectorizer');
const { composeReply } = require('./reply');
const { createProgress, begin, note, summary, matched } = require('./progress');
const { randomUUID, createHash } = require('node:crypto');
const JSZip = require('jszip');
const { layouts, capabilities } = require('./capabilities');
const { domainFor } = require('./catalog');
const { sessionStore } = require('./session-store');
const { forAsset, interpret, assessAsset, reviewSearch, portable, merge } = require('./intent');
const { search, deliver, plan } = require('./search');
const text = (data) => ({ type: 'text', data });
const fields = {
  form: ['图文组合', '纯图形', '纯文字'],
  layout: layouts,
  source: ['内部库', '外部网站'],
  format: ['svg', 'png', 'jpg', 'webp'],
  bg: ['transparent', '#ffffff', '#000000'],
  color: ['#ffffff', '#000000'],
};
const validColor = (x) => /^#[a-f0-9]{6}$/i.test(x);
const unchanged = (reply) => Object.assign(reply, { unchanged: true });
const expired = () => unchanged([text('这次选择已失效，请使用最新结果或重新搜索。')]);
function filter(q, { key, value }) {
  if (
    !Object.hasOwn(fields, key) ||
    typeof value !== 'string' ||
    (value && !fields[key].includes(value) && !(key === 'color' && validColor(value)))
  )
    return null;
  const next = { ...q, [key]: value || null };
  if (key === 'format') Object.assign(next, { accepted: [], prefer: false });
  if (key === 'color')
    Object.assign(next, {
      regions: undefined,
      regionAsset: undefined,
      ambiguous: false,
      reverse: false,
      preferColor: false,
    });
  if (key === 'source') Object.assign(next, { site: null, only: false });
  if (['form', 'layout'].includes(key)) delete next.variant;
  return next;
}
function card(c) {
  const i = c.item;
  return {
    id: c.id,
    name: i.id || i.brand,
    raster: vectorizer.allowed(i) ? i.format : undefined,
    regionSheet: i.regionSheet,
    regionAspect: i.regionAspect,
    regions: i.regions?.map(({ id, role, original }) => ({
      id,
      role,
      original,
      current: c.target.regions?.[id] || c.target.color || original,
    })),
    regionLimit: i.regionLimit,
    thumb: i.thumb,
    assessment: i.assessment,
    form: i.form,
    layout: i.layout,
    origins: c.origins,
    formats: [...new Set(c.items.map((x) => x.format))],
    width: i.width,
    exportFormats: i.vector ? 'SVG / PNG / JPG / WebP' : 'PNG / JPG / WebP',
    color: i.mono,
    reason: i.reason,
    transparent: i.transparent,
    embedded: i.embedded,
    gaps: c.gaps,
    notes: c.notes,
    edits: c.edits,
    format: c.target.format || 'png',
  };
}
function panel(state, selected, preview) {
  return {
    type: 'results',
    data: {
      revision: state.revision,
      query: state.q,
      items: state.candidates.map(card),
      selected: selected?.id,
      preview,
      pending: state.pending?.id,
      warnings: state.warnings,
      trace: state.trace,
    },
  };
}
function validate(q) {
  if ((q.color && !validColor(q.color)) || (q.bg && q.bg !== 'transparent' && !validColor(q.bg)))
    return '请提供有效的颜色，例如 #2244FF。';
  if (q.format && !fields.format.includes(q.format))
    return '暂不支持该格式。可以改用 SVG、PNG、JPG 或 WebP。';
  if (q.format === 'jpg' && q.bg === 'transparent')
    return 'JPG 不支持透明背景。请改用透明 PNG，或指定 JPG 底色，例如“白底 JPG”。';
  if (q.size !== undefined && (!Number.isInteger(q.size) || q.size < 1 || q.size > 8192))
    return '请选择 1 到 8192 px 之间的宽度。';
  if (q.ambiguous) return '有多个颜色，尚未确定各自的区域。';
}
function verifyOriginal(c) {
  if (!c.item.bytes || createHash('sha256').update(c.item.bytes).digest('hex') !== c.item.hash)
    throw Error('无法核验原始文件，请重新搜索');
}
async function choose(state, c, confirmed = false, replay = false) {
  if (!c) return expired();
  state.pending = null;
  try {
    verifyOriginal(c);
  } catch (err) {
    return [text(err.message)];
  }
  if (c.gaps.length && !confirmed) {
    state.pending = c;
    state.selected = c;
    state.until = Date.now() + 900000;
    let preview;
    try {
      preview = (await deliver(c, true)).preview;
      note('filter', '等待确认', c.gaps.join('；'), 'waiting');
    } catch {
      state.pending = null;
      return [text('候选处理失败，请更换版本或参数。'), panel(state)];
    }
    return [
      text(c.gaps.join('。') + '。确认接受以上差异后再下载，或修改条件继续搜索。'),
      panel(state, c, preview),
    ];
  }
  try {
    const file = await deliver(c);
    // Automatic delivery and explicit selection share the same source for follow-up edits.
    state.selected = c;
    state.failed = false;
    if (confirmed) {
      if (state.q.format && state.q.format !== file.ext)
        state.substitution = [state.q.format, file.ext];
      state.q = { ...c.target };
      state.selected = { ...c, ...plan(c.item, state.q), gaps: [] };
      state.candidates = state.candidates.map((x) => (x.id === c.id ? state.selected : x));
    }
    if (!replay) {
      state.undo = [...(state.undo || []), { head: state.head, series: state.previousSeries }];
      remember(state, state.selected, state.q);
    }
    const info = [...c.notes, ...c.edits.filter((e) => !e.startsWith('导出 '))].join(' · ');
    return [
      text(
        [
          c.item.source,
          info || (confirmed ? '已确认替代方案' : '按原样式导出'),
          file.ext.toUpperCase(),
        ].join(' · '),
      ),
      panel(state, c, file.preview),
      file,
    ];
  } catch (err) {
    state.failed = true;
    state.selected = c;
    return [
      text(
        '文件校验失败，未生成下载。' +
          (/^(目标颜色未生效|输出像素超限|尺寸或透明度校验失败|文件编码不符|图形处理超时|解析队列繁忙|图像空白或没有可辨认的图形)$/.test(
            err.message,
          )
            ? err.message + '。'
            : '') +
          '请更换版本、颜色或尺寸后重试。',
      ),
      panel(state),
    ];
  }
}

function remember(state, c, q) {
  const version = { id: randomUUID(), parent: state.parent || state.head?.id, c, q };
  state.versions = [...(state.versions || []), version];
  state.head = version;
  const series = state.series || [];
  const index = series.findIndex((v) => v.q.brand === q.brand);
  state.series =
    index < 0 ? [...series, version] : series.map((v, i) => (i === index ? version : v));
  return version;
}
function focus(state, ref) {
  Object.assign(state, {
    q: ref.q,
    selected: ref.c,
    candidates: [ref.c],
    pending: null,
    trace: [],
    warnings: [],
    head: ref.id ? ref : state.head,
  });
}
async function batch(state, jobs, preview) {
  if (!jobs?.length || jobs.length > 16)
    return [text('请明确选择需要处理的版本，单次最多 16 项。')];
  const work = begin('process', preview ? '生成对比预览' : '批量处理', jobs.length + ' 个目标');
  const zip = new JSZip(),
    failed = [],
    reports = [],
    cards = [];
  const seen = new Set();
  let count = 0,
    total = 0;
  const before = state.head;
  for (const { ref, patch = {}, formats = [] } of jobs) {
    for (const fmt of formats.length ? formats : [null]) {
      const q = merge(ref.q, { ...patch, ...(fmt ? { format: fmt } : {}) });
      const c = { ...ref.c, ...plan(ref.c.item, q) };
      const key = JSON.stringify([c.id, q]);
      if (seen.has(key)) continue;
      seen.add(key);
      const label = (c.item.id || q.brand) + ' ' + (q.format || 'png').toUpperCase();
      try {
        verifyOriginal(c);
        const problem = validate(q) || c.gaps.join('，');
        if (problem) throw Error(problem);
        const file = await deliver(c, preview, work);
        const data = { ...card(c), thumb: file.preview, id: randomUUID(), caption: label };
        if (preview) {
          const sharp = require('sharp');
          const image = sharp(Buffer.from(file.preview, 'base64'));
          const { width, height } = await image.metadata();
          if (width > 2 && height > 2) image.trim({ threshold: 2 });
          data.thumb = (
            await image
              .resize(288, 96, { fit: 'contain', background: '#00000000' })
              .png()
              .toBuffer()
          ).toString('base64');
        } else {
          total += file.data.length;
          if (total > 48000000) throw Error('压缩包过大，请分批处理');
          let name = file.name;
          for (let i = 2; zip.file(name); i++)
            name = file.name.replace(/\.[^.]+$/, '-' + i + '.' + file.ext);
          zip.file(name, file.data, { base64: true });
          remember(state, c, q);
        }
        cards.push(data);
        count++;
      } catch (err) {
        failed.push({ ref, patch, formats: fmt ? [fmt] : [] });
        reports.push(label + '：' + err.message);
      }
    }
  }
  if (failed.length && state.audit?.route === 'planner') {
    work.finish('操作未完成', 'failed');
    return { failure: reports.join('。').slice(0, 450) };
  }
  const result = [
    text(
      (preview
        ? '已生成 ' + count + ' 个对比预览。'
        : count
          ? '已打包 ' + count + ' 个文件。'
          : '没有可交付文件。') +
        (failed.length ? '\n未完成 ' + failed.length + ' 项。' + reports.join('。') : ''),
    ),
  ];
  if (cards.length)
    result.push({
      type: 'results',
      data: {
        revision: state.revision,
        query: state.q,
        items: cards,
        readOnly: true,
        warnings: [],
        trace: [],
      },
    });
  work.finish(
    '成功 ' + count + ' 项' + (failed.length ? '，未完成 ' + failed.length + ' 项' : ''),
    failed.length ? (count ? 'partial' : 'failed') : 'done',
    { output: count, failed: failed.length },
  );
  if (count) note('check', '批量校验', count + ' 个文件通过校验');
  if (!preview) {
    state.failedJobs = failed;
    if (count) {
      if (jobs.length === 1 && !failed.length) {
        state.selected = state.head.c;
        state.q = state.head.q;
        state.candidates = [state.selected];
      }
      state.undo = [...(state.undo || []), { head: before, series: state.previousSeries }];
      if (jobs.length !== 1 || failed.length) state.head = before;
      const packing = begin('export', '打包文件', count + ' 个文件');
      const data = await zip.generateAsync({ type: 'base64' });
      packing.finish('logos.zip · ' + count + ' 个文件');
      result.push({
        type: 'file',
        data,
        mimeType: 'application/zip',
        name: 'logos.zip',
        ext: 'zip',
      });
    }
  }
  return result;
}

async function outputGroup(state, c, q, op) {
  const ref = { c, q };
  const output = await batch(state, [{ ref, formats: op.formats }], !!op.preview);
  if (op.preview && output[1]) {
    state.suggestion = { kind: 'edit', ref, patch: {}, formats: op.formats };
    state.until = Date.now() + 900000;
    output[0].data += ' 需要按预览导出吗？';
  }
  return output;
}
function clearTask(state) {
  for (const key of Object.keys(state))
    if (
      !['revision', 'snapshots', 'versions', 'turns', 'operation', 'requests', 'audit'].includes(
        key,
      )
    )
      delete state[key];
  Object.assign(state, { candidates: [], list: [], warnings: [], trace: [] });
}
function createChat({ providers, compose, ai, planner, directory, resolveTurn = interpret } = {}) {
  const store = sessionStore(directory);
  const labelCache = new Map();
  async function label(item) {
    // Sessions created before dynamic inspection still contain the original bytes.
    if (item?.vector && item.bytes && !item.regionVersion && !item.regions) {
      try {
        Object.assign(item, await require('./external-media').inspect(item));
      } catch {
        item.regionLimit = '无法重新验证原件，请重新搜索';
        return;
      }
    }
    if (
      !item?.regionSheet ||
      !ai?.labelRegions ||
      item.labeled ||
      (item.regions.length === 1 && !item.reason)
    )
      return;
    let task = labelCache.get(item.hash);
    if (!task) {
      if (labelCache.size >= 64) labelCache.delete(labelCache.keys().next().value);
      task = ai.labelRegions(item);
      labelCache.set(item.hash, task);
    }
    const step = begin('identify', '识别 SVG 区域', item.regions.length + ' 个可编辑区域');
    try {
      const names = await task;
      for (const r of item.regions) {
        const label = names[r.id]?.replace(
          /^(?:左侧|右侧|上方|下方|中央|中间|左上角?|右上角?|左下角?|右下角?)/,
          '',
        );
        if (label)
          r.role =
            (r.position ? r.position + ' · ' : '') + label + (r.key === 'stroke' ? '描边' : '');
      }
      item.labeled = true;
      step.finish('已识别 ' + Object.keys(names).length + ' / ' + item.regions.length + ' 个区域');
    } catch {
      labelCache.delete(item.hash);
      step.finish('保留区域位置和颜色，未核实语义', 'partial');
    }
  }
  // Each proposed operation runs against a draft. Only a successful attempt is committed.
  async function run(state, old, body, intent) {
    const audit = {};
    let feedback;
    for (let round = 0; round < 3; round++) {
      const draft = { ...state, audit };
      const step = round === 0 ? intent : begin('intent', 'DeepSeek 重新规划');
      const reply = await attempt(draft, old, body, step, feedback);
      step.finish?.(reply.failure || '', reply.failure ? 'waiting' : 'done');
      const record = audit.attempts?.at(-1);
      if (record && draft.q && !['invalid', 'ask', 'clarify'].includes(audit.result))
        record.merged = { brand: draft.q.brand, ...portable(draft.q) };
      if (!reply.failure) {
        if (record) record.outcome = reply.unchanged ? 'unchanged' : draft.operation;
        for (const key of Object.keys(state)) if (!(key in draft)) delete state[key];
        Object.assign(state, draft);
        return reply;
      }
      if (record) record.error = reply.failure;
      feedback = { reason: reply.failure, previous: record, capabilities: reply.capabilities };
      note('check', '操作未通过校验', reply.failure, 'waiting');
    }
    state.audit = audit;
    state.operation = 'failed';
    state.turnRequests = 0;
    return [text('本轮未能生成通过校验的方案，已保留原素材。')];
  }
  async function attempt(state, old, { message, action, view }, intent, feedback) {
    const msg = message.trim();
    if (action && action.type !== 'restore' && (!old || old.revision !== action.revision))
      return expired();
    if (
      action &&
      !['filter', 'filters', 'select', 'confirm', 'restore', 'decision', 'regions'].includes(
        action.type,
      )
    )
      return expired();
    const scope = () =>
      unchanged([
        text('这里只支持品牌 Logo 搜索、处理和导出。可以直接输入品牌名，例如“小鹏 白色 SVG”。'),
      ]);
    let op, q;
    if (action?.type === 'decision' && !state.decision?.options.some((o) => o.label === msg))
      return expired();
    if (action?.type === 'restore') {
      state.decision =
        state.substitution =
        state.unmet =
        state.outputFormats =
        state.previewOnly =
          null;
      state.operation = 'restore';
      const snap = state.snapshots?.find((s) => s.revision === action.revision);
      const c = snap?.items.find((x) => x.id === action.id);
      if (!c) return expired();
      state.list = snap.list || snap.items;
      state.suggestion = state.draft = null;
      state.pending = null;
      intent.finish('继续编辑历史版本');
      note('locate', '定位历史素材', summary(snap.q));
      focus(state, { c, q: snap.q });
      const historical = panel(state);
      if (snap.selected === c.id && snap.preview) historical.data.items[0].thumb = snap.preview;
      return [text('已定位到历史版本。请选择此版本或说明要修改的内容。'), historical];
    }
    if (action?.type === 'regions') {
      const c = state.selected;
      if (!c || c.id !== action.id || state.pending) return expired();
      try {
        const patch = require('./svg-regions').regionPatch(c.item, action.values, state.q.color);
        op = { kind: 'edit', ref: { c, q: state.q }, patch };
      } catch {
        return expired();
      }
    } else if (action?.type === 'select') {
      const c = state.candidates.find((x) => x.id === action.id);
      if (!c) return expired();
      op = { kind: 'edit', ref: { c, q: state.q }, patch: {} };
    } else if (action?.type === 'confirm') op = { kind: 'accept' };
    else if (action && action.type !== 'decision') {
      const changes = action.type === 'filter' ? { [action.key]: action.value } : action.values;
      if (!changes || typeof changes !== 'object' || !Object.keys(changes).length)
        return [text('筛选条件无效。'), panel(old)];
      q = state.q;
      for (const [key, value] of Object.entries(changes)) {
        q = filter(q, { key, value });
        if (!q) return [text('筛选条件无效，请重新选择。'), panel(old)];
      }
      op = { kind: 'filter' };
    } else {
      const order =
        old &&
        view?.revision === old.revision &&
        Array.isArray(view.ids) &&
        view.ids.length > 1 &&
        view.ids.length === old.candidates.length &&
        new Set(view.ids).size === view.ids.length &&
        old.candidates.every((c) => view.ids.includes(c.id))
          ? view.ids
          : null;
      if (action?.type === 'decision') {
        op = state.decision.options.find((o) => o.label === msg).op;
      } else {
        const display = order?.map(
          (id) => 'c' + ((old.list || old.candidates).findIndex((c) => c.id === id) + 1),
        );
        if (planner && !feedback) {
          const active = state.selected || state.pending;
          if (active) await label(active.item);
          else await Promise.all(state.candidates.slice(0, 3).map((c) => label(c.item)));
        }
        op = await resolveTurn(state, msg, planner, state.audit, display, feedback);
        if (op.kind === 'unavailable')
          return unchanged([text('DeepSeek 暂不可用，本轮未执行，已保留原有素材。')]);
        if (op.kind === 'invalid') return { failure: op.issue };
      }
    }
    if (op.kind === 'vectorize') {
      const c = op.ref.c;
      if (!state.candidates.some((x) => x.id === c.id))
        return { failure: '请选择当前列表中的位图' };
      state.operation = op.kind;
      intent.finish('准备本地描摹');
      const p = panel(state);
      p.data.vectorRequest = { id: c.id, settings: op.settings };
      return [text('可在本地工作台预览并调整单色描摹。导出的是重建轮廓，请核对细节。'), p];
    }
    state.operation = op.kind;
    state.decision = null;
    if (op.kind === 'decision') {
      intent.finish('等待选择');
      if (!op.options.some((o) => o.op.kind === 'batch')) clearTask(state);
      state.pending = state.suggestion = null;
      state.decision = {
        ...op,
        options: op.options.map((o) => ({
          ...o,
          op:
            o.op.inherit && old?.q
              ? {
                  ...o.op,
                  base: o.op.base || portable(old.q),
                  substitution: o.op.base ? o.op.substitution : old.substitution,
                }
              : o.op,
        })),
      };
      note('locate', '确认任务', op.question, 'waiting');
      return [
        text(op.question),
        {
          type: 'options',
          data: { revision: state.revision, labels: op.options.map((o) => o.label) },
        },
      ];
    }
    if (op.kind === 'resume') {
      const snap = op.snap;
      clearTask(state);
      state.q = snap.q;
      state.candidates = snap.items;
      state.list = snap.list || snap.items;
      state.selected = snap.items.find((c) => c.id === snap.selected);
      state.head = state.versions?.findLast((v) => v.c.id === snap.selected);
      state.substitution = snap.substitution;
      intent.finish(summary(state.q));
      note('locate', '恢复历史任务', state.q.brand);
      return [
        text('已恢复 ' + state.q.brand + ' 的历史任务。'),
        panel(state, state.selected, snap.preview),
      ];
    }
    if (['series', 'batch', 'compare', 'undo', 'accept', 'clarify'].includes(op.kind))
      intent.finish(
        {
          series: '多品牌预览',
          batch: '批量导出',
          compare: '对比预览',
          undo: '撤销修改',
          accept: '确认当前操作',
          clarify: '需要补充信息',
        }[op.kind],
      );
    state.turnRequests = 0;
    if (op.kind === 'outside') return scope();
    if (op.kind === 'reset' || op.kind === 'cancel') {
      clearTask(state);
      return [
        text(
          op.kind === 'reset'
            ? '已清空当前任务。请输入品牌或官网。'
            : '已取消当前操作并清空当前对象。请指定品牌或历史版本。',
        ),
      ];
    }
    if (op.kind === 'describe') {
      intent.finish('比较素材');
      note('check', '核对候选属性', op.refs.length + ' 个版本');
      return [text(op.answer), panel(state)];
    }
    if (op.kind === 'exclude') {
      const excluded = state.list?.find((c) => c.id === op.id);
      if (!excluded) return expired();
      state.list = state.candidates = state.list.filter((c) => c.id !== op.id);
      state.selected = state.pending = state.suggestion = null;
      state.q = {
        ...state.q,
        excludeVisuals: [...(state.q.excludeVisuals || []), excluded.item.visual],
      };
      return [
        text(
          state.list.length
            ? '已排除该版本，以下是剩余候选。'
            : '已排除该版本，可以继续查找其他版本。',
        ),
        panel(state),
      ];
    }
    if (op.kind === 'accept') {
      if (
        state.pending &&
        state.until > Date.now() &&
        (!action || action.id === state.pending.id)
      ) {
        note('locate', '使用已确认的替代方案', state.pending.item.source);
        return choose(state, state.pending, true);
      }
      if (action || !state.suggestion || state.until <= Date.now()) return expired();
      op = state.suggestion;
    }
    const previous = state.pending || state.selected;
    if (op.kind === 'ask' && op.answer) {
      state.suggestion = null;
      state.pending = null;
      const ref = op.ref || (previous && { c: previous, q: state.q });
      if (ref && Object.keys(op.patch).length) {
        const target = merge(ref.q, op.patch);
        if (validate(target) || plan(ref.c.item, target).gaps.length) state.unmet = target;
        else {
          state.suggestion = { kind: 'edit', ref, patch: op.patch };
          state.until = Date.now() + 900000;
        }
      }
      return [text(op.answer)];
    }
    if (op.kind === 'clarify' && state.audit?.route === 'planner') {
      state.draft = op.patch;
      state.suggestion = state.pending = null;
      return [text(op.question)];
    }
    state.pending = null;
    state.suggestion = null;
    if (op.kind === 'clarify') {
      note('locate', '确认操作对象', op.question, 'waiting');
      if (op.detached) return [text(op.question)];
      state.previewOnly = op.preview;
      state.draft = { ...state.draft, ...op.patch };
      return [text(op.question), ...(state.candidates.length ? [panel(state)] : [])];
    }
    if (op.kind === 'clear' && state.q) {
      state.q = merge(state.q, op.patch);
      return [text('已解除对应筛选条件，已交付的文件保持不变。'), panel(state)];
    }
    if (op.kind === 'undo') {
      const last = state.undo?.at(-1);
      if (!last?.head) return [text('没有更早的成功版本可以恢复。')];
      state.undo = state.undo.slice(0, -1);
      state.series = last.series;
      note('locate', '恢复上一版本', summary(last.head.q));
      focus(state, last.head);
      state.list = [last.head.c];
      return choose(state, last.head.c, false, true);
    }
    if (op.kind === 'series') {
      state.substitution = state.draft = state.outputFormats = state.previewOnly = null;
      const refs = [],
        missing = [];
      for (const brand of op.brands) {
        const query = merge({ brand, ...(op.inherit ? portable(state.q || {}) : {}) }, op.patch);
        delete query.regions;
        delete query.regionAsset;
        if (validate(query) || query.officialOnly) {
          missing.push(brand);
          continue;
        }
        const found = await search(query, providers, ai);
        const exact = found.candidates?.filter((c) => !c.gaps.length) || [];
        if (exact.length !== 1) {
          missing.push(brand);
          continue;
        }
        refs.push({ q: query, c: exact[0] });
      }
      if (!refs.length) {
        clearTask(state);
        return [text(missing.join('、') + ' 未找到可唯一确定的版本，请分别搜索或明确版本。')];
      }
      state.series = refs;
      state.q = refs[0].q;
      state.list = state.candidates = refs.map((r) => r.c);
      state.selected = null;
      const output = await batch(
        state,
        refs.map((ref) => ({ ref, formats: op.formats })),
        true,
      );
      if (missing.length)
        output[0].data += ' 需要单独确认版本的品牌有 ' + missing.join('、') + '。';
      return output;
    }
    if (op.kind === 'batch' || op.kind === 'compare') {
      if (!op.jobs?.length) return [text('当前没有符合要求的操作对象，请指定品牌或版本。')];
      if (op.kind === 'batch') state.draft = null;
      const output = await batch(state, op.jobs, op.kind === 'compare');
      if (
        op.preview &&
        op.jobs.length === 1 &&
        output[1] &&
        Object.keys(op.jobs[0].patch || {}).length
      ) {
        state.suggestion = { kind: 'edit', ...op.jobs[0] };
        state.until = Date.now() + 900000;
        output[0].data += ' 需要按预览导出吗？';
      }
      if (op.board && output[1]) output[1].data.board = op.board;
      return output;
    }
    if (op.kind === 'relative') {
      if (!previous) return [text('请先选择一个版本。')];
      const size = Math.round(
        (state.q.size || Math.min(previous.item.width || 512, 512)) * op.factor,
      );
      state.suggestion = { kind: 'edit', ref: { c: previous, q: state.q }, patch: { size } };
      state.until = Date.now() + 900000;
      return [text('要把导出宽度调整到 ' + size + ' px 吗？如果只想放大预览，请说明。')];
    }
    let selected = previous;
    const retry = op.kind === 'more';
    if (op.planned) {
      const base = op.fresh
        ? op.inherit
          ? portable(state.q || {})
          : {}
        : retry || op.different
          ? state.unmet || state.q
          : state.q;
      const { regions, regionAsset, ...spec } = base;
      q = merge({ ...spec, brand: op.brand || base.brand }, op.patch);
      if (op.fresh) {
        selected = null;
        state.draft = null;
      }
      if (op.kind === 'more') q.retryIndex = (base.retryIndex || 0) + 1;
      if (op.patch.source === null || op.patch.officialOnly === false)
        Object.assign(q, { site: null, only: false, source: null, officialOnly: false });
      if (op.site) Object.assign(q, { site: op.site, only: op.only });
      else if (op.only && q.site) q.only = true;
      else if (op.only && !q.officialOnly) return { failure: '未提供可限定的网站' };
    } else if (op.kind === 'search' && op.brand && (op.fresh || op.brand !== state.q?.brand)) {
      const base = op.inherit ? op.base || portable(state.q || {}) : {};
      q = merge({ brand: op.brand, ...base }, op.patch || {});
      if (op.site) Object.assign(q, { site: op.site, only: op.only });
      selected = null;
      state.draft = null;
    } else if (op.kind === 'restore' || op.ref) {
      const ref = op.ref || (previous && { c: previous, q: state.q });
      if (!ref) return [text('请先选择要恢复的版本。')];
      selected = ref.c;
      if (ref.id) state.parent = ref.id;
      q =
        op.kind === 'restore'
          ? {
              brand: ref.q.brand,
              source: ref.q.source,
              site: ref.q.site,
              only: ref.q.only,
              format: ref.c.item.format,
              original: true,
            }
          : merge(forAsset(ref.q, ref.c.item), { ...state.draft, ...op.patch });
    } else if (op.variantSearch) {
      q = merge(state.q, op.patch);
    } else if (retry) {
      if (!state.q) return expired();
      q = {
        ...(state.unmet || state.q),
        retryIndex: (state.unmet?.retryIndex ?? state.q.retryIndex ?? 0) + 1,
      };
      if (op.retry && state.failed) {
        selected = previous;
        q = state.q;
      }
    } else if (!q) q = op.query;

    state.unmet = null;
    if (op.list) state.list = op.list;
    if (op.ref && !op.formats?.length && state.outputFormats && !op.patch?.format)
      op.formats = state.outputFormats;
    if (op.ref && state.previewOnly) op.preview = true;
    state.previewOnly = null;
    state.outputFormats = null;
    if (q && (q.brand !== state.q?.brand || op.patch?.format || op.fresh))
      state.substitution = null;
    if (!q?.brand) return [text('请告诉我品牌名或官网，例如“小米横版 Logo”。')];
    if (state.q && q.brand !== state.q.brand && !op.ref && !op.inherit) {
      state.series = [];
      state.list = [];
      state.draft = null;
    }
    if (q.officialOnly && q.site) q.only = true;
    if (q.officialOnly && !q.site) {
      const domain = domainFor(q.brand);
      if (!domain) {
        Object.assign(state, {
          q,
          selected: null,
          candidates: [],
          list: [],
          trace: [],
          warnings: [],
        });
        return [text('尚未核实 ' + q.brand + ' 的官网，请提供官网网址。')];
      }
      q.site = 'https://www.' + domain + '/';
      q.only = true;
    }
    const same =
      state.q &&
      [
        'english',
        'brand',
        'source',
        'site',
        'only',
        'form',
        'layout',
        'variant',
        'officialOnly',
        'excludeColor',
      ].every((k) => state.q[k] === q[k]);
    const keep =
      selected &&
      (op.ref ||
        op.kind === 'restore' ||
        (same && (!retry || (op.retry && state.failed)) && op.kind !== 'search'));
    intent.finish?.(summary(q));
    if (
      !selected &&
      same &&
      state.candidates.length > 1 &&
      !action &&
      !retry &&
      op.kind !== 'search' &&
      ['color', 'format', 'bg', 'size'].some((k) => q[k] !== state.q[k])
    ) {
      state.draft = { ...state.draft, ...op.patch };
      note('locate', '确认操作对象', state.candidates.length + ' 个候选，尚未选择', 'waiting');
      return [text('要处理哪个版本？请回复序号，也可以选择全部。'), panel(state)];
    }
    if (!op.list && op.ref && op.ref.q.brand !== state.q?.brand) state.list = [op.ref.c];
    if (state.q?.brand !== q.brand) state.failedJobs = null;
    state.draft = null;
    state.failed = false;
    Object.assign(state, {
      q,
      candidates: [],
      warnings: [],
      trace: [],
      selected: keep ? selected : null,
    });
    const issue = validate(q);
    if (state.audit?.route === 'planner' && issue)
      return { failure: issue, capabilities: selected && capabilities(selected.item, q) };
    if (issue) {
      note('check', '检查要求', issue, 'waiting');
      return [text(issue), panel(state)];
    }
    if (keep) {
      const pos = state.list?.findIndex((c) => c.id === selected.id);
      note(
        'locate',
        op.kind === 'restore'
          ? '恢复原件'
          : old?.selected?.id === selected.id
            ? '沿用当前素材'
            : op.ref?.id
              ? '定位历史版本'
              : '选择素材',
        [
          pos >= 0 && state.list.length > 1 && '第 ' + (pos + 1) + ' 个',
          selected.item.brand,
          selected.item.source,
        ]
          .filter(Boolean)
          .join(' · '),
      );
      const updated = { ...selected, ...plan(selected.item, q) };
      if (op.ref && !updated.gaps.length && !feedback && action?.type === 'select')
        await label(selected.item);
      if (state.audit?.route === 'planner' && updated.gaps.length)
        return { failure: updated.gaps.join('。'), capabilities: capabilities(selected.item, q) };
      if (op.preview || op.formats?.length) return outputGroup(state, selected, q, op);
      state.candidates = [updated];
      const output = await choose(state, updated);
      if (action?.type === 'regions' && !output.some((r) => r.type === 'image'))
        return unchanged([
          text(output[0].data + ' 已保留上一版。'),
          panel(old, old.selected, old.reply?.find((r) => r.type === 'results')?.data.preview),
        ]);
      if (state.audit?.route === 'planner' && !output.some((r) => r.type === 'image'))
        return { failure: output[0].data, capabilities: capabilities(selected.item, q) };
      return output;
    }
    if (op.matchVisual && retry && previous) q.matchVisual = previous.item.visual;
    if (op.different && old?.candidates?.length)
      q.excludeVisuals = [
        ...new Set([...(q.excludeVisuals || []), ...old.candidates.map((c) => c.item.visual)]),
      ];
    const cached =
      !retry &&
      !op.different &&
      !action &&
      q.brand === old?.q?.brand &&
      (q.form || q.layout) &&
      ['site', 'source', 'only', 'officialOnly'].every((k) => q[k] === old.q[k]) &&
      (state.list || [])
        .filter(
          (c) => c.item.brand === q.brand && (!q.excludeColor || q.excludeColor !== c.item.mono),
        )
        .map((c) => ({ ...c, ...plan(c.item, q) }))
        .filter((c) => !c.rank);
    if (cached?.length) {
      note('locate', '复用已有候选', state.list.length + ' 个版本，无需重新检索');
      matched(
        state.list.map((c) => ({ ...c, ...plan(c.item, q) })),
        cached,
      );
    }
    const requireVariant = Boolean(
      op.variantSearch || ((op.different || (retry && old?.unmet)) && (q.form || q.layout)),
    );
    const runSearch = (strategy, refinement = false) =>
      search(q, providers, ai, requireVariant, { strategy, refinement });
    let found = cached?.length
      ? { candidates: cached, trace: [], warnings: [] }
      : await runSearch(op.strategy);
    if (
      op.planned &&
      !q.only &&
      q.source !== '内部库' &&
      !found.candidates.some((c) => !c.gaps.length)
    ) {
      const step = begin('intent', '评估检索结果');
      const next = await reviewSearch(planner, state, msg, found, op.strategy);
      state.audit.review = next || 'finish';
      step.finish(next ? '调整策略，继续查找' : '保留已验证的结果');
      if (next) {
        const second = await runSearch(next, true);
        const firstRank = found.candidates[0]?.rank ?? Infinity;
        if ((second.candidates[0]?.rank ?? Infinity) < firstRank)
          found.candidates = second.candidates;
        found.trace.push(...second.trace);
        found.warnings = [...new Set([...found.warnings, ...second.warnings])];
      }
    }
    Object.assign(state, found);
    state.turnRequests = found.trace.reduce((n, t) => n + (t.requests || 0), 0);
    const list = state.candidates;
    if (list.length > 1 || !cached?.length) state.list = list;
    if (!list.length) {
      if (requireVariant && old?.candidates.length) {
        const empty = panel(state);
        empty.data.readOnly = true;
        const requested = [q.form, q.layout].filter(Boolean).join('、');
        Object.assign(state, {
          q: old.q,
          unmet: q,
          selected: old.selected,
          candidates: old.candidates,
          list: old.list,
        });
        return [
          text('暂未找到符合要求的' + requested + '版本，已保留原素材。可以继续找其他版本。'),
          empty,
        ];
      }
      if (op.different && old?.candidates.length) {
        const trace = state.trace;
        Object.assign(state, {
          q: old.q,
          selected: old.selected,
          candidates: old.candidates,
          list: old.list,
          trace,
        });
        return [text('暂未找到其他版本，已保留之前的素材。'), panel(state)];
      }
      const partial = state.trace.some((t) => ['partial', 'failed'].includes(t.status));
      return [
        text(
          q.only
            ? '限定站点未取得可交付的素材，可以放宽来源或重试。'
            : partial
              ? '部分来源未查完，其余来源未找到可交付的素材。可以重试或补充官网。'
              : state.trace.some((t) => t.requests)
                ? '已联网检索，未找到可核实的 Logo。可以发品牌官网链接，或重试其他搜索词。'
                : '当前检索范围没有可交付的结果，可以放宽来源或调整筛选。',
        ),
        panel(state),
      ];
    }
    if (op.position != null) {
      let target = list[op.position - 1];
      if (!target)
        return [
          text('本次找到 ' + list.length + ' 个版本，没有第 ' + op.position + ' 个。请重新选择。'),
          panel(state),
        ];
      if (op.afterPick) {
        q = state.q = merge(q, op.afterPick);
        const issue = validate(q);
        if (issue) return [text(issue), panel(state)];
        target = { ...target, ...plan(target.item, q) };
      }
      if (op.preview && target.gaps.length)
        return [
          text('第 ' + op.position + ' 个版本需要调整条件。' + target.gaps.join('。')),
          panel(state),
        ];
      if (op.preview || op.formats?.length) return outputGroup(state, target, q, op);
      state.candidates = [target];
      return choose(state, target);
    }
    const best = list.filter((c) => c.rank === list[0].rank);
    if (best.length === 1) {
      let candidate = best[0];
      if (op.planned) await label(candidate.item);
      const needsEdit =
        op.planned &&
        !!(
          op.editAfterSearch ||
          q.color ||
          q.regions ||
          q.bg ||
          q.size ||
          q.format ||
          op.formats?.length
        );
      if (needsEdit) {
        const review = begin('intent', '核对原件的编辑能力');
        const decision = await assessAsset(planner, state, msg, candidate);
        review.finish(candidate.item.source, decision.kind === 'unavailable' ? 'failed' : 'done');
        if (decision.kind === 'unavailable')
          return unchanged([text('DeepSeek 暂不可用，本轮未执行，已保留原有素材。')]);
        if (decision.kind === 'invalid') return { failure: decision.issue };
        if (decision.kind === 'vectorize') {
          state.selected = candidate;
          const p = panel(state, candidate);
          p.data.vectorRequest = { id: candidate.id, settings: decision.settings };
          return [text('已取得位图原件。请在本地工作台检查重建的轮廓与镂空。'), p];
        }
        if (decision.answer || decision.question) {
          state.unmet = q;
          state.q = {
            brand: q.brand,
            site: q.site,
            source: q.source,
            only: q.only,
            officialOnly: q.officialOnly,
          };
          state.selected = { ...candidate, ...plan(candidate.item, state.q) };
          state.candidates = [state.selected];
          return [text(decision.answer || decision.question), panel(state)];
        }
        if (decision.kind === 'edit') {
          q = state.q = merge(q, decision.patch);
          candidate = { ...candidate, ...plan(candidate.item, q) };
          state.candidates = list.map((c) => (c.id === candidate.id ? candidate : c));
        }
        const issue = validate(q) || candidate.gaps.join('。');
        if (issue) return { failure: issue, capabilities: capabilities(candidate.item) };
      }
      if (op.preview || op.formats?.length) return outputGroup(state, candidate, q, op);
      const output = await choose(state, candidate);
      if (needsEdit && !output.some((r) => r.type === 'image'))
        return { failure: output[0].data, capabilities: capabilities(candidate.item) };
      return output;
    }
    state.outputFormats = op.formats?.length ? op.formats : null;
    state.previewOnly = op.preview;
    return Object.assign(
      [
        text(
          best[0].rank >= 100
            ? '以下版本都需要调整条件，请查看差异并选择。'
            : '请选择一个版本，可以点击预览下方的按钮或回复序号。',
        ),
        panel(state),
      ],
      { choice: true },
    );
  }
  return async (req, res) => {
    const { message, sessionId, requestId, action } = req.body || {};
    if (
      typeof sessionId !== 'string' ||
      !sessionId ||
      sessionId.length > 200 ||
      (requestId != null && (typeof requestId !== 'string' || requestId.length > 200)) ||
      (req.method !== 'DELETE' &&
        (typeof message !== 'string' || !message.trim() || message.length > 1500))
    )
      return res.status(400).json({ error: '请提供有效的消息与会话标识' });
    const key = store.identity(req, res);
    const progress = createProgress(req, res);
    try {
      await store.transaction(key, async () => {
        if (req.method === 'DELETE') {
          await store.erase(key);
          return res.json({ deleted: true });
        }
        const old = await store.read(key);
        if (action?.type === 'raster-source') return vectorizer.source(old, action, res);
        if (requestId && old?.requests?.includes(requestId)) {
          if (
            old.lastId === requestId &&
            old.lastMessage === message &&
            old.lastAction === JSON.stringify(action)
          )
            return progress.respond(old.reply, old.lastProcess);
          return progress.respond([text('已处理过该请求，请查看最新结果。')]);
        }
        const state = {
          candidates: [],
          warnings: [],
          trace: [],
          ...old,
          revision: randomUUID(),
          previousSeries: old?.series || [],
        };
        const intent = progress.begin('intent', '理解需求');
        const reply = await progress.run(() => run(state, old, req.body, intent));
        const result = reply.find((x) => x.type === 'results')?.data;
        if (
          (!state.operation && action?.type !== 'restore') ||
          (result && result.revision !== state.revision) ||
          reply.unchanged
        )
          return progress.respond(reply, progress.finish(reply));
        if (result && !result.readOnly && state.candidates.length) {
          state.snapshots = [
            ...(state.snapshots || []),
            {
              revision: state.revision,
              q: state.q,
              items: state.candidates,
              list: state.list,
              selected: result.selected,
              preview: result.preview,
              substitution: state.substitution,
            },
          ];
        }
        if (
          result?.items.length &&
          !result.selected &&
          !result.readOnly &&
          state.turnRequests != null &&
          ['query', 'search', 'more', 'filter'].includes(state.operation)
        )
          progress.run(() =>
            note('export', '整理候选预览', '共 ' + result.items.length + ' 个版本'),
          );
        if (compose && !result?.vectorRequest)
          await composeReply(compose, progress, reply, result, state, old);
        const process = progress.finish(reply);
        state.lastProcess = process;
        state.turns = [
          ...(state.turns || []),
          {
            message: message.replace(/https?:\/\/\S+/g, '[指定网址]'),
            process,
            diagnostics: state.turnRequests ? state.trace : undefined,
            kind: state.operation,
            routing: state.audit,
            brand: state.q?.brand,
            version: state.head?.id,
            object: state.selected?.id,
            requests: state.turnRequests || 0,
            settings: portable(state.q || {}),
            result: reply[0].data.slice(0, 1500),
          },
        ];
        delete state.previousSeries;
        delete state.parent;
        delete state.audit;
        delete state.operation;
        delete state.turnRequests;
        state.requests = requestId ? [...(state.requests || []), requestId] : state.requests;
        state.lastId = requestId;
        state.lastMessage = message;
        state.lastAction = JSON.stringify(action);
        state.reply = requestId ? reply : undefined;
        await store.write(key, state);
        progress.respond(reply, process);
      });
    } catch (e) {
      console.error('Web logo:', e.message);
      if (req.method === 'DELETE') return res.status(500).json({ error: '会话删除失败' });
      const failure = [text('本次处理未完成，已保留上次成功结果。请重试或新建对话。')];
      progress.respond(failure, progress.finish(failure));
    }
  };
}

module.exports = { createChat };
