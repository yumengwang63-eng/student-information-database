// 投档线结构化：article_tables -> cutoffs
// 用法：node tools/structure_cutoffs.js           # 试运行
//       node tools/structure_cutoffs.js --write   # 写库
// 兼容列名：
//   院校名称(学校名称)、院校代码/学校代号、专业组代码+名称、专业代码/代号+名称、
//   总分/投档分/投档线/分数线、位次/名次、备注、科类
//   上海式“院校专业组名称”含 (xx) 的从中拆出校名
const { openDb, DB_PATH } = require('../db/init');
const Store = require('../db/store').Store;

const write = process.argv.includes('--write');
const db = openDb();
db.exec('PRAGMA busy_timeout = 15000;');

const norm = (s) => String(s == null ? '' : s).replace(/\s/g, '');
const toNum = (s) => {
  const t = String(s || '').replace(/[,，\s]/g, '');
  const m = t.match(/^(\d+(?:\.\d+)?)/);
  return m ? Number(m[1]) : null;
};
const toInt = (s) => {
  const n = toNum(s);
  return n != null && Number.isInteger(n) ? n : n != null ? Math.round(n) : null;
};

const BATCH_WORDS = '常规批|本科|专科|高职|一段|二段|三段|提前批|提前|地方专项|普通类|艺术|体育|单招|高本贯通|专升本'; // 精度优先，靠标题正则

function parseTitle(title) {
  // 例：2025年北京本科投档分数线 / 2025年浙江二段投档分数线 / 2025上海本科普通批投档分数线
  const m = title.match(new RegExp(`(\\d{4})年?\\s*(.+?)(${BATCH_WORDS})?投档`));
  if (!m) return null;
  return { year: Number(m[1]), province: m[2].trim(), batch: (m[3] || '普通批').trim() };
}

const COLS = {
  school: /^(院校名称|学校名称|招生院校)$/,
  schoolCode: /^(院校代码|学校代码|学校代号|院校代号)$/,
  groupCode: /^(专业组代码|专业组代号)$/,
  groupName: /^(专业组名称)$/,
  majorCode: /^(专业代码|专业代号|专业编号)$/,
  majorName: /^(专业名称|招生专业)$/,
  score: /^(总分|投档分|投档线|分数线|投档分数线|最低分|投档最低分|最低投档分|投档分数)$/,
  rank: /^(位次|最低位次|名次|最低名次)$/,
  remark: /^(备注)$/,
  subject: /^(科类|科类名称|选科|选考科目)$/,
  combo: /^(院校专业组名称|院校专业组代码)$/,
  schoolGroupCombined: /^院校、专业组/,
  schoolCombined: /^院校(代码|代号)及名称$/,
  majorCombined: /^专业(代码|代号)及名称$/,
  level: /^层次$/,
};

function mapHeader(header) {
  const map = {};
  header.forEach((raw, i) => {
    const h = norm(raw);
    for (const [k, re] of Object.entries(COLS)) {
      if (!(k in map) && re.test(h)) map[k] = i;
    }
  });
  return map;
}

// "A422山东大学" / "03哲学类" -> { code, name }
function splitCodeName(s) {
  const t = norm(s);
  const m = t.match(/^([A-Za-z]{0,3}\d{1,5})([\u4e00-\u9fa5(（].*)$/);
  return m ? { code: m[1], name: m[2] } : { code: null, name: t };
}

function parseTable(rows, meta, fallbackSubject) {
  let hi = -1;
  for (let i = 0; i < Math.min(rows.length, 5); i++) {
    const hs = rows[i].map(norm);
    if (
      hs.some(
        (h) =>
          COLS.school.test(h) ||
          COLS.combo.test(h) ||
          COLS.schoolCombined.test(h) ||
          COLS.schoolGroupCombined.test(h) ||
          /^(院校|学校)$/.test(h)
      )
    ) {
      hi = i;
      break;
    }
  }
  if (hi < 0) return [];
  let header = rows[hi].map(norm);
  // 合并表头错位修复：表头“院校/专业”各占 2 列（代码+名称）而解析后只剩 1 个标签时补列
  const dataWidth = rows[hi + 1] ? rows[hi + 1].length : header.length;
  if (dataWidth > header.length) {
    const need = dataWidth - header.length;
    let expanded = 0;
    header = header.flatMap((h) => {
      if (expanded < need && /^(院校|学校|专业)$/.test(h)) {
        expanded++;
        return [`${h}代码`, `${h}名称`];
      }
      return [h];
    });
  }
  const map = mapHeader(header);
  // 分表批次：如“征求志愿投档线”与平行志愿同文时区分批次
  const titleRow = rows.slice(0, hi).map((r) => r.map(norm).join('')).join('');
  const batch = meta.batch + (titleRow.includes('征求志愿') ? '征求志愿' : '');
  const hasComboOnly = map.school == null && map.schoolCombined == null && map.schoolGroupCombined == null && map.combo != null;
  const out = [];
  for (const row of rows.slice(hi + 1)) {
    let schoolName = map.school != null ? norm(row[map.school]) : '';
    let schoolCode = map.schoolCode != null ? norm(row[map.schoolCode]) : '';
    let groupLabel = '';
    let majorCode = map.majorCode != null ? norm(row[map.majorCode]) : '';
    let majorName = map.majorName != null ? norm(row[map.majorName]) : '';
    if (map.schoolGroupCombined != null) {
      // 江苏式：陆军工程大学06专业组(不限)
      const cell = norm(row[map.schoolGroupCombined]);
      const mm = cell.match(/^(.+?)(\d{2,3}专业组[（(].*[)）]?)$/);
      if (mm) {
        schoolName = schoolName || mm[1];
        groupLabel = mm[2];
      } else {
        schoolName = schoolName || cell;
      }
    }
    if (map.schoolCombined != null) {
      const sc = splitCodeName(row[map.schoolCombined]);
      schoolCode = schoolCode || sc.code || '';
      schoolName = schoolName || sc.name;
    }
    if (map.majorCombined != null) {
      const mc = splitCodeName(row[map.majorCombined]);
      majorCode = majorCode || mc.code || '';
      majorName = majorName || mc.name;
    }
    if (map.groupName != null || map.groupCode != null) {
      const gc = map.groupCode != null ? norm(row[map.groupCode]) : '';
      const gn = map.groupName != null ? norm(row[map.groupName]) : '';
      groupLabel = [gc, gn].filter(Boolean).join(' ');
    }
    if (hasComboOnly) {
      // 上海式：院校专业组名称如 复旦大学(01)
      const combo = norm(row[map.combo]);
      const mm = combo.match(/^(.+?)[（(](\d+)[)）]$/);
      if (mm) {
        schoolName = schoolName || mm[1];
        groupLabel = `组${mm[2]}`;
      } else {
        schoolName = schoolName || combo;
      }
    }
    const fullMajor = [groupLabel, [majorCode, majorName].filter(Boolean).join('')].filter(Boolean).join(' / ') || null;
    const scoreRaw = map.score != null ? norm(row[map.score]) : '';
    const minScore = toNum(scoreRaw);
    const minRank = map.rank != null ? toInt(row[map.rank]) : null;
    if (!schoolName || (minScore == null && minRank == null)) continue;
    const remark = [
      map.remark != null ? norm(row[map.remark]) : '',
      /及以上|以上/.test(scoreRaw) ? scoreRaw : '',
    ]
      .filter(Boolean)
      .join('；');
    const subject = map.subject != null ? norm(row[map.subject]) : fallbackSubject;
    out.push({
      batch,
      subject_category: subject || '不分科类',
      school_name: schoolName,
      major_name: fullMajor,
      min_score: minScore,
      min_rank: minRank,
      remark: remark || null,
      extra: {
        school_code: schoolCode || null,
        group_code: map.groupCode != null ? norm(row[map.groupCode]) : null,
        group_name: map.groupName != null ? norm(row[map.groupName]) : null,
        major_code: majorCode || null,
        level: map.level != null ? norm(row[map.level]) : null,
      },
    });
  }
  return out;
}

function titleSubject(title) {
  const m = title.match(/[（(](物理类|历史类|物理|历史|文科|理科|综合|艺术|体育[^）)]*)[)）]/);
  return m ? m[1] : '不分科类';
}

const arts = db
  .prepare(
    `SELECT a.article_id, a.title, a.url FROM articles a
     WHERE a.fetched_at IS NOT NULL AND a.title LIKE '%投档%'
       AND EXISTS (SELECT 1 FROM article_tables t WHERE t.article_id = a.article_id)
     ORDER BY a.article_id`
  )
  .all();

const schoolIds = new Map(
  db.prepare('SELECT school_id, name FROM schools').all().map((r) => [r.name, r.school_id])
);
const ins = db.prepare(
  `INSERT OR REPLACE INTO cutoffs
     (province, year, batch, subject_category, school_name, school_id, major_name,
      min_score, min_rank, remark, source_article_id, source_url, batch_id, extra_json)
   VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`
);

let store = null;
let batchId = null;
if (write) {
  store = new Store(DB_PATH);
  batchId = store.startBatch('structure_cutoffs', {});
}

let nArts = 0;
let nRows = 0;
const skipped = [];

db.exec('BEGIN');
try {
  for (const art of arts) {
    const meta = parseTitle(art.title);
    if (!meta) {
      skipped.push(`${art.article_id} ${art.title} (标题无法识别)`);
      continue;
    }
    const fallbackSubject = titleSubject(art.title);
    const tables = db
      .prepare('SELECT rows_json FROM article_tables WHERE article_id=? ORDER BY table_index')
      .all(art.article_id);
    let rowsThis = 0;
    for (const t of tables) {
      const rows = JSON.parse(t.rows_json);
      for (const p of parseTable(rows, meta, fallbackSubject)) {
        rowsThis++;
        if (write) {
          ins.run(
            meta.province,
            meta.year,
            p.batch,
            p.subject_category,
            p.school_name,
            schoolIds.get(p.school_name) || null,
            p.major_name,
            p.min_score,
            p.min_rank,
            p.remark,
            art.article_id,
            art.url,
            batchId,
            JSON.stringify(p.extra)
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
