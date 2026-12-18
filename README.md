# NavHub — 私人导航与信息聚合站

基于 Cloudflare Workers + D1，前台公开只读，后台独立登录。无需 VPS、无需内网穿透。

## 当前线上状态（2026-12-18 部署）

- **域名**：https://agaj.info 和 https://www.agaj.info（均绑到 nav-hub，workers.dev 已关闭）
- **账户**：Jinglei1@msn.com (`f44f91bb44640d0565309ef3b8c0862e`)
- **D1**：`nav_hub_db` = `f2d95cac-fe96-4f05-8e68-4ecd8d82f19e`，已建 7 表 + 示例数据
- **管理员**：admin（首次初始化密码已设置；忘记可在后台改，或清 admins 表后走 /api/setup 重设）
- **Cron**：每 6 小时自动抓取
- 说明：本机 DNS 把裸域 `agaj.info` 污染到 119.29.29.29，直连失败；`www.agaj.info` 可直连。线上两者均正常。

## 功能

- **导航**：内/外网分组，按分类聚合，支持搜索与一键切换
- **更新追踪**：爱快固件、群晖 DSM、GitHub Releases、自定义站点（URL + 正则）
- **热点资讯**：任意 RSS 源聚合
- **后台**： `/admin` 登录后可增删改导航/数据源、手动抓取、查看日志、改站点信息与密码
- **鉴权**：单管理员，PBKDF2 密码哈希 + HMAC 签名 Cookie，不依赖 CF Access

## 目录结构

```
nav-hub/
├── wrangler.toml      # Worker 配置（D1 绑定 + Cron + 静态资源）
├── schema.sql         # D1 表结构
├── seed.sql           # 初始示例数据
├── src/
│   ├── index.js       # 路由 + API + 抓取调度
│   ├── auth.js        # 鉴权
│   └── parsers.js     # 四类数据源解析器
└── public/            # 前台 + 后台静态页面
```

## 部署步骤

> 本机 wrangler 未进 PATH，用全路径调用：
> `node "$HOME/.workbuddy/binaries/node/workspace/node_modules/wrangler/bin/wrangler.js" <命令>`
> 下文简写为 `wrangler`。

### 1. 创建 D1 数据库

```bash
wrangler d1 create nav_hub_db
```

把返回的 `database_id` 填进 `wrangler.toml` 的 `database_id` 字段。

### 2. 初始化表结构与示例数据

```bash
# 本地/远端分别执行
wrangler d1 execute nav_hub_db --local --file=./schema.sql
wrangler d1 execute nav_hub_db --local --file=./seed.sql

wrangler d1 execute nav_hub_db --remote --file=./schema.sql
wrangler d1 execute nav_hub_db --remote --file=./seed.sql
```

### 3. 设置会话密钥（必须）

```bash
wrangler secret put SESSION_SECRET
# 输入一个长随机字符串，例如 openssl rand -hex 32 的输出
```

不设置会退化成默认密钥，有伪造登录态的风险。**务必设置。**

### 4. 部署

```bash
wrangler deploy
```

### 5. 绑定自定义域名

在 CF Dashboard → Workers & Pages → nav-hub → Settings → Domains & Routes 添加域名（如 `nav.你的域名`）。
> 不要用 workers.dev —— 本机网络访问不了该域名。

### 6. 首次初始化

访问 `https://你的域名/admin`，首次会显示"首次初始化"页面，设置用户名（默认 admin）和密码。之后用该账号登录。

### 7. 手动触发首次抓取

登录后台 → 数据源 → 「抓取全部」。之后由 Cron（每 6 小时）自动抓取。

## 数据源配置说明

后台「数据源」→ 新增，按类型填写：

| 类型 | 必填字段 | 说明 |
|---|---|---|
| 爱快 `ikuai` | URL（可选） | 默认抓官方历史日志页，自动提取版本号与日期 |
| 群晖 `synology` | 机型 `model`（可选）、`dsm_major`（可选）、`lang`（可选） | 走官方 `findChangeLog` API（页面是 JS 渲染，静态 HTML 抓不到）；不填参数列出全部版本 |
| GitHub `github` | owner、repo | 如 `microsoft` / `vscode`，抓 Releases |
| RSS `rss` | URL | 任意 RSS/Atom Feed |
| 通用 `generic` | URL、正则、flags | 正则第 1 组为标题，第 2 组为日期 |

「类别」选**更新追踪**会进前台「更新追踪」页，选**热点资讯**会进「热点资讯」页。

## 安全说明

- 密码用 PBKDF2-SHA256（10 万次迭代）加盐哈希，数据库里不存明文。
- 登录态是 HMAC-SHA256 签名的 Cookie，`HttpOnly + Secure + SameSite=Lax`，无法被 JS 读取或篡改。
- 前台 API（`/api/bootstrap`）只读公开；所有写操作在服务端校验登录态。
- 建议：正式使用前设置 `SESSION_SECRET`；如需多一层保护，可在 CF 对整个站再加 Access，但不是必需。

## 本地开发

```bash
wrangler dev --local
```

本地模式下需先在 `.dev.vars` 写 `SESSION_SECRET=xxx`（可选，仅本地生效）。
Cron 在本地不会自动触发，用后台「抓取全部」手动跑。

## 排错

- **后台登录失败**：确认已执行 `/api/setup`（首次初始化），且 `SESSION_SECRET` 已设置并在部署后保持不变；改了密钥会让所有登录态失效。
- **抓取失败**：到「抓取日志」看具体错误。爱快/群晖页面结构变化时需调整 `parsers.js` 里的正则。
- **前台无数据**：先在后台手动抓取一次；确认数据源处于"启用"状态。
