-- ============================================================
-- dxsbb 全站数据 SQLite Schema（v1 草稿）
-- 项目：大学生必备网信息提取（仅本地分析，不对外发布正文）
-- 日期：2026-12-07
--
-- 约定：
--   * 字段名英文，中文含义见注释；导出 Excel 时映射中文列名
--   * WAL 模式；外键约束需在每个连接执行 PRAGMA foreign_keys = ON
--   * 原始 HTML 归档在磁盘，DB 只存相对路径，不存整页 HTML
--   * articles 表兼作抓取队列：fetched_at IS NULL 表示已发现待抓取
--   * 数值表按自然键唯一索引 upsert，batch_id 记录最近一次抓取批次
--   * 全文检索 articles_fts 使用 FTS5 trigram；<3 字符查询回退 LIKE
-- ============================================================

PRAGMA journal_mode = WAL;
PRAGMA user_version = 1;

-- ---------- 字典 ----------
CREATE TABLE IF NOT EXISTS module_dict (
  module_code TEXT PRIMARY KEY,
  scope       TEXT NOT NULL CHECK (scope IN ('school','major','kaoyan')),
  name_cn     TEXT NOT NULL,
  sort_order  INTEGER NOT NULL DEFAULT 0,
  note        TEXT
);

-- ---------- 频道 / 栏目 ----------
CREATE TABLE IF NOT EXISTS channels (
  id         TEXT PRIMARY KEY,          -- gaokao / kaoyan / daxue
  name       TEXT NOT NULL,
  entry_url  TEXT NOT NULL,
  sort_order INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS columns (
  id               INTEGER PRIMARY KEY,                  -- 站点栏目ID: /news/list_{id}.html
  channel_id       TEXT NOT NULL REFERENCES channels(id),
  name             TEXT NOT NULL,
  url              TEXT NOT NULL,
  page_type        TEXT NOT NULL DEFAULT 'articles',     -- articles | school_table
  list_groups_json TEXT,                                 -- 列表页 h2 分组名数组
  note             TEXT
);

-- ---------- 批次 / 断点 ----------
CREATE TABLE IF NOT EXISTS crawl_batches (
  batch_id    INTEGER PRIMARY KEY AUTOINCREMENT,
  batch_type  TEXT NOT NULL,            -- full | incremental | school | major | kaoyan | numeric
  started_at  TEXT NOT NULL,
  finished_at TEXT,
  status      TEXT NOT NULL DEFAULT 'running'
              CHECK (status IN ('running','done','failed','aborted')),
  config_json TEXT,
  stats_json  TEXT,
  notes       TEXT
);

CREATE TABLE IF NOT EXISTS crawl_state (
  key        TEXT PRIMARY KEY,          -- 断点键，如 id_sweep.last_id
  value      TEXT,
  updated_at TEXT NOT NULL
);

-- ---------- 文章 ----------
CREATE TABLE IF NOT EXISTS articles (
  article_id      INTEGER PRIMARY KEY,                  -- /news/{article_id}.html
  url             TEXT NOT NULL,
  title           TEXT NOT NULL DEFAULT '',
  description     TEXT,
  publish_time    TEXT,
  update_time     TEXT,
  publisher       TEXT,
  breadcrumb_json TEXT,                                 -- 文章自带面包屑（JSON 数组）
  content_text    TEXT,                                 -- 正文纯文本（表格以 [表格] 占位）
  content_hash    TEXT,                                 -- 标题+正文哈希，用于增量比对
  raw_html_path   TEXT,                                 -- 原始 HTML 归档相对路径
  first_batch_id  INTEGER REFERENCES crawl_batches(batch_id),
  last_batch_id   INTEGER REFERENCES crawl_batches(batch_id),
  fetched_at      TEXT                                  -- 空 = 已发现未抓取
);

-- 栏目列表页 → 文章 发现记录（多对多；保留栏目归属与列表分组）
CREATE TABLE IF NOT EXISTS column_articles (
  column_id  INTEGER NOT NULL REFERENCES columns(id),
  article_id INTEGER NOT NULL REFERENCES articles(article_id),
  list_group TEXT,                                      -- 列表页 h2 分组名
  list_date  TEXT,                                      -- 列表页展示日期
  batch_id   INTEGER REFERENCES crawl_batches(batch_id),
  PRIMARY KEY (column_id, article_id)
);

CREATE TABLE IF NOT EXISTS article_tags (
  article_id INTEGER NOT NULL REFERENCES articles(article_id) ON DELETE CASCADE,
  tag        TEXT NOT NULL,
  PRIMARY KEY (article_id, tag)
);

CREATE TABLE IF NOT EXISTS article_tables (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  article_id  INTEGER NOT NULL REFERENCES articles(article_id) ON DELETE CASCADE,
  table_index INTEGER NOT NULL,                         -- 文章内表格序号，0 起
  n_rows      INTEGER,
  n_cols      INTEGER,
  rows_json   TEXT NOT NULL,                            -- 二维数组 JSON
  UNIQUE (article_id, table_index)
);

-- FTS5 全文索引（外部内容模式，触发器同步）
CREATE VIRTUAL TABLE IF NOT EXISTS articles_fts USING fts5(
  title, content_text,
  content='articles', content_rowid='article_id',
  tokenize='trigram'
);

CREATE TRIGGER IF NOT EXISTS trg_articles_ai AFTER INSERT ON articles BEGIN
  INSERT INTO articles_fts(rowid, title, content_text)
  VALUES (new.article_id, new.title, new.content_text);
END;

CREATE TRIGGER IF NOT EXISTS trg_articles_ad AFTER DELETE ON articles BEGIN
  INSERT INTO articles_fts(articles_fts, rowid, title, content_text)
  VALUES ('delete', old.article_id, old.title, old.content_text);
END;

CREATE TRIGGER IF NOT EXISTS trg_articles_au AFTER UPDATE ON articles BEGIN
  INSERT INTO articles_fts(articles_fts, rowid, title, content_text)
  VALUES ('delete', old.article_id, old.title, old.content_text);
  INSERT INTO articles_fts(rowid, title, content_text)
  VALUES (new.article_id, new.title, new.content_text);
END;

-- ---------- 院校 ----------
CREATE TABLE IF NOT EXISTS schools (
  school_id      TEXT PRIMARY KEY,                      -- /school/{school_id}.html 的 slug
  name           TEXT NOT NULL,
  url            TEXT NOT NULL,
  province       TEXT,
  city           TEXT,
  level          TEXT,                                  -- 本科 / 专科
  nature         TEXT,                                  -- 公办 / 民办 / 中外合作
  is_985         INTEGER,                               -- 1/0，NULL = 未知
  is_211         INTEGER,
  is_syl         INTEGER,                               -- 双一流
  is_baoyan      INTEGER,                               -- 保研资格
  is_shuanggao   INTEGER,                               -- 双高计划
  authority      TEXT,                                  -- 主管部门
  list_seq       INTEGER,                               -- 大学名单中的序号
  raw_html_path  TEXT,
  first_batch_id INTEGER REFERENCES crawl_batches(batch_id),
  last_batch_id  INTEGER REFERENCES crawl_batches(batch_id),
  fetched_at     TEXT
);

-- 院校 20 模块长表：一校一模块一行（内容在 articles 表，经 article_id 关联）
CREATE TABLE IF NOT EXISTS school_modules (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  school_id   TEXT NOT NULL REFERENCES schools(school_id),
  module_code TEXT NOT NULL REFERENCES module_dict(module_code),
  article_id  INTEGER REFERENCES articles(article_id),   -- 模块正文所在文章
  value_text  TEXT,                                     -- 纯文本缓存（可空）
  value_json  TEXT,                                     -- 结构化内容（可空）
  batch_id    INTEGER REFERENCES crawl_batches(batch_id),
  fetched_at  TEXT,
  UNIQUE (school_id, module_code)
);

-- ---------- 专业 ----------
CREATE TABLE IF NOT EXISTS majors (
  category       TEXT NOT NULL CHECK (category IN ('benke','zhuanke','zhiben')),
  slug           TEXT NOT NULL,                         -- URL 中的专业名部分
  name           TEXT NOT NULL,
  url            TEXT NOT NULL,
  raw_html_path  TEXT,
  first_batch_id INTEGER REFERENCES crawl_batches(batch_id),
  last_batch_id  INTEGER REFERENCES crawl_batches(batch_id),
  fetched_at     TEXT,
  PRIMARY KEY (category, slug)
);

-- 专业 7 模块长表
CREATE TABLE IF NOT EXISTS major_modules (
  category    TEXT NOT NULL,
  slug        TEXT NOT NULL,
  module_code TEXT NOT NULL REFERENCES module_dict(module_code),
  value_text  TEXT,
  value_json  TEXT,
  batch_id    INTEGER REFERENCES crawl_batches(batch_id),
  fetched_at  TEXT,
  PRIMARY KEY (category, slug, module_code),
  FOREIGN KEY (category, slug) REFERENCES majors(category, slug)
);

-- ---------- 考研 ----------
CREATE TABLE IF NOT EXISTS kaoyan_schools (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  name           TEXT NOT NULL,
  url            TEXT NOT NULL UNIQUE,
  first_batch_id INTEGER REFERENCES crawl_batches(batch_id),
  last_batch_id  INTEGER REFERENCES crawl_batches(batch_id),
  fetched_at     TEXT
);

-- 考研院校信息长表（18 维度，模块代码待实测后补充）
CREATE TABLE IF NOT EXISTS kaoyan_school_info (
  id               INTEGER PRIMARY KEY AUTOINCREMENT,
  kaoyan_school_id INTEGER NOT NULL REFERENCES kaoyan_schools(id),
  module_code      TEXT NOT NULL REFERENCES module_dict(module_code),
  title            TEXT NOT NULL DEFAULT '',            -- 模块原始标题（可能带年份）
  value_text       TEXT,
  value_json       TEXT,
  source_url       TEXT,
  batch_id         INTEGER REFERENCES crawl_batches(batch_id),
  fetched_at       TEXT,
  UNIQUE (kaoyan_school_id, module_code, title)
);

-- ---------- 数值数据 ----------
CREATE TABLE IF NOT EXISTS score_lines (                -- 分数线 / 批次控制线
  id                INTEGER PRIMARY KEY AUTOINCREMENT,
  province          TEXT NOT NULL,
  year              INTEGER NOT NULL,
  batch             TEXT NOT NULL,                      -- 批次
  subject_category  TEXT NOT NULL,                      -- 科类
  score             REAL NOT NULL,
  remark            TEXT,
  source_article_id INTEGER REFERENCES articles(article_id),
  source_url        TEXT,
  batch_id          INTEGER REFERENCES crawl_batches(batch_id),
  extra_json        TEXT,
  UNIQUE (province, year, batch, subject_category)
);

CREATE TABLE IF NOT EXISTS one_score_one_rank (         -- 一分一段
  id                INTEGER PRIMARY KEY AUTOINCREMENT,
  province          TEXT NOT NULL,
  year              INTEGER NOT NULL,
  subject_category  TEXT NOT NULL,
  batch             TEXT,
  score             INTEGER NOT NULL,
  segment_count     INTEGER,                            -- 本段人数
  cumulative_count  INTEGER,                            -- 累计人数
  remark            TEXT,
  source_article_id INTEGER REFERENCES articles(article_id),
  source_url        TEXT,
  batch_id          INTEGER REFERENCES crawl_batches(batch_id),
  extra_json        TEXT
);

CREATE UNIQUE INDEX IF NOT EXISTS ux_osr
  ON one_score_one_rank(province, year, subject_category, COALESCE(batch,''), score);

CREATE TABLE IF NOT EXISTS cutoffs (                    -- 投档线
  id                INTEGER PRIMARY KEY AUTOINCREMENT,
  province          TEXT NOT NULL,
  year              INTEGER NOT NULL,
  batch             TEXT NOT NULL,
  subject_category  TEXT NOT NULL,
  school_name       TEXT NOT NULL,
  school_id         TEXT REFERENCES schools(school_id),
  major_name        TEXT,                               -- 专业组/专业（若有）
  min_score         REAL,
  min_rank          INTEGER,
  remark            TEXT,
  source_article_id INTEGER REFERENCES articles(article_id),
  source_url        TEXT,
  batch_id          INTEGER REFERENCES crawl_batches(batch_id),
  extra_json        TEXT
);

CREATE UNIQUE INDEX IF NOT EXISTS ux_cutoffs
  ON cutoffs(province, year, batch, subject_category, school_name, COALESCE(major_name,''));

CREATE TABLE IF NOT EXISTS rankings (                   -- 排名榜单
  id                INTEGER PRIMARY KEY AUTOINCREMENT,
  ranking_system    TEXT NOT NULL,                      -- 软科 / 校友会 / 武书连 / 其他
  year              INTEGER NOT NULL,
  board_name        TEXT NOT NULL DEFAULT '',           -- 主榜 / 专项榜名称
  rank              INTEGER,
  school_name       TEXT NOT NULL,
  school_id         TEXT REFERENCES schools(school_id),
  score             REAL,
  remark            TEXT,
  source_article_id INTEGER REFERENCES articles(article_id),
  source_url        TEXT,
  batch_id          INTEGER REFERENCES crawl_batches(batch_id),
  extra_json        TEXT,
  UNIQUE (ranking_system, year, board_name, school_name)
);

-- ---------- 运行日志 ----------
CREATE TABLE IF NOT EXISTS fetch_errors (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  batch_id   INTEGER REFERENCES crawl_batches(batch_id),
  url        TEXT NOT NULL,
  stage      TEXT,                                      -- list/article/school/major/kaoyan/numeric
  error      TEXT NOT NULL,
  attempts   INTEGER NOT NULL DEFAULT 1,
  first_at   TEXT NOT NULL,
  last_at    TEXT NOT NULL,
  resolved   INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS fetch_log (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  batch_id    INTEGER REFERENCES crawl_batches(batch_id),
  url         TEXT NOT NULL,
  http_status INTEGER,
  bytes       INTEGER,
  duration_ms INTEGER,
  error       TEXT,
  fetched_at  TEXT NOT NULL
);

-- ---------- 索引 ----------
CREATE INDEX IF NOT EXISTS idx_articles_update_time ON articles(update_time);
CREATE INDEX IF NOT EXISTS idx_articles_pending ON articles(fetched_at) WHERE fetched_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_column_articles_article ON column_articles(article_id);
CREATE INDEX IF NOT EXISTS idx_article_tags_tag ON article_tags(tag);
CREATE INDEX IF NOT EXISTS idx_schools_province ON schools(province, city);
CREATE INDEX IF NOT EXISTS idx_school_modules_code ON school_modules(module_code);
CREATE INDEX IF NOT EXISTS idx_major_modules_code ON major_modules(module_code);
CREATE INDEX IF NOT EXISTS idx_kaoyan_info_school ON kaoyan_school_info(kaoyan_school_id);
CREATE INDEX IF NOT EXISTS idx_score_lines_lookup ON score_lines(province, year);
CREATE INDEX IF NOT EXISTS idx_osr_lookup ON one_score_one_rank(province, year, subject_category);
CREATE INDEX IF NOT EXISTS idx_cutoffs_lookup ON cutoffs(province, year, school_name);
CREATE INDEX IF NOT EXISTS idx_rankings_lookup ON rankings(ranking_system, year);
CREATE INDEX IF NOT EXISTS idx_fetch_errors_open ON fetch_errors(resolved, batch_id);
CREATE INDEX IF NOT EXISTS idx_fetch_log_batch ON fetch_log(batch_id, fetched_at);

-- ---------- 种子数据 ----------
INSERT OR IGNORE INTO channels (id, name, entry_url, sort_order) VALUES
  ('gaokao', '高考频道', 'https://www.dxsbb.com/', 1),
  ('kaoyan', '考研频道', 'https://www.dxsbb.com/news/list_86.html', 2),
  ('daxue',  '大学四年频道', 'https://www.dxsbb.com/news/list_4.html', 3);

INSERT OR IGNORE INTO module_dict (module_code, scope, name_cn, sort_order) VALUES
  ('intro',              'school', '院校介绍', 1),
  ('tier_985_211',       'school', '是否985/211', 2),
  ('tier_syl',           'school', '是否双一流', 3),
  ('nature',             'school', '公办/民办', 4),
  ('zs_charter',         'school', '招生章程', 5),
  ('zs_majors',          'school', '招生专业', 6),
  ('subject_req',        'school', '选科要求', 7),
  ('syl_disciplines',    'school', '双一流学科', 8),
  ('discipline_eval',    'school', '学科评估', 9),
  ('key_disciplines',    'school', '重点学科', 10),
  ('first_class_majors', 'school', '一流本科专业建设点', 11),
  ('featured_majors',    'school', '特色专业', 12),
  ('ace_majors',         'school', '王牌专业', 13),
  ('zs_plan',            'school', '招生计划', 14),
  ('admission_scores',   'school', '录取分数', 15),
  ('admission_rules',    'school', '录取规则', 16),
  ('employment',         'school', '就业情况', 17),
  ('tuition',            'school', '学费标准', 18),
  ('scholarships',       'school', '奖助学金', 19),
  ('campus',             'school', '校区地址', 20),
  ('mj_intro',           'major',  '专业介绍', 1),
  ('mj_universities',    'major',  '开设院校', 2),
  ('mj_employment',      'major',  '就业方向', 3),
  ('mj_subject_req',     'major',  '选科要求', 4),
  ('mj_featured',        'major',  '特色专业', 5),
  ('mj_discipline_rank', 'major',  '学科排名', 6),
  ('mj_major_rank',      'major',  '专业排名', 7);

-- 考研院校模块（实测 15 个维度块，后续发现新标签再补）
INSERT OR IGNORE INTO module_dict (module_code, scope, name_cn, sort_order) VALUES
  ('ky_tier_985_211',    'kaoyan', '是否985/211', 1),
  ('ky_tier_syl',        'kaoyan', '是否双一流', 2),
  ('ky_syl_disciplines', 'kaoyan', '一流学科', 3),
  ('ky_key_disciplines', 'kaoyan', '重点学科', 4),
  ('ky_discipline_eval', 'kaoyan', '学科评估', 5),
  ('ky_charter',         'kaoyan', '招生简章', 6),
  ('ky_catalog',         'kaoyan', '专业目录', 7),
  ('ky_plan',            'kaoyan', '招生计划', 8),
  ('ky_books',           'kaoyan', '参考书目', 9),
  ('ky_requirements',    'kaoyan', '报考条件', 10),
  ('ky_ratio',           'kaoyan', '报录比例', 11),
  ('ky_tuition',         'kaoyan', '收费标准', 12),
  ('ky_scholarships',    'kaoyan', '奖助学金', 13),
  ('ky_retest_scores',   'kaoyan', '复试分数', 14),
  ('ky_retest_content',  'kaoyan', '复试内容', 15);
