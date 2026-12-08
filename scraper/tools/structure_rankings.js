// 排名/评估结果结构化：article_tables -> rankings
// 用法：node tools/structure_rankings.js [--write]
// 覆盖三类文章：
//   A 学科评估结果排名（学校名称+学科名称+评估结果）
//   B 首次XX专业学位评估结果排名（评估结果+院校名称）
//   C XX考研学校排名（学校名称+评选结果/评估结果）
// year：标题含“第X轮”记轮次数字，否则 0（未知）；rank/score 类数值榜单待样本补充
const { openDb, DB_PATH } = require('../db/init');
const Store = require('../db/store').Store;

const write = process.argv.includes('--write');
const db = openDb();
db.exec('PRAGMA busy_timeout = 15000;');

const norm = (s) => String(s == null ? '' : s).replace(/\s/g, '');
const GRADE_RE = /^(A\+|A-?|B\+|B-?|C\+|C-?)$/;

const CN_NUM = { 一: 1, 二: 2, 三: 3, 四: 4, 五: 5 };

function classify(title) {
  let m;
  if ((m = title.match(/第([一二三四五])轮学科评估/))) {
    return { system: '学科评估', year: CN_NUM[m[1]], board: null };
  }
  if ((m = title.match(/^(.+?)学科评估结果排名$/))) {
    return { system: '学科评估', year: 0, board: null };
  }
  if ((m = title.match(/^首次(.+?)专业学位评估结果排名$/))) {
    return { system: '专业学位评估', year: 0, board: m[1] };
  }
  if ((m = title.match(/^(.+?)考研学校排名$/))) {
    return { system: '考研学校排名', year: 0, board: m[1] };
  }
  return null;
}

function mapCols(header) {
  const col = (re) => header.findIndex((h) => re.test(h));
  return {
    school: col(/^学校名称$|^院校名称$|^单位名称$/),
    board: col(/^学科名称$|^一级学科名称$|^专业名称$/),
    grade: col(/^评估结果$|^评选结果$|^评估等级$/),
    rank: col(/^排名$|^名次$/),
    score: col(/^得分$|^总分$/),
  };
}

function parseTable(rows, cls) {
  let hi = -1;
  for (let i = 0; i < Math.min(rows.length, 3); i++) {
    const hs = rows[i].map(norm);
    if (hs.some((h) => /学校名称|院校名称|单位名称/.test(h))) {
      hi = i;
      break;
    }
  }
  if (hi < 0) return [];
  const header = rows[hi].map(norm);
  const map = mapCols(header);
  if (map.school < 0) return [];
  const out = [];
  for (const row of rows.slice(hi + 1)) {
    const school = norm(row[map.school]);
    if (!school) continue;
    const board = cls.board || (map.board >= 0 ? norm(row[map.board]) : '') || '主榜';
    const grade = map.grade >= 0 ? norm(row[map.grade]) : '';
    const rank = map.rank >= 0 ? Number(norm(row[map.rank])) || null : null;
    const score = map.score >= 0 ? Number(norm(row[map.score])) || null : null;
    out.push({
      board,
      school,
      rank,
      score,
      remark: grade || null,
    });
  }
  return out;
}

const arts = db
  .prepare(
    `SELECT a.article_id, a.title, a.url FROM articles a
     WHERE a.fetched_at IS NOT NULL
       AND (a.title LIKE '%评估结果排名%' OR a.title LIKE '%考研学校排名%' OR a.title LIKE '%学科评估%')
       AND EXISTS (SELECT 1 FROM article_tables t WHERE t.article_id = a.article_id)
     ORDER BY a.article_id`
  )
  .all();

const ins = db.prepare(
  `INSERT OR REPLACE INTO rankings
     (ranking_system, year, board_name, rank, school_name, score, remark,
      source_article_id, source_url, batch_id, extra_json)
   VALUES (?,?,?,?,?,?,?,?,?,?,?)`
);

let store = null;
let batchId = null;
if (write) {
  store = new Store(DB_PATH);
  batchId = store.startBatch('structure_rankings', {});
}

let nArts = 0;
let nRows = 0;
let dupKeys = 0;
const skipped = [];

db.exec('BEGIN');
try {
  for (const art of arts) {
    const cls = classify(art.title);
    if (!cls) {
      skipped.push(`${art.article_id} ${art.title} (类型无法识别)`);
      continue;
    }
    const tables = db
      .prepare('SELECT rows_json FROM article_tables WHERE article_id=? ORDER BY table_index')
      .all(art.article_id);
    let rowsThis = 0;
    const seen = new Set();
    for (const t of tables) {
      for (const p of parseTable(JSON.parse(t.rows_json), cls)) {
        const key = [cls.system, cls.year, p.board, p.school].join('|');
        if (seen.has(key)) {
          dupKeys++;
          continue;
        }
        seen.add(key);
        rowsThis++;
        if (write) {
          ins.run(cls.system, cls.year, p.board, p.rank, p.school, p.score, p.remark, art.article_id, art.url, batchId, null);
        }
      }
    }
    if (rowsThis > 0) {
      nArts++;
      nRows += rowsThis;
    } else {
      skipped.push(`${art.article_id} ${art.title} (表格无法识别)`);
    }
  }
  db.exec('COMMIT');
} catch (e) {
  db.exec('ROLLBACK');
  throw e;
}

if (store) {
  store.batchId = batchId;
  store.finishBatch('done', { articles: nArts, rows: nRows, skipped: skipped.length });
  store.close();
}

console.log(`articles matched: ${arts.length}, parsed: ${nArts}, rows: ${nRows}${write ? ' (WRITTEN)' : ' (dry-run)'}${dupKeys ? `, dup-keys: ${dupKeys}` : ''}`);
if (skipped.length) console.log('skipped:\n  ' + skipped.slice(0, 12).join('\n  '));
db.close();
