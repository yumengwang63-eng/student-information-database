const crypto = require('crypto');
const { openDb } = require('./init');

function sha1(s) {
  return crypto.createHash('sha1').update(s, 'utf8').digest('hex');
}

class Store {
  constructor(dbPath) {
    this.db = openDb(dbPath);
    this.batchId = null;
  }

  close() {
    this.db.close();
  }

  startBatch(type, config = {}) {
    const started = new Date().toISOString();
    const r = this.db
      .prepare(`INSERT INTO crawl_batches (batch_type, started_at, status, config_json) VALUES (?,?,?,?)`)
      .run(type, started, 'running', JSON.stringify(config));
    this.batchId = Number(r.lastInsertRowid);
    return this.batchId;
  }

  finishBatch(status, stats = {}, notes = null) {
    this.db
      .prepare(`UPDATE crawl_batches SET finished_at=?, status=?, stats_json=?, notes=? WHERE batch_id=?`)
      .run(new Date().toISOString(), status, JSON.stringify(stats), notes, this.batchId);
  }

  getState(key) {
    const row = this.db.prepare(`SELECT value FROM crawl_state WHERE key=?`).get(key);
    return row ? row.value : null;
  }

  setState(key, value) {
    this.db
      .prepare(
        `INSERT INTO crawl_state (key, value, updated_at) VALUES (?,?,?)
         ON CONFLICT (key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at`
      )
      .run(key, String(value), new Date().toISOString());
  }

  upsertChannel({ id, name, entry_url, sort_order }) {
    this.db
      .prepare(
        `INSERT INTO channels (id, name, entry_url, sort_order) VALUES (?,?,?,?)
         ON CONFLICT (id) DO UPDATE SET name=excluded.name, entry_url=excluded.entry_url, sort_order=excluded.sort_order`
      )
      .run(id, name, entry_url, sort_order);
  }

  upsertColumn({ id, channel_id, name, url, page_type, list_groups }) {
    this.db
      .prepare(
        `INSERT INTO columns (id, channel_id, name, url, page_type, list_groups_json) VALUES (?,?,?,?,?,?)
         ON CONFLICT (id) DO UPDATE SET channel_id=excluded.channel_id, name=excluded.name,
           url=excluded.url, page_type=excluded.page_type, list_groups_json=excluded.list_groups_json`
      )
      .run(id, channel_id, name, url, page_type, list_groups ? JSON.stringify(list_groups) : null);
  }

  // 列表页发现的文章：先落一条占位记录（fetched_at 为空），详情抓取后补全
  upsertArticleStub({ articleId, url, title, columnId, group, date }) {
    this.db
      .prepare(
        `INSERT INTO articles (article_id, url, title, first_batch_id, last_batch_id)
         VALUES (?,?,?,?,?)
         ON CONFLICT (article_id) DO UPDATE SET
           url=excluded.url,
           title=CASE WHEN articles.title='' THEN excluded.title ELSE articles.title END,
           last_batch_id=excluded.last_batch_id`
      )
      .run(articleId, url, title || '', this.batchId, this.batchId);
    if (columnId != null) {
      this.db
        .prepare(
          `INSERT INTO column_articles (column_id, article_id, list_group, list_date, batch_id)
           VALUES (?,?,?,?,?)
           ON CONFLICT (column_id, article_id) DO UPDATE SET
             list_group=excluded.list_group, list_date=excluded.list_date, batch_id=excluded.batch_id`
        )
        .run(columnId, articleId, group || '', date || '', this.batchId);
    }
  }

  saveArticleDetail(articleId, detail, rawPath) {
    const hash = sha1(detail.title + '\n' + (detail.content_text || ''));
    this.db.prepare('BEGIN').run();
    try {
      this.db
        .prepare(
          `UPDATE articles SET
             title=?, description=?, update_time=?, publisher=?, breadcrumb_json=?,
             content_text=?, content_hash=?, raw_html_path=?, last_batch_id=?, fetched_at=?
           WHERE article_id=?`
        )
        .run(
          detail.title,
          detail.description || '',
          detail.update_time || '',
          detail.publisher || '',
          JSON.stringify(detail.breadcrumb || []),
          detail.content_text || '',
          hash,
          rawPath || '',
          this.batchId,
          new Date().toISOString(),
          articleId
        );
      this.db.prepare(`DELETE FROM article_tags WHERE article_id=?`).run(articleId);
      const insTag = this.db.prepare(`INSERT OR IGNORE INTO article_tags (article_id, tag) VALUES (?,?)`);
      for (const tag of detail.tags || []) insTag.run(articleId, tag);

      this.db.prepare(`DELETE FROM article_tables WHERE article_id=?`).run(articleId);
      const insTable = this.db.prepare(
        `INSERT INTO article_tables (article_id, table_index, n_rows, n_cols, rows_json) VALUES (?,?,?,?,?)`
      );
      (detail.tables || []).forEach((rows, i) => {
        const nCols = Math.max(...rows.map((r) => r.length), 0);
        insTable.run(articleId, i, rows.length, nCols, JSON.stringify(rows));
      });
      this.db.prepare('COMMIT').run();
    } catch (e) {
      this.db.prepare('ROLLBACK').run();
      throw e;
    }
  }

  pendingArticles(columnId, limit) {
    if (columnId != null) {
      return this.db
        .prepare(
          `SELECT a.article_id, a.url FROM articles a
           JOIN column_articles ca ON ca.article_id = a.article_id
           WHERE a.fetched_at IS NULL AND ca.column_id = ?
           ORDER BY a.article_id DESC LIMIT ?`
        )
        .all(columnId, limit);
    }
    return this.db
      .prepare(`SELECT article_id, url FROM articles WHERE fetched_at IS NULL ORDER BY article_id DESC LIMIT ?`)
      .all(limit);
  }

  upsertSchool(row, batchId) {
    // row: { school_id, name, url, province, city, level, nature, ... }
    this.db
      .prepare(
        `INSERT INTO schools (school_id, name, url, province, city, level, nature, is_985, is_211, is_syl, list_seq, raw_html_path, first_batch_id, last_batch_id)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)
         ON CONFLICT (school_id) DO UPDATE SET
           name=excluded.name, url=excluded.url, province=excluded.province, city=excluded.city,
           level=excluded.level, nature=excluded.nature, is_985=excluded.is_985, is_211=excluded.is_211,
           is_syl=excluded.is_syl, list_seq=excluded.list_seq, last_batch_id=excluded.last_batch_id`
      )
      .run(
        row.school_id,
        row.name,
        row.url,
        row.province || '',
        row.city || '',
        row.level || '',
        row.nature || '',
        row.is_985 ?? null,
        row.is_211 ?? null,
        row.is_syl ?? null,
        row.list_seq ?? null,
        row.raw_html_path || '',
        batchId ?? this.batchId,
        batchId ?? this.batchId
      );
  }

  // 院校详情页 20 模块：upsert school_modules（模块正文以 article_id 关联，正文由文章爬取）
  upsertSchoolModule(schoolId, moduleCode, articleId) {
    this.db
      .prepare(
        `INSERT INTO school_modules (school_id, module_code, article_id, batch_id, fetched_at)
         VALUES (?,?,?,?,?)
         ON CONFLICT (school_id, module_code) DO UPDATE SET
           article_id=excluded.article_id, batch_id=excluded.batch_id, fetched_at=excluded.fetched_at`
      )
      .run(schoolId, moduleCode, articleId, this.batchId, new Date().toISOString());
  }

  pendingSchools(limit) {
    return this.db
      .prepare(`SELECT school_id, name, url FROM schools WHERE fetched_at IS NULL ORDER BY school_id LIMIT ?`)
      .all(limit);
  }

  markSchoolFetched(schoolId, rawPath) {
    this.db
      .prepare(`UPDATE schools SET fetched_at=?, raw_html_path=?, last_batch_id=? WHERE school_id=?`)
      .run(new Date().toISOString(), rawPath || '', this.batchId, schoolId);
  }

  // 专业页：目录页发现 7 模块文章 → stub + major_modules（模块行存 article_id 关联信息）
  pendingMajors(limit) {
    return this.db
      .prepare(
        `SELECT category, slug, name, url FROM majors WHERE fetched_at IS NULL ORDER BY category, slug LIMIT ?`
      )
      .all(limit);
  }

  upsertMajorModule(category, slug, moduleCode, info) {
    this.db
      .prepare(
        `INSERT INTO major_modules (category, slug, module_code, value_json, batch_id, fetched_at)
         VALUES (?,?,?,?,?,?)
         ON CONFLICT (category, slug, module_code) DO UPDATE SET
           value_json=excluded.value_json, batch_id=excluded.batch_id, fetched_at=excluded.fetched_at`
      )
      .run(category, slug, moduleCode, JSON.stringify(info), this.batchId, new Date().toISOString());
  }

  markMajorFetched(category, slug, rawPath) {
    this.db
      .prepare(`UPDATE majors SET fetched_at=?, raw_html_path=?, last_batch_id=? WHERE category=? AND slug=?`)
      .run(new Date().toISOString(), rawPath || '', this.batchId, category, slug);
  }

  // 考研院校页：最近更新块（15 维度）→ 文章 stub + kaoyan_school_info
  pendingKaoyan(limit) {
    return this.db
      .prepare(`SELECT id, name, url FROM kaoyan_schools WHERE fetched_at IS NULL ORDER BY id LIMIT ?`)
      .all(limit);
  }

  upsertKaoyanSchoolInfo(kaoyanSchoolId, moduleCode, title, info) {
    this.db
      .prepare(
        `INSERT INTO kaoyan_school_info (kaoyan_school_id, module_code, title, source_url, value_json, batch_id, fetched_at)
         VALUES (?,?,?,?,?,?,?)
         ON CONFLICT (kaoyan_school_id, module_code, title) DO UPDATE SET
           source_url=excluded.source_url, value_json=excluded.value_json,
           batch_id=excluded.batch_id, fetched_at=excluded.fetched_at`
      )
      .run(
        kaoyanSchoolId,
        moduleCode,
        title || '',
        info.url || '',
        JSON.stringify(info),
        this.batchId,
        new Date().toISOString()
      );
  }

  markKaoyanFetched(id) {
    this.db
      .prepare(`UPDATE kaoyan_schools SET fetched_at=?, last_batch_id=? WHERE id=?`)
      .run(new Date().toISOString(), this.batchId, id);
  }

  logFetch({ url, httpStatus, bytes, durationMs, error }) {
    this.db
      .prepare(
        `INSERT INTO fetch_log (batch_id, url, http_status, bytes, duration_ms, error, fetched_at) VALUES (?,?,?,?,?,?,?)`
      )
      .run(this.batchId, url, httpStatus ?? null, bytes ?? null, durationMs ?? null, error ?? null, new Date().toISOString());
  }

  logError({ url, stage, error }) {
    const now = new Date().toISOString();
    this.db
      .prepare(`INSERT INTO fetch_errors (batch_id, url, stage, error, attempts, first_at, last_at) VALUES (?,?,?,?,?,?,?)`)
      .run(this.batchId, url, stage || '', String(error), 1, now, now);
  }
}

module.exports = { Store, sha1 };
