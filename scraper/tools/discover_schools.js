// 从已抓取的原始 HTML 中提取 /school/{校名}.html 链接，写入 schools 待抓队列
// 用法：
//   node tools/discover_schools.js           dry-run，仅统计
//   node tools/discover_schools.js --write   写入（school_id 主键，INSERT OR IGNORE）
const fs = require('fs');
const path = require('path');
const { openDb } = require('../db/init');

const RAW_DIR = path.join(__dirname, '..', 'output', 'raw');
const write = process.argv.includes('--write');

const found = new Set();
const re = /href="\/school\/([^"\/]+)\.html"/g;
for (const f of fs.readdirSync(RAW_DIR)) {
  if (!f.endsWith('.html')) continue;
  const html = fs.readFileSync(path.join(RAW_DIR, f), 'utf8');
  for (const m of html.matchAll(re)) {
    let name;
    try {
      name = decodeURIComponent(m[1]);
    } catch {
      name = m[1];
    }
    if (name.includes('\uFFFD')) continue; // 跳过编码损坏的链接
    found.add(name);
  }
}

const db = openDb();
const existing = new Set(db.prepare('SELECT school_id FROM schools').all().map((r) => r.school_id));
const fresh = [...found].filter((n) => !existing.has(n));
console.log(`discovered: ${found.size}, already in DB: ${found.size - fresh.length}, new: ${fresh.length}`);

if (write) {
  const ins = db.prepare('INSERT OR IGNORE INTO schools (school_id, name, url) VALUES (?,?,?)');
  db.exec('BEGIN');
  for (const n of fresh) ins.run(n, n, `https://www.dxsbb.com/school/${n}.html`);
  db.exec('COMMIT');
  console.log(`inserted: ${fresh.length}, pending total: ${db.prepare('SELECT COUNT(*) c FROM schools WHERE fetched_at IS NULL').get().c}`);
}
db.close();
