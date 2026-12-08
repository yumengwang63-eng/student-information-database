// 从已抓取的原始 HTML 中提取 /zhuanye/{benke|zhuanke|zhiben}/{专业名}.html 链接，写入 majors 待抓队列
// 用法：
//   node tools/discover_majors.js           dry-run，仅统计
//   node tools/discover_majors.js --write   写入 majors（INSERT OR IGNORE）
const fs = require('fs');
const path = require('path');
const { openDb } = require('../db/init');

const RAW_DIR = path.join(__dirname, '..', 'output', 'raw');
const write = process.argv.includes('--write');

const found = new Map(); // key = category/slug
const re = /href="\/zhuanye\/(benke|zhuanke|zhiben)\/([^"\/]+)\.html"/g;
for (const f of fs.readdirSync(RAW_DIR)) {
  if (!f.endsWith('.html')) continue;
  const html = fs.readFileSync(path.join(RAW_DIR, f), 'utf8');
  for (const m of html.matchAll(re)) {
    let name;
    try {
      name = decodeURIComponent(m[2]);
    } catch {
      name = m[2];
    }
    if (name.includes('\uFFFD')) continue; // 跳过编码损坏的链接
    found.set(`${m[1]}/${name}`, { category: m[1], slug: name });
  }
}

const db = openDb();
const existing = new Set(
  db.prepare('SELECT category, slug FROM majors').all().map((r) => `${r.category}/${r.slug}`)
);
const fresh = [...found.values()].filter((x) => !existing.has(`${x.category}/${x.slug}`));
const byCat = {};
for (const x of found.values()) byCat[x.category] = (byCat[x.category] || 0) + 1;
console.log(`discovered: ${found.size} (${Object.entries(byCat).map(([k, v]) => `${k}=${v}`).join(', ')})`);
console.log(`already in DB: ${found.size - fresh.length}, new: ${fresh.length}`);

if (write) {
  const ins = db.prepare('INSERT OR IGNORE INTO majors (category, slug, name, url) VALUES (?,?,?,?)');
  db.exec('BEGIN');
  for (const x of fresh) {
    ins.run(x.category, x.slug, x.slug, `https://www.dxsbb.com/zhuanye/${x.category}/${x.slug}.html`);
  }
  db.exec('COMMIT');
  console.log(`inserted: ${fresh.length}, pending total: ${db.prepare('SELECT COUNT(*) c FROM majors WHERE fetched_at IS NULL').get().c}`);
}
db.close();
