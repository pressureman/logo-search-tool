// Legacy messages are test inputs for the deterministic executor tests only.
// Production never imports this adapter or its rule tables.
const { createChat: service } = require('../../web/chat');
const { context, portable, merge } = require('../../web/intent');
const { offline } = require('./dialogue');
const { understand, matchBrand } = require('./query');
function createChat(options = {}) {
  if (options.planner) return service(options);
  const resolveTurn = async (state, msg, planner, audit, display) => {
    const ctx = context(state, msg);
    const model = options.model;
    const message = msg;
    const previous = state.pending || state.selected;
    const literal =
      display && /^(?:选|要|就用)?(?:最?[左右]边|最[左右])(?:的|那个|的那个)?[。！]?$/.test(msg);
    if (literal)
      return {
        kind: 'edit',
        ref: ctx.refs.get(msg.includes('左') ? display[0] : display.at(-1)),
        patch: {},
      };
    if (/#(?![a-f0-9]{3}(?:[a-f0-9]{3})?(?![a-z0-9]))/i.test(msg) && !/https?:/.test(msg))
      return {
        kind: 'clarify',
        detached: true,
        question: '色号需要 3 位或 6 位十六进制数，例如 #2244FF。',
      };
    if (/^(?:我要|找|给我)?\s*(?:MI|米)\s*(?:logo)?$/i.test(msg))
      return {
        kind: 'clarify',
        detached: true,
        question: '“MI”可能指小米或其他同名品牌，请回复完整品牌名或提供官网。',
      };
    let op = await offline(state, msg, audit, ctx, portable);
    if (
      previous &&
      op.kind === 'query' &&
      /^(?:用在|放在|换成)?(?:深色|暗色|浅色)\s*(?:PPT|演示文稿|画布|背景)(?:上)?$/i.test(msg)
    )
      op = {
        kind: 'compare',
        board: /浅/.test(msg) ? '浅色' : '深色',
        jobs: [{ ref: { c: previous, q: state.q } }],
      };
    if (op.kind === 'describe')
      op.board = /深色|黑底/.test(msg) ? '深色' : /浅色|白底/.test(msg) ? '浅色' : undefined;
    if (op.kind === 'describe') op.answer = describeVersions(state, op);
    if (op.kind === 'ask') op.answer = '测试能力说明';
    if (op.kind === 'more') op.matchVisual = /同款|找找看/.test(msg);
    if (!['search', 'edit', 'query'].includes(op.kind) || op.ref || op.variantSearch) return op;
    if (op.kind === 'search' && op.brand && (op.fresh || op.brand !== state.q?.brand)) {
      if (msg.includes('://')) {
        const { site, only } = await understand(msg);
        Object.assign(op, { site, only });
      }
      return op;
    }
    let q;
    const parsed = await understand(
      message,
      state.q,
      op.kind === 'query' && !planner ? model : undefined,
    );
    if (parsed.outOfScope) return { kind: 'outside' };
    q = parsed;
    if (op.brand && op.brand !== state.q?.brand) {
      q = { brand: op.brand, ...(parsed.site ? { site: parsed.site, only: parsed.only } : {}) };
    }
    if (op.inherit && state.q) q = { ...portable(state.q), ...q };
    if (op.brand && op.brand !== state.q?.brand) q = merge(q, op.patch || {});
    if ((op.kind === 'edit' || (op.kind === 'search' && !op.brand)) && state.q && !parsed.site)
      q = { ...state.q };
    if (op.patch && Object.keys(op.patch).length) {
      if (
        state.q &&
        ('officialOnly' in op.patch ||
          (!op.brand &&
            !parsed.site &&
            !matchBrand(msg) &&
            /带文字|带.*英文|上下排列|左右排列|只要.*英文/.test(msg)))
      )
        q = merge(state.q, op.patch);
      const extra = Object.fromEntries(
        Object.entries(op.patch).filter(
          ([k]) =>
            !(k in parsed) || ['excludeColor', 'officialOnly'].includes(k) || op.kind !== 'query',
        ),
      );
      q = merge(q, extra);
    }
    return { ...op, query: q };
  };
  return service({ ...options, resolveTurn });
}
module.exports = { createChat };
function describeVersions(state, op) {
  const rows = op.refs.map(({ c }) => {
    const number = state.list.findIndex((x) => x.id === c.id) + 1;
    const i = c.item;
    return {
      number,
      i,
      description: [
        i.form,
        i.layout,
        i.vector ? '矢量' : i.format.toUpperCase(),
        i.width && !i.vector && '宽 ' + i.width + ' px',
        i.official ? '官网' : i.source,
        i.mono,
      ]
        .filter(Boolean)
        .join(' · '),
    };
  });
  const details = rows.map((r) => '第 ' + r.number + ' 个为' + r.description).join('。') + '。';
  if (!op.recommend) return details;
  const dark = op.board === '深色';
  const light = op.board === '浅色';
  const suitable = rows.filter((r) =>
    dark || light ? r.i.transparent && r.i.mono === (dark ? '#ffffff' : '#000000') : r.i.vector,
  );
  if (suitable.length === 1)
    return (
      details +
      '建议选第 ' +
      suitable[0].number +
      ' 个，' +
      (dark || light ? '前景与指定背景对比明显。' : '矢量图适合缩放。')
    );
  return details + '目前没有足够依据推荐其中一个。可以说明使用场景。';
}
