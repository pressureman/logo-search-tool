// Request-local execution events. Never expose source URLs, prompts or file bytes.
const { AsyncLocalStorage } = require('node:async_hooks');
const storage = new AsyncLocalStorage();
const current = () => storage.getStore();
const elapsed = (start) => Math.round(performance.now() - start);
function createProgress(req, res) {
  const streaming = req.method !== 'DELETE' && req.headers?.accept === 'application/x-ndjson';
  const start = performance.now();
  const steps = [];
  let closed = false;
  function send(data) {
    if (!streaming || res.destroyed || res.writableEnded) return;
    if (!res.headersSent) {
      res.set({
        'Content-Type': 'application/x-ndjson; charset=utf-8',
        'Cache-Control': 'no-store, no-transform',
        'X-Accel-Buffering': 'no',
      });
    }
    res.write(JSON.stringify(data) + '\n');
  }
  const snapshot = () => ({ ms: elapsed(start), steps: steps.map((s) => ({ ...s })) });
  function update(step) {
    if (!closed) send({ type: 'progress', ms: elapsed(start), step });
  }
  function begin(kind, title, detail = '', parent) {
    const t = performance.now();
    const step = {
      id: steps.length + 1,
      parent: parent?.id,
      kind,
      title,
      detail,
      status: 'running',
      start: elapsed(start),
    };
    steps.push(step);
    update(step);
    step.finish = (detail = step.detail, status = 'done', counts) => {
      if (closed || step.status !== 'running') return;
      Object.assign(step, { detail, status, ms: elapsed(t), counts });
      delete step.finish;
      update(step);
    };
    return step;
  }
  function finish(reply) {
    if (closed) return;
    const first = steps[0];
    if (first?.finish) first.finish('', 'done');
    for (const s of steps) if (s.finish) s.finish('本次操作未完成', 'failed');
    closed = true;
    if (steps.length < 2) return;
    const result = reply.find((x) => x.type === 'results');
    if (result) result.data.hasProcess = true;
    return snapshot();
  }
  function respond(reply, process) {
    if (!streaming) return res.json(reply);
    const items = reply.map((x) => {
      if (x.type !== 'results' || !process) return x;
      const { trace, warnings, ...data } = x.data;
      return {
        type: 'results',
        data: {
          ...data,
          canRetry: !!warnings?.length || trace?.some((t) => t.parseWarnings?.length),
          warnings: [],
        },
      };
    });
    send({ type: 'result', items, process });
    res.end();
  }
  return { begin, finish, respond, run: (fn) => storage.run({ begin }, fn) };
}
function begin(...args) {
  return current()?.begin(...args) || { finish() {} };
}
function note(kind, title, detail, status, counts, parent) {
  begin(kind, title, detail, parent).finish(detail, status, counts);
}
function summary(q) {
  return [
    q?.originalName || q?.brand,
    q?.form,
    q?.layout,
    q?.color,
    q?.regions && Object.keys(q.regions).length
      ? '编辑 ' + Object.keys(q.regions).length + ' 个区域'
      : null,
    q?.bg === 'transparent' ? '透明底' : q?.bg && q.bg + ' 底',
    q?.size && q.size + ' px',
    q?.format?.toUpperCase(),
  ]
    .filter(Boolean)
    .join(' · ');
}
function matched(candidates, shown) {
  const counts = { input: candidates.length, output: shown.length, excluded: 0, limited: 0 };
  const reasons = new Map();
  const exact = candidates.some((c) => !c.rank);
  if (exact)
    for (const c of candidates.filter((c) => c.rank)) {
      const reason = (c.gaps[0] || c.notes[0] || '未满足首选条件').replace(
        /^(.+)，需要(.+)$/,
        '$1，不符合「$2」要求',
      );
      reasons.set(reason, (reasons.get(reason) || 0) + 1);
      counts.excluded++;
    }
  counts.limited = counts.input - counts.output - counts.excluded;
  const detail = [
    !counts.input
      ? '没有可供筛选的版本'
      : exact
        ? '共 ' + counts.input + ' 个版本，符合要求 ' + (counts.input - counts.excluded) + ' 个'
        : candidates.every((c) => c.gaps.length)
          ? '没有完全匹配的版本，展示 ' + counts.output + ' 个相近方案'
          : '展示 ' + counts.output + ' 个可选版本',
    ...[...reasons].map(([why, n]) => '排除 ' + n + ' 个（' + why + '）'),
    counts.limited && '仅展示前 ' + shown.length + ' 个',
  ]
    .filter(Boolean)
    .join('。');
  note('filter', '筛选匹配', detail, exact ? 'done' : 'empty', counts);
}
module.exports = { createProgress, begin, note, summary, matched };
