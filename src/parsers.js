// 数据源解析器：把各站页面/API 统一转成 { title, version, url, summary, published_at, fingerprint }

const UA = 'Mozilla/5.0 (compatible; NavHub/1.0; +https://github.com)';

export function fingerprint(title, publishedAt) {
  const s = `${title}|${publishedAt || ''}`.replace(/\s+/g, ' ').trim();
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(16);
}

export function decodeEntities(s = '') {
  return s
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;/g, "'")
    .replace(/&#(\d+);/g, (_, d) => String.fromCharCode(parseInt(d, 10)));
}

export function stripTags(html = '') {
  return decodeEntities(
    html
      .replace(/<script[\s\S]*?<\/script>/gi, ' ')
      .replace(/<style[\s\S]*?<\/style>/gi, ' ')
      .replace(/<[^>]+>/g, ' ')
      .replace(/\s+/g, ' ')
  ).trim();
}

// 发行说明：保留标题与多级列表，完整转成多行纯文本（不截断）
export function releaseNoteText(html = '') {
  let depth = 0;
  const counters = [];
  return decodeEntities(
    html
      .replace(/<script[\s\S]*?<\/script>/gi, '')
      .replace(/<style[\s\S]*?<\/style>/gi, '')
      .replace(/<(\/?)(ol|ul|li|h[1-6]|p|br)\b[^>]*>/gi, (_, close, rawTag) => {
        const tag = rawTag.toLowerCase();
        if (tag === 'br') return '\n';
        if (tag === 'ol' || tag === 'ul') {
          if (close) { depth = Math.max(0, depth - 1); counters.pop(); return ''; }
          depth += 1; counters.push(0); return '\n';
        }
        if (tag === 'li') {
          if (close) return '';
          const n = (counters[depth - 1] || 0) + 1;
          counters[depth - 1] = n;
          return `\n${'  '.repeat(Math.max(0, depth - 1))}${n}. `;
        }
        return '\n';
      })
      .replace(/<[^>]+>/g, '')
      .replace(/[ \t]+/g, ' ')
      .replace(/ +\n/g, '\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim()
  );
}

async function fetchText(url, opts = {}) {
  // 单源超时：避免个别慢源拖垮整批抓取（Cloudflare Workers 支持 AbortSignal.timeout）
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), opts.timeout ?? 12000);
  let res;
  try {
    res = await fetch(url, {
      headers: { 'User-Agent': UA, Accept: 'text/html,application/json,application/rss+xml,application/xml;q=0.9,*/*;q=0.8' },
      cf: { cacheTtl: opts.cacheTtl ?? 0 },
      signal: controller.signal,
    });
  } finally {
    clearTimeout(timer);
  }
  if (!res.ok) throw new Error(`HTTP ${res.status} ${res.statusText}`);
  return await res.text();
}

// ---------- 爱快固件更新 ----------
// 下载页含 4.0/3.0/企业版等多组「版本号：x 更新时间：y」，全角冒号。
// 4.0 没有独立更新日志页；下载页内嵌 modal 里的是 3.x 旧日志，不能当作 4.0 内容。
export async function parseIkuai(config) {
  const url = config.url || 'https://www.ikuai8.com/component/download';
  const html = await fetchText(url);
  const text = stripTags(html);
  const items = [];

  // 版本号 + 紧随其后的更新时间（全/半角冒号兼容）
  const re = /版本号[:：]\s*(iKuai8_[A-Za-z0-9_.-]+)\s*更新时间[:：]\s*(\d{4}-\d{2}-\d{2})/gi;
  for (const m of text.matchAll(re)) {
    const version = m[1];
    const published = m[2];
    const is40 = /4\.0/.test(version);
    items.push({
      title: `爱快 ${version}${is40 ? '（4.0）' : ''}`,
      version,
      url: 'https://www.ikuai8.com/component/download',
      summary: is40 ? '' : '固件版本更新，详情见官网下载页',
      published_at: published,
      fingerprint: fingerprint('ikuai:' + version, published),
      _is40: is40,
    });
  }

  if (!items.length) {
    // 兜底：历史日志页 "3.7.25_Build202609021525 2026-09-03"
    const fb = /(\d\.\d\.\d+_Build\d+)\s+(\d{4}-\d{2}-\d{2})/g;
    const hist = await fetchText('https://ikuai8.com/index.php?id=331&option=com_content&view=article');
    for (const m of stripTags(hist).matchAll(fb)) {
      items.push({
        title: `爱快 ${m[1]}`, version: m[1],
        url: 'https://ikuai8.com/index.php?id=331&option=com_content&view=article',
        summary: '固件版本更新', published_at: m[2],
        fingerprint: fingerprint('ikuai:' + m[1], m[2]), _is40: false,
      });
    }
  }

  if (!items.length) throw new Error('爱快页面未解析到版本信息');
  // 4.0 排最前，其余按日期倒序；去掉内部标记
  items.sort((a, b) => {
    if (a._is40 !== b._is40) return a._is40 ? -1 : 1;
    return (b.published_at || '').localeCompare(a.published_at || '');
  });
  return items.slice(0, 12).map(({ _is40, ...rest }) => rest);
}

// ---------- 群晖 DSM 发行说明 ----------
// 官方页面是 JS 动态渲染，静态 HTML 里没有版本号。
// 实测其数据来自 GET /api/releaseNote/findChangeLog，返回结构化 JSON。
export async function parseSynology(config) {
  const lang = config.lang || 'zh-cn';
  const host = lang === 'zh-tw' ? 'www.synology.com' : 'www.synology.cn';
  const params = new URLSearchParams({
    identify: 'DSM',
    lang,
    model: config.model || '',
    dsm_major: config.dsm_major || '',
  });
  const apiUrl = `https://${host}/api/releaseNote/findChangeLog?${params}`;
  const res = await fetch(apiUrl, { headers: { 'User-Agent': UA, Accept: 'application/json' } });
  if (!res.ok) throw new Error(`群晖 API HTTP ${res.status}`);
  const data = await res.json();
  const groups = data?.info?.versions?.DSM || {};
  const items = [];

  // groups 形如 { "7.4": [ {version, publish_date, content}, ... ], "7.3": [...] }
  for (const [major, entries] of Object.entries(groups)) {
    if (config.dsm_major && major !== config.dsm_major) continue;
    for (const e of (Array.isArray(entries) ? entries : [])) {
      const version = (e.version || '').trim();
      if (!version) continue;
      const published = (e.publish_date || '').slice(0, 10);
      const summary = releaseNoteText(e.content || '') || 'DSM 发行说明更新';
      items.push({
        title: `DSM ${version}`,
        version,
        url: `https://${host}/${lang}/releaseNote/DSM?dsm_major=${encodeURIComponent(major)}`,
        summary,
        published_at: published,
        fingerprint: fingerprint('synology:' + version, published),
      });
    }
  }

  if (!items.length) throw new Error('群晖 API 未返回版本信息');
  // 按版本号数字倒序（7.4 > 6.2），而不是发布日期：
  // 小版本的 Update 包常比大版本首发更新更晚发布，按日期会误把 6.2 当最新。
  const verNum = (v) => (v.match(/(\d+)\.(\d+)\.(\d+)/) || []).slice(1).map(Number);
  items.sort((a, b) => {
    const va = verNum(a.version), vb = verNum(b.version);
    for (let i = 0; i < 3; i++) {
      if ((vb[i] || 0) !== (va[i] || 0)) return (vb[i] || 0) - (va[i] || 0);
    }
    // 同版本按 Update 序号倒序
    const ua = Number((a.version.match(/Update\s+(\d+)/i) || [])[1] || 0);
    const ub = Number((b.version.match(/Update\s+(\d+)/i) || [])[1] || 0);
    return ub - ua;
  });
  return dedupe(items).slice(0, 15);
}

// ---------- GitHub Releases ----------
export async function parseGithub(config) {
  const owner = config.owner, repo = config.repo;
  if (!owner || !repo) throw new Error('GitHub 源需要配置 owner 和 repo');
  const url = `https://api.github.com/repos/${owner}/${repo}/releases?per_page=10`;
  const res = await fetch(url, {
    headers: { 'User-Agent': UA, Accept: 'application/vnd.github+json' },
  });
  if (!res.ok) throw new Error(`GitHub API HTTP ${res.status}`);
  const data = await res.json();
  const items = (Array.isArray(data) ? data : []).map((r) => ({
    title: `${owner}/${repo} ${r.tag_name || r.name || ''}`.trim(),
    version: r.tag_name || '',
    url: r.html_url || '',
    summary: (r.body || '').replace(/\r?\n/g, ' ').slice(0, 200).trim() || (r.name || ''),
    published_at: (r.published_at || r.created_at || '').slice(0, 10),
    fingerprint: fingerprint('github:' + (r.tag_name || r.id), ''),
  }));
  if (!items.length) throw new Error('GitHub 无 releases 数据');
  return items.slice(0, 10);
}

// ---------- 通用 RSS（支持 RSS2 与 Atom）----------
export async function parseRss(config) {
  const url = config.url;
  if (!url) throw new Error('RSS 源需要配置 url');
  let xml = await fetchText(url);
  // 先把 CDATA 内容展开为纯文本（CDATA 内的标题/链接才不会被 stripTags 当标签吃掉）
  xml = xml.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, (_, c) => c.replace(/</g, '&lt;').replace(/>/g, '&gt;'));

  const items = [];
  const blockRe = /<(item|entry)[\s>]([\s\S]*?)<\/\1>/gi;
  for (const m of xml.matchAll(blockRe)) {
    const block = m[2];
    const pick = (tag) => {
      const r = new RegExp(`<${tag}(?:\\s[^>]*)?>[\\s\\S]*?<\\/${tag}>`, 'i');
      const t = block.match(r);
      if (!t) return '';
      let inner = t[0].replace(/^<[^>]+>/, '').replace(/<\/[^>]+>$/, '');
      // CDATA：去掉 <![CDATA[ ... ]]> 包装，保留内容
      inner = inner.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1');
      return stripTags(inner);
    };
    let link = pick('link');
    if (!link) {
      const href = block.match(/<link[^>]*href=["']([^"']+)["']/i);
      link = href ? decodeEntities(href[1]) : '';
    }
    const title = pick('title');
    if (!title) continue;
    const dateRaw = pick('pubDate') || pick('published') || pick('updated') || pick('dc:date');
    const parsed = new Date(dateRaw);
    const published = isNaN(parsed.getTime()) ? '' : parsed.toISOString().slice(0, 10);
    items.push({
      title,
      version: '',
      url: link,
      summary: (pick('description') || pick('summary') || pick('content') || '').slice(0, 200).trim(),
      published_at: published,
      fingerprint: fingerprint('rss:' + (link || title), published),
    });
  }

  if (!items.length) throw new Error('RSS 未解析到条目');
  return dedupe(items).slice(0, 20);
}

// ---------- 通用 HTML（后台自定义选择器：每条正则）----------
export async function parseGeneric(config) {
  const url = config.url;
  if (!url) throw new Error('通用源需要配置 url');
  const html = await fetchText(url);
  const text = stripTags(html);
  const pattern = config.pattern; // JS 正则字符串，如 "版本[:：]\\s*([\\d.]+)"
  if (!pattern) throw new Error('通用源需要配置 pattern');
  const flags = config.flags || 'gi';
  const re = new RegExp(pattern, flags);
  const items = [];
  for (const m of text.matchAll(re)) {
    const title = (m[1] || m[0]).trim();
    const published = m[2] || '';
    items.push({
      title,
      version: m[1] || '',
      url,
      summary: '自定义规则抓取',
      published_at: published,
      fingerprint: fingerprint('generic:' + title, published),
    });
  }
  if (!items.length) throw new Error('通用源正则未匹配到内容');
  return dedupe(items).slice(0, 20);
}

// ---------- 油价预测（团友网）----------
// 页面 https://www.tuanyou.net/youjia/ 的 .biao1 表含原油变化率/下轮油价预测/工作日/当前计算日，
// .xiaci 含下次调价日期。返回单条对象，由 index.js 写入 oil_forecast。
export async function parseOil(config) {
  const url = config.url || 'https://www.tuanyou.net/youjia/';
  const html = await fetchText(url);
  const block = html.match(/<div[^>]*class="biao1"[^>]*>[\s\S]*?<table[\s\S]*?<\/table>/i);
  if (!block) throw new Error('团友网未找到油价预测表');
  const cellsOf = (row) => [...row.matchAll(/<td[^>]*>([\s\S]*?)<\/td>/gi)].map((m) => stripTags(m[1]));
  const rows = [...block[0].matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/gi)].map((m) => cellsOf(m[1]));
  const data = rows.find((c) => /^[+-]?\d+(?:\.\d+)?%$/.test(c[0] || ''));
  if (!data || data.length < 4) throw new Error('团友网油价预测表结构变化');

  const [changeRate, prediction, workday, calcRaw] = data;
  const next = html.match(/下次调价[:：]\s*(\d{4})-(\d{1,2})-(\d{1,2})/);
  const calc = calcRaw.match(/(\d{4})年(\d{1,2})月(\d{1,2})日/);
  const pad = (n) => String(n).padStart(2, '0');
  const calcDate = calc ? `${calc[1]}-${pad(calc[2])}-${pad(calc[3])}` : '';
  const nextAdjustDate = next ? `${next[1]}-${pad(next[2])}-${pad(next[3])}` : '';
  if (!changeRate || !prediction || !calcDate || !nextAdjustDate) throw new Error('团友网油价字段解析失败');

  return {
    change_rate: changeRate,
    prediction,
    direction: /^涨/.test(prediction) ? 'up' : /^降/.test(prediction) ? 'down' : 'flat',
    workday,
    calc_date: calcDate,
    next_adjust_date: nextAdjustDate,
    source_url: url,
  };
}

function dedupe(items) {
  const seen = new Set();
  return items.filter((it) => {
    if (seen.has(it.fingerprint)) return false;
    seen.add(it.fingerprint);
    return true;
  });
}

export const PARSERS = {
  ikuai: parseIkuai,
  synology: parseSynology,
  github: parseGithub,
  rss: parseRss,
  generic: parseGeneric,
  oil: parseOil,
};

export async function runParser(type, config) {
  const fn = PARSERS[type];
  if (!fn) throw new Error(`未知数据源类型: ${type}`);
  return await fn(config || {});
}
