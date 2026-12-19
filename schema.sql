-- 私人导航与信息聚合站 D1 表结构

-- 导航链接：一个站点两个地址，靠全局开关切换
CREATE TABLE IF NOT EXISTS links (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  category TEXT NOT NULL DEFAULT '常用',
  name TEXT NOT NULL,
  url TEXT NOT NULL,              -- 外网链接（必填）
  url_internal TEXT DEFAULT '',   -- 内网链接（可选，为空则回退到外网链接）
  icon TEXT DEFAULT '',
  description TEXT DEFAULT '',
  sort_order INTEGER DEFAULT 0,
  clicks INTEGER NOT NULL DEFAULT 0, -- 点击次数（用于导航按点击频率排序）
  enabled INTEGER DEFAULT 1,
  created_at TEXT DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_links_sort ON links(sort_order);

-- 数据源（爱快/群晖/GitHub/RSS 通用）
CREATE TABLE IF NOT EXISTS sources (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  type TEXT NOT NULL,        -- ikuai | synology | github | rss | generic
  kind TEXT NOT NULL DEFAULT 'update',  -- update | news
  config TEXT NOT NULL DEFAULT '{}',    -- JSON：url / owner / repo / model 等
  enabled INTEGER DEFAULT 1,
  sort_order INTEGER DEFAULT 0,
  interval_hours INTEGER DEFAULT 6,
  last_fetch_at TEXT,
  last_status TEXT DEFAULT '',
  last_error TEXT DEFAULT '',
  created_at TEXT DEFAULT (datetime('now'))
);

-- 更新记录（软件版本）
CREATE TABLE IF NOT EXISTS updates (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  source_id INTEGER NOT NULL,
  title TEXT NOT NULL,
  version TEXT DEFAULT '',
  url TEXT DEFAULT '',
  summary TEXT DEFAULT '',
  published_at TEXT DEFAULT '',
  fetched_at TEXT DEFAULT (datetime('now')),
  is_latest INTEGER DEFAULT 0,
  fingerprint TEXT NOT NULL,
  UNIQUE(source_id, fingerprint)
);
CREATE INDEX IF NOT EXISTS idx_updates_latest ON updates(source_id, is_latest);

-- 新闻/资讯
CREATE TABLE IF NOT EXISTS news (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  source_id INTEGER NOT NULL,
  title TEXT NOT NULL,
  version TEXT DEFAULT '',
  url TEXT DEFAULT '',
  summary TEXT DEFAULT '',
  published_at TEXT DEFAULT '',
  fetched_at TEXT DEFAULT (datetime('now')),
  fingerprint TEXT NOT NULL,
  UNIQUE(source_id, fingerprint)
);
CREATE INDEX IF NOT EXISTS idx_news_time ON news(published_at DESC);

-- 站点设置（键值对）
CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

-- 管理员（单管理员，密码 PBKDF2 哈希）
CREATE TABLE IF NOT EXISTS admins (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  username TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  salt TEXT NOT NULL,
  created_at TEXT DEFAULT (datetime('now'))
);

-- 油价预测快照（单例，每次抓取覆盖）
CREATE TABLE IF NOT EXISTS oil_forecast (
  id INTEGER PRIMARY KEY CHECK (id=1),
  change_rate TEXT DEFAULT '',
  prediction TEXT DEFAULT '',
  direction TEXT DEFAULT '',      -- up | down | flat
  workday TEXT DEFAULT '',
  calc_date TEXT DEFAULT '',
  next_adjust_date TEXT DEFAULT '',
  source_url TEXT DEFAULT '',
  source_id INTEGER,
  fetched_at TEXT
);

-- 抓取日志
CREATE TABLE IF NOT EXISTS fetch_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  source_id INTEGER,
  source_name TEXT DEFAULT '',
  status TEXT NOT NULL,      -- ok | error
  message TEXT DEFAULT '',
  item_count INTEGER DEFAULT 0,
  created_at TEXT DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_logs_time ON fetch_logs(created_at DESC);
