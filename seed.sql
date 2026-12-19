-- 初始数据（可直接在后台修改/删除）

INSERT OR IGNORE INTO settings (key, value) VALUES
  ('site_title', '私人导航'),
  ('site_desc', '导航 · 更新追踪 · 热点资讯'),
  ('announcement', ''),
  ('items_per_section', '12'),
  ('session_days', '7');

-- 示例数据源：爱快固件更新（下载页含 4.0/3.0/企业版版本号+日期）
INSERT INTO sources (name, type, kind, config, enabled, sort_order, interval_hours)
SELECT '爱快固件更新', 'ikuai', 'update',
  '{"url":"https://www.ikuai8.com/component/download"}',
  1, 10, 6
WHERE NOT EXISTS (SELECT 1 FROM sources WHERE name='爱快固件更新');

-- 示例数据源：群晖 DSM 发行说明
INSERT INTO sources (name, type, kind, config, enabled, sort_order, interval_hours)
SELECT '群晖 DSM 发行说明', 'synology', 'update',
  '{"lang":"zh-cn","model":"","dsm_major":""}',
  1, 20, 12
WHERE NOT EXISTS (SELECT 1 FROM sources WHERE name='群晖 DSM 发行说明');

-- 示例数据源：GitHub Releases（默认关闭，后台填入 owner/repo 后启用）
INSERT INTO sources (name, type, kind, config, enabled, sort_order, interval_hours)
SELECT 'GitHub Releases 示例', 'github', 'update',
  '{"owner":"microsoft","repo":"vscode"}',
  0, 30, 6
WHERE NOT EXISTS (SELECT 1 FROM sources WHERE name='GitHub Releases 示例');

-- 油价预测（团友网，单例快照）
INSERT INTO sources (name, type, kind, config, enabled, sort_order, interval_hours)
SELECT '油价预测（团友网）', 'oil', 'update',
  '{"url":"https://www.tuanyou.net/youjia/"}',
  1, 15, 6
WHERE NOT EXISTS (SELECT 1 FROM sources WHERE name='油价预测（团友网）');

-- 资讯源：均为实测可解析的 RSS/Atom（2026-12-18 验证有 item/entry）
INSERT INTO sources (name, type, kind, config, enabled, sort_order, interval_hours)
SELECT 'IT之家', 'rss', 'news', '{"url":"https://www.ithome.com/rss/"}', 1, 40, 3
WHERE NOT EXISTS (SELECT 1 FROM sources WHERE name='IT之家');
INSERT INTO sources (name, type, kind, config, enabled, sort_order, interval_hours)
SELECT 'Solidot', 'rss', 'news', '{"url":"https://www.solidot.org/index.rss"}', 1, 41, 3
WHERE NOT EXISTS (SELECT 1 FROM sources WHERE name='Solidot');
INSERT INTO sources (name, type, kind, config, enabled, sort_order, interval_hours)
SELECT 'InfoQ 中文', 'rss', 'news', '{"url":"https://www.infoq.cn/feed"}', 1, 42, 3
WHERE NOT EXISTS (SELECT 1 FROM sources WHERE name='InfoQ 中文');
INSERT INTO sources (name, type, kind, config, enabled, sort_order, interval_hours)
SELECT '开源中国', 'rss', 'news', '{"url":"https://www.oschina.net/news/rss"}', 1, 43, 3
WHERE NOT EXISTS (SELECT 1 FROM sources WHERE name='开源中国');
INSERT INTO sources (name, type, kind, config, enabled, sort_order, interval_hours)
SELECT '阮一峰周刊', 'rss', 'news', '{"url":"https://github.com/ruanyf/weekly/commits/master.atom"}', 0, 44, 24
WHERE NOT EXISTS (SELECT 1 FROM sources WHERE name='阮一峰周刊');
INSERT INTO sources (name, type, kind, config, enabled, sort_order, interval_hours)
SELECT '少数派', 'rss', 'news', '{"url":"https://sspai.com/feed"}', 0, 45, 3
WHERE NOT EXISTS (SELECT 1 FROM sources WHERE name='少数派');

-- 示例导航：一站双链（外网必填，内网可选）
-- 同一个站点：外网用公网域名，内网用局域网地址；切到内网时按 url_internal 跳转，为空则回退外网链接
INSERT INTO links (category, name, url, url_internal, icon, description, sort_order) VALUES
  ('路由与 NAS', '爱快路由', 'https://www.ikuai8.com', 'http://192.168.9.1', 'A', '官网 / 路由后台', 10),
  ('路由与 NAS', '群晖 DSM', 'https://www.synology.cn', 'http://192.168.1.100:5000', 'S', '官网 / NAS 管理界面', 20),
  ('云服务', 'Cloudflare Dashboard', 'https://dash.cloudflare.com', '', 'C', 'CF 控制台', 30),
  ('开发工具', 'GitHub', 'https://github.com', '', 'G', '代码托管', 40),
  ('开发工具', 'Wrangler Docs', 'https://developers.cloudflare.com/workers/', '', 'W', 'Workers 文档', 50);
