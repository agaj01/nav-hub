import { hashPassword, verifyPassword, makeSession, readSession, sessionCookie, clearCookie, requireAuth } from './auth.js';
import { runParser } from './parsers.js';

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const path = url.pathname;

    try {
      if (path.startsWith('/api/')) {
        return await handleApi(request, env, path, url);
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

async function handleApi(request, env, path, url) {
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
    const result = await doFetchAll(env, 'manual', body.source_id);
    return json(result);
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

async function allSettings(env) {
  const { results } = await env.DB.prepare('SELECT key,value FROM settings').all();
  const out = {};
  for (const r of results || []) out[r.key] = r.value;
  return out;
}

// ---------- 抓取所有启用的源 ----------
async function doFetchAll(env, trigger = 'manual', onlyId = null) {
  let sql = 'SELECT * FROM sources WHERE enabled=1';
  const params = [];
  if (onlyId) { sql += ' AND id=?'; params.push(onlyId); }
  sql += ' ORDER BY sort_order';
  const { results } = await env.DB.prepare(sql).bind(...params).all();
  const report = [];

  for (const src of results || []) {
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
      report.push({ id: src.id, name: src.name, status: 'ok', inserted });
    } catch (e) {
      const msg = (e.message || '未知错误').slice(0, 300);
      await env.DB.prepare('UPDATE sources SET last_fetch_at=datetime("now"), last_status=?, last_error=? WHERE id=?')
        .bind('error', msg, src.id).run();
      await env.DB.prepare('INSERT INTO fetch_logs (source_id,source_name,status,message) VALUES (?,?,?,?)')
        .bind(src.id, src.name, 'error', msg).run();
      report.push({ id: src.id, name: src.name, status: 'error', error: msg });
    }
  }
  return { trigger, total: report.length, report };
}
