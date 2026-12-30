// Resolve task boundaries before applying edits, ordinal shortcuts or batch actions.
const { matchBrand, params } = require('./query');
const { aliases } = require('../../web/catalog');

const ordinal = (s) => Number(s) || (s === '两' ? 2 : '一二三四五六七八九十'.indexOf(s) + 1);
const indexPattern = /第([一二两三四五六七八九十]|\d+)(?:个|项|张|版)?/g;
const historyWords = /之前|刚才|回到|前面|先前|上次|最开始|最初/;
const question =
  /能否|能不能|为什么|是否|可不可以|行不行|可以吗|支持吗|(?:能|可以|支持|可否).{0,30}[吗么?？]|[吗么][?？]?$/;
const comparison = /区别|差别|差异|推荐|更合适|更适合|哪个好|哪个更|哪款更/;
const noOutput =
  /(?:不要|不需要|先别|别|不用|暂不|先不|禁止)(?:给我|直接|再)?(?:导出|下载|生成|打包|执行|处理|保存)|仅预览|只看|只预览|预览一下|看看效果|(?:改|换|变|做).{0,20}看看/;
const official = /只从官网|仅官网|只要官网|只查官网/;
const prior = (state, brand) =>
  (state.snapshots || []).filter((s) => s.q.brand === brand && s.items.length);
const clarify = (question) => ({ kind: 'clarify', question, detached: true });
const choice = (question, options) => ({ kind: 'decision', question, options });
const option = (label, op, answers = []) => ({ label, op, answers });
function answer(state, msg) {
  const decision = state.decision;
  if (!decision) return;
  const value = msg
    .trim()
    .toLowerCase()
    .replace(/[。！]$/, '');
  const index = value.match(/^第?([一二两\d]+)个?$/);
  const picked = index
    ? decision.options[ordinal(index[1]) - 1]
    : decision.options.find((o) => [o.label, ...o.answers].some((x) => x.toLowerCase() === value));
  if (picked) return picked.op;
  if (index || /^(可以|好|确认|好的|就这样|是|继续)$/.test(value)) return decision;
}

// Recognize a standalone name independently from the old task. Never interpret a
// format, anaphora or a capability question as a brand just because it is short.
function nameOf(s) {
  const name = s.trim();
  const known = matchBrand(name);
  if (known && aliases(known).some((a) => a.toLowerCase() === name.toLowerCase())) return known;
  if (
    /^(?:svg|png|jpe?g|webp|pdf|gif|eps|ico|logo|icon|px|\d+px|white|black|horizontal|vertical|dark|light|transparent|ok|yes|no|download|again|cancel|all|first|second|third|zip|ppt|square|color|red|blue|green|retry)$/i.test(
      name,
    )
  )
    return;
  if (/^(?=.*[a-z])[a-z\d][a-z\d.&_-]{1,59}$/i.test(name)) return name.toLowerCase();
  if (
    /除了|排除|跳过|放弃|以后|也要|的呢|其他不变|只从|仅官网|只要|换成|也来|按刚才|重新|规格|都要|不要|的是|优先|改成|改为|对吗|最好/.test(
      name,
    )
  )
    return;
  if (
    /^[\u4e00-\u9fff]{2,14}$/.test(name) &&
    !/^(?:要|不|请|再|第|前|后|最|选|都|其他|全部|先|可以|给|能|有|用|把|拿|也|想|仅|只|原|这|那|它|上|下|之前|刚才|还是|做|帮|没|找|换|改|去|加|带|更|看|讲|写|默认|简版|重|取消|撤|恢复|左|右|大一点|小一点|相同|剩|比较|并排|什么)|个|版本|下载|打包|失败|导出|不限|图片|处理|文字|英文|图形|图标|色|画布|透明|背景|底|横版|竖版|方形|来源|官网|网站|一样|看看|矢量|格式|尺寸|预览|对比|推荐|区别|文件|吗|呢|如何|天气|股价|新闻|照片|笑话|名字|操作|继续|一份|同款|同样|接受|清空|确认|放大|缩小|组合|排列|取消|并非|明确/.test(
      name,
    ) &&
    !Object.keys(params(name)).length
  )
    return name;
}

function subject(state, msg, patch, formats, portable) {
  if (msg.includes('://')) return;
  const stripped = msg.replace(/[。！？?]+$/, '').trim();
  const bare = nameOf(stripped);
  const rawLabel = !!bare && !/也要|也来|其他不变|^换成|^改成|的呢$/.test(stripped);
  const history = (state.snapshots || []).filter((s) => s.items.length);
  const specSource = msg.match(
    /^(?:请)?(?:按|照|用)(?:之前|刚才|上次)?\s*(.+?)\s*的?规格(?:做|制作|给|找|搜)\s*(.+)$/,
  );
  if (specSource) {
    const brand = nameOf(specSource[1]);
    const base = prior(state, brand).at(-1);
    const target = nameOf(specSource[2]);
    if (!base || !target) return clarify('请指定已有规格的品牌和要新做的品牌。');
    return {
      kind: 'search',
      brand: target,
      fresh: true,
      inherit: true,
      base: portable(base.q),
      substitution: base.substitution,
      patch: {},
      formats,
    };
  }
  const explicit = historyWords.test(msg);
  const index = Array.from(msg.matchAll(indexPattern));
  const prefix =
    index.length === 1
      ? nameOf(stripped.slice(0, index[0].index).replace(/(?:也要|也来|的|[，, ])+$/g, ''))
      : null;
  if (
    prefix &&
    prefix !== state.q?.brand &&
    !explicit &&
    (!prior(state, prefix).length || /也要|也来/.test(msg))
  ) {
    return {
      kind: 'search',
      brand: prefix,
      patch: params(msg.slice(0, index[0].index)),
      afterPick: patch,
      formats,
      fresh: true,
      inherit: /也要|也来/.test(msg),
      position: ordinal(index[0][1]),
    };
  }
  const pastName =
    prefix ||
    matchBrand(msg) ||
    history.findLast((s) => msg.toLowerCase().includes(s.q.brand.toLowerCase()))?.q.brand;
  if (pastName && (explicit || index.length) && !/规格|一样|也要|也来/.test(msg)) {
    const snaps = prior(state, pastName);
    const snap = /最开始|最初/.test(msg) ? snaps[0] : snaps.at(-1);
    if (index.length === 1 && pastName !== state.q?.brand && !/换成|也要|也来/.test(msg)) {
      const list = snaps.findLast((s) => s.items.length > 1);
      const c = list?.items[ordinal(index[0][1]) - 1];
      if (!c) {
        return clarify('没有找到该品牌对应的历史编号，请指定历史版本或重新搜索。');
      }
      return { kind: 'edit', ref: { q: list.q, c }, patch, formats, list: list.items };
    }
    if (explicit && patch.color && !index.length && !/再做|再改|改成|改为|换成/.test(msg)) {
      const version = state.versions?.findLast(
        (v) => v.q.brand === pastName && (v.q.color || v.c.item.mono) === patch.color,
      );
      if (!version) return clarify('历史里没有找到该品牌对应颜色的版本。要重新制作吗？');
      return { kind: 'edit', ref: version, patch: {}, formats };
    }
    if (explicit && snap && !index.length && !/再做|再改|再来|红色|白色|黑色|蓝色/.test(msg)) {
      if (!snap.selected) return { kind: 'resume', snap };
      return {
        kind: 'edit',
        ref: { q: snap.q, c: snap.items.find((c) => c.id === snap.selected) },
        patch,
        formats,
      };
    }
  }
  if (!state.q && !history.length && !formats.length && !official.test(msg) && !noOutput.test(msg))
    return;
  const replace = /^(?:换成|换为|改为|改成|我说的是|应该是|不是.+?[，,]是)/.test(stripped);
  const similar = /也来|也要|按刚才|一样的规格|其他不变|同规格|照刚才/.test(msg);
  const maybe = /的呢$/.test(stripped);
  const cleaned = stripped
    .replace(
      /(?:svg|png|jpe?g|webp)\s*(?:和|与|及|或|、|，|,|\/|\+)\s*(?=svg|png|jpe?g|webp)/gi,
      ' ',
    )
    .replace(
      /(?:都可以|都行|均可|也可以|都要|打包下载|打包|只预览|先别下载|不要下载|不要导出|先看看|预览一下|也行|没有就|不行就)/g,
      ' ',
    )
    .replace(/^不要.+?了[，, ]+|^不是.+?[，,]是/, '')
    .replace(
      /^(?:换成|换为|改为|改成|我说的是|应该是|重新搜索|重新找|重新查|搜索|找一下|找|给我|帮我找)\s*/,
      '',
    )
    .replace(/(?:也来|也要|按刚才|一样的规格|其他不变|同规格|照刚才|的呢).*$/, '')
    .replace(
      /(?:只从官网找?|仅官网|只要官网|只查官网|只要|优先|颜色不限|格式不限|透明底?|黑底|白底|[红蓝黑白绿紫黄橙灰粉]色|纯图形|纯文字|图文组合|横版|竖版|\d+px|\b(?:logo|png|svg|jpe?g|webp)\b|都要|[，,])/gi,
      ' ',
    )
    .trim();
  const name = rawLabel ? bare : nameOf(cleaned);
  if (!name || (name === state.q?.brand && !/^重新/.test(msg))) return;
  const snapshots = prior(state, name);
  const next = {
    kind: 'search',
    brand: name,
    patch: rawLabel ? {} : { ...patch },
    formats,
    fresh: true,
  };
  if (official.test(msg)) next.patch.officialOnly = true;
  if (rawLabel && snapshots.length) {
    return choice('之前处理过 ' + name + '，要继续上次任务还是重新搜索？', [
      option('继续上次任务', { kind: 'resume', snap: snapshots.at(-1) }, [
        '继续编辑',
        '恢复上次',
        '继续',
      ]),
      option('重新搜索', next, ['重新找', '新搜索']),
    ]);
  }
  if (!state.q) return next;
  const inherit = !rawLabel && (similar || replace);
  const spec = portable(state.q);
  const inherited = { ...next, inherit: true };
  if (maybe && Object.values(spec).some((x) => x && (!Array.isArray(x) || x.length)))
    return choice('要为 ' + name + ' 沿用上次规格，还是按不限条件重新搜索？', [
      option('沿用规格', inherited, ['沿用', '按刚才的', '一样']),
      option('重新搜索', next, ['不限', '不沿用']),
    ]);
  return inherit ? inherited : next;
}

function formatDecision(state, op) {
  const pair = op.base ? op.substitution : state.substitution;
  if (!pair || !op.inherit || op.patch?.format || op.formats?.length || op.kind !== 'search')
    return;
  const [a, b] = pair.map((x) => x.toUpperCase());
  return choice(
    '上次要求 ' + a + '，实际交付了 ' + b + '。这次 ' + op.brand + ' 要哪种格式？',
    pair.map((format) =>
      option(format.toUpperCase(), { ...op, patch: { ...op.patch, format } }, [
        '要' + format,
        '用' + format,
      ]),
    ),
  );
}

function resolve(state, msg, patch, formats, portable) {
  const list = state.list || state.candidates || [];
  const current = state.pending || state.selected;
  const indices = Array.from(msg.matchAll(indexPattern), (m) => ordinal(m[1]));
  const isQuestion = question.test(msg);
  const preview = noOutput.test(msg);
  const compare = comparison.test(msg);
  const indexed = indices.length > 0;
  const ref = (c) => ({ c, q: c.item.brand === state.q?.brand ? state.q : c.target });
  const refs = indices
    .map((n) => list[n - 1])
    .filter(Boolean)
    .map(ref);
  if (/^(?:请)?(?:先)?(?:不用了|不用啦|取消吧|算了吧)[。！]?$/.test(msg)) return { kind: 'cancel' };
  if (/^(?:改|换)(?:个|一下)?颜色$/.test(msg))
    return { ...clarify('要改成什么颜色？'), detached: false };
  if (state.q && /^(看看|换|找找)(别的|其他的|其它的)$/.test(msg))
    return { kind: 'more', different: true };
  const names = msg.split(/[、]|\s*和\s*/).map(nameOf);
  if (
    names.length > 1 &&
    names.every(Boolean) &&
    !formats.length &&
    !indexed &&
    !isQuestion &&
    !preview &&
    !compare
  ) {
    if (names.length > 6) return clarify('请每次选择最多 6 个品牌。');
    return { kind: 'series', brands: [...new Set(names)], patch: {}, preview: true };
  }
  const explicitQuery = subject(state, msg, patch, formats, portable);
  if (/^上一个品牌[。！]?$/.test(msg)) {
    const snap = state.snapshots?.findLast((s) => s.q.brand !== state.q?.brand && s.items.length);
    return snap ? { kind: 'resume', snap } : clarify('当前没有可恢复的上一个品牌。');
  }
  if (!state.decision && /^(继续上次任务|沿用规格|恢复上次)$/.test(msg))
    return clarify('请指定要继续的品牌或历史版本。');
  if (explicitQuery?.kind === 'edit' && (preview || isQuestion || compare)) {
    if (preview)
      return { kind: 'compare', jobs: [{ ref: explicitQuery.ref, patch }], preview: true };
    return { kind: 'ask', ref: explicitQuery.ref, patch };
  }
  if (explicitQuery?.kind === 'clarify') return explicitQuery;
  if (explicitQuery && !isQuestion && !compare && !preview) return explicitQuery;
  if (explicitQuery?.kind === 'search' && (preview || isQuestion || compare))
    return { ...explicitQuery, preview: true };
  if (indexed && !explicitQuery && matchBrand(msg) && matchBrand(msg) !== state.q?.brand)
    return clarify('请先指定品牌对应的候选列表。');
  if (formats.length && !indexed && state.q && !explicitQuery && !msg.includes('://')) {
    const tokens = msg.match(/[a-z][\w.-]+/gi) || [];
    if (
      tokens.some(
        (t) =>
          nameOf(t) &&
          nameOf(t) !== state.q.brand &&
          !/^(?:and|as|in|both|export|please)$/i.test(t),
      )
    )
      return clarify('请明确要导出多种格式的品牌或版本。');
  }
  if (indexed && refs.length !== indices.length)
    return clarify(
      list.length ? '当前列表没有这个编号，请重新指定。' : '当前没有候选，请先指定品牌或历史版本。',
    );
  if (
    !list.length &&
    !current &&
    (/^\d{1,2}$|^(全部|打包|这几个|那个|这个|它|重试失败|剩下)/.test(msg) ||
      (!state.q &&
        Object.keys(patch).length &&
        !matchBrand(msg) &&
        !/[a-z]{2,}/i.test(msg.replace(/svg|png|webp|jpe?g/gi, '')) &&
        !nameOf(msg.split(' ')[0]) &&
        !msg.includes('://') &&
        !/找|搜索|logo/i.test(msg)))
  )
    return clarify('当前没有可操作的对象，请先指定品牌或历史版本。');
  if (
    /^(?:第?[一二两三四五六七八九十\d]+(?:个|项|版)?)?(?:先)?(?:不要|排除|去掉|跳过|除了)(?:第?[一二两三四五六七八九十\d]+(?:个|项|版)?|这个版本|这张)?[。！]?$/.test(
      msg,
    )
  ) {
    const excluded = refs[0]?.c || current;
    return excluded
      ? { kind: 'exclude', id: excluded.id }
      : clarify('要排除哪个版本？请回复编号。');
  }
  if (
    list.length &&
    /^剩下(?:的)?([一二两三四五六七八九十]|\d+)?个?(?:都要|打包|下载)?$/.test(msg)
  ) {
    const done = new Set((state.versions || []).map((v) => v.c.id));
    const remaining = list.filter((c) => !done.has(c.id));
    const count = msg.match(/[一二两三四五六七八九十]|\d+/)?.[0];
    if (!remaining.length || (count && remaining.length !== ordinal(count)))
      return clarify('剩余版本数量与要求不符，请指定编号。');
    return { kind: 'batch', jobs: remaining.map((c) => ({ ref: ref(c), patch, formats })) };
  }
  if (compare && list.length)
    return {
      kind: 'describe',
      refs: indexed ? refs : list.map(ref),
      recommend: /推荐|合适|适合|更好|哪个好/.test(msg),
    };
  if (
    !indexed &&
    !preview &&
    !compare &&
    !isQuestion &&
    state.series?.length > 1 &&
    list.length > 1 &&
    !state.series.every((v) => list.some((c) => c.id === v.c.id)) &&
    /^(全部|全部打包|全部下载|打包|都要)$/.test(msg)
  ) {
    const group = (refs) => ({
      kind: 'batch',
      jobs: refs.map((r) => ({ ref: r, patch, formats })),
    });
    return choice('要打包当前列表，还是之前处理的多个品牌？', [
      option('当前列表', group(list.map(ref))),
      option('多个品牌', group(state.series)),
    ]);
  }
  if (isQuestion && !/有没有带|还有其他|有没有别/.test(msg)) {
    if (indexed && refs.length > 1) return { kind: 'describe', refs };
    return { kind: 'ask', ref: refs[0], patch };
  }
  if (preview || (indexed && /并排|预览|对比|比较/.test(msg))) {
    const targets = indexed ? refs : current ? [ref(current)] : [];
    if (!targets.length)
      return {
        ...clarify('要预览哪个版本？请指定品牌或编号。'),
        detached: false,
        preview: true,
        patch,
      };
    return { kind: 'compare', jobs: targets.map((r) => ({ ref: r, patch })), preview: true };
  }
  if (indexed && indices.length === 1 && /不要|跳过|排除|放弃|先别|不要了/.test(msg))
    return clarify('请说明要排除哪个版本，或希望保留哪些条件。');
  if (indexed && indices.length > 1 && !/[，,；;]/.test(msg)) {
    if (/还是|或者|不要|排除|只要|除了|跳过/.test(msg))
      return clarify('请明确要处理的版本编号和操作。');
    return { kind: 'batch', jobs: refs.map((r) => ({ ref: r, patch, formats })) };
  }
  if (!indexed && list.length && /^(?:这个|这张|它)$/.test(msg) && !current && list.length > 1)
    return { ...clarify('你指的是哪个版本？请回复编号。'), detached: false };
  if (
    !indexed &&
    list.length > 1 &&
    /^(?:最清晰的?|分辨率最高的?|官网那个|黑色那个|白色那个|没有文字那个|不带字的|纯图形那个)$/.test(
      msg,
    )
  ) {
    const candidates = list.filter((c) =>
      /清晰|分辨率/.test(msg)
        ? c.item.vector || c.item.width === Math.max(...list.map((x) => x.item.width || 0))
        : /官网/.test(msg)
          ? c.item.official
          : patch.color
            ? c.item.mono === patch.color
            : c.item.form === '纯图形',
    );
    if (candidates.length !== 1)
      return { ...clarify('无法唯一确定，请指定候选编号。'), detached: false };
    return { kind: 'edit', ref: ref(candidates[0]), patch: {} };
  }
}

const ambiguous = () => ({
  kind: 'clarify',
  question: '请说明要操作哪个版本，可以回复序号或描述图形和来源。',
});
function outputFormats(text) {
  const fs = [...new Set(text.toLowerCase().match(/png|svg|webp|jpg/g) || [])];
  return new Set(fs).size > 1 && !/优先|或|也行|也可|都可以|均可|不行|不要|只要/.test(text)
    ? [...new Set(fs)]
    : [];
}
function mentioned(v, msg) {
  return aliases(v.q.brand).some(
    (a) => a.length >= 2 && msg.toLowerCase().includes(a.toLowerCase()),
  );
}
// Offline compatibility only. Online model plans never pass through these rules.
function offline(state, msg, audit, ctx, portable) {
  const picked = answer(state, msg);
  const op = picked || interpretTurn(state, msg, audit, ctx, portable);
  return formatDecision(state, op) || op;
}
function interpretTurn(state, msg, audit, ctx, portable) {
  const versions = state.versions || [];
  const patch = params(msg);
  const fs = outputFormats(msg);
  const current = ctx.refs.get('current');
  const brand = matchBrand(msg);
  const list = state.list || state.candidates || [];
  const at = (n) => ctx.refs.get('c' + ordinal(n));
  const getVersion = (pred) => [...versions].reverse().find(pred);
  if (
    state.q &&
    /^(?:还?有(?:没有)?|还?有无)(?:带(?:文)?字|图文组合|纯文字|纯图形|横版|竖版)(?:的)?(?:版本|款式|标志|logo)?(?:吗|么|呢)?[？?。]?$/i.test(
      msg,
    )
  )
    return { kind: 'search', variantSearch: true, patch };
  if (/^(撤销|后退|回退|撤回)(上一步|刚才的?修改|一下)?[。！]?$/.test(msg)) return { kind: 'undo' };
  if (/^(恢复|还原|回到)(成)?(原图|原件|原始文件)$/.test(msg))
    return { kind: 'restore', ref: current };
  if (/^(重新开始|清空当前任务)$/.test(msg)) return { kind: 'reset' };
  if (/^(取消|算了|不要了?|不用了|拒绝|停止)$/.test(msg)) return { kind: 'cancel' };
  if (
    /^(好|好的|要|同意|可以|发吧|确认|确认下载|接受|接受替代方案|那就改吧|改吧|执行吧|就这样|就这个|找找看|帮我找同款矢量)$/.test(
      msg,
    )
  )
    return { kind: /找/.test(msg) ? 'more' : 'accept' };
  if (/^(重试|重新搜索|再试一次|继续搜索|重新找|再找|还有其他的?吗[？?]?)$/.test(msg))
    return { kind: 'more', retry: /重试|再试/.test(msg) };
  if (
    state.q &&
    /^(?:还有|有没有|换|找|再找|继续(?:查找|找|搜索))(?:一|个|一下|没有|别的|其它|其他|更多|不同|新的|一个|的|款|版本|方案|样式|吗|呢|[?？])+$/.test(
      msg,
    )
  )
    return { kind: 'more', different: true };
  if (state.q && /^(颜色|配色|格式|背景)不限(了)?$/.test(msg))
    return { kind: 'clear', patch: msg.startsWith('配色') ? { color: null } : patch };
  if (
    current &&
    /^(?:在|用|放在)?(?:深色|暗色|浅色|透明)(?:背景|画布)(?:上)?(?:看|预览|对比)/.test(msg)
  )
    return {
      kind: 'compare',
      board: /透明/.test(msg) ? '透明背景' : /深|暗/.test(msg) ? '深色' : '浅色',
      jobs: [{ ref: current }],
    };
  if (/^(再)?(大|小)一点/.test(msg))
    return { kind: 'relative', factor: msg.includes('大') ? 2 : 0.5 };
  if (/左边|右边|最左|最右/.test(msg) && !/图标|图形|英文|文字/.test(msg))
    return { ...ambiguous(), patch, question: '无法确定当时的排列，请用候选编号指定。' };
  const resolved = resolve(state, msg, patch, fs, portable);
  if (resolved) {
    audit.rule = 'context';
    return resolved;
  }
  if (
    !state.q &&
    !brand &&
    /^(它|这个|那个|全部|继续|同样|改成|换为|再给|导出|下载)/.test(msg) &&
    !msg.includes('://') &&
    !/之前|刚才|历史/.test(msg)
  )
    return { kind: 'clarify', detached: true, question: '请先指定品牌或历史版本。' };
  if (audit.model === 'unavailable' && /那个|它|最早/.test(msg) && !brand) return ambiguous();
  if (
    /[、和]/.test(msg) &&
    (/统一|一起找|分别找|放在一行/.test(msg) ||
      (/^[a-zA-Z0-9.-]+(?:、[a-zA-Z0-9.-]+)+$/.test(msg) && !fs.length && !patch.format))
  ) {
    const brands = msg
      .split(/[，,]/)[0]
      .split(/[、和]/)
      .map((x) => matchBrand(x) || x.trim().toLowerCase())
      .filter((x) => /^[\p{L}\d &.-]{1,60}$/u.test(x));
    if (brands.length > 1 && brands.length <= 6 && brands.every(Boolean))
      return { kind: 'series', brands, patch, preview: true };
  }
  if (
    /^(?:刚才|前面|选|选择)?(?:第)?[一二两三四五六七八九十\d]+(?:个|项|版|[，, ]|$)/.test(msg) &&
    !/^\d+$/.test(msg) &&
    !/第.+第/.test(msg) &&
    list.length
  ) {
    const n = msg.match(/^(?:刚才|前面|选|选择)?第?([一二两三四五六七八九十]|\d+)/)[1];
    return at(n) ? { kind: 'edit', ref: at(n), patch, formats: fs } : ambiguous();
  }
  if (/^\d+$/.test(msg) && list.length && !brand)
    return at(msg) ? { kind: 'edit', ref: at(msg), patch: {} } : ambiguous();
  const jobs = [];
  for (const part of msg.split(/[，,；;]/)) {
    const n = part.match(/第([一二两三四五六七八九十]|\d+)个/);
    if (n && !/不要|跳过/.test(part))
      jobs.push({ ref: at(n[1]), patch: params(part), formats: outputFormats(part) });
  }
  if (jobs.length && /第.+第/.test(msg))
    return jobs.some((x) => !x.ref) ? ambiguous() : { kind: 'batch', jobs };
  if (/仅重试失败|重试失败|只重试失败/.test(msg))
    return { kind: 'batch', jobs: state.failedJobs || [] };
  if (fs.length && current && !/全部|打包|前[一二两三四五六七八九十\d]+[个张]/.test(msg))
    return { kind: 'batch', jobs: [{ ref: current, formats: fs, patch }] };
  if (
    /全部|都要|都给我|全给我|打包|这几个|这三个|前[一二两三四五六七八九十\d]+[个张]/.test(msg) &&
    !/全部加工/.test(msg)
  ) {
    const first = msg.match(/前([一二两三四五六七八九十]|\d+)[个张]/);
    const group = [...(state.series || [])];
    if (state.pending && !group.some((v) => v.q.brand === state.q.brand))
      group.push({ q: state.q, c: state.pending });
    const series = group.length > 1 && /这|打包|品牌|前.+张/.test(msg);
    const refs = series ? group : list.map((c, i) => at(i + 1));
    const count = first ? ordinal(first[1]) : refs.length;
    if (!count || count > refs.length || (/这三个/.test(msg) && refs.length !== 3))
      return ambiguous();
    return {
      kind: 'batch',
      jobs: refs.slice(0, count).map((ref) => ({
        ref,
        patch: series ? patch : { ...portable(state.q), ...state.draft, ...patch },
        formats: fs,
      })),
    };
  }
  if (/并排看看|对比|比较|放在一起看|放一起看|统一一下|统一高度|放在一行/.test(msg)) {
    const refs =
      /黑白|黑色和白色/.test(msg) && current
        ? [
            { ...current, color: '#000000' },
            { ...current, color: '#ffffff' },
          ]
        : state.series?.length > 1
          ? state.series
          : list.map((_, i) => at(i + 1));
    return {
      kind: 'compare',
      jobs: refs.map((ref) => ({ ref, patch: ref.color ? { color: ref.color } : {} })),
    };
  }
  if (/能否|能不能|为什么|是否|(?:能|可以|支持).{0,25}[吗?？]/.test(msg))
    return { kind: 'ask', patch, ref: current };
  if (
    state.q &&
    !brand &&
    !Object.keys(patch).length &&
    /^(?:刚才|这个|那个|前面|之前|原来|上次|最早|它)/.test(msg) &&
    !/最初|最开始/.test(msg)
  )
    return ambiguous();
  const historical = getVersion((v) => mentioned(v, msg));
  if (historical && /之前|刚才|回到|前面|先前/.test(msg) && !/规格|一样/.test(msg))
    return { kind: 'edit', ref: historical, patch };
  if (/之前|刚才|还是|最初|最开始/.test(msg) && versions.length) {
    const color = params(msg.split(/再做|再改|再来/)[0]).color;
    const v = /最初|最开始/.test(msg)
      ? versions[0]
      : color &&
        getVersion((v) => v.q.brand === state.q.brand && (v.q.color || v.c.item.mono) === color);
    if (v)
      return {
        kind: 'edit',
        ref: v,
        patch: /再做|再改|再来/.test(msg) ? params(msg.split(/再做|再改|再来/).at(-1)) : {},
      };
  }
  if (/其他不变/.test(msg) && Object.keys(patch).length && state.q && !brand)
    return current ? { kind: 'edit', ref: current, patch } : { kind: 'query', patch };

  if (/带文字|带.*英文|带字|上下排列|左右排列|只要.*英文|图标在/.test(msg)) {
    if (/带文字|带.*英文|带字/.test(msg)) patch.form = '图文组合';
    if (/只要.*英文/.test(msg)) patch.form = '纯文字';
    if (/上下排列/.test(msg)) patch.layout = '竖版';
    if (/左右排列/.test(msg)) patch.layout = '横版';
  }
  if (/带.*英文|只要.*英文/.test(msg)) patch.english = true;
  if (/只从官网|仅官网|只要官网/.test(msg)) patch.officialOnly = true;
  if (/其他来源也可以|来源不限|放宽来源/.test(msg))
    Object.assign(patch, { officialOnly: false, source: null, site: null, only: false });
  if (/不要.*[色].*换成/.test(msg))
    Object.assign(patch, params(msg.split('换成').at(-1)), { icon: null, ambiguous: false });
  if (/不要.{0,2}色$/.test(msg) && patch.color) {
    if (current && current.q.color === patch.color && current.c.item.mono !== patch.color)
      return { kind: 'edit', ref: current, patch: { color: null } };
    return { kind: 'search', patch: { excludeColor: patch.color, color: null } };
  }
  if (
    !current &&
    list.length > 1 &&
    (state.draft || /那个|带英文的|带文字的/.test(msg)) &&
    !brand
  ) {
    const matches = list.filter(
      (c) =>
        (!patch.form || c.item.form === patch.form) &&
        (!patch.layout || c.item.layout === patch.layout) &&
        (!msg.includes('官网') || c.item.official),
    );
    if (matches.length === 1)
      return { kind: 'edit', ref: { c: matches[0], q: state.q }, patch: state.draft || {} };
  }
  return { kind: 'query', patch, formats: fs };
}

module.exports = { nameOf, outputFormats, offline, ambiguous };
