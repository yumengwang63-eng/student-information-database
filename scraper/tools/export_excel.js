// Excel 导出：SQLite 主库 -> 大学生必备网_数据导出.xlsx（中文列名 + 摘要页）
// 用法：node tools/export_excel.js [--out=...]
// 只读打开 DB，可在抓取后可随时重跑。
const path = require('path');
const { openDb } = require('../db/init');
const ExcelJS = require('exceljs');

const args = process.argv.slice(2);
const opt = (name) => {
  const a = args.find((x) => x.startsWith(`--${name}=`));
  return a ? a.slice(name.length + 3) : null;
};
const ROOT = path.join(__dirname, '..', '..');
const outPath = opt('out') || path.join(ROOT, '大学生必备网_数据导出.xlsx');

const db = openDb();
db.exec('PRAGMA busy_timeout = 15000;');
const all = (sql, ...p) => db.prepare(sql).all(...p);
const one = (sql, ...p) => db.prepare(sql).get(...p);

const wb = new ExcelJS.Workbook();
wb.creator = 'dxsbb scraper';
wb.created = new Date();

function addSheet(name, columns, rows) {
  const ws = wb.addWorksheet(name, { views: [{ state: 'frozen', ySplit: 1 }] });
  ws.columns = columns.map((c) => ({ header: c.title, key: c.key, width: c.width || 14 }));
  ws.getRow(1).font = { bold: true };
  ws.getRow(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFE8EEF7' } };
  rows.forEach((r, i) => ws.addRow(r));
  if (rows.length) {
    ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: columns.length } };
  }
  return rows.length;
}

// ---------- 摘要 ----------
const counts = {};
for (const [k, sql] of Object.entries({
  频道: 'SELECT COUNT(*) n FROM channels',
  栏目: 'SELECT COUNT(*) n FROM columns',
  文章: 'SELECT COUNT(*) n FROM articles',
  文章已抓详情: 'SELECT COUNT(*) n FROM articles WHERE fetched_at IS NOT NULL',
  标签: 'SELECT COUNT(DISTINCT tag) n FROM article_tags',
  文章表格: 'SELECT COUNT(*) n FROM article_tables',
  院校: 'SELECT COUNT(*) n FROM schools',
  院校模块: 'SELECT COUNT(*) n FROM school_modules',
  专业: 'SELECT COUNT(*) n FROM majors',
  专业模块: 'SELECT COUNT(*) n FROM major_modules',
  考研院校: 'SELECT COUNT(*) n FROM kaoyan_schools',
  考研院校信息: 'SELECT COUNT(*) n FROM kaoyan_school_info',
  一分一段: 'SELECT COUNT(*) n FROM one_score_one_rank',
  分数线: 'SELECT COUNT(*) n FROM score_lines',
  投档线: 'SELECT COUNT(*) n FROM cutoffs',
  排名榜单: 'SELECT COUNT(*) n FROM rankings',
  抓取批次: 'SELECT COUNT(*) n FROM crawl_batches',
  抓取错误: 'SELECT COUNT(*) n FROM fetch_errors',
})) {
  counts[k] = one(sql).n;
}
const summaryRows = [
  ...Object.entries(counts).map(([k, v]) => ({ item: k, value: v, note: '' })),
  { item: '导出时间', value: new Date().toLocaleString('zh-CN'), note: '本文件由 SQLite 主库导出，正文全文见 DB content_text' },
];
addSheet('摘要', [
  { title: '项目', key: 'item', width: 18 },
  { title: '数值', key: 'value', width: 22 },
  { title: '说明', key: 'note', width: 50 },
], summaryRows);

// ---------- 频道栏目 ----------
addSheet('频道栏目', [
  { title: '频道ID', key: 'channel_id', width: 10 },
  { title: '频道', key: 'channel_name', width: 14 },
  { title: '栏目ID', key: 'id', width: 9 },
  { title: '栏目', key: 'name', width: 20 },
  { title: '页面类型', key: 'page_type', width: 13 },
  { title: '文章数', key: 'n_articles', width: 9 },
  { title: 'URL', key: 'url', width: 36 },
  { title: '分组JSON', key: 'list_groups_json', width: 40 },
], all(`
  SELECT ch.id channel_id, ch.name channel_name, c.id, c.name, c.page_type, c.url, c.list_groups_json,
         (SELECT COUNT(*) FROM column_articles ca WHERE ca.column_id = c.id) n_articles
  FROM columns c LEFT JOIN channels ch ON ch.id = c.channel_id
  ORDER BY ch.sort_order, c.id`));

// ---------- 文章索引 ----------
addSheet('文章索引', [
  { title: '文章ID', key: 'article_id', width: 10 },
  { title: '标题', key: 'title', width: 46 },
  { title: '所属栏目', key: 'cols', width: 24 },
  { title: '更新时间', key: 'update_time', width: 17 },
  { title: '发布者', key: 'publisher', width: 13 },
  { title: '标签', key: 'tags', width: 26 },
  { title: '正文字数', key: 'n_chars', width: 9 },
  { title: '表格数', key: 'n_tables', width: 8 },
  { title: '抓取时间', key: 'fetched_at', width: 20 },
  { title: 'URL', key: 'url', width: 34 },
  { title: '原始HTML', key: 'raw_html_path', width: 30 },
], all(`
  SELECT a.article_id, a.title,
         (SELECT GROUP_CONCAT(c.name, '、') FROM column_articles ca JOIN columns c ON c.id = ca.column_id WHERE ca.article_id = a.article_id) cols,
         a.update_time, a.publisher,
         (SELECT GROUP_CONCAT(tag, '、') FROM article_tags t WHERE t.article_id = a.article_id) tags,
         LENGTH(COALESCE(a.content_text,'')) n_chars,
         (SELECT COUNT(*) FROM article_tables t WHERE t.article_id = a.article_id) n_tables,
         a.fetched_at, a.url, a.raw_html_path
  FROM articles a ORDER BY a.article_id DESC`));

// ---------- 院校 ----------
addSheet('院校', [
  { title: '学校ID', key: 'school_id', width: 22 },
  { title: '校名', key: 'name', width: 18 },
  { title: '省份', key: 'province', width: 9 },
  { title: '城市', key: 'city', width: 9 },
  { title: '层次', key: 'level', width: 9 },
  { title: '性质', key: 'nature', width: 9 },
  { title: '985', key: 'is_985', width: 6 },
  { title: '211', key: 'is_211', width: 6 },
  { title: '双一流', key: 'is_syl', width: 7 },
  { title: '名单序号', key: 'list_seq', width: 8 },
  { title: 'URL', key: 'url', width: 34 },
  { title: '抓取时间', key: 'fetched_at', width: 20 },
], all(`
  SELECT school_id, name, province, city, level, nature, is_985, is_211, is_syl, list_seq, url, fetched_at
  FROM schools ORDER BY province, list_seq, name`));

// ---------- 院校模块 ----------
addSheet('院校模块', [
  { title: '学校', key: 'name', width: 18 },
  { title: '模块', key: 'name_cn', width: 14 },
  { title: '模块代码', key: 'module_code', width: 17 },
  { title: '正文文章ID', key: 'article_id', width: 10 },
  { title: '正文已抓', key: 'fetched', width: 8 },
  { title: '抓取时间', key: 'fetched_at', width: 20 },
], all(`
  SELECT s.name, md.name_cn, sm.module_code, sm.article_id,
         CASE WHEN a.fetched_at IS NOT NULL THEN '是' ELSE '否' END fetched, sm.fetched_at
  FROM school_modules sm
  JOIN schools s ON s.school_id = sm.school_id
  LEFT JOIN module_dict md ON md.module_code = sm.module_code
  LEFT JOIN articles a ON a.article_id = sm.article_id
  ORDER BY s.province, s.name, md.sort_order`));

// ---------- 专业 ----------
addSheet('专业', [
  { title: '类别', key: 'category_cn', width: 9 },
  { title: '专业名', key: 'name', width: 18 },
  { title: '模块数', key: 'n_modules', width: 8 },
  { title: 'URL', key: 'url', width: 40 },
  { title: '抓取时间', key: 'fetched_at', width: 20 },
], all(`
  SELECT CASE category WHEN 'benke' THEN '本科' WHEN 'zhuanke' THEN '专科' WHEN 'zhiben' THEN '职业本科' ELSE category END category_cn,
         name,
         (SELECT COUNT(*) FROM major_modules mm WHERE mm.category = m.category AND mm.slug = m.slug) n_modules,
         url, fetched_at
  FROM majors m ORDER BY category, name`));

// ---------- 专业模块 ----------
addSheet('专业模块', [
  { title: '类别', key: 'category_cn', width: 9 },
  { title: '专业', key: 'name', width: 16 },
  { title: '模块', key: 'name_cn', width: 12 },
  { title: '模块代码', key: 'module_code', width: 16 },
  { title: '关联文章ID', key: 'article_id', width: 10 },
  { title: '文章标题', key: 'article_title', width: 44 },
  { title: '正文已抓', key: 'fetched', width: 8 },
], all(`
  SELECT CASE m.category WHEN 'benke' THEN '本科' WHEN 'zhuanke' THEN '专科' WHEN 'zhiben' THEN '职业本科' ELSE m.category END category_cn,
         m.name, md.name_cn, mm.module_code,
         CAST(json_extract(mm.value_json, '$.article_id') AS INTEGER) article_id,
         COALESCE(a.title, json_extract(mm.value_json, '$.title')) article_title,
         CASE WHEN a.fetched_at IS NOT NULL THEN '是' ELSE '否' END fetched
  FROM major_modules mm
  JOIN majors m ON m.category = mm.category AND m.slug = mm.slug
  LEFT JOIN module_dict md ON md.module_code = mm.module_code
  LEFT JOIN articles a ON a.article_id = CAST(json_extract(mm.value_json, '$.article_id') AS INTEGER)
  ORDER BY m.category, m.name, md.sort_order`));

// ---------- 考研院校 ----------
addSheet('考研院校', [
  { title: '校名', key: 'name', width: 18 },
  { title: '维度数', key: 'n_modules', width: 8 },
  { title: 'URL', key: 'url', width: 40 },
  { title: '抓取时间', key: 'fetched_at', width: 20 },
], all(`
  SELECT k.name,
         (SELECT COUNT(*) FROM kaoyan_school_info ki WHERE ki.kaoyan_school_id = k.id) n_modules,
         k.url, k.fetched_at
  FROM kaoyan_schools k ORDER BY k.name`));

// ---------- 考研院校信息 ----------
addSheet('考研院校信息', [
  { title: '校名', key: 'name', width: 18 },
  { title: '维度', key: 'name_cn', width: 12 },
  { title: '模块代码', key: 'module_code', width: 18 },
  { title: '文章标题', key: 'title', width: 46 },
  { title: '关联文章ID', key: 'article_id', width: 10 },
  { title: '正文已抓', key: 'fetched', width: 8 },
], all(`
  SELECT k.name, md.name_cn, ki.module_code, COALESCE(a.title, ki.title) title,
         CAST(json_extract(ki.value_json, '$.article_id') AS INTEGER) article_id,
         CASE WHEN a.fetched_at IS NOT NULL THEN '是' ELSE '否' END fetched
  FROM kaoyan_school_info ki
  JOIN kaoyan_schools k ON k.id = ki.kaoyan_school_id
  LEFT JOIN module_dict md ON md.module_code = ki.module_code
  LEFT JOIN articles a ON a.article_id = CAST(json_extract(ki.value_json, '$.article_id') AS INTEGER)
  ORDER BY k.name, md.sort_order`));

// ---------- 一分一段 ----------
addSheet('一分一段', [
  { title: '省份', key: 'province', width: 9 },
  { title: '年份', key: 'year', width: 7 },
  { title: '科类', key: 'subject_category', width: 14 },
  { title: '批次', key: 'batch', width: 8 },
  { title: '分数', key: 'score', width: 7 },
  { title: '备注', key: 'remark', width: 9 },
  { title: '本段人数', key: 'segment_count', width: 9 },
  { title: '累计人数', key: 'cumulative_count', width: 10 },
  { title: '来源文章ID', key: 'source_article_id', width: 11 },
], all(`
  SELECT province, year, subject_category, batch, score, remark, segment_count, cumulative_count, source_article_id
  FROM one_score_one_rank ORDER BY province, year, subject_category, score DESC`));

// ---------- 投档线 ----------
addSheet('投档线', [
  { title: '省份', key: 'province', width: 9 },
  { title: '年份', key: 'year', width: 7 },
  { title: '批次', key: 'batch', width: 10 },
  { title: '科类', key: 'subject_category', width: 10 },
  { title: '院校', key: 'school_name', width: 20 },
  { title: '院校ID', key: 'school_id', width: 14 },
  { title: '专业/专业组', key: 'major_name', width: 26 },
  { title: '最低分', key: 'min_score', width: 8 },
  { title: '最低位次', key: 'min_rank', width: 10 },
  { title: '备注', key: 'remark', width: 16 },
  { title: '来源文章ID', key: 'source_article_id', width: 11 },
], all(`
  SELECT province, year, batch, subject_category, school_name, school_id, major_name,
         min_score, min_rank, remark, source_article_id
  FROM cutoffs ORDER BY province, year, batch, school_name`));

// ---------- 分数线 ----------
addSheet('分数线', [
  { title: '省份', key: 'province', width: 9 },
  { title: '年份', key: 'year', width: 7 },
  { title: '批次', key: 'batch', width: 12 },
  { title: '科类', key: 'subject_category', width: 16 },
  { title: '分数', key: 'score', width: 7 },
  { title: '备注', key: 'remark', width: 22 },
  { title: '来源文章ID', key: 'source_article_id', width: 11 },
], all(`
  SELECT province, year, batch, subject_category, score, remark, source_article_id
  FROM score_lines ORDER BY province, year, batch, subject_category`));

// ---------- 排名榜单 ----------
addSheet('排名榜单', [
  { title: '排名体系', key: 'ranking_system', width: 10 },
  { title: '年份', key: 'year', width: 7 },
  { title: '榜单', key: 'board_name', width: 16 },
  { title: '名次', key: 'rank', width: 7 },
  { title: '学校', key: 'school_name', width: 20 },
  { title: '得分', key: 'score', width: 8 },
  { title: '备注', key: 'remark', width: 18 },
  { title: '来源文章ID', key: 'source_article_id', width: 11 },
], all(`
  SELECT ranking_system, year, board_name, rank, school_name, score, remark, source_article_id
  FROM rankings ORDER BY ranking_system, year, rank`));

// ---------- 抓取批次 ----------
addSheet('抓取批次', [
  { title: '批次ID', key: 'batch_id', width: 8 },
  { title: '类型', key: 'batch_type', width: 16 },
  { title: '状态', key: 'status', width: 9 },
  { title: '开始时间', key: 'started_at', width: 20 },
  { title: '结束时间', key: 'finished_at', width: 20 },
  { title: '统计', key: 'stats_json', width: 60 },
], all('SELECT batch_id, batch_type, status, started_at, finished_at, stats_json FROM crawl_batches ORDER BY batch_id'));

wb.xlsx
  .writeFile(outPath)
  .then(() => {
    console.log(`exported: ${outPath}`);
    console.log('counts:', JSON.stringify(counts));
    db.close();
  })
  .catch((e) => {
    console.error(e);
    process.exit(1);
  });
