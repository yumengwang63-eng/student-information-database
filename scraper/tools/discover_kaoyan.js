// 从已抓取的原始 HTML 中提取 /kaoyan/{校名}.html 链接，写入 kaoyan_schools 待抓队列
// 用法：
//   node tools/discover_kaoyan.js           dry-run，仅统计
//   node tools/discover_kaoyan.js --write   写入（url 唯一，INSERT OR IGNORE）
const fs = require('fs');
const path = require('path');
const { openDb } = require('../db/init');

const RAW_DIR = path.join(__dirname, '..', 'output', 'raw');
const write = process.argv.includes('--write');

const found = new Set();
const re = /href="\/kaoyan\/([^"\/]+)\.html"/g;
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
const existing = new Set(db.prepare('SELECT url FROM kaoyan_schools').all().map((r) => r.url));
const fresh = [...found].filter((n) => !existing.has(`https://www.dxsbb.com/kaoyan/${n}.html`));
console.log(`discovered: ${found.size}, already in DB: ${found.size - fresh.length}, new: ${fresh.length}`);

if (write) {
  const ins = db.prepare('INSERT OR IGNORE INTO kaoyan_schools (name, url) VALUES (?,?)');
  db.exec('BEGIN');
  for (const n of fresh) ins.run(n, `https://www.dxsbb.com/kaoyan/${n}.html`);
  db.exec('COMMIT');
  console.log(`inserted: ${fresh.length}, pending total: ${db.prepare('SELECT COUNT(*) c FROM kaoyan_schools WHERE fetched_at IS NULL').get().c}`);
}
db.close();
