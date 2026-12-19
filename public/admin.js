const $ = (s) => document.querySelector(s);
const $$ = (s) => [...document.querySelectorAll(s)];
let STATE = { settings: {}, links: [], sources: [], logs: [], admins: [] };

function esc(s = '') {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
function toast(msg) {
  const t = $('#toast');
  t.textContent = msg; t.hidden = false;
  clearTimeout(toast._t);
  toast._t = setTimeout(() => { t.hidden = true; }, 3000);
}
async function api(path, method = 'GET', body) {
  const res = await fetch(path, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : {},
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data;
}

// ---------- 鉴权 ----------
async function checkAuth() {
  try {
    const status = await api('/api/status');
    if (!status.initialized) {
      $('#authTitle').textContent = '首次初始化';
      $('#authDesc').textContent = '设置管理员账号，之后即可登录后台';
      $('#authHint').hidden = false;
      $('#authSubmit').textContent = '创建并登录';
    }
    await api('/api/admin/state');
    showAdmin();
  } catch {
    $('#authView').hidden = false;
    $('#adminView').hidden = true;
  }
}
$('#authForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const username = $('#authUser').value.trim();
  const password = $('#authPass').value;
  const submit = $('#authSubmit');
  submit.disabled = true;
  try {
    const isSetup = $('#authSubmit').textContent.includes('创建');
    await api(isSetup ? '/api/setup' : '/api/login', 'POST', { username, password });
    await showAdmin();
  } catch (err) {
    toast(err.message);
  } finally {
    submit.disabled = false;
  }
});
$('#logoutBtn').addEventListener('click', async () => {
  await api('/api/logout', 'POST');
  $('#adminView').hidden = true;
  $('#authView').hidden = false;
  $('#authPass').value = '';
});

async function showAdmin() {
  $('#authView').hidden = true;
  $('#adminView').hidden = false;
  await loadState();
}

// ---------- 数据加载 ----------
async function loadState() {
  try {
    STATE = await api('/api/admin/state');
    renderLinks(); renderSources(); renderLogs(); fillSettings();
  } catch (e) {
    if (e.message === '未登录') {
      $('#adminView').hidden = true; $('#authView').hidden = false;
    } else toast(e.message);
  }
}

// ---------- 导航管理 ----------
function renderLinks() {
  const list = STATE.links;
  $('#linksBody').innerHTML = list.length ? list.map((l) => `
    <tr>
      <td>${esc(l.name)}</td>
      <td>${esc(l.category)}</td>
      <td><span class="cell-url" title="${esc(l.url)}">${esc(l.url)}</span></td>
      <td>${l.url_internal ? `<span class="cell-url" title="${esc(l.url_internal)}">${esc(l.url_internal)}</span>` : '<span class="muted">—</span>'}</td>
      <td>${l.sort_order}</td>
      <td>${l.enabled ? '<span class="pill ok">启用</span>' : '<span class="pill off">停用</span>'}</td>
      <td>
        <button class="btn-mini" onclick='openLinkModal(${JSON.stringify(l).replace(/'/g, "&#39;")})'>编辑</button>
        <button class="btn-mini del" onclick="delItem('links',${l.id})">删除</button>
      </td>
    </tr>`).join('') : `<tr><td colspan="7" style="text-align:center;padding:30px;color:var(--sub)">暂无链接</td></tr>`;
}
function openLinkModal(link) {
  const f = $('#linkForm');
  f.reset();
  // hidden 输入的 .value 会改写 HTML 属性，reset() 清不掉；必须显式清空，否则新增会误走 PUT 覆盖旧导航
  f.elements.id.value = link ? link.id : '';
  $('#linkModalTitle').textContent = link ? '编辑链接' : '新增链接';
  if (link) {
    for (const k of ['id', 'category', 'name', 'url', 'url_internal', 'icon', 'description', 'sort_order']) {
      if (f.elements[k]) f.elements[k].value = link[k] ?? '';
    }
    f.elements.enabled.checked = !!link.enabled;
  } else {
    f.elements.sort_order.value = 0;
    f.elements.enabled.checked = true;
  }
  $('#linkModal').hidden = false;
}
$('#linkForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const f = new FormData(e.target);
  const body = {
    category: f.get('category'), name: f.get('name'), url: f.get('url'),
    url_internal: f.get('url_internal') || '',
    icon: f.get('icon'), description: f.get('description'),
    sort_order: Number(f.get('sort_order')) || 0, enabled: f.get('enabled') ? 1 : 0,
  };
  const id = f.get('id');
  try {
    await api(id ? `/api/admin/links/${id}` : '/api/admin/links', id ? 'PUT' : 'POST', body);
    closeModal('linkModal'); toast('已保存'); await loadState();
  } catch (err) { toast(err.message); }
});

// ---------- 数据源管理 ----------
function renderSources() {
  $('#sourcesBody').innerHTML = STATE.sources.length ? STATE.sources.map((s) => {
    let cfg = {}; try { cfg = JSON.parse(s.config || '{}'); } catch {}
    const cfgText = s.type === 'github' ? `${cfg.owner||''}/${cfg.repo||''}`
      : (cfg.url || cfg.pattern || '—');
    const status = s.last_status === 'ok' ? '<span class="pill ok">正常</span>'
      : s.last_status === 'error' ? `<span class="pill error" title="${esc(s.last_error||'')}">失败</span>`
      : '<span class="pill off">未抓取</span>';
    return `<tr>
      <td>${esc(s.name)}</td>
      <td><span class="pill type">${esc(s.type)}</span></td>
      <td>${s.kind === 'news' ? '资讯' : '更新'}</td>
      <td><span class="cell-url" title="${esc(cfgText)}">${esc(cfgText)}</span></td>
      <td class="muted">${esc(s.last_fetch_at || '—')}</td>
      <td>${s.enabled ? status : '<span class="pill off">停用</span>'}</td>
      <td>
        <button class="btn-mini" onclick="fetchOne(${s.id})">抓取</button>
        <button class="btn-mini" onclick='openSourceModal(${JSON.stringify(s).replace(/'/g, "&#39;")})'>编辑</button>
        <button class="btn-mini del" onclick="delItem('sources',${s.id})">删除</button>
      </td>
    </tr>`;
  }).join('') : `<tr><td colspan="7" style="text-align:center;padding:30px;color:var(--sub)">暂无数据源</td></tr>`;
}

function openSourceModal(source) {
  const f = $('#sourceForm');
  f.reset();
  f.elements.id.value = source ? source.id : '';
  $('#sourceModalTitle').textContent = source ? '编辑数据源' : '新增数据源';
  let cfg = {};
  if (source) {
    try { cfg = JSON.parse(source.config || '{}'); } catch {}
    for (const k of ['id', 'name', 'type', 'kind', 'url', 'owner', 'repo', 'model', 'dsm_major', 'lang', 'pattern', 'interval_hours', 'sort_order']) {
      if (f.elements[k] && cfg[k] !== undefined) f.elements[k].value = cfg[k];
      else if (f.elements[k] && source[k] !== undefined && ['id','name','type','kind','interval_hours','sort_order'].includes(k)) f.elements[k].value = source[k];
    }
    f.elements.enabled.checked = !!source.enabled;
  } else {
    f.elements.interval_hours.value = 6; f.elements.sort_order.value = 0;
    f.elements.enabled.checked = true;
  }
  toggleConditional();
  $('#sourceModal').hidden = false;
}
$('#sourceType').addEventListener('change', toggleConditional);
function toggleConditional() {
  const t = $('#sourceType').value;
  $('#cond-github').hidden = t !== 'github';
  $('#cond-synology').hidden = t !== 'synology';
  $('#cond-generic').hidden = t !== 'generic';
  $('#cond-url').hidden = (t === 'synology' || t === 'github');
  $('#sourceForm').elements.url.placeholder = t === 'rss' ? 'RSS Feed 地址' : '页面 URL（爱快/通用）';
}
$('#sourceForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const f = new FormData(e.target);
  const type = f.get('type');
  const config = {};
  for (const k of ['url', 'owner', 'repo', 'model', 'dsm_major', 'lang', 'pattern']) if (f.get(k)) config[k] = f.get(k);
  const body = {
    name: f.get('name'), type, kind: f.get('kind'), config: JSON.stringify(config),
    enabled: f.get('enabled') ? 1 : 0,
    interval_hours: Number(f.get('interval_hours')) || 6,
    sort_order: Number(f.get('sort_order')) || 0,
  };
  const id = f.get('id');
  try {
    await api(id ? `/api/admin/sources/${id}` : '/api/admin/sources', id ? 'PUT' : 'POST', body);
    closeModal('sourceModal'); toast('已保存'); await loadState();
  } catch (err) { toast(err.message); }
});

// ---------- OPML 导入 / 导出 ----------
function openOpmlModal() {
  $('#opmlFile').value = '';
  $('#opmlText').value = '';
  $('#opmlModal').hidden = false;
}
$('#opmlFile').addEventListener('change', async (e) => {
  const file = e.target.files[0];
  if (!file) return;
  try {
    const text = await file.text();
    $('#opmlText').value = text;
    toast(`已读取 ${file.name}`);
  } catch (err) { toast('读取文件失败：' + err.message); }
});
async function importOpml() {
  const xml = $('#opmlText').value.trim();
  if (!xml) { toast('请选择文件或粘贴 OPML 内容'); return; }
  const btn = $('#opmlImportBtn'); btn.disabled = true; btn.textContent = '导入中…';
  try {
    const r = await api('/api/admin/opml/import', 'POST', { xml });
    closeModal('opmlModal');
    await loadState();
    toast(`导入完成：新增 ${r.added} 个，重复跳过 ${r.skipped} 个`);
  } catch (err) { toast(err.message); }
  finally { btn.disabled = false; btn.textContent = '导入'; }
}
async function exportOpml() {
  try {
    const res = await fetch('/api/admin/opml/export');
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const blob = await res.blob();
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'navhub.opml';
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    toast('OPML 已导出');
  } catch (err) { toast('导出失败：' + err.message); }
}

async function fetchOne(id) {
  toast('正在抓取…');
  try {
    const r = await api('/api/admin/fetch', 'POST', { source_id: id });
    const item = r.report[0];
    toast(item ? `${item.name}: ${item.status === 'ok' ? `新增 ${item.inserted} 条` : item.error}` : '无启用的源');
    await loadState();
  } catch (e) { toast(e.message); }
}
$('#fetchAllBtn').addEventListener('click', async () => {
  const btn = $('#fetchAllBtn');
  // 分批抓取：源多时单次请求会超出 Worker 时长/子请求上限导致后面的源不抓。
  // 每批 20 个循环调用，前端显示进度，确保每个源都被抓到。
  const ids = STATE.sources.filter((s) => s.enabled).map((s) => s.id);
  if (!ids.length) { toast('没有启用的数据源'); return; }
  const BATCH = 20;
  btn.disabled = true;
  let ok = 0, err = 0;
  try {
    for (let i = 0; i < ids.length; i += BATCH) {
      btn.textContent = `抓取中 ${Math.min(i + BATCH, ids.length)}/${ids.length}`;
      const r = await api('/api/admin/fetch', 'POST', { ids: ids.slice(i, i + BATCH) });
      ok += r.report.filter((x) => x.status === 'ok').length;
      err += r.report.filter((x) => x.status === 'error').length;
      await loadState(); // 每批刷新，状态实时可见
    }
    toast(`完成：${ok} 成功${err ? ` / ${err} 失败` : ''}（共 ${ids.length} 个源）`);
  } catch (e) { toast('抓取中断：' + e.message); }
  finally { btn.disabled = false; btn.textContent = '↻ 抓取全部'; }
});

async function delItem(table, id) {
  if (!confirm('确定删除？此操作不可撤销。')) return;
  try { await api(`/api/admin/${table}/${id}`, 'DELETE'); toast('已删除'); await loadState(); }
  catch (e) { toast(e.message); }
}

// ---------- 日志 ----------
function renderLogs() {
  $('#logsList').innerHTML = STATE.logs.length ? STATE.logs.map((l) => `
    <div class="log-item">
      <span class="log-time">${esc(l.created_at)}</span>
      <span class="pill ${l.status}">${l.status === 'ok' ? '成功' : '失败'}</span>
      <span>${esc(l.source_name || '—')}</span>
      <span class="log-msg">${esc(l.message || '')}</span>
    </div>`).join('') : `<div class="log-empty">暂无抓取记录</div>`;
}
$('#clearLogsBtn').addEventListener('click', async () => {
  if (!confirm('确定清空所有抓取日志？')) return;
  try { await api('/api/admin/clear', 'POST', { table: 'fetch_logs' }); toast('已清空'); await loadState(); }
  catch (e) { toast(e.message); }
});
async function clearData(table) {
  if (!confirm(`确定清空${table === 'updates' ? '更新记录' : '资讯记录'}？`)) return;
  try { await api('/api/admin/clear', 'POST', { table }); toast('已清空'); await loadState(); }
  catch (e) { toast(e.message); }
}

// ---------- 设置 ----------
function fillSettings() {
  const f = $('#settingsForm');
  for (const [k, v] of Object.entries(STATE.settings)) if (f.elements[k]) f.elements[k].value = v;
}
$('#settingsForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const f = new FormData(e.target);
  const body = {};
  for (const k of ['site_title', 'site_desc', 'announcement', 'items_per_section', 'session_days']) {
    if (f.get(k) !== null) body[k] = f.get(k);
  }
  try { await api('/api/admin/settings', 'POST', body); toast('设置已保存'); await loadState(); }
  catch (err) { toast(err.message); }
});
$('#passwordForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const f = new FormData(e.target);
  if (f.get('new_password') !== f.get('confirm_password')) { toast('两次输入的新密码不一致'); return; }
  try {
    await api('/api/admin/password', 'POST', {
      current_password: f.get('current_password'), new_password: f.get('new_password'),
    });
    toast('密码已修改，请重新登录');
    e.target.reset();
    await api('/api/logout', 'POST');
    $('#adminView').hidden = true; $('#authView').hidden = false;
  } catch (err) { toast(err.message); }
});

// ---------- 导航切换 ----------
$$('.nav-item').forEach((b) => b.addEventListener('click', () => {
  $$('.nav-item').forEach((x) => x.classList.remove('active'));
  $$('.view').forEach((x) => x.classList.remove('active'));
  b.classList.add('active');
  $('#view-' + b.dataset.view).classList.add('active');
}));

function closeModal(id) { $('#' + id).hidden = true; }
$$('.modal').forEach((m) => m.addEventListener('click', (e) => { if (e.target === m) m.hidden = true; }));

checkAuth();
