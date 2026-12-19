import { hashPassword, verifyPassword, makeSession, readSession, sessionCookie, clearCookie, requireAuth } from './auth.js';
import { runParser } from './parsers.js';

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const path = url.pathname;

    try {
      if (path.startsWith('/api/')) {
        return await handleApi(request, env, path, url, ctx);
      }
      // 后台入口：显式指向 admin.html（须在静态资源回退之前）
      if (path === '/admin' || path === '/admin/' || path.startsWith('/admin/')) {
        if (env.ASSETS) {
          return await env.ASSETS.fetch(new Request(new URL('/admin.html', url.origin), request));
        }
      }
      // 其余静态资源交给 Pages Assets
      if (env.ASSETS) {
        const res = await env.ASSETS.fetch(request);
        if (res.status !== 404) return res;
      }
      return json({ error: 'Not found' }, 404);
    } catch (e) {
      return json({ error: e.message || 'Internal error' }, 500);
    }
  },

  async scheduled(event, env, ctx) {
    ctx.waitUntil(doFetchAll(env, 'cron'));
  },
};

function json(data, status = 200, headers = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...headers },
  });
}

async function handleApi(request, env, path, url, ctx) {
  const method = request.method;

  // ---------- 公开：初始化检测 ----------
  if (path === '/api/status' && method === 'GET') {
    const { results } = await env.DB.prepare('SELECT id FROM admins LIMIT 1').all();
    return json({ initialized: !!(results && results.length), version: '1.0.0' });
  }

  // ---------- 首次设置管理员 ----------
  if (path === '/api/setup' && method === 'POST') {
    const { results } = await env.DB.prepare('SELECT id FROM admins LIMIT 1').all();
    if (results && results.length) return json({ error: '已初始化' }, 400);
    const body = await request.json();
    const username = (body.username || 'admin').trim();
    if (!body.password || body.password.length < 6) return json({ error: '密码至少 6 位' }, 400);
    const { salt, hash } = await hashPassword(body.password);
    await env.DB.prepare('INSERT INTO admins (username, password_hash, salt) VALUES (?, ?, ?)')
      .bind(username, hash, salt).run();
    const days = Number((await getSetting(env, 'session_days')) || 7);
    const token = await makeSession(username, days, env);
    return json({ ok: true }, 200, { 'Set-Cookie': sessionCookie(token, days) });
  }

  // ---------- 登录 / 登出 ----------
  if (path === '/api/login' && method === 'POST') {
    const body = await request.json();
    const { results } = await env.DB.prepare('SELECT * FROM admins WHERE username=?').bind(body.username || '').all();
    const admin = results && results[0];
    if (!admin || !(await verifyPassword(body.password || '', admin.salt, admin.password_hash))) {
      return json({ error: '用户名或密码错误' }, 401);
    }
    const days = Number((await getSetting(env, 'session_days')) || 7);
    const token = await makeSession(admin.username, days, env);
    return json({ ok: true }, 200, { 'Set-Cookie': sessionCookie(token, days) });
  }

  if (path === '/api/logout' && method === 'POST') {
    return json({ ok: true }, 200, { 'Set-Cookie': clearCookie() });
  }

  // ---------- 公开只读 API ----------
  if (method === 'GET' && path === '/api/bootstrap') {
    const [settings, links, sources, updates, news, oil] = await Promise.all([
      allSettings(env),
      env.DB.prepare('SELECT * FROM links WHERE enabled=1 ORDER BY clicks DESC, sort_order, id').all(),
      env.DB.prepare('SELECT id,name,type,kind FROM sources WHERE enabled=1 ORDER BY sort_order').all(),
      // 每个数据源只取一条：抓取时由解析器排序决定 is_latest（爱快 4.0 优先、群晖按日期最新）
      env.DB.prepare('SELECT * FROM updates WHERE is_latest=1 ORDER BY published_at DESC').all(),
      env.DB.prepare('SELECT * FROM news ORDER BY fetched_at DESC LIMIT 60').all(),
      env.DB.prepare('SELECT * FROM oil_forecast WHERE id=1').all(),
    ]);
    return json({
      settings,
      links: links.results || [],
      sources: sources.results || [],
      updates: updates.results || [],
      news: news.results || [],
      oil: (oil.results || [])[0] || null,
    });
  }

  // ---------- 公开：记录导航点击次数 ----------
  if (path === '/api/click' && method === 'POST') {
    const body = await request.json().catch(() => ({}));
    const id = Number(body.id);
    if (!Number.isInteger(id) || id <= 0) return json({ error: '参数错误' }, 400);
    await env.DB.prepare('UPDATE links SET clicks = clicks + 1 WHERE id = ? AND enabled = 1').bind(id).run();
    return json({ ok: true });
  }

  // ---------- 抓取链的一步：由 Worker 自调用，token 鉴权（无需登录 Cookie） ----------
  if (path === '/api/admin/fetch-job/step' && method === 'GET') {
    const token = url.searchParams.get('token') || '';
    const job = await readJob(env);
    if (!job || job.status !== 'running' || token !== job.token) return json({ error: '无效任务' }, 403);
    const fresh = await runJobStep(env, ctx, url.origin);
    return json({ ok: true, done: fresh?.done || 0, total: fresh?.total || 0, status: fresh?.status || 'idle' });
  }

  // ---------- 以下均需鉴权 ----------
  const session = await readSession(request, env);
  if (!requireAuth(session)) return json({ error: '未登录' }, 401);

  if (path === '/api/admin/state' && method === 'GET') {
    const [settings, links, sources, logs, admins] = await Promise.all([
      allSettings(env),
      env.DB.prepare('SELECT * FROM links ORDER BY sort_order, id').all(),
      env.DB.prepare('SELECT * FROM sources ORDER BY sort_order, id').all(),
      env.DB.prepare('SELECT * FROM fetch_logs ORDER BY id DESC LIMIT 50').all(),
      env.DB.prepare('SELECT id, username, created_at FROM admins').all(),
    ]);
    return json({ settings, links: links.results || [], sources: sources.results || [], logs: logs.results || [], admins: admins.results || [] });
  }

  // 通用 CRUD 表白名单
  const tableMap = {
    links: ['category', 'name', 'url', 'url_internal', 'icon', 'description', 'sort_order', 'enabled'],
    sources: ['name', 'type', 'kind', 'config', 'enabled', 'sort_order', 'interval_hours'],
  };
  const crudMatch = path.match(/^\/api\/admin\/([a-z]+)(?:\/(\d+))?$/);
  if (crudMatch && tableMap[crudMatch[1]]) {
    const table = crudMatch[1];
    const fields = tableMap[table];
    const id = crudMatch[2];

    if (method === 'POST' && !id) {
      const body = await request.json();
      const vals = fields.map((f) => body[f] ?? (f === 'enabled' ? 1 : f === 'sort_order' ? 0 : ''));
      const sql = `INSERT INTO ${table} (${fields.join(',')}) VALUES (${fields.map(() => '?').join(',')})`;
      const res = await env.DB.prepare(sql).bind(...vals).run();
      return json({ ok: true, id: res.meta?.last_row_id });
    }
    if (method === 'PUT' && id) {
      const body = await request.json();
      const vals = fields.map((f) => body[f] ?? '');
      const sql = `UPDATE ${table} SET ${fields.map((f) => `${f}=?`).join(',')} WHERE id=?`;
      await env.DB.prepare(sql).bind(...vals, id).run();
      return json({ ok: true });
    }
    if (method === 'DELETE' && id) {
      await env.DB.prepare(`DELETE FROM ${table} WHERE id=?`).bind(id).run();
      return json({ ok: true });
    }
  }

  if (path === '/api/admin/settings' && method === 'POST') {
    const body = await request.json();
    const entries = Object.entries(body);
    const stmt = env.DB.prepare('INSERT INTO settings (key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value');
    for (const [k, v] of entries) await stmt.bind(k, String(v)).run();
    return json({ ok: true });
  }

  if (path === '/api/admin/password' && method === 'POST') {
    const body = await request.json();
    if (!body.new_password || body.new_password.length < 6) return json({ error: '新密码至少 6 位' }, 400);
    const { results } = await env.DB.prepare('SELECT * FROM admins WHERE username=?').bind(session.u).all();
    const admin = results && results[0];
    if (!admin || !(await verifyPassword(body.current_password || '', admin.salt, admin.password_hash))) {
      return json({ error: '当前密码错误' }, 403);
    }
    const { salt, hash } = await hashPassword(body.new_password);
    await env.DB.prepare('UPDATE admins SET password_hash=?, salt=? WHERE id=?').bind(hash, salt, admin.id).run();
    return json({ ok: true });
  }

  if (path === '/api/admin/fetch' && method === 'POST') {
    const body = await request.json().catch(() => ({}));
    const ids = Array.isArray(body.ids) ? body.ids.map(Number).filter((n) => Number.isInteger(n) && n > 0) : null;
    const result = await doFetchAll(env, 'manual', body.source_id, ids && ids.length ? ids : null);
    return json(result);
  }

  // 启动后台自驱动抓取：只建任务并踢第一步，页面可立即关闭
  if (path === '/api/admin/fetch-job/start' && method === 'POST') {
    const { results } = await env.DB.prepare('SELECT id FROM sources WHERE enabled=1 ORDER BY sort_order, id').all();
    const ids = (results || []).map((r) => r.id);
    if (!ids.length) return json({ error: '没有启用的数据源' }, 400);
    const job = {
      token: randomToken(), total: ids.length, ids, done: 0, ok: 0, err: 0,
      status: 'running', started_at: new Date().toISOString(), updated_at: new Date().toISOString(),
    };
    await writeJob(env, job);
    kickStep(ctx, url.origin, job.token);
    return json({ ok: true, total: job.total });
  }

  // 查询抓取任务进度（去掉 token/ids 细节）
  // 若任务在跑且距上次推进 > 8 秒，顺手同步推进一步：兜底 self-fetch 未触发的环境，
  // 保证只要后台页面开着（哪怕切到别的标签）就能持续推进到完成。
  if (path === '/api/admin/fetch-job/status' && method === 'GET') {
    let job = await readJob(env);
    if (!job) return json({ status: 'idle' });
    const stale = !job.updated_at || (Date.now() - new Date(job.updated_at).getTime()) > 8000;
    if (job.status === 'running' && !job.busy && stale) job = await runJobStep(env, ctx, url.origin);
    return json({
      status: job.status, total: job.total, done: job.done, ok: job.ok, err: job.err,
      started_at: job.started_at, updated_at: job.updated_at, finished_at: job.finished_at || '',
    });
  }

  // 一键移除错误源：只删除传入 id 中确实处于 error 状态的源，防止误删正常/未抓取源
  if (path === '/api/admin/sources/remove-errors' && method === 'POST') {
    const body = await request.json().catch(() => ({}));
    const ids = Array.isArray(body.ids)
      ? [...new Set(body.ids.map(Number).filter((n) => Number.isInteger(n) && n > 0))] : [];
    if (!ids.length) return json({ removed: 0 });
    const ph = ids.map(() => '?').join(',');
    const { results } = await env.DB.prepare(
      `SELECT id FROM sources WHERE last_status='error' AND id IN (${ph})`
    ).bind(...ids).all();
    const finalIds = (results || []).map((r) => r.id);
    if (!finalIds.length) return json({ removed: 0 });
    const ph2 = finalIds.map(() => '?').join(',');
    const res = await env.DB.prepare(`DELETE FROM sources WHERE id IN (${ph2})`).bind(...finalIds).run();
    return json({ removed: res.meta?.changes || 0, ids: finalIds });
  }

  // OPML 导出：现有 RSS 源生成订阅文件
  if (path === '/api/admin/opml/export' && method === 'GET') {
    const { results } = await env.DB.prepare("SELECT name, config, sort_order FROM sources WHERE type='rss' ORDER BY sort_order, id").all();
    const xml = buildOpml(results || []);
    return new Response(xml, { headers: { 'Content-Type': 'application/xml; charset=utf-8', 'Content-Disposition': 'attachment; filename="navhub.opml"', 'Cache-Control': 'no-store' } });
  }

  // OPML 导入：解析 outline，按 URL 去重后批量建 RSS 源
  if (path === '/api/admin/opml/import' && method === 'POST') {
    const body = await request.json().catch(() => ({}));
    const xml = String(body.xml || '');
    if (!xml.trim()) return json({ error: 'OPML 内容为空' }, 400);
    const items = parseOpml(xml);
    if (!items.length) return json({ error: '未解析到有效的 RSS 订阅（需要 outline 的 xmlUrl 属性）' }, 400);

    const existing = await env.DB.prepare("SELECT config FROM sources WHERE type='rss'").all();
    const seen = new Set();
    for (const row of existing.results || []) {
      try { const c = JSON.parse(row.config || '{}'); if (c.url) seen.add(c.url.trim()); } catch {}
    }
    const maxSort = await env.DB.prepare('SELECT COALESCE(MAX(sort_order),0) AS m FROM sources').first();
    let sortOrder = (maxSort?.m || 0);
    const stmt = env.DB.prepare("INSERT INTO sources (name,type,kind,config,enabled,sort_order,interval_hours) VALUES (?,'rss','news',?,1,?,6)");
    let added = 0, skipped = 0, duplicate = 0;
    const names = [];
    for (const it of items) {
      const url = it.url.trim();
      if (seen.has(url)) { skipped++; continue; }
      seen.add(url);
      sortOrder += 1;
      await stmt.bind(it.name, JSON.stringify({ url }), sortOrder).run();
      added++; names.push(it.name);
    }
    return json({ total: items.length, added, skipped, existing: existing.results?.length || 0, names });
  }

  if (path === '/api/admin/clear' && method === 'POST') {
    const body = await request.json().catch(() => ({}));
    const table = ['updates', 'news', 'fetch_logs'].includes(body.table) ? body.table : null;
    if (!table) return json({ error: '无效表' }, 400);
    await env.DB.prepare(`DELETE FROM ${table}`).run();
    return json({ ok: true });
  }

  return json({ error: 'Not found' }, 404);
}

async function getSetting(env, key) {
  const r = await env.DB.prepare('SELECT value FROM settings WHERE key=?').bind(key).first();
  return r ? r.value : null;
}

async function setSetting(env, key, value) {
  await env.DB.prepare('INSERT INTO settings (key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value')
    .bind(key, String(value)).run();
}

function randomToken() {
  const b = crypto.getRandomValues(new Uint8Array(16));
  return [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
}

// ---------- 后台自驱动抓取任务 ----------
// 前端只调用 start；之后每一步都是独立 Worker 请求，完成后自动触发下一步，
// 不依赖浏览器页面常开，也不受单次请求时长/子请求上限影响。
const JOB_KEY = 'fetch_job';
const JOB_BATCH = 12;

async function readJob(env) {
  const raw = await getSetting(env, JOB_KEY);
  if (!raw) return null;
  try { return JSON.parse(raw); } catch { return null; }
}

async function writeJob(env, job) {
  await setSetting(env, JOB_KEY, JSON.stringify(job));
}

// 触发链的一步（线上 Worker 自调用；本地 workerd 不触发 self-fetch，靠 status 轮询兜底）
function kickStep(ctx, origin, token) {
  try {
    const u = new URL('/api/admin/fetch-job/step', origin);
    u.searchParams.set('token', token);
    ctx.waitUntil(fetch(u.toString(), { method: 'GET' }).then((r) => r.text()).catch(() => {}));
  } catch {}
}

// 执行一步：抓一批源，更新进度，未完则触发下一步。
// busy 是跨请求锁，防止 self-fetch 与 status 轮询同时推进导致重复抓取。
async function runJobStep(env, ctx, origin) {
  const job = await readJob(env);
  if (!job || job.status !== 'running' || job.busy) return job;
  job.busy = true;
  await writeJob(env, job);
  try {
    const batch = job.ids.slice(job.done, job.done + JOB_BATCH);
    if (batch.length) {
      const r = await doFetchAll(env, 'chain', null, batch);
      job.ok += r.report.filter((x) => x.status === 'ok').length;
      job.err += r.report.filter((x) => x.status === 'error').length;
      job.done += batch.length;
    }
    job.updated_at = new Date().toISOString();
    if (job.done >= job.total) {
      job.status = 'done';
      job.finished_at = job.updated_at;
    }
    job.busy = false;
    await writeJob(env, job);
    if (job.status === 'running') kickStep(ctx, origin, job.token);
  } catch (e) {
    job.busy = false;
    job.last_error = String(e.message || e).slice(0, 200);
    await writeJob(env, job);
  }
  return job;
}

async function allSettings(env) {
  const { results } = await env.DB.prepare('SELECT key,value FROM settings').all();
  const out = {};
  for (const r of results || []) out[r.key] = r.value;
  return out;
}

// ---------- OPML ----------
function decodeXml(s = '') {
  return String(s)
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"')
    .replace(/&#0?39;|&apos;/g, "'").replace(/&amp;/g, '&');
}
function xmlAttr(tag, name) {
  const m = tag.match(new RegExp('\\b' + name + '\\s*=\\s*("([^"]*)"|\'([^\']*)\')', 'i'));
  return m ? decodeXml(m[2] !== undefined ? m[2] : m[3]) : '';
}
function parseOpml(xml = '') {
  const found = [];
  const re = /<outline\b([^>]*)>/gi;
  let m;
  while ((m = re.exec(xml))) {
    const url = xmlAttr(m[1], 'xmlUrl');
    if (!/^https?:\/\//i.test(url)) continue; // 忽略分组 outline 与无效地址
    const name = xmlAttr(m[1], 'title') || xmlAttr(m[1], 'text') || url;
    found.push({ name, url });
  }
  return found;
}
function escXml(s = '') {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&apos;');
}
function buildOpml(sources = []) {
  const outlines = sources.map((s) => {
    let cfg = {}; try { cfg = JSON.parse(s.config || '{}'); } catch {}
    if (!cfg.url) return '';
    return `    <outline type="rss" text="${escXml(s.name)}" title="${escXml(s.name)}" xmlUrl="${escXml(cfg.url)}" htmlUrl="${escXml(cfg.url)}" />`;
  }).filter(Boolean).join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?>\n<opml version="2.0">\n  <head>\n    <title>NavHub 资讯订阅</title>\n  </head>\n  <body>\n${outlines}\n  </body>\n</opml>\n`;
}

// ---------- 抓取单个源 ----------
async function fetchSource(env, src) {
  let config = {};
  try { config = JSON.parse(src.config || '{}'); } catch { config = {}; }
  try {
    let inserted = 0;
    if (src.type === 'oil') {
      // 油价预测是单例快照，直接覆盖 oil_forecast 第 1 行
      const d = await runParser(src.type, config);
      await env.DB.prepare(
        `INSERT INTO oil_forecast (id,change_rate,prediction,direction,workday,calc_date,next_adjust_date,source_url,source_id,fetched_at)
         VALUES (1,?,?,?,?,?,?,?,?,datetime('now'))
         ON CONFLICT(id) DO UPDATE SET change_rate=excluded.change_rate, prediction=excluded.prediction,
           direction=excluded.direction, workday=excluded.workday, calc_date=excluded.calc_date,
           next_adjust_date=excluded.next_adjust_date, source_url=excluded.source_url,
           source_id=excluded.source_id, fetched_at=datetime('now')`
      ).bind(d.change_rate, d.prediction, d.direction, d.workday, d.calc_date, d.next_adjust_date, d.source_url, src.id).run();
      inserted = 1;
    } else {
      const items = await runParser(src.type, config);
      const table = src.kind === 'news' ? 'news' : 'updates';
      const ins = env.DB.prepare(
        `INSERT OR IGNORE INTO ${table} (source_id,title,version,url,summary,published_at,fingerprint) VALUES (?,?,?,?,?,?,?)`
      );
      for (const it of items) {
        const r = await ins.bind(src.id, it.title, it.version || '', it.url || '', it.summary || '', it.published_at || '', it.fingerprint).run();
        inserted += r.meta?.changes || 0;
      }
      // 标记"最新一条"：解析器已把首选项排在第一位（爱快 4.0 优先、群晖按日期最新）
      if (table === 'updates' && items.length) {
        await env.DB.prepare('UPDATE updates SET is_latest=0 WHERE source_id=?').bind(src.id).run();
        const first = items[0];
        await env.DB.prepare('UPDATE updates SET is_latest=1 WHERE source_id=? AND fingerprint=?')
          .bind(src.id, first.fingerprint).run();
      }
    }
    await env.DB.prepare('UPDATE sources SET last_fetch_at=datetime("now"), last_status=?, last_error=? WHERE id=?')
      .bind('ok', '', src.id).run();
    await env.DB.prepare('INSERT INTO fetch_logs (source_id,source_name,status,message,item_count) VALUES (?,?,?,?,?)')
      .bind(src.id, src.name, 'ok', `新增 ${inserted} 条`, inserted).run();
    return { id: src.id, name: src.name, status: 'ok', inserted };
  } catch (e) {
    const msg = (e.message || '未知错误').slice(0, 300);
    await env.DB.prepare('UPDATE sources SET last_fetch_at=datetime("now"), last_status=?, last_error=? WHERE id=?')
      .bind('error', msg, src.id).run();
    await env.DB.prepare('INSERT INTO fetch_logs (source_id,source_name,status,message) VALUES (?,?,?,?)')
      .bind(src.id, src.name, 'error', msg).run();
    return { id: src.id, name: src.name, status: 'error', error: msg };
  }
}

// ---------- 抓取源 ----------
// ids: 手动分批抓取时传入的源 id 数组（前端循环调用，避免单次请求 subrequest/时限超限）
// trigger='cron' 且无 ids 时：抓最久未抓取的一批，下次 cron 自动轮换到下一批，确保覆盖全部源
async function doFetchAll(env, trigger = 'manual', onlyId = null, ids = null) {
  let sql = 'SELECT * FROM sources WHERE enabled=1';
  const params = [];
  if (onlyId) { sql += ' AND id=?'; params.push(onlyId); }
  if (Array.isArray(ids) && ids.length) {
    sql += ` AND id IN (${ids.map(() => '?').join(',')})`;
    params.push(...ids);
  }
  if (trigger === 'cron' && !onlyId && !ids) {
    sql += ' ORDER BY (last_fetch_at IS NOT NULL), last_fetch_at ASC, id ASC LIMIT 40';
  } else {
    sql += ' ORDER BY sort_order';
  }
  const { results } = await env.DB.prepare(sql).bind(...params).all();
  const list = results || [];
  const report = [];
  const CONC = 8; // 小并发：加速抓取，同时控制 subrequest 数量
  let cursor = 0;
  async function worker() {
    while (cursor < list.length) {
      const src = list[cursor++];
      report.push(await fetchSource(env, src));
    }
  }
  await Promise.all(Array.from({ length: Math.min(CONC, list.length) }, () => worker()));
  return { trigger, total: report.length, report };
}
