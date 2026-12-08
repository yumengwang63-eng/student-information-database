// 一分一段表结构化：article_tables -> one_score_one_rank
// 用法：node tools/structure_osr.js           # 试运行（只打印统计）
//       node tools/structure_osr.js --write   # 写库
// 识别：标题含“一分一段表”且有真表格（图片型自动跳过）；兼容各省多种表头：
//   - 双栏并排（山西：分数/本分人数/累计人数 ×2）
//   - 单栏（黑龙江 分段/分段人数/累计人数；内蒙古 分数/累计人数；广西 总分/人数/累计人数/名次）
//   - 宽表多科类（山东：分数段/全体/选考X… 两行复合表头，每科类一对本段/累计列）
const { openDb, DB_PATH } = require('../db/init');
const Store = require('../db/store').Store;

const write = process.argv.includes('--write');
const db = openDb();
db.exec('PRAGMA busy_timeout = 15000;');

const TITLE_RE = /(\d{4})年?\s*(.+?)高考一分一段表(?:\s*[（(]([^）)]+)[)）])?/;
const SCORE_HEAD_RE = /^(分数|分数段|分段|总分|成绩|投档分|档分|投档成绩)$/;
const CNT_HEAD_RE = /^(本段人数|分段人数|人数|本分数人数)$/;
const CUM_HEAD_RE = /^(累计人数|本分数及以上人数|累计)$/;

function parseTitle(title) {
  const m = title.match(TITLE_RE);
  if (!m) return null;
  return { year: Number(m[1]), province: m[2].trim(), subject: (m[3] || '').trim() || '不分科类' };
}

function parseScoreCell(s) {
  const t = String(s || '').replace(/[\s]/g, '');
  if (!t) return null;
  const over = t.match(/^(\d+)分?(?:以上|及以上)$/);
  if (over) return { score: Number(over[1]), remark: '分以上' };
  if (/^\d+$/.test(t)) return { score: Number(t), remark: null };
  return null;
}

function toInt(s) {
  const t = String(s || '').replace(/[,，\s]/g, '');
  return /^\d+$/.test(t) ? Number(t) : null;
}

const norm = (s) => String(s == null ? '' : s).replace(/\s/g, '');

// 返回 [{ subject?:string, score, remark, cnt, cum }]
function parseTable(rows) {
  // 表头行可能在第 0-3 行（前面可能有标题行/备注行）
  let hi = -1;
  for (let i = 0; i < Math.min(rows.length, 4); i++) {
    if (rows[i].some((c) => SCORE_HEAD_RE.test(norm(c)))) {
      hi = i;
      break;
    }
  }
  if (hi < 0) return [];
  const header = rows[hi].map(norm);
  const scoreCols = header.map((c, i) => (SCORE_HEAD_RE.test(c) ? i : -1)).filter((i) => i >= 0);
  const dataRows = rows.slice(hi + 1);
  const out = [];

  const hasWide = scoreCols.length === 1 && header.filter((c) => /选考|全体/.test(c)).length >= 2;

  if (hasWide) {
    // 复合表头：科类名从 1 开始，每个科类占 (本段人数, 累计人数) 两列
    const names = header.slice(1).filter((c) => c && !/人数|分数/.test(c));
    names.forEach((name, i) => {
      const cntIdx = 1 + 2 * i;
      const cumIdx = cntIdx + 1;
      for (const row of dataRows) {
        const sc = parseScoreCell(row[scoreCols[0]]);
        if (!sc) continue;
        out.push({
          subject: name === '全体' ? '不分科类' : name,
          score: sc.score,
          remark: sc.remark,
          cnt: toInt(row[cntIdx]),
          cum: toInt(row[cumIdx]),
        });
      }
    });
    return out;
  }

  // 常规块：每个“分数”列开启一个块（双栏表即两个块）
  for (const [bi, st] of scoreCols.entries()) {
    const end = bi + 1 < scoreCols.length ? scoreCols[bi + 1] : header.length;
    let cntIdx = -1;
    let cumIdx = -1;
    for (let i = st + 1; i < end; i++) {
      if (cntIdx < 0 && CNT_HEAD_RE.test(header[i])) cntIdx = i;
      else if (cumIdx < 0 && CUM_HEAD_RE.test(header[i])) cumIdx = i;
    }
    for (const row of dataRows) {
      const sc = parseScoreCell(row[st]);
      if (!sc) continue;
      out.push({
        subject: null,
        score: sc.score,
        remark: sc.remark,
        cnt: cntIdx >= 0 ? toInt(row[cntIdx]) : null,
        cum: cumIdx >= 0 ? toInt(row[cumIdx]) : null,
      });
    }
  }
  return out;
}

const arts = db
  .prepare(
    `SELECT a.article_id, a.title, a.url FROM articles a
     WHERE a.fetched_at IS NOT NULL AND a.title LIKE '%一分一段%'
       AND EXISTS (SELECT 1 FROM article_tables t WHERE t.article_id = a.article_id)
     ORDER BY a.article_id`
  )
  .all();

let nArts = 0;
let nRows = 0;
const skipped = [];
const ins = db.prepare(
  `INSERT OR REPLACE INTO one_score_one_rank
     (province, year, subject_category, batch, score, segment_count, cumulative_count, remark,
      source_article_id, source_url, batch_id)
   VALUES (?,?,?,?,?,?,?,?,?,?,?)`
);

let batchId = null;
let store = null;
if (write) {
  store = new Store(DB_PATH);
  batchId = store.startBatch('structure_osr', {});
}

db.exec('BEGIN');
try {
  for (const art of arts) {
    const meta = parseTitle(art.title);
    if (!meta) {
      skipped.push(`${art.article_id} ${art.title} (标题无法识别)`);
      continue;
    }
    const tables = db
      .prepare(`SELECT rows_json FROM article_tables WHERE article_id=? ORDER BY table_index`)
      .all(art.article_id);
    let rowsThis = 0;
    for (const t of tables) {
      const rows = JSON.parse(t.rows_json);
      for (const p of parseTable(rows)) {
        rowsThis++;
        if (write) {
          ins.run(
            meta.province,
            meta.year,
            p.subject || meta.subject,
            null,
            p.score,
            p.cnt,
            p.cum,
            p.remark,
            art.article_id,
            art.url,
            batchId
          );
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

console.log(`articles matched: ${arts.length}, parsed: ${nArts}, rows: ${nRows}${write ? ' (WRITTEN)' : ' (dry-run)'}`);
if (skipped.length) console.log('skipped:\n  ' + skipped.slice(0, 15).join('\n  '));
db.close();
