// 数值表探查（只读）：统计已抓文章的表格形态，输出 JSON 供分类解析设计
// 用法：node tools/survey_tables.js [--out=../data/survey_tables.json] [--limit=0]
const fs = require('fs');
const path = require('path');
const { openDb } = require('../db/init');

const args = process.argv.slice(2);
const opt = (name) => {
  const a = args.find((x) => x.startsWith(`--${name}=`));
  return a ? a.slice(name.length + 3) : null;
};
const outPath = opt('out') || path.join(__dirname, '..', '..', 'data', 'survey_tables.json');
const limit = opt('limit') ? Number(opt('limit')) : 0;

const db = openDb();
const rows = db
  .prepare(
    `SELECT a.article_id, a.title, t.table_index, t.n_rows, t.n_cols, t.rows_json
     FROM articles a JOIN article_tables t ON t.article_id = a.article_id
     ORDER BY a.article_id`
  )
  .all();

const perArticle = new Map();
for (const r of rows) {
  const key = r.article_id;
  if (!perArticle.has(key)) perArticle.set(key, { article_id: r.article_id, title: r.title, tables: [] });
  let rows_preview = [];
  try {
    const all = JSON.parse(r.rows_json);
    rows_preview = all.slice(0, 3).map((row) => row.slice(0, 10));
  } catch (e) {
    rows_preview = [['<parse-error>']];
  }
  perArticle.get(key).tables.push({
    table_index: r.table_index,
    n_rows: r.n_rows,
    n_cols: r.n_cols,
    preview: rows_preview,
  });
}

let list = [...perArticle.values()];
if (limit > 0) list = list.slice(0, limit);
fs.mkdirSync(path.dirname(outPath), { recursive: true });
fs.writeFileSync(outPath, JSON.stringify(list, null, 1), 'utf8');
console.log(`articles with tables: ${perArticle.size}`);
console.log(`survey written: ${outPath}`);
db.close();
