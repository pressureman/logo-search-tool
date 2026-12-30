const { setTimeout: delay } = require('node:timers/promises');
const dns = require('node:dns').promises;
const http = require('node:http');
const https = require('node:https');
const net = require('node:net');
const ipaddr = require('ipaddr.js');
const { parseDocument, DomUtils } = require('htmlparser2');
const { domainFor, aliases } = require('./catalog');
const cap = Math.max(1, Math.min(Number(process.env.LOGO_CANDIDATES) || 5, 10));
const timeout = Math.max(100, Math.min(Number(process.env.LOGO_TIMEOUT_MS) || 6500, 15000));
const clean = (s) => s.toLowerCase().replace(/[^\p{L}\d]/gu, '');
const domainMatch = (host, domain) => host === domain || host.endsWith('.' + domain);
const webUrl = (s) => new URL(/^https?:/i.test(s) ? s : 'https://' + s);

async function publicAddress(host) {
  host = host.replace(/^\[|\]$/g, '');
  let records;
  if (net.isIP(host)) records = [{ address: host, family: net.isIP(host) }];
  else if (
    process.env.LOGO_DNS === 'google' &&
    host.includes('.') &&
    !/\.(local|internal|localhost)$/i.test(host)
  ) {
    const r = await fetch('https://dns.google/resolve?type=A&name=' + encodeURIComponent(host), {
      signal: AbortSignal.timeout(3500),
      redirect: 'error',
    });
    records = ((await r.json()).Answer || [])
      .filter((x) => x.type === 1 && net.isIPv4(x.data))
      .map((x) => ({ address: x.data, family: 4 }));
  } else records = await dns.lookup(host, { all: true });
  if (!records.length || records.some(({ address }) => ipaddr.process(address).range() !== 'unicast'))
    throw Error('仅允许访问公网地址');
  return records.find((x) => x.family === 4) || records[0];
}

// Pin the checked address for each connection, including each redirect.
async function fetchPublic(input, signal, onlyHost, hops = 0) {
  const url = new URL(input);
  if (
    !['https:', 'http:'].includes(url.protocol) ||
    url.username ||
    url.password ||
    url.port ||
    (onlyHost && url.hostname !== onlyHost) ||
    hops > 4
  )
    throw Error('不允许的地址或跳转');
  const record = await publicAddress(url.hostname);
  signal.throwIfAborted();
  const response = await new Promise((resolve, reject) => {
    const client = url.protocol === 'https:' ? https : http;
    client
      .get(
        url,
        {
          signal,
          agent: false,
          family: record.family,
          autoSelectFamily: false,
          lookup: (_name, _options, cb) => cb(null, record.address, record.family),
          headers: {
            'User-Agent': 'Logoman/1.0 (brand asset preview)',
            Accept: '*/*',
            'Accept-Encoding': 'identity',
          },
        },
        resolve,
      )
      .on('error', reject);
  });
  const status = response.statusCode;
  if (status >= 300 && status < 400 && response.headers.location) {
    response.destroy();
    return fetchPublic(new URL(response.headers.location, url), signal, onlyHost, hops + 1);
  }
  if (status !== 200) {
    response.destroy();
    throw Object.assign(Error('HTTP ' + status), { url: url.href, status });
  }
  let length = 0;
  const chunks = [];
  for await (const chunk of response) {
    length += chunk.length;
    if (length > 3000000) throw Error('文件超过 3 MB');
    chunks.push(chunk);
  }
  return { url: url.href, status, bytes: Buffer.concat(chunks), type: response.headers['content-type'] || '' };
}

function links(html) {
  const doc = parseDocument(html);
  return DomUtils.findAll((el) => ['img', 'a', 'link', 'meta'].includes(el.name), doc.children)
    .slice(0, 1500)
    .flatMap((el) => {
      const a = el.attribs;
      if (el.name === 'link' && a.as !== 'image' && !/\bicon\b/i.test(a.rel || '')) return [];
      const url = a['data-src'] || a.src || a.href || (a.property === 'og:image' && a.content);
      if (!url || /^(data:|#)/i.test(url)) return [];
      return [
        {
          url,
          label: [
            a.alt,
            a.title,
            a.rel,
            a.class,
            el.parent?.attribs?.class,
            el.name === 'a' ? DomUtils.textContent(el).slice(0, 100) : '',
          ].join(' '),
          tag: el.name,
        },
      ];
    });
}
function matches(text, brand) {
  const s = clean(text);
  return aliases(brand).some((x) => clean(x).length >= 2 && s.includes(clean(x)));
}
const markPattern =
  /logo|favicon|wordmark|logotype|lockup|标志|标识|商标|徽标|apple-touch-icon|\bicon\b/i;
const nonLogo =
  /mock[-_ ]?up|wallpaper|screenshot|collage|portrait|实拍|拼图|合照|壁纸|样机|海报|截图|车身|车头|人物照|照片|\b(?:photos?|posters?|on (?:a )?car)\b/i;
function candidate(file, page, brand, label, source) {
  const host = new URL(page).hostname;
  const domain = domainFor(brand);
  const official = !!domain && domainMatch(host, domain);
  const name = label + ' ' + new URL(file.url).pathname;
  const form = /lockup|combination|图文|完整版/i.test(name)
    ? '图文组合'
    : /wordmark|logotype|字标/i.test(name)
      ? '纯文字'
      : /symbol|icon|图标/i.test(name)
        ? '纯图形'
        : null;
  return {
    brand,
    requiresReview: true,
    source: source || host,
    official,
    url: page,
    fileUrl: file.url,
    bytes: file.bytes,
    acquired: new Date().toISOString(),
    form,
    reverse: /reverse|反白/i.test(name),
    verified:
      matches(name, brand) || (official && /favicon|apple-touch-icon|^\s*logo\b/i.test(name.trim())),
  };
}

async function pageAssets(site, q, signal, get, source, ranked = false) {
  const home = webUrl(site);
  const only = q.only ? home.hostname : null;
  const page = await get(home.href, signal, only, '页面');
  const html = page.bytes.toString();
  if (/^image\//.test(page.type) || /^\s*<svg\b/i.test(html)) {
    const path = decodeURIComponent(new URL(page.url).pathname);
    if (nonLogo.test(path) || (site !== q.site && !markPattern.test(path))) return [];
    return [candidate(page, page.url, q.brand, '', source)];
  }
  const found = new Map();
  const domain = domainFor(q.brand);
  const officialPage = domain && domainMatch(new URL(page.url).hostname, domain);
  for (const link of links(html)) {
    try {
      const file = new URL(link.url, page.url);
      if (!/^https?:$/.test(file.protocol) || (only && file.hostname !== only)) continue;
      if (/^\/[^/]+\/(?:File|文件|檔案):/i.test(decodeURIComponent(file.pathname))) continue;
      const label = link.label + ' ' + decodeURIComponent(file.pathname);
      if (link.tag === 'a' && !/\.(svg|png|webp|jpe?g)$/i.test(file.pathname)) continue;
      const brandMatch = matches(label, q.brand) || !!(q.originalName && matches(label, q.originalName));
      if (!markPattern.test(label) || nonLogo.test(label)) continue;
      if (
        /\.ico$/i.test(file.pathname) ||
        /(?:^|\/)(?:default[-_]?logo|logo[-_]?default|placeholder|no[-_]?logo)[-_.]/i.test(file.pathname)
      )
        continue;

      const headerLogo = officialPage && domainMatch(file.hostname, domain) &&
        /\/(?:white-|black-)?logo(?:[-_.](?:white|black|dark|light))?(?:\.[a-f0-9]{6,})?\.(?:svg|png|webp)$/i.test(file.pathname);
      const siteIcon = /favicon|apple-touch-icon/i.test(label);
      if (
        !brandMatch &&
        !headerLogo &&
        !(ranked && /company.logo|brand.logo|logo.company|logo.brand/i.test(label)) &&
        !siteIcon &&
        !/(^|\/)logo(?:[-_.](?:dark|light|white|black|horizontal|vertical|full))*\.(svg|png|webp|jpg)$/i.test(
          label,
        )
      )
        continue;
      const score =
        Number(brandMatch) * 5 + Number(siteIcon) * 2 + Number(/\.svg$/i.test(file.pathname));
      found.set(file.href, { url: file.href, label: link.label, score, headerLogo });
    } catch {
      /* malformed page link */
    }
  }
  const files = [...found.values()].sort((a, b) => b.score - a.score).slice(0, cap);
  const results = await Promise.allSettled(
    files.map(async (f) => {
      const img = await get(f.url, signal, only, '图片');
      const c = candidate(img, page.url, q.brand, f.label, source);
      if (
        ranked &&
        /favicon|apple-touch-icon/i.test(f.label + f.url) &&
        !c.official &&
        !matches(new URL(page.url).hostname, q.brand)
      )
        return null;
      if (f.headerLogo && c.official) c.verified = true;
      if (!ranked && !c.verified && !matches(new URL(page.url).hostname, q.brand) && !source && !q.site)
        return null;
      return c;
    }),
  );
  if (results.length && results.every((x) => x.status === 'rejected')) throw Error('候选文件下载失败');
  return results.map((x) => x.value).filter(Boolean);
}

// Keep provenance for each spelling. A generated alias may find a file, but
// cannot by itself establish that the file belongs to the requested brand.
function searchNames(q, profile) {
  const names = new Map();
  const addName = (name, trusted) => {
    if (typeof name !== 'string' || !/^[\p{L}\p{N} &·()._-]{1,64}$/u.test(name)) return;
    if (
      /横版|竖版|方形|圆形|图标|(?:-horizontal|-vertical|-circle|logo)$/i.test(name) &&
      name !== q.brand
    )
      return;
    const key = clean(name);
    if (key && !names.has(key)) names.set(key, { name, trusted });
  };
  for (const name of aliases(q.brand)) addName(name, true);
  for (const name of profile.names || []) addName(name, false);
  return [...names.values()].slice(0, 6);
}
function iconNames(names) {
  const slugs = new Map();
  for (const { name, trusted } of names) {
    if (!/^[a-z0-9 &()._-]+$/i.test(name)) continue;
    const slug = clean(name);
    slugs.set(slug, trusted);
    const base = clean(name.replace(/\s+(inc|ltd|corp|limited|corporation)\.?$/i, ''));
    if (base && !slugs.has(base)) slugs.set(base, false);
  }
  return [...slugs].slice(0, 5);
}
async function simple(q, signal, get, stats, slugs) {
  const tried = [];
  let failure;
  for (const [slug, trusted] of slugs) {
    signal.throwIfAborted();
    tried.push(slug);
    stats.term = tried.join(' / ');
    try {
      const file = await get(
        'https://cdn.jsdelivr.net/npm/simple-icons@latest/icons/' + slug + '.svg',
        signal,
      );
      return [
        {
          ...candidate(file, file.url, q.brand, 'icon', 'Simple Icons'),
          verified: trusted,
          requiresReview: !trusted,
          form: '纯图形',
        },
      ];
    } catch (e) {
      if (e.message !== 'HTTP 404') failure = e;
    }
  }
  if (failure) throw failure;
  return [];
}

async function commons(q, signal, get, stats, names) {
  const tried = [];
  const downloaded = new Set();
  let failure;
  async function lookup(fields, term) {
    signal.throwIfAborted();
    tried.push(term);
    stats.term = tried.join(' / ');
    const params = new URLSearchParams({
      action: 'query',
      ...fields,
      prop: 'imageinfo',
      iiprop: 'url',
      format: 'json',
    });
    const url = 'https://commons.wikimedia.org/w/api.php?' + params;
    let data;
    for (let attempt = 0; ; attempt++) {
      const start = performance.now();
      const response = await get(url, signal, null, fields.titles ? '文件名查询' : '全文搜索');
      data = JSON.parse(response.bytes);
      if (!data.error) break;
      const busy = data.error.code === 'cirrussearch-too-busy-error';
      const reason = busy ? '搜索服务繁忙' : '查询失败';
      recordFailure(stats, url, fields.titles ? '文件名查询' : '全文搜索',
        reason + (busy ? ' (cirrussearch-too-busy-error)' : ''), start, response.status);
      if (!busy || attempt >= 1) throw Error(reason);
      await delay(1000, undefined, { signal });
    }
    const files = Object.values(data.query?.pages || {})
      .filter(
        (p) =>
          p.imageinfo?.[0]?.url &&
          /\.(svg|png|webp|jpe?g)$/i.test(p.title) &&
          !nonLogo.test(p.title) &&
          names.some(({ name }) => matches(p.title, name)) &&
          (fields.titles || markPattern.test(p.title)),
      )
      .slice(0, cap);
    const results = [];
    let lastError;
    for (const p of files) {
      const i = p.imageinfo[0];
      if (downloaded.has(i.url)) continue;
      downloaded.add(i.url);
      try {
        const file = await get(i.url, signal, null, '图片');
        results.push(candidate(file, i.descriptionurl || i.url, q.brand, p.title, 'Wikimedia Commons'));
      } catch (err) {
        if (err.status === 429 || err.message === 'HTTP 429') {
          if (results.length) return results;
          throw err;
        }
        lastError = err;
      }
    }
    if (!results.length && lastError) throw lastError;
    return results;
  }

  // The exact-title API works independently of the full-text search index.
  const terms = names.map((x) => x.name);
  const queries = [];
  if (terms.length) {
    const titles = terms.flatMap((name) =>
      [name, name + ' logo', name + ' wordmark', 'Logo ' + name].map((t) => 'File:' + t + '.svg'),
    );
    queries.push([{ titles: titles.join('|') }, 'SVG 文件名 ' + terms.join(' / ')]);
  }
  for (const name of terms.slice(0, 4)) {
    const term = name + ' logo';
    queries.push([
      { generator: 'search', gsrsearch: term, gsrnamespace: '6', gsrlimit: String(cap) },
      term,
    ]);
  }
  for (const [fields, term] of queries) {
    try {
      const found = await lookup(fields, term);
      if (found.length) return found;
    } catch (e) {
      failure = e;
      if (e.message === '搜索服务繁忙' || e.status === 429 || e.message === 'HTTP 429') break;
    }
  }
  if (failure) throw failure;
  return [];
}

// General web search, plus first-party pages for brands with a known public domain.
async function internet(q, signal, get, stats) {
  const original = q.originalName || q.brand;
  const chinese = /[\u4e00-\u9fff]/.test(original);
  const alternate = aliases(q.brand).find((x) => clean(x) !== clean(original));
  const term = q.retryIndex
    ? [
        original,
        chinese
          ? q.retryIndex % 2
            ? '品牌 标志 logo'
            : '官网 logo'
          : q.retryIndex % 2
            ? 'brand assets logo'
            : 'official logo',
      ].join(' ')
    : [original, alternate, 'logo', q.form, q.layout, q.format].filter(Boolean).join(' ');
  stats.term = term;
  const search = async () => {
    const page = await get(
      'https://www.bing.com/search?format=rss&q=' + encodeURIComponent(term),
      signal,
    );
    const rss = parseDocument(page.bytes.toString(), { xmlMode: true });
    if (!DomUtils.getElementsByTagName('rss', rss.children).length) throw Error('未能解析搜索页面');
    const pages = [];
    const entries = DomUtils.getElementsByTagName('item', rss.children);
    stats.pages = entries.length;
    for (const item of entries) {
      const link = DomUtils.getElementsByTagName('link', item.children)[0];
      if (!link) continue;
      const target = DomUtils.textContent(link);
      const title = target + ' ' + DomUtils.textContent(item);
      if (matches(title, original) || matches(title, q.brand)) pages.push(target);
    }
    stats.related = new Set(pages).size;
    const assets = [];
    for (const url of [...new Set(pages)].slice(0, 3)) {
      try {
        assets.push(...(await pageAssets(url, q, signal, get)));
      } catch {
        continue;
      }
      if (assets.length >= cap) break;
    }
    if (pages.length && !assets.length) stats.detail = '相关页面未取得可用图片';
    return assets;
  };
  const tasks = [search()];
  const domain = domainFor(q.brand);
  if (domain) tasks.push(pageAssets(domain, q, signal, get));
  const results = await Promise.allSettled(tasks);
  const items = [
    ...new Map(results.flatMap((x) => x.value || []).map((x) => [x.fileUrl, x])).values(),
  ].slice(0, cap);
  if (results[0].status === 'rejected') items.warning = '公网搜索未完成';
  return items;
}

// Keep the same allowlist for ranked pages and conventional search results.
// Only fetch URLs actually returned by the search API, never an LLM-proposed URL.
function addDiscovery(add, q, ai, profile) {
  const name = q.originalName || q.brand;
  const visited = new Set();
  const initial = [name, q.retryIndex ? '品牌 官网 logo' : 'logo', q.layout, q.form]
    .filter(Boolean)
    .join(' ');
  const fallback = [profile.query, profile.domain, ...(profile.names || []), profile.company].find(
    (x) => x && x !== initial && x !== name,
  );
  const refined = (hint) => {
    const term =
      hint && !nonLogo.test(hint)
        ? hint.includes(name)
          ? hint
          : name + ' ' + hint
        : name + ' 品牌标志 官网';
    return markPattern.test(term) ? term : term + ' logo';
  };
  let next = refined(fallback);
  for (let round = 0; round < 2; round++) {
    add(
      round ? 'AI 扩展检索' : 'AI 公网检索',
      async (signal, get, stats) => {
        const term = round ? next : initial;
        if (!term) {
          stats.detail = '没有新的搜索词';
          return [];
        }
        stats.term = term;
        stats.requests++;
        const pages = (await ai.discover(term, signal)).filter((p) => !visited.has(p.url));
        stats.pages = pages.length;
        if (!pages.length) {
          stats.detail = '没有新的候选页面';
          return [];
        }
        const ranking = await ai.rank(q, profile, term, pages, signal);
        const selected = ranking.indices.map((i) => pages[i]).filter((p) => p && !visited.has(p.url));
        stats.related = selected.length;
        const evidence = pages.map((p) => p.title + ' ' + p.snippet).join(' ');
        const company = ranking.company && evidence.includes(ranking.company) ? ranking.company : '';
        const domain =
          ranking.domain && pages.some((p) => domainMatch(new URL(p.url).hostname, ranking.domain))
            ? ranking.domain
            : '';
        stats.detail = [company && '企业线索 ' + company, domain && '站点线索 ' + domain]
          .filter(Boolean)
          .join(' · ');
        const alternative = [ranking.next, company, domain, fallback].find(
          (x) => x && x !== name && refined(x) !== initial,
        );
        next = refined(alternative);
        const outcomes = await Promise.allSettled(
          selected.map((p) => {
            visited.add(p.url);
            return pageAssets(p.url, q, signal, get, undefined, true);
          }),
        );
        signal.throwIfAborted();
        const files = new Map();
        for (const r of outcomes) for (const file of r.value || []) files.set(file.fileUrl, file);
        const assets = [...files.values()].slice(0, cap);
        const failures = outcomes.filter((o) => o.status === 'rejected').length;
        if (failures) assets.warning = failures + ' 个候选页面未能读取';
        return assets;
      },
      null,
      18000,
    );
  }
}

// Keep query strings, credentials and fragments out of chat history.
function recordFailure(stats, input, stage, reason, start, status) {
  const url = URL.canParse(input) ? new URL(input) : null;
  stats.failures ??= [];
  stats.failures.push({
    url: url ? url.origin + url.pathname : '无效网址',
    stage, reason, status,
    ms: Math.round(performance.now() - start),
  });
}

function sources(q, get = fetchPublic, ai, profile = {}) {
  const list = [];
  const add = (name, run, skip, budget = timeout) => {
    const stats = { requests: 0 };
    const pending = new Set();
    const attempt = async (url, signal, only, stage = '请求') => {
      signal.throwIfAborted();
      stats.requests++;
      const start = performance.now();
      const task = { url, stage, start };
      pending.add(task);
      try {
        const file = await get(url, signal, only);
        if (stage === '页面' && !/^image\//.test(file.type)) {
          const html = file.bytes.toString();
          if (!/^\s*<svg\b/i.test(html) && !/<(?:html|img|a\s|meta|link)\b/i.test(html))
            throw Object.assign(Error('页面不支持解析'), { status: 200 });
        }
        if (stage === '图片' && /^text\/html/i.test(file.type))
          throw Object.assign(Error('图片链接返回网页'), { status: 200 });
        return file;
      } catch (err) {
        const status = err.status || Number(/^HTTP (\d{3})$/.exec(err.message)?.[1]) || undefined;
        const reason = signal.aborted || err.name === 'TimeoutError' ? '请求超时'
          : status === 403 ? '站点拒绝访问'
          : status === 429 ? '请求过于频繁'
          : /^(HTTP \d{3}|仅允许访问公网地址|不允许的地址或跳转|文件超过 3 MB|页面不支持解析|图片链接返回网页)$/.test(err.message)
            ? err.message : err.cause?.code || err.code || '网络请求失败';
        if (pending.has(task)) recordFailure(stats, err.url || url, stage, reason, start, status);
        throw err;
      } finally {
        pending.delete(task);
      }
    };
    const request = async (url, signal, only, stage) => {
      try {
        return await attempt(url, signal, only, stage);
      } catch (err) {
        if (stage !== '页面' || (err.cause?.code || err.code) !== 'ECONNRESET') throw err;
        await delay(500, undefined, { signal });
        return attempt(url, signal, only, stage);
      }
    };
    list.push({
      name,
      stats,
      skip,
      run: async () => {
        const signal = AbortSignal.timeout(budget);
        return Promise.race([
          run(signal, request, stats),
          new Promise((_, reject) =>
            signal.addEventListener('abort', () => {
              for (const task of pending)
                recordFailure(stats, task.url, task.stage, '请求超时', task.start);
              pending.clear();
              reject(Error('查询超时'));
            }, { once: true }),
          ),
        ]);
      },
    });
  };
  if (q.site) add(webUrl(q.site).hostname, (s, request) => pageAssets(q.site, q, s, request));
  if (q.only) return list;
  const officialHome = domainFor(q.brand) === 'xiaopeng.com' ? 'www.xiaopeng.com' : null;
  if (officialHome && !q.site && process.env.LOGO_SOURCES === undefined)
    add(officialHome, (s, request) => pageAssets(officialHome, q, s, request));
  const settings = (process.env.LOGO_SOURCES ?? 'simple,commons')
    .split(',')
    .map((x) => x.trim())
    .filter(Boolean);
  const names = searchNames(q, profile);
  const slugs = iconNames(names);
  for (const site of settings) {
    if (site === 'simple')
      add(
        'Simple Icons',
        (s, request, stats) => simple(q, s, request, stats, slugs),
        slugs.length ? null : '没有可用的英文图标名',
      );
    else if (site === 'commons')
      add('Wikimedia Commons', (s, request, stats) => commons(q, s, request, stats, names));
    else add(webUrl(site).hostname, (s, request) => pageAssets(site, q, s, request));
  }
  if (ai?.discover && ai?.rank) addDiscovery(add, q, ai, profile);
  add('开放公网 · Bing', (s, request, stats) => internet(q, s, request, stats));
  return list;
}
module.exports = { sources, publicAddress, fetchPublic, webUrl };
