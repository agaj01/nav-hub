-- 迁移 2026-12-18：
--   A) 导航从「内外网分组」改为「一站双链 + 全局开关」（只动 links）
--   B) 爱快源改抓下载页；补充实测可用的资讯 RSS 源

-- ===== A. 导航 =====
ALTER TABLE links ADD COLUMN url_internal TEXT DEFAULT '';
DELETE FROM links;
INSERT INTO links (category, name, url, url_internal, icon, description, sort_order) VALUES
  ('路由与 NAS', '爱快路由', 'https://www.ikuai8.com', 'http://192.168.9.1', 'A', '官网 / 路由后台', 10),
  ('路由与 NAS', '群晖 DSM', 'https://www.synology.cn', 'http://192.168.1.100:5000', 'S', '官网 / NAS 管理界面', 20),
  ('云服务', 'Cloudflare Dashboard', 'https://dash.cloudflare.com', '', 'C', 'CF 控制台', 30),
  ('开发工具', 'GitHub', 'https://github.com', '', 'G', '代码托管', 40),
  ('开发工具', 'Wrangler Docs', 'https://developers.cloudflare.com/workers/', '', 'W', 'Workers 文档', 50);

-- ===== B. 数据源 =====
-- 爱快改抓下载页（含 4.0）
UPDATE sources SET config='{"url":"https://www.ikuai8.com/component/download"}' WHERE type='ikuai';

-- 清掉旧的示例资讯源
DELETE FROM sources WHERE name='示例资讯 RSS';

-- 加入实测可解析的资讯源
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

-- news 表补 version 列（抓取逻辑统一写入该字段，旧库缺失会报 D1_ERROR）
ALTER TABLE news ADD COLUMN version TEXT DEFAULT '';
-- updates 表补 is_latest 列（每源只显示一条抓取时的首选项，如爱快 4.0）
ALTER TABLE updates ADD COLUMN is_latest INTEGER DEFAULT 0;

-- 清掉旧的更新/资讯数据，稍后重新抓取（避免旧记录混入）
DELETE FROM updates;
DELETE FROM news;
DELETE FROM fetch_logs;
