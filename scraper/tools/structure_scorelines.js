// 分数线/控制线结构化：article_tables -> score_lines
// 用法：node tools/structure_scorelines.js [--write]
// 目标文章：标题含“分数线”或“控制线”（如 2025年上海高考分数线一览表（本科））
// 启发式规则：
//   - 行内有 100-750 的分数单元格；文本部分提取批次/科类
//   - 单格文本行匹配批次词 → 作为后续行的当前批次（陕西式合并标题行）
//   - 宽表（≥2 个分数单元格且首列为批次标签）→ 按表头科类展开（山东艺术类）
const { openDb, DB_PATH } = require('../db/init');
const Store = require('../db/store').Store;

const write = process.argv.includes('--write');
const opt = (name) => {
  const a = process.argv.find((x) => x.startsWith(`--${name}=`));
  return a ? a.slice(name.length + 3) : null;
};
const onlyIds = opt('ids') ? new Set(opt('ids').split(',').map(Number)) : null;
const db = openDb();
db.exec('PRAGMA busy_timeout = 15000;');

const norm = (s) => String(s == null ? '' : s).replace(/[\s\u00a0\u2003]+/g, '');
const toNum = (s) => {
  const m = String(s || '').match(/(\d{2,3}(?:\.\d+)?)\s*分?/);
  if (!m) return null;
  const n = Number(m[1]);
  return n >= 100 && n <= 750 ? n : null;
};
const isScoreCell = (c) => toNum(norm(c)) != null && /^\d{2,3}(?:\.\d+)?\s*分?$/.test(norm(c));

const ART_TOKENS = ['艺术（文）', '艺术（理）', '艺术类', '体育类', '播音与主持类', '美术与设计类', '音乐类', '书法类', '舞蹈类', '戏曲类', '表（导）演类'];
const KELEI_TOKENS = ['普通类（历史）', '普通类（物理）', '普通类(历史)', '普通类(物理)', '普通类', '物理类', '历史类', '物理', '历史', '文科', '理科', '综合'];
const BATCH_RE = /(本科提前批|本科一批|本科二批|本科批|本科|专科提前批|专科批|专科|高职单招|高职|一段线|二段线|一段|二段|特殊类型招生控制线|特殊类型|提前批|国家专项计划|地方专项计划|专项计划|普通本科)/;
const STRIP_RE = /录取(最低)?控制分数线|录取控制分数线|控制分数线|投档最低控制分数线|最低控制分数线|分数线/g;

function cleanBatch(b) {
  if (!b) return b;
  return b.replace(/^普通本科$/, '本科').replace(/^普通专科$/, '专科');
}

function extractInfo(text, headerSubject) {
  const original = norm(text);
  let t = original.replace(STRIP_RE, '');
  let kelei = headerSubject || '';
  let art = '';
  const par = original.match(/[（(]([^）)]{2,8})[)）]/);
  if (par && [...ART_TOKENS, ...KELEI_TOKENS].includes(par[1])) {
    if (ART_TOKENS.includes(par[1])) art = par[1];
    else kelei = kelei || par[1];
  }
  for (const s of ART_TOKENS) {
    if (t.includes(s)) {
      art = art || s;
      t = t.replace(s, '');
    }
  }
  for (const s of KELEI_TOKENS) {
    if (t.includes(s)) {
      kelei = kelei || s;
      t = t.replace(s, '');
    }
  }
  const bm = t.match(BATCH_RE);
  const batch = cleanBatch(bm ? bm[1] : '');
  const remark = original.replace(STRIP_RE, '') || null;
  const subject = art ? `${art}(${kelei || '不分科类'})` : kelei || '不分科类';
  return { batch, subject, remark };
}

const YEAR_RE = /(\d{4})年?/;
const PROVINCE_RE = /(\d{4})年?\s*(.+?)高考/;

function parseTitle(title) {
  const pm = title.match(PROVINCE_RE);
  if (!pm) return null;
  return { year: Number(pm[1]), province: pm[2].trim().replace(/(艺术|体育)$/, '') };
}

// 无表格文章的摘要句提取：
//   “2025湖北高考分数线：首选物理本科426分、专科200分、特殊类型516分，首选历史本科442分…”
const KELEI_LIST = [
  ['普通类理科', '理科'], ['普通类文科', '文科'],
  ['首选物理', '物理'], ['首选历史', '历史'],
  ['历史科目组', '历史'], ['物理科目组', '物理'],
  ['历史学科组', '历史'], ['物理学科组', '物理'],
  ['物理类', '物理'], ['历史类', '历史'],
  ['理科', '理科'], ['文科', '文科'], ['物理', '物理'], ['历史', '历史'],
];
const TEXT_BATCH_RE = /(特殊类型招生控制线?|特殊类型|本科提前批|本科批|本科|专科提前批|专科批|专科|一本|二本|三段|二段|一段|高职单招|高职|提前批)/;

function parseSummary(text) {
  if (!text) return [];
  const cut = text.indexOf('以下是');
  const s = cut > 0 ? text.slice(0, cut) : text.slice(0, 500);
  const body = s.replace(/^\s*\d{4}.*?高考分数线\s*[：:]\s*/, '');
  const parts = body.split(/[、，,；;。]/).map((x) => x.trim()).filter(Boolean);
  let cur = null;
  let curBatch = null;
  const out = [];
  for (const part of parts) {
    let hit = null;
    for (const [raw, subj] of KELEI_LIST) {
      if (part.includes(raw)) {
        hit = { raw, subj };
        break;
      }
    }
    if (hit) cur = hit.subj;
    const m = part.match(/(\d{2,3})\s*分/);
    if (!m) continue;
    const score = Number(m[1]);
    if (score < 100 || score > 750) continue;
    let t = part;
    if (hit) t = t.replace(hit.raw, '');
    t = t.replace(/\d{2,3}\s*分/, '');
    const bm = t.match(TEXT_BATCH_RE);
    let batch = cleanBatch(bm ? bm[1] : '');
    if (batch) curBatch = batch;
    else batch = curBatch || '不分批次';
    const q = t.match(/([AB])类/);
    if (q) batch += q[0];
    out.push({ subject_category: cur || '不分科类', batch, score, remark: part, raw: part });
  }
  return out;
}

function parseTable(rows, ctx) {
  const out = [];
  // 找表头行（含分数/批次字样的行）
  let hi = -1;
  for (let i = 0; i < Math.min(rows.length, 3); i++) {
    const hs = rows[i].map(norm);
    if (hs.some((h) => /^(批次|分数线|分数|录取批次|年份|综合分)$/.test(h) || /批次.*分数线|分数线.*类别/.test(h))) {
      hi = i;
      break;
    }
  }
  let header = hi >= 0 ? rows[hi].map(norm) : [];
  const dataRows = hi >= 0 ? rows.slice(hi + 1) : rows;

  // A. 结构化长表：年份/省份/科类/批次/分数线 列齐全（可能含多年份行）
  const col = (re) => header.findIndex((h) => re.test(h));
  const yIdx = col(/^年份$/);
  const pIdx = col(/^省份$/);
  const sIdx = col(/^科类$/);
  const bIdx = col(/^批次$/);
  const fIdx = col(/^分数线$/);
  if (yIdx >= 0 && fIdx >= 0) {
    for (const row of dataRows) {
      const year = Number(norm(row[yIdx]));
      const score = toNum(row[fIdx]);
      if (!year || score == null) continue;
      out.push({
        year,
        province: pIdx >= 0 ? norm(row[pIdx]) : null,
        batch: bIdx >= 0 ? norm(row[bIdx]) || '不分批次' : '不分批次',
        subject_category: sIdx >= 0 ? norm(row[sIdx]) || '不分科类' : '不分科类',
        score,
        remark: null,
        raw: row.join(' | '),
      });
    }
    return out;
  }

  const headerSubject = header.find((h) => /科目|类$/.test(h) && !/批次|分数线|分数/.test(h)) || '';

  // B. 矩阵表：左上角斜线表头“批次/分数线/类别”，列=批次，行=科类（江西式）
  if (hi >= 0 && /批次.*分数线|分数线.*类别/.test(header[0] || '')) {
    const batches = header.slice(1);
    const labelSubject = (label) => {
      const t = norm(label);
      if (t.includes('历史')) return '历史';
      if (t.includes('物理')) return '物理';
      if (t.includes('文科')) return '文科';
      if (t.includes('理科')) return '理科';
      const m = t.match(/^(.+?类)/);
      if (m && !/^普通类/.test(m[1])) return m[1];
      if (t.includes('三校生')) return '三校生类';
      return '不分科类';
    };
    for (const rowRaw of dataRows) {
      const row = rowRaw.map(norm);
      const label = row[0];
      if (!label) continue;
      for (let ci = 1; ci < row.length; ci++) {
        const score = toNum(row[ci]);
        if (score == null) continue;
        out.push({
          batch: cleanBatch(batches[ci - 1]) || '不分批次',
          subject_category: labelSubject(label),
          score,
          remark: /[/／]/.test(row[ci]) ? row[ci] : null,
          raw: rowRaw.join(' | '),
        });
      }
    }
    return out;
  }

  let currentBatch = ctx.batch || '';
  for (const rowRaw of dataRows) {
    const row = rowRaw.map(norm);
    const scoreIdx = row.map((c, i) => (isScoreCell(c) ? i : -1)).filter((i) => i >= 0);
    const textCells = row.filter((c, i) => c && !scoreIdx.includes(i));
    const text = textCells.join(' ');

    if (!text) continue;

    // 纯文本行：可能是批次描述（陕西式），或分节标题
    if (!scoreIdx.length) {
      const bm = text.match(BATCH_RE);
      if (bm) currentBatch = bm[1];
      continue;
    }

    // 宽表：一行多个分数单元格（山东艺术类矩阵：行=批次，列=科类）
    if (scoreIdx.length >= 2 && header.length === row.length) {
      const rowBatch = text || currentBatch;
      scoreIdx.forEach((si) => {
        const subj = header[si] && !/分数/.test(header[si]) ? header[si] : '';
        out.push({
          batch: rowBatch || '不分批次',
          subject_category: subj || '不分科类',
          score: toNum(row[si]),
          remark: null,
          raw: rowRaw.join(' | '),
        });
      });
      continue;
    }

    const score = toNum(row[scoreIdx[0]]);
    if (score == null) continue;
    const info = extractInfo(text, headerSubject && hi >= 0 ? '' : '');
    if (header.some((h) => h.includes('综合分')) && info.subject === '不分科类') {
      info.subject = '艺术综合分';
    }
    // 单列“分数”表头文章（上海/山东）：文本即批次（上海有批次列表头时文本就是批次名）
    const isBatchList = hi >= 0 && /批次/.test(header[0]);
    const batchText = isBatchList ? extractInfo(text).batch || text : info.batch || currentBatch || '不分批次';
    out.push({
      batch: batchText,
      subject_category: info.subject || '不分科类',
      score,
      remark: info.remark,
      raw: rowRaw.join(' | '),
    });
  }
  return out;
}

const arts = db
  .prepare(
    `SELECT a.article_id, a.title, a.url, a.content_text FROM articles a
     WHERE a.fetched_at IS NOT NULL
       AND (a.title LIKE '%分数线一览%' OR a.title LIKE '%控制线%')
     ORDER BY a.article_id`
  )
  .all()
  .filter((a) => !onlyIds || onlyIds.has(a.article_id));

const ins = db.prepare(
  `INSERT OR REPLACE INTO score_lines
     (province, year, batch, subject_category, score, remark, source_article_id, source_url, batch_id, extra_json)
   VALUES (?,?,?,?,?,?,?,?,?,?)`
);

let store = null;
let batchId = null;
if (write) {
  store = new Store(DB_PATH);
  batchId = store.startBatch('structure_scorelines', {});
}

let nArts = 0;
let nRows = 0;
let dupKeys = 0;
const skipped = [];
const samples = [];
const dups = [];

db.exec('BEGIN');
try {
  for (const art of arts) {
    const meta = parseTitle(art.title);
    if (!meta) {
      skipped.push(`${art.article_id} ${art.title} (标题无法识别)`);
      continue;
    }
    const tables = db
      .prepare('SELECT rows_json FROM article_tables WHERE article_id=? ORDER BY table_index')
      .all(art.article_id);
    let rowsThis = 0;
    const seenKeys = new Set();
    const emit = (p) => {
      const year = p.year || meta.year;
      const province = p.province || meta.province;
      const key = [province, year, p.batch || '', p.subject_category || ''].join('|');
      if (seenKeys.has(key)) {
        dupKeys++;
        if (dups.length < 15) dups.push(`${art.article_id} ${key} score=${p.score}`);
        return;
      }
      seenKeys.add(key);
      rowsThis++;
      if (samples.length < 25) samples.push(`${art.title.slice(0, 24)} -> ${p.batch} | ${p.subject_category} | ${p.score}`);
      if (write) {
        ins.run(
          province,
          year,
          p.batch || '不分批次',
          p.subject_category || '不分科类',
          p.score,
          p.remark,
          art.article_id,
          art.url,
          batchId,
          JSON.stringify({ raw: p.raw })
        );
      }
    };
    if (tables.length) {
      for (const t of tables) {
        for (const p of parseTable(JSON.parse(t.rows_json), {})) emit(p);
      }
    } else if (!/艺术|体育/.test(art.title)) {
      for (const p of parseSummary(art.content_text)) emit(p);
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

console.log(`articles matched: ${arts.length}, parsed: ${nArts}, rows: ${nRows}${write ? ' (WRITTEN)' : ' (dry-run)'}${dupKeys ? `, dup-keys skipped: ${dupKeys}` : ''}`);
if (!write) console.log('samples:\n  ' + samples.join('\n  '));
if (!write && dups.length) console.log('dups:\n  ' + dups.join('\n  '));
if (skipped.length) console.log('skipped:\n  ' + skipped.slice(0, 15).join('\n  '));
db.close();
