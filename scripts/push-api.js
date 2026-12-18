// 通过 GitHub Git Data API 推送本地文件（绕过本机 git https 代理问题）
// 用法：node scripts/push-api.js
// token 从 `gh auth token` 读取，不落盘、不进参数
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const OWNER = 'agaj01';
const REPO = 'nav-hub';
const BRANCH = 'main';
const root = path.join(__dirname, '..');

const token = execFileSync('C:/Program Files/GitHub CLI/gh.exe', ['auth', 'token'], { encoding: 'utf8' }).trim();
const GH = 'https://api.github.com';

async function api(method, urlPath, body) {
  const res = await fetch(GH + urlPath, {
    method,
    headers: {
      Authorization: 'Bearer ' + token,
      Accept: 'application/vnd.github+json',
      'User-Agent': 'nav-hub-push',
      ...(body ? { 'Content-Type': 'application/json' } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let data;
  try { data = JSON.parse(text); } catch { data = text; }
  if (!res.ok) throw new Error(`${method} ${urlPath} -> ${res.status}: ${JSON.stringify(data).slice(0, 500)}`);
  return data;
}

// 要推送的文件（相对路径）
const files = [
  '.gitignore', 'README.md', 'migration-20261218.sql', 'package.json',
  'public/admin.css', 'public/admin.html', 'public/admin.js',
  'public/app.js', 'public/index.html', 'public/style.css',
  'schema.sql', 'scripts/preflight.js', 'scripts/push-api.js',
  'seed.sql', 'src/auth.js', 'src/index.js', 'src/parsers.js', 'wrangler.toml',
];

(async () => {
  // 0) 空仓库无法用 Git Data API，先用 contents API 建一个初始文件
  try {
    const ref = await api('GET', `/repos/${OWNER}/${REPO}/git/ref/heads/${BRANCH}`);
    console.log('repo initialized, ref', ref.object.sha.slice(0, 8));
  } catch {
    console.log('empty repo -> creating initial commit via contents API');
    await api('PUT', `/repos/${OWNER}/${REPO}/contents/README.md`, {
      message: 'init',
      content: Buffer.from('# nav-hub\n').toString('base64'),
      branch: BRANCH,
    });
  }

  // 1) 上传 blobs
  const tree = [];
  for (const f of files) {
    const content = fs.readFileSync(path.join(root, f));
    // 用 base64 避免中文/编码问题
    const blob = await api('POST', `/repos/${OWNER}/${REPO}/git/blobs`, {
      content: content.toString('base64'), encoding: 'base64',
    });
    tree.push({ path: f, mode: '100644', type: 'blob', sha: blob.sha });
    console.log('blob', f, blob.sha.slice(0, 8));
  }

  // 2) 获取 base commit（空仓库则没有）
  let parent = null;
  try {
    const ref = await api('GET', `/repos/${OWNER}/${REPO}/git/ref/heads/${BRANCH}`);
    parent = ref.object.sha;
    console.log('base commit', parent.slice(0, 8));
  } catch {
    console.log('no base commit (empty repo)');
  }

  let baseTree = null;
  if (parent) {
    const commit = await api('GET', `/repos/${OWNER}/${REPO}/git/commits/${parent}`);
    baseTree = commit.tree.sha;
  }

  // 3) 创建 tree
  const newTree = await api('POST', `/repos/${OWNER}/${REPO}/git/trees`, {
    base_tree: baseTree || undefined,
    tree,
  });
  console.log('tree', newTree.sha.slice(0, 8));

  // 4) 创建 commit
  const commit = await api('POST', `/repos/${OWNER}/${REPO}/git/commits`, {
    message: process.env.COMMIT_MSG || 'Update: dual-link nav, 4.0 parser, RSS sources, auto-deploy docs',
    tree: newTree.sha,
    parents: parent ? [parent] : [],
  });
  console.log('commit', commit.sha.slice(0, 8));

  // 5) 更新 ref（空仓库用 create）
  if (parent) {
    await api('PATCH', `/repos/${OWNER}/${REPO}/git/refs/heads/${BRANCH}`, { sha: commit.sha, force: false });
  } else {
    await api('POST', `/repos/${OWNER}/${REPO}/git/refs`, { ref: `refs/heads/${BRANCH}`, sha: commit.sha });
  }
  console.log('DONE -> https://github.com/' + OWNER + '/' + REPO);
})().catch((e) => { console.error('FAILED:', e.message); process.exit(1); });
