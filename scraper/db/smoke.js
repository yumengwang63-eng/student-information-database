const os = require('os');
const path = require('path');
const fs = require('fs');
const { openDb, applySchema } = require('./init');

const dbPath = path.join(os.tmpdir(), `dxsbb-smoke-${Date.now()}.db`);
const db = openDb(dbPath);
let failures = 0;
const check = (name, fn) => {
  try {
    fn();
    console.log(`  PASS  ${name}`);
  } catch (e) {
    failures++;
    console.log(`  FAIL  ${name}: ${e.message}`);
  }
};

const assert = (cond, msg) => {
  if (!cond) throw new Error(msg || 'assertion failed');
};

console.log(`smoke db: ${dbPath}`);
applySchema(db);
check('schema applies + seed', () => {
  const ch = db.prepare('SELECT COUNT(*) AS n FROM channels').get().n;
  const md = db.prepare('SELECT COUNT(*) AS n FROM module_dict').get().n;
  assert(ch === 3, `channels=${ch}`);
  assert(md >= 27, `module_dict=${md}`);
});

check('FTS5 trigram available', () => {
  const fts = db.prepare("SELECT sqlite_compileoption_used('ENABLE_FTS5') AS v").get();
  // compile option may be off if FTS5 is built-in default; check via sqlite_master instead
  const row = db.prepare("SELECT name FROM sqlite_master WHERE name='articles_fts'").get();
  assert(row, 'articles_fts missing');
});

check('article insert triggers FTS sync', () => {
  db.prepare(
    `INSERT INTO crawl_batches (batch_type, started_at, status) VALUES ('smoke', '2026-12-07T00:00:00Z', 'running')`
  ).run();
  db.prepare(
    `INSERT INTO articles (article_id, url, title, content_text, first_batch_id, last_batch_id, fetched_at)
     VALUES (1, 'https://www.dxsbb.com/news/1.html', '测试文章标题', '这是一篇关于高考分数线查询的测试正文内容。', 1, 1, '2026-12-07T00:00:00Z')`
  ).run();
  const hit = db.prepare(`SELECT rowid FROM articles_fts WHERE articles_fts MATCH '分数线'`).all();
  assert(hit.length === 1 && hit[0].rowid === 1, `fts hit=${JSON.stringify(hit)}`);
});

check('FTS update sync', () => {
  db.prepare(`UPDATE articles SET content_text = '更新后的正文，考研国家线分析。' WHERE article_id = 1`).run();
  const old = db.prepare(`SELECT rowid FROM articles_fts WHERE articles_fts MATCH '分数线'`).all();
  const neu = db.prepare(`SELECT rowid FROM articles_fts WHERE articles_fts MATCH '国家线'`).all();
  assert(old.length === 0, 'old term still matches');
  assert(neu.length === 1, 'new term missing');
});

check('numeric upsert (score_lines natural key)', () => {
  const ins = db.prepare(
    `INSERT INTO score_lines (province, year, batch, subject_category, score, source_article_id, batch_id)
     VALUES ('湖北', 2026, '本科批', '物理类', 480, 1, 1)
     ON CONFLICT (province, year, batch, subject_category) DO UPDATE SET score = excluded.score, batch_id = excluded.batch_id`
  );
  ins.run();
  ins.run();
  const rows = db.prepare(`SELECT score FROM score_lines WHERE province='湖北'`).all();
  assert(rows.length === 1, `rows=${rows.length}`);
});

check('numeric upsert (cutoffs expression unique index)', () => {
  const ins = db.prepare(
    `INSERT INTO cutoffs (province, year, batch, subject_category, school_name, min_score, batch_id)
     VALUES ('湖北', 2026, '本科批', '物理类', '武汉大学', 640, 1)
     ON CONFLICT (province, year, batch, subject_category, school_name, COALESCE(major_name,''))
     DO UPDATE SET min_score = excluded.min_score, batch_id = excluded.batch_id`
  );
  ins.run();
  db.prepare(
    `INSERT INTO cutoffs (province, year, batch, subject_category, school_name, min_score, batch_id)
     VALUES ('湖北', 2026, '本科批', '物理类', '武汉大学', 645, 1)
     ON CONFLICT (province, year, batch, subject_category, school_name, COALESCE(major_name,''))
     DO UPDATE SET min_score = excluded.min_score, batch_id = excluded.batch_id`
  ).run();
  const rows = db.prepare(`SELECT min_score FROM cutoffs WHERE school_name='武汉大学'`).all();
  assert(rows.length === 1 && rows[0].min_score === 645, `rows=${JSON.stringify(rows)}`);
});

check('school + module long table', () => {
  db.prepare(
    `INSERT INTO schools (school_id, name, url, province, city, is_985, first_batch_id, last_batch_id)
     VALUES ('wuhan', '武汉大学', 'https://www.dxsbb.com/school/wuhan.html', '湖北', '武汉', 1, 1, 1)`
  ).run();
  db.prepare(
    `INSERT INTO school_modules (school_id, module_code, value_text, batch_id)
     VALUES ('wuhan', 'intro', '武汉大学是...', 1)
     ON CONFLICT (school_id, module_code) DO UPDATE SET value_text = excluded.value_text`
  ).run();
  const n = db.prepare(`SELECT COUNT(*) AS n FROM school_modules WHERE school_id='wuhan'`).get().n;
  assert(n === 1, `n=${n}`);
});

check('foreign key enforcement', () => {
  let threw = false;
  try {
    db.prepare(`INSERT INTO school_modules (school_id, module_code, batch_id) VALUES ('nope', 'intro', 1)`).run();
  } catch {
    threw = true;
  }
  assert(threw, 'FK not enforced');
});

db.close();
fs.rmSync(dbPath, { force: true });
fs.rmSync(dbPath + '-wal', { force: true });
fs.rmSync(dbPath + '-shm', { force: true });

console.log(failures ? `\nSMOKE FAILED: ${failures} check(s)` : '\nSMOKE OK: all checks passed');
process.exit(failures ? 1 : 0);
