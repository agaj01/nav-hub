const $ = (s) => document.querySelector(s);
let DATA = { settings: {}, links: [], sources: [], updates: [], news: [] };
// 访问模式：external 用外网链接，internal 优先用内网链接（为空则回退外网）
let currentMode = localStorage.getItem('navhub-mode') === 'internal' ? 'internal' : 'external';
// 更新追踪未读提醒：只记录本机已读到的最大更新 id
const SEEN_KEY = 'navhub-updates-seen';
let lastSeenUpdateId = Number(localStorage.getItem(SEEN_KEY) || 0) || 0;

function esc(s = '') {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function safeUrl(u) {
  try {
    const x = new URL(u, location.href);
    return ['http:', 'https:'].includes(x.protocol) ? x.href : '#';
  } catch { return '#'; }
}

function fmtDate(d) {
  if (!d) return '';
  return d.length > 10 ? d.slice(0, 10) : d;
}

function toast(msg) {
  const t = $('#toast');
  t.textContent = msg;
  t.hidden = false;
  clearTimeout(toast._t);
  toast._t = setTimeout(() => { t.hidden = true; }, 2500);
}

// 主题
function initTheme() {
  const saved = localStorage.getItem('navhub-theme');
  const theme = saved || (window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
  document.documentElement.setAttribute('data-theme', theme);
}
$('#themeBtn').addEventListener('click', () => {
  const cur = document.documentElement.getAttribute('data-theme');
  const next = cur === 'dark' ? 'light' : 'dark';
  document.documentElement.setAttribute('data-theme', next);
  localStorage.setItem('navhub-theme', next);
});

// Tab 切换
document.querySelectorAll('.tab').forEach((btn) => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('.tab').forEach((b) => b.classList.remove('active'));
    document.querySelectorAll('.panel').forEach((p) => p.classList.remove('active'));
    btn.classList.add('active');
    $('#panel-' + btn.dataset.tab).classList.add('active');
    if (btn.dataset.tab === 'updates') markUpdatesRead();
  });
});

// 徽标只显示比上次已读 id 更新的条数
function refreshUpdateBadge() {
  const n = DATA.updates.filter((u) => Number(u.id) > lastSeenUpdateId).length;
  const badge = $('#updateBadge');
  badge.textContent = n ? String(n) : '';
  badge.style.display = n ? '' : 'none';
}
function markUpdatesRead() {
  const maxId = DATA.updates.reduce((m, u) => Math.max(m, Number(u.id) || 0), 0);
  if (maxId > lastSeenUpdateId) {
    lastSeenUpdateId = maxId;
    localStorage.setItem(SEEN_KEY, String(maxId));
  }
  refreshUpdateBadge();
}

// 内外网模式切换（全局开关，记忆到 localStorage）
function applyModeUI() {
  document.querySelectorAll('.mode-btn').forEach((b) => {
    b.classList.toggle('active', b.dataset.mode === currentMode);
  });
}
document.querySelectorAll('.mode-btn').forEach((btn) => {
  btn.addEventListener('click', () => {
    currentMode = btn.dataset.mode;
    localStorage.setItem('navhub-mode', currentMode);
    applyModeUI();
    renderLinks();
  });
});
applyModeUI();

function matchesQuery(text) {
  const q = $('#search').value.trim().toLowerCase();
  return !q || (text || '').toLowerCase().includes(q);
}

function renderLinks() {
  const groups = {};
  let switched = 0;
  DATA.links.forEach((l) => {
    if (!matchesQuery(`${l.name} ${l.description} ${l.category} ${l.url} ${l.url_internal || ''}`)) return;
    (groups[l.category] ||= []).push(l);
  });
  // 组内按点击次数降序；次数相同按后台排序值
  Object.values(groups).forEach((items) => items.sort((a, b) =>
    (b.clicks || 0) - (a.clicks || 0) || (a.sort_order || 0) - (b.sort_order || 0) || a.id - b.id));

  const isInternal = currentMode === 'internal';
  const internalCount = DATA.links.filter((l) => l.url_internal).length;
  switched = DATA.links.filter((l) => isInternal && l.url_internal).length;
  $('#modeHint').textContent = isInternal
    ? `已切换到内网链接：${switched} 个站点走内网地址${internalCount < DATA.links.length ? `，其余 ${DATA.links.length - switched} 个仍走外网` : ''}`
    : '当前使用外网链接';

  const container = $('#linkGroups');
  const keys = Object.keys(groups);
  if (!keys.length) {
    container.innerHTML = `<div class="empty"><div class="empty-icon">◇</div>没有匹配的导航项</div>`;
    return;
  }
  container.innerHTML = keys.map((category) => {
    const items = groups[category];
    return `<div class="link-group">
      <h3>${esc(category)}</h3>
      <div class="link-grid">
        ${items.map((l) => {
          const useInternal = isInternal && !!l.url_internal;
          const href = useInternal ? l.url_internal : l.url;
          return `
          <a class="link-card ${useInternal ? 'internal' : ''}" data-id="${l.id}" href="${esc(safeUrl(href))}" target="_blank" rel="noopener">
            <span class="link-icon">${esc((l.icon || l.name || '?').slice(0, 1).toUpperCase())}</span>
            <span class="link-info">
              <span class="link-name">${esc(l.name)}</span>
              <span class="link-desc">${esc(l.description || '')}</span>
            </span>
            ${useInternal ? '<span class="tag-internal">内网</span>' : ''}
          </a>`;
        }).join('')}
      </div>
    </div>`;
  }).join('');
}

function renderUpdates() {
  const list = DATA.updates
    .filter((u) => matchesQuery(`${u.title} ${u.summary}`))
    .sort((a, b) => (b.published_at || '').localeCompare(a.published_at || ''));
  const sourceMap = Object.fromEntries(DATA.sources.map((s) => [s.id, s.name]));
  refreshUpdateBadge();
  $('#updateMeta').textContent = `共 ${DATA.updates.length} 条`;
  const el = $('#updateList');
  if (!list.length) {
    el.innerHTML = `<div class="empty"><div class="empty-icon">↻</div>暂无更新记录，可在后台手动抓取一次</div>`;
    return;
  }
  // 单列列表；有内容时摘要放下方，无内容时不留空行
  el.innerHTML = list.map((u) => `
    <a class="update-row${u.summary ? '' : ' no-summary'}" href="${esc(safeUrl(u.url))}" target="_blank" rel="noopener">
      <span class="update-source">${esc(sourceMap[u.source_id] || '更新')}</span>
      <span class="update-title">${esc(u.title)}</span>
      ${u.summary ? `<span class="update-summary">${esc(u.summary)}</span>` : ''}
      <span class="update-dates">
        <span class="update-date"><em>发布</em>${esc(fmtDate(u.published_at))}</span>
      </span>
    </a>`).join('');
}

function renderNews() {
  const list = DATA.news.filter((n) => matchesQuery(`${n.title} ${n.summary}`));
  const sourceMap = Object.fromEntries(DATA.sources.map((s) => [s.id, s.name]));
  $('#newsMeta').textContent = `共 ${DATA.news.length} 条`;
  const el = $('#newsList');
  if (!list.length) {
    el.innerHTML = `<div class="empty"><div class="empty-icon">▤</div>暂无资讯，可在后台添加 RSS 数据源</div>`;
    return;
  }
  el.innerHTML = list.map((n) => `
    <a class="news-item" href="${esc(safeUrl(n.url))}" target="_blank" rel="noopener">
      <div class="news-title">${esc(n.title)}</div>
      <div class="news-meta"><span>${esc(sourceMap[n.source_id] || '资讯')}</span><span>${esc(fmtDate(n.published_at))}</span></div>
      ${n.summary ? `<div class="news-summary">${esc(n.summary)}</div>` : ''}
    </a>`).join('');
}

function renderOil() {
  const d = DATA.oil;
  const el = $('#oilCard');
  if (!d) {
    $('#oilMeta').textContent = '';
    el.innerHTML = `<div class="empty"><div class="empty-icon">◷</div>暂无油价预测数据，可在后台抓取一次</div>`;
    return;
  }
  $('#oilMeta').textContent = d.fetched_at ? `抓取于 ${d.fetched_at}` : '';
  const fields = [
    ['原油变化率', d.change_rate, String(d.change_rate || '').startsWith('-') ? 'down' : 'up'],
    ['下轮油价预测', d.prediction, d.direction],
    ['工作日', d.workday, ''],
    ['当前计算日', d.calc_date, ''],
    ['下次调价日', d.next_adjust_date, ''],
  ];
  el.innerHTML = `<div class="oil-wrap"><div class="oil-grid">${fields.map(([label, value, dir]) => `
    <div class="oil-cell"><span class="oil-label">${esc(label)}</span><strong class="oil-value ${esc(dir)}">${esc(value || '—')}</strong></div>`).join('')}</div>
    <div class="oil-foot">数据来源：<a href="${esc(safeUrl(d.source_url))}" target="_blank" rel="noopener">团友网 · 今日油价</a></div></div>`;
}

function renderAll() {
  renderLinks();
  renderUpdates();
  renderNews();
  renderOil();
  const times = DATA.sources.map((s) => s.last_fetch_at).filter(Boolean).sort();
  if (times.length) $('#fetchStatus').textContent = `最近抓取：${times[times.length - 1]}`;
}

$('#search').addEventListener('input', renderAll);

// 点击导航卡片时记录次数（不立即重排，避免页面跳动；下次刷新/搜索按新顺序）
$('#linkGroups').addEventListener('click', (e) => {
  const card = e.target.closest('.link-card');
  if (!card) return;
  const id = Number(card.dataset.id);
  if (!id) return;
  const link = DATA.links.find((l) => l.id === id);
  if (link) link.clicks = (link.clicks || 0) + 1;
  fetch('/api/click', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ id }),
    keepalive: true,
  }).catch(() => {});
});

async function bootstrap() {
  try {
    const res = await fetch('/api/bootstrap');
    const data = await res.json();
    if (!res.ok) throw new Error(data.error);
    DATA = data;
    const s = DATA.settings || {};
    document.title = s.site_title || '私人导航';
    $('#siteTitle').textContent = s.site_title || '私人导航';
    $('#siteDesc').textContent = s.site_desc || '';
    if (s.announcement) { $('#announcement').textContent = s.announcement; $('#announcement').hidden = false; }
    renderAll();
  } catch (e) {
    toast('加载失败：' + e.message);
  }
}

initTheme();
bootstrap();
