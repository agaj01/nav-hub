// 部署前校验：确保关键文件存在、语法正确、配置没有被占位符污染
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const root = path.join(__dirname, '..');
const required = [
  'wrangler.toml', 'schema.sql', 'migration-20261218.sql',
  'src/index.js', 'src/auth.js', 'src/parsers.js',
  'public/index.html', 'public/app.js', 'public/style.css',
  'public/admin.html', 'public/admin.js', 'public/admin.css',
];
let failed = false;
for (const f of required) {
  if (!fs.existsSync(path.join(root, f))) {
    console.error('MISSING', f); failed = true;
  }
}

const toml = fs.readFileSync(path.join(root, 'wrangler.toml'), 'utf8');
if (/REPLACE_WITH|D1_DATABASE_ID/.test(toml)) {
  console.error('wrangler.toml still has placeholder database_id'); failed = true;
}
if (!/database_id\s*=\s*"f2d95cac-fe96-4f05-8e68-4ecd8d82f19e"/.test(toml)) {
  console.error('database_id mismatch'); failed = true;
}
if (!/custom_domain\s*=\s*true/.test(toml)) {
  console.error('custom domain route missing'); failed = true;
}

for (const f of ['src/index.js', 'src/auth.js', 'src/parsers.js', 'public/app.js', 'public/admin.js']) {
  try {
    execFileSync(process.execPath, ['--check', path.join(root, f)], { stdio: 'pipe' });
  } catch (e) {
    console.error('SYNTAX ERROR', f, e.stderr?.toString()); failed = true;
  }
}

if (failed) {
  console.error('\nPreflight FAILED');
  process.exit(1);
}
console.log('Preflight OK —', required.length, 'files checked, syntax valid');
