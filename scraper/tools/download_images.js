#!/usr/bin/env node
// 按 images.db 的 URL 清单下载图片到本地（断点续跑、幂等、限速）
// 用法（scraper/ 目录）：node tools/download_images.js [--article-ids=1,2,3] [--max=N]
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

const SCRAPER_DIR = path.resolve(__dirname, '..');
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';

function parseArgs(argv) {
  const opts = {
    db: path.join(SCRAPER_DIR, '..', 'data', 'images.db'),
    out: path.join(SCRAPER_DIR, 'output', 'images'),
    manifest: path.join(SCRAPER_DIR, '..', 'data', 'image_files.db'),
    concurrency: 3,
    delay: 60,
    max: 0,
    articleIds: null,
  };
  for (const a of argv) {
    const m = a.match(/^--([^=]+)=(.+)$/);
    if (!m) continue;
    const [, k, v] = m;
    if (k === 'db') opts.db = path.resolve(v);
    else if (k === 'out') opts.out = path.resolve(v);
    else if (k === 'manifest') opts.manifest = path.resolve(v);
    else if (k === 'concurrency') opts.concurrency = Math.max(1, parseInt(v, 10) || 3);
    else if (k === 'delay') opts.delay = Math.max(0, parseInt(v, 10) || 0);
    else if (k === 'max') opts.max = Math.max(0, parseInt(v, 10) || 0);
    else if (k === 'article-ids') opts.articleIds = v.split(',').map((s) => parseInt(s, 10)).filter(Boolean);
  }
  return opts;
}

function urlToRelPath(rawUrl) {
  const u = new URL(rawUrl);
  let pathname = decodeURIComponent(u.pathname).replace(/^\/+/, '');
  if (!path.posix.extname(pathname)) {
    const fmt = u.searchParams.get('wx_fmt');
    pathname += fmt ? '.' + fmt : '.bin';
  }
  if (u.hostname === 'img.dxsbb.com') return pathname;
  return path.posix.join('_external', u.hostname, pathname);
}

function isImageBytes(buf) {
  if (!buf || buf.length < 12) return false;
  const b = buf;
  if (b[0] === 0xff && b[1] === 0xd8) return true;
  if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return true;
  if (b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46) return true;
  if (b[0] === 0x42 && b[1] === 0x4d) return true;
  if (b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50) return true;
  return false;
}

async function downloadOne(url, destPath) {
  let lastErr;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      if (attempt > 0) await new Promise((r) => setTimeout(r, 500 * attempt * attempt));
      const res = await fetch(url, {
        headers: { 'User-Agent': UA, Referer: 'https://www.dxsbb.com/' },
        signal: AbortSignal.timeout(30000),
        redirect: 'follow',
      });
      if (res.status !== 200) throw new Error('HTTP ' + res.status);
      const buf = Buffer.from(await res.arrayBuffer());
      if (!isImageBytes(buf)) throw new Error('not an image (' + buf.length + ' bytes)');
      fs.mkdirSync(path.dirname(destPath), { recursive: true });
      fs.writeFileSync(destPath, buf);
      return buf.length;
    } catch (e) {
      lastErr = e;
    }
  }
  throw lastErr;
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const t0 = Date.now();

  const imgDb = new DatabaseSync(opts.db, { readOnly: true });
  let urls;
  if (opts.articleIds && opts.articleIds.length) {
    const ph = opts.articleIds.map(() => '?').join(',');
    urls = imgDb.prepare(`SELECT DISTINCT url FROM article_images WHERE article_id IN (${ph}) ORDER BY url`).all(...opts.articleIds).map((r) => r.url);
  } else {
    urls = imgDb.prepare('SELECT DISTINCT url FROM article_images ORDER BY url').all().map((r) => r.url);
  }
  imgDb.close();
  if (opts.max > 0) urls = urls.slice(0, opts.max);

  fs.mkdirSync(opts.out, { recursive: true });
  fs.mkdirSync(path.dirname(opts.manifest), { recursive: true });
  const mdb = new DatabaseSync(opts.manifest);
  mdb.exec(`CREATE TABLE IF NOT EXISTS downloads (
    url TEXT PRIMARY KEY,
    local_path TEXT NOT NULL,
    bytes INTEGER,
    status TEXT NOT NULL,
    error TEXT,
    ts TEXT NOT NULL
  )`);
  const getState = mdb.prepare('SELECT status, bytes, local_path FROM downloads WHERE url = ?');
  const upsert = mdb.prepare(`INSERT INTO downloads (url, local_path, bytes, status, error, ts)
    VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(url) DO UPDATE SET local_path=excluded.local_path, bytes=excluded.bytes,
    status=excluded.status, error=excluded.error, ts=excluded.ts`);

  const pending = [];
  let skipped = 0;
  for (const url of urls) {
    const rel = urlToRelPath(url);
    const dest = path.join(opts.out, rel);
    const st = getState.get(url);
    if (st && st.status === 'ok' && st.bytes > 0) {
      try {
        const sz = fs.statSync(path.join(opts.out, st.local_path)).size;
        if (sz === st.bytes) { skipped++; continue; }
      } catch { /* file missing, redownload */ }
    }
    pending.push({ url, rel, dest });
  }

  console.log(`总 URL: ${urls.length} | 已完成跳过: ${skipped} | 待下载: ${pending.length}`);
  let ok = 0;
  let failed = 0;
  let bytesTotal = 0;
  const errors = [];
  let cursor = 0;
  let uncommitted = 0;
  mdb.exec('BEGIN');

  async function worker() {
    while (cursor < pending.length) {
      const job = pending[cursor++];
      try {
        const bytes = await downloadOne(job.url, job.dest);
        upsert.run(job.url, job.rel.replace(/\\/g, '/'), bytes, 'ok', null, new Date().toISOString());
        ok++;
        bytesTotal += bytes;
      } catch (e) {
        upsert.run(job.url, job.rel.replace(/\\/g, '/'), 0, 'error', String((e && e.message) || e), new Date().toISOString());
        failed++;
        errors.push({ url: job.url, error: String((e && e.message) || e) });
      }
      uncommitted++;
      if (uncommitted >= 50) { mdb.exec('COMMIT'); mdb.exec('BEGIN'); uncommitted = 0; }
      const done = ok + failed;
      if (done % 100 === 0) {
        const secs = (Date.now() - t0) / 1000;
        console.log(`[${done}/${pending.length}] ok=${ok} fail=${failed} ${(bytesTotal / 1048576).toFixed(1)}MB ${(done / secs).toFixed(1)}/s`);
      }
      if (opts.delay > 0) await new Promise((r) => setTimeout(r, opts.delay));
    }
  }

  await Promise.all(Array.from({ length: opts.concurrency }, () => worker()));
  mdb.exec('COMMIT');
  mdb.close();

  const secs = ((Date.now() - t0) / 1000).toFixed(1);
  console.log(`完成: 下载 ${ok} 张 (${(bytesTotal / 1048576).toFixed(1)}MB), 失败 ${failed}, 跳过 ${skipped}, 耗时 ${secs}s`);
  if (errors.length) {
    console.log('失败样例(前10):');
    for (const e of errors.slice(0, 10)) console.log('  ', e.url, '=>', e.error);
  }
}

main().catch((e) => { console.error('FATAL', e); process.exit(1); });
