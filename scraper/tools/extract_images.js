#!/usr/bin/env node
// 离线提取 raw HTML 正文图片 URL -> data/images.db + CSV + OCR 候选（零第三方依赖）
// 用法（在 scraper/ 目录）：node tools/extract_images.js [--max=N]
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

const SCRAPER_DIR = path.resolve(__dirname, '..');
const CONTENT_START = '<div class="content">';
const CONTENT_END = '<div class="mark">';
const BASE_HOST = 'https://www.dxsbb.com';
const JUNK_RE = /stat|pixel|beacon|track|counter|hm\.baidu|google-analytics/i;
const BATCH_SIZE = 500;

function decodeEntities(s) {
  return s
    .replace(/&#x([0-9a-fA-F]+);/g, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(parseInt(d, 10)))
    .replace(/&nbsp;/g, ' ')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}

function parseArgs(argv) {
  const opts = { rawDir: null, out: null, csv: null, mainDb: null, max: 0 };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const take = (prefix) => (a.startsWith(prefix + '=') ? a.slice(prefix.length + 1) : null);
    let v;
    if ((v = take('--raw-dir')) !== null) opts.rawDir = v;
    else if ((v = take('--out')) !== null) opts.out = v;
    else if ((v = take('--csv')) !== null) opts.csv = v;
    else if ((v = take('--main-db')) !== null) opts.mainDb = v;
    else if ((v = take('--max')) !== null) opts.max = Math.max(0, parseInt(v, 10) || 0);
    else if (a === '--max' && i + 1 < argv.length) opts.max = Math.max(0, parseInt(argv[++i], 10) || 0);
  }
  opts.rawDir = path.resolve(opts.rawDir || path.join(SCRAPER_DIR, 'output', 'raw'));
  opts.out = path.resolve(opts.out || path.join(SCRAPER_DIR, '..', 'data', 'images.db'));
  opts.csv = path.resolve(opts.csv || path.join(SCRAPER_DIR, 'output', 'reports', 'article_images.csv'));
  opts.mainDb = path.resolve(opts.mainDb || path.join(SCRAPER_DIR, '..', 'data', 'dxsbb.db'));
  return opts;
}

function sliceContent(html) {
  const start = html.indexOf(CONTENT_START);
  if (start < 0) return null;
  const end = html.indexOf(CONTENT_END, start);
  return html.slice(start + CONTENT_START.length, end > 0 ? end : undefined);
}

const TAG_RE = /<(img|source)\b[^>]*>/gi;
const ATTR_RE = /([a-zA-Z_:][-a-zA-Z0-9_:.]*)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/g;

function parseAttrs(tagHtml) {
  const attrs = {};
  ATTR_RE.lastIndex = 0;
  let m;
  while ((m = ATTR_RE.exec(tagHtml))) {
    const name = m[1].toLowerCase();
    if (name in attrs) continue;
    attrs[name] = decodeEntities(m[2] ?? m[3] ?? m[4] ?? '');
  }
  return attrs;
}

function firstSrcsetUrl(v) {
  if (!v) return '';
  const first = v.split(',')[0].trim();
  const m = first.match(/^\S+/);
  return m ? m[0] : '';
}

function firstNonEmpty(...vals) {
  for (const v of vals) {
    if (v && v.trim()) return v.trim();
  }
  return '';
}

function normalizeUrl(raw, articleId) {
  let u = raw.trim();
  if (!u || /^data:/i.test(u)) return null;
  if (u.startsWith('//')) u = 'https:' + u;
  else if (!/^https?:\/\//i.test(u)) {
    try {
      u = new URL(u, `${BASE_HOST}/news/${articleId}.html`).href;
    } catch {
      return null;
    }
  }
  if (!/^https?:\/\//i.test(u)) return null;
  if (u === `${BASE_HOST}/news/${articleId}.html`) return null;
  if (/\.ico(?:[?#]|$)/i.test(u)) return null;
  if (JUNK_RE.test(u)) return null;
  return u;
}

function extractImages(regionHtml, articleId) {
  const out = [];
  const seen = new Set();
  TAG_RE.lastIndex = 0;
  let m;
  while ((m = TAG_RE.exec(regionHtml))) {
    const tagName = m[1].toLowerCase();
    const attrs = parseAttrs(m[0]);
    let url = '';
    if (tagName === 'img') {
      url = firstNonEmpty(attrs.src, attrs['data-src'], attrs['data-original']);
      if (!url) url = firstSrcsetUrl(attrs.srcset);
    } else {
      url = firstSrcsetUrl(attrs.srcset);
    }
    if (!url) continue;
    const normalized = normalizeUrl(url, articleId);
    if (!normalized || seen.has(normalized)) continue;
    seen.add(normalized);
    out.push({ url: normalized, alt: attrs.alt || '' });
  }
  return out;
}

function csvEscape(v) {
  const s = v == null ? '' : String(v);
  return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}

function writeCsv(filePath, header, rows) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const lines = [header.join(',')];
  for (const row of rows) lines.push(row.map(csvEscape).join(','));
  fs.writeFileSync(filePath, lines.join('\n') + '\n', 'utf8');
}

function listArticleFiles(rawDir) {
  const entries = fs.readdirSync(rawDir);
  const files = [];
  for (const name of entries) {
    const m = name.match(/^article_(\d+)\.html$/);
    if (m) files.push({ id: Number(m[1]), name });
  }
  files.sort((a, b) => a.id - b.id || a.name.localeCompare(b.name));
  return files;
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  const t0 = Date.now();

  const allFiles = listArticleFiles(opts.rawDir);
  const files = opts.max > 0 ? allFiles.slice(0, opts.max) : allFiles;

  fs.mkdirSync(path.dirname(opts.out), { recursive: true });
  const db = new DatabaseSync(opts.out);
  db.exec(`CREATE TABLE IF NOT EXISTS article_images (
      article_id INTEGER NOT NULL,
      img_index  INTEGER NOT NULL,
      url        TEXT    NOT NULL,
      alt        TEXT,
      source     TEXT    NOT NULL DEFAULT 'content',
      PRIMARY KEY (article_id, img_index)
    )`);
  db.exec('CREATE UNIQUE INDEX IF NOT EXISTS ux_article_images ON article_images(article_id, url)');

  const delStmt = db.prepare('DELETE FROM article_images WHERE article_id = ?');
  const insStmt = db.prepare('INSERT INTO article_images (article_id, img_index, url, alt) VALUES (?, ?, ?, ?)');

  const stats = {
    scanned: 0,
    withContent: 0,
    noContent: 0,
    parseErrors: 0,
    articlesWithImages: 0,
    articlesWithoutImages: 0,
  };
  const errors = [];

  for (let off = 0; off < files.length; off += BATCH_SIZE) {
    const end = Math.min(off + BATCH_SIZE, files.length);
    db.exec('BEGIN');
    for (let i = off; i < end; i++) {
      const { id, name } = files[i];
      stats.scanned++;
      try {
        const html = fs.readFileSync(path.join(opts.rawDir, name), 'utf8');
        const region = sliceContent(html);
        if (region === null) {
          stats.noContent++;
          continue;
        }
        stats.withContent++;
        const imgs = extractImages(region, id);
        delStmt.run(id);
        imgs.forEach((img, idx) => insStmt.run(id, idx, img.url, img.alt));
        if (imgs.length) stats.articlesWithImages++;
        else stats.articlesWithoutImages++;
      } catch (e) {
        stats.parseErrors++;
        errors.push({ articleId: id, error: String((e && e.message) || e) });
      }
    }
    db.exec('COMMIT');
  }

  const totalImages = db.prepare('SELECT COUNT(*) AS n FROM article_images').get().n;
  const distinctArticles = db.prepare('SELECT COUNT(DISTINCT article_id) AS n FROM article_images').get().n;
  const domainTop = db.prepare(
    "SELECT substr(url, 9, instr(substr(url, 9), '/')-1) AS 域名, COUNT(*) AS n FROM article_images GROUP BY 域名 ORDER BY n DESC LIMIT 10"
  ).all();
  const articleTop = db.prepare(
    'SELECT article_id, COUNT(*) AS n FROM article_images GROUP BY article_id ORDER BY n DESC, article_id LIMIT 10'
  ).all();

  const csvRows = db.prepare('SELECT article_id, img_index, url, alt FROM article_images ORDER BY article_id, img_index').all()
    .map((r) => [r.article_id, r.img_index, r.url, r.alt]);
  writeCsv(opts.csv, ['article_id', 'img_index', 'url', 'alt'], csvRows);

  const reportsDir = path.dirname(opts.csv);
  writeCsv(path.join(reportsDir, 'errors.csv'), ['article_id', 'error'], errors.map((e) => [e.articleId, e.error]));

  const countMap = new Map(
    db.prepare('SELECT article_id, COUNT(*) AS n FROM article_images GROUP BY article_id').all().map((r) => [r.article_id, r.n])
  );
  const firstUrlMap = new Map(
    db.prepare('SELECT article_id, url FROM article_images WHERE img_index = 0').all().map((r) => [r.article_id, r.url])
  );

  const mainDb = new DatabaseSync(opts.mainDb, { readOnly: true });
  const articles = mainDb.prepare(
    'SELECT article_id, title, COALESCE(length(content_text), 0) AS text_len FROM articles'
  ).all();
  mainDb.close();

  const dbArticleIds = new Set(articles.map((a) => a.article_id));
  const missingInDb = files.filter((f) => !dbArticleIds.has(f.id));

  const ocrRows = [];
  for (const a of articles) {
    const n = countMap.get(a.article_id) || 0;
    if (n >= 1 && a.text_len < 60) {
      ocrRows.push([a.article_id, a.title, n, a.text_len, firstUrlMap.get(a.article_id) || '']);
    }
  }
  ocrRows.sort((a, b) => a[0] - b[0]);
  const ocrPath = path.join(reportsDir, 'ocr_candidates.csv');
  writeCsv(ocrPath, ['article_id', 'title', 'image_count', 'text_len', 'first_image_url'], ocrRows);

  const secs = ((Date.now() - t0) / 1000).toFixed(1);
  console.log('===== extract_images 统计 =====');
  console.log(`raw 文件总数:        ${allFiles.length}（本次处理 ${files.length}）`);
  console.log(`扫描文件数:          ${stats.scanned}`);
  console.log(`有正文文件数:        ${stats.withContent}`);
  console.log(`无正文文件数:        ${stats.noContent}`);
  console.log(`解析错误数:          ${stats.parseErrors}`);
  console.log(`图片总条数(去重后):  ${totalImages}`);
  console.log(`有图文章数:          ${distinctArticles}`);
  console.log(`无图文章数(有正文):  ${stats.articlesWithoutImages}`);
  console.log('Top 10 图片域名:');
  for (const d of domainTop) console.log(`  ${d.域名}  ${d.n}`);
  console.log('单篇图片数 Top 10:');
  for (const a of articleTop) console.log(`  article_${a.article_id}  ${a.n}`);
  console.log(`raw 中但主库无此文章: ${missingInDb.length}`);
  console.log(`OCR 候选(图>=1 且正文字数<60): ${ocrRows.length}`);
  console.log(`输出: ${opts.out}`);
  console.log(`CSV:  ${opts.csv}`);
  console.log(`OCR:  ${ocrPath}`);
  console.log(`错误表: ${path.join(reportsDir, 'errors.csv')}`);
  console.log(`耗时: ${secs}s`);
  db.close();
}

main();
