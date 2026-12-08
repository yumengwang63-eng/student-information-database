// 全量抓取器（DB 版）
// 用法：
//   node scrape.js sample            小样本：97/712/88 三个栏目 + 每栏 3 篇
//   node scrape.js lists             抓全部栏目列表页（发现文章 + 院校名单表）
//   node scrape.js articles [--max=N] 抓全部已发现未抓取的文章详情
//   node scrape.js schools [--max=N]  抓院校详情页 20 模块（生成 school_modules + 文章 stub）
//   node scrape.js majors [--max=N]   抓专业目录页 7 模块（生成 major_modules + 文章 stub）
//   node scrape.js kaoyan [--max=N]   抓考研院校页 15 维度（生成 kaoyan_school_info + 文章 stub）
//   node scrape.js sitemap           抓 sitemap.xml 补发现历史文章（只落 stub，待 articles 抓取）
//   node scrape.js full              等价于 lists + schools + majors + articles
//   node scrape.js lists --columns=97,712   只抓指定栏目
const fs = require('fs');
const path = require('path');
const { CHANNELS } = require('./config/columns');
const { fetchWithRetry, sleep } = require('./lib/http');
const { parseListArticles, parseSchoolTable, parseArticle, parseSchoolPage, parseMajorPage, parseKaoyanPage } = require('./lib/parse');
const { Store } = require('./db/store');
const { DB_PATH, applySchema } = require('./db/init');

const BASE = 'https://www.dxsbb.com';
const SCRAPER_DIR = __dirname;
const ROOT_DIR = path.join(__dirname, '..');
const RAW_DIR = path.join(SCRAPER_DIR, 'output', 'raw');
const BACKUP_DIR = path.join(ROOT_DIR, 'data', 'backups');
const DELAY_MS = 900;
const SAMPLE_COLUMNS = [97, 712, 88];
const SAMPLE_MAX_ARTICLES = 3;

const args = process.argv.slice(2);
const mode = args.find((a) => !a.startsWith('--')) || 'sample';
const opt = (name) => {
  const a = args.find((x) => x.startsWith(`--${name}=`));
  return a ? a.slice(name.length + 3) : null;
};
const onlyColumns = opt('columns')
  ? opt('columns').split(',').map(Number)
  : mode === 'sample'
    ? SAMPLE_COLUMNS
    : null;
const maxArticles = opt('max') ? Number(opt('max')) : mode === 'sample' ? SAMPLE_MAX_ARTICLES : Infinity;

function ensureDirs() {
  fs.mkdirSync(RAW_DIR, { recursive: true });
  fs.mkdirSync(BACKUP_DIR, { recursive: true });
}

function saveRaw(name, html) {
  fs.writeFileSync(path.join(RAW_DIR, name), html, 'utf8');
  return path.relative(SCRAPER_DIR, path.join(RAW_DIR, name)).replace(/\\/g, '/');
}

async function timedFetch(url, referer, store, stage) {
  const t0 = Date.now();
  try {
    const html = await fetchWithRetry(url, referer);
    store.logFetch({ url, httpStatus: 200, bytes: Buffer.byteLength(html, 'utf8'), durationMs: Date.now() - t0 });
    return html;
  } catch (e) {
    store.logFetch({ url, durationMs: Date.now() - t0, error: e.message });
    store.logError({ url, stage, error: e.message });
    throw e;
  }
}

function toBoolInt(v) {
  if (v == null) return null;
  const s = String(v).trim();
  if (s === '是') return 1;
  if (s === '否') return 0;
  return null;
}

function schoolIdFromUrl(url) {
  const m = url.match(/\/school\/([^/]+)\.html$/);
  return m ? decodeURIComponent(m[1]) : url;
}

function importSchoolTable(table, store) {
  if (!table || !table.rows.length) return 0;
  const labelOf = Object.fromEntries(table.headers.map((h) => [h.key, h.label]));
  let n = 0;
  for (const row of table.rows) {
    const get = (label) => {
      const key = Object.entries(labelOf).find(([, l]) => l === label)?.[0];
      return key ? row[key] : '';
    };
    const name = get('学校') || get('校名') || '';
    const url = row.url || '';
    if (!name || !url) continue;
    store.upsertSchool({
      school_id: schoolIdFromUrl(url),
      name,
      url,
      province: get('省份'),
      city: get('城市'),
      level: get('层次'),
      nature: get('性质'),
      is_985: toBoolInt(get('985')),
      is_211: toBoolInt(get('211')),
      is_syl: toBoolInt(get('双一流')),
      list_seq: Number(get('序号')) || null,
    });
    n++;
  }
  return n;
}

async function crawlLists(store, stats) {
  let channelOrder = 0;
  for (const channel of CHANNELS) {
    channelOrder++;
    store.upsertChannel({ id: channel.id, name: channel.name, entry_url: channel.entry, sort_order: channelOrder });
    for (const col of channel.columns) {
      if (onlyColumns && !onlyColumns.includes(col.id)) continue;
      const listUrl = `${BASE}/news/list_${col.id}.html`;
      stats.listPages++;
      try {
        console.log(`[list] ${channel.name} / ${col.name} (list_${col.id})`);
        const html = await timedFetch(listUrl, undefined, store, 'list');
        saveRaw(`list_${col.id}.html`, html);

        const isSchoolTable = html.includes('id="school"');
        const parsed = parseListArticles(html);
        store.upsertColumn({
          id: col.id,
          channel_id: channel.id,
          name: col.name,
          url: listUrl,
          page_type: isSchoolTable ? 'school_table' : 'articles',
          list_groups: parsed.groups,
        });

        if (isSchoolTable) {
          const table = parseSchoolTable(html);
          const n = importSchoolTable(table, store);
          stats.schools += n;
          console.log(`  school table: ${n} rows`);
        }

        let found = 0;
        for (const art of parsed.articles) {
          store.upsertArticleStub({
            articleId: Number(art.id),
            url: art.url,
            title: art.title,
            columnId: col.id,
            group: art.group,
            date: art.date,
          });
          found++;
        }
        stats.stubs += found;
        console.log(`  groups: ${parsed.groups.length}, articles found: ${found}`);
      } catch (e) {
        console.error(`[list-error] list_${col.id}: ${e.message}`);
        stats.errors++;
      }
      await sleep(DELAY_MS);
    }
  }
}

async function crawlArticles(store, stats) {
  const pending = store.pendingArticles(null, Number.isFinite(maxArticles) ? maxArticles : 1e9);
  console.log(`[articles] pending total (capped): ${pending.length}`);
  for (const art of pending) {
    try {
      console.log(`  [article] ${art.article_id}`);
      const html = await timedFetch(art.url, undefined, store, 'article');
      const rawPath = saveRaw(`article_${art.article_id}.html`, html);
      const detail = parseArticle(html);
      store.saveArticleDetail(Number(art.article_id), detail, rawPath);
      stats.articles++;
    } catch (e) {
      console.error(`  [article-error] ${art.article_id}: ${e.message}`);
      stats.errors++;
    }
    await sleep(DELAY_MS);
  }
}

async function crawlSchools(store, stats) {
  const MAX = opt('max') ? Number(opt('max')) : 1e9;
  const pending = store.pendingSchools(MAX);
  console.log(`[schools] pending: ${pending.length}`);
  for (const school of pending) {
    try {
      console.log(`  [school] ${school.name}`);
      const url = school.url.includes('%') || /[^\x00-\x7F]/.test(school.url)
        ? encodeURI(school.url)
        : school.url;
      const html = await timedFetch(url, undefined, store, 'school');
      const rawPath = saveRaw(`school_${school.school_id.replace(/[\\/:*?"<>|]/g, '_')}.html`, html);
      const parsed = parseSchoolPage(html);
      if (!parsed || !parsed.modules.length) {
        console.error(`  [school-miss] ${school.name}: school_nav 未找到`);
        stats.errors++;
        continue;
      }
      for (const m of parsed.modules) {
        // 模块正文也是文章：先落 stub（school_modules.article_id 有外键指向 articles）
        store.upsertArticleStub({
          articleId: m.article_id,
          url: m.url,
          title: `【${school.name}·${m.label}】`,
          columnId: null,
          group: school.name,
          date: '',
        });
        store.upsertSchoolModule(school.school_id, m.module_code, m.article_id);
      }
      store.markSchoolFetched(school.school_id, rawPath);
      stats.schools++;
    } catch (e) {
      console.error(`  [school-error] ${school.name}: ${e.message}`);
      stats.errors++;
    }
    await sleep(DELAY_MS);
  }
}

async function crawlMajors(store, stats) {
  const MAX = opt('max') ? Number(opt('max')) : 1e9;
  const pending = store.pendingMajors(MAX);
  console.log(`[majors] pending: ${pending.length}`);
  for (const mj of pending) {
    try {
      console.log(`  [major] ${mj.category}/${mj.name}`);
      const url = /[^\x00-\x7F]/.test(mj.url) ? encodeURI(mj.url) : mj.url;
      const html = await timedFetch(url, undefined, store, 'major');
      const rawPath = saveRaw(`major_${mj.category}_${mj.slug.replace(/[\\/:*?"<>|]/g, '_')}.html`, html);
      const parsed = parseMajorPage(html);
      if (!parsed || !parsed.modules.length) {
        console.error(`  [major-miss] ${mj.category}/${mj.name}: 模块列表未找到`);
        stats.errors++;
        continue;
      }
      for (const mo of parsed.modules) {
        // 模块正文是 /news 文章：先落 stub，major_modules 里记录关联
        store.upsertArticleStub({
          articleId: mo.article_id,
          url: mo.url,
          title: `【${parsed.name || mj.name}·${mo.label}】${mo.title}`,
          columnId: null,
          group: `专业:${parsed.name || mj.name}`,
          date: '',
        });
        store.upsertMajorModule(mj.category, mj.slug, mo.module_code, {
          article_id: mo.article_id,
          title: mo.title,
          url: mo.url,
        });
      }
      store.markMajorFetched(mj.category, mj.slug, rawPath);
      stats.majors++;
    } catch (e) {
      console.error(`  [major-error] ${mj.category}/${mj.name}: ${e.message}`);
      stats.errors++;
    }
    await sleep(DELAY_MS);
  }
}

async function crawlKaoyan(store, stats) {
  const MAX = opt('max') ? Number(opt('max')) : 1e9;
  const pending = store.pendingKaoyan(MAX);
  console.log(`[kaoyan] pending: ${pending.length}`);
  for (const ky of pending) {
    try {
      console.log(`  [kaoyan] ${ky.name}`);
      const url = /[^\x00-\x7F]/.test(ky.url) ? encodeURI(ky.url) : ky.url;
      const html = await timedFetch(url, undefined, store, 'kaoyan');
      saveRaw(`kaoyan_${ky.name.replace(/[\\/:*?"<>|]/g, '_')}.html`, html);
      const parsed = parseKaoyanPage(html);
      if (!parsed || !parsed.modules.length) {
        console.error(`  [kaoyan-miss] ${ky.name}: 最近更新块未找到`);
        stats.errors++;
        continue;
      }
      for (const mo of parsed.modules) {
        store.upsertArticleStub({
          articleId: mo.article_id,
          url: mo.url,
          title: `【考研·${ky.name}·${mo.label}】${mo.title}`,
          columnId: null,
          group: `考研:${ky.name}`,
          date: '',
        });
        store.upsertKaoyanSchoolInfo(ky.id, mo.module_code, mo.title, {
          article_id: mo.article_id,
          url: mo.url,
        });
      }
      store.markKaoyanFetched(ky.id);
      stats.kaoyan++;
    } catch (e) {
      console.error(`  [kaoyan-error] ${ky.name}: ${e.message}`);
      stats.errors++;
    }
    await sleep(DELAY_MS);
  }
}

async function crawlSitemap(store, stats) {
  const url = `${BASE}/sitemap.xml`;
  console.log(`[sitemap] ${url}`);
  const xml = await timedFetch(url, undefined, store, 'sitemap');
  saveRaw('sitemap.xml', xml);
  const ids = [...new Set([...xml.matchAll(/news\/(\d+)\.html/g)].map((m) => Number(m[1])))];
  for (const id of ids) {
    store.upsertArticleStub({
      articleId: id,
      url: `${BASE}/news/${id}.html`,
      title: '',
      columnId: null,
      group: 'sitemap',
      date: '',
    });
  }
  stats.stubs += ids.length;
  console.log(`  discovered article urls: ${ids.length}`);
}

function backupDb() {
  if (!fs.existsSync(DB_PATH)) return null;
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const target = path.join(BACKUP_DIR, `dxsbb-${stamp}.db`);
  const db = new (require('node:sqlite').DatabaseSync)(DB_PATH);
  db.exec('PRAGMA wal_checkpoint(TRUNCATE);');
  db.exec(`VACUUM INTO '${target.replace(/'/g, "''")}';`);
  db.close();
  return target;
}

async function main() {
  ensureDirs();
  const store = new Store(DB_PATH);
  applySchema(store.db);
  const batchType = mode === 'full' ? 'full' : mode;
  store.startBatch(batchType, { mode, onlyColumns, maxArticles });
  const stats = { listPages: 0, stubs: 0, articles: 0, schools: 0, majors: 0, kaoyan: 0, errors: 0 };
  const t0 = Date.now();

  try {
    if (mode === 'sample' || mode === 'lists' || mode === 'full') {
      await crawlLists(store, stats);
    }
    if (mode === 'sitemap') {
      await crawlSitemap(store, stats);
    }
    if (mode === 'schools' || mode === 'full') {
      await crawlSchools(store, stats);
    }
    if (mode === 'majors' || mode === 'full') {
      await crawlMajors(store, stats);
    }
    if (mode === 'kaoyan' || mode === 'full') {
      await crawlKaoyan(store, stats);
    }
    if (mode === 'sample' || mode === 'articles' || mode === 'full') {
      if (mode === 'articles' && onlyColumns) {
        for (const colId of onlyColumns) {
          const list = store.pendingArticles(colId, Number.isFinite(maxArticles) ? maxArticles : 1e9);
          for (const art of list) {
            try {
              console.log(`  [article] ${art.article_id} (column ${colId})`);
              const html = await timedFetch(art.url, undefined, store, 'article');
              const rawPath = saveRaw(`article_${art.article_id}.html`, html);
              const detail = parseArticle(html);
              store.saveArticleDetail(Number(art.article_id), detail, rawPath);
              stats.articles++;
            } catch (e) {
              console.error(`  [article-error] ${art.article_id}: ${e.message}`);
              stats.errors++;
            }
            await sleep(DELAY_MS);
          }
        }
      } else {
        await crawlArticles(store, stats);
      }
    }

    store.finishBatch(stats.errors ? 'done' : 'done', stats);
    console.log('\n===== summary =====');
    console.log(
      `mode: ${mode}, list pages: ${stats.listPages}, article stubs: ${stats.stubs}, details: ${stats.articles}, schools: ${stats.schools}, majors: ${stats.majors}, kaoyan: ${stats.kaoyan}, errors: ${stats.errors}`
    );
    console.log(`elapsed: ${((Date.now() - t0) / 1000).toFixed(1)}s`);
  } catch (e) {
    store.finishBatch('failed', stats, e.message);
    throw e;
  } finally {
    try {
      const bak = backupDb();
      if (bak) console.log(`backup: ${bak}`);
    } catch (e) {
      console.error(`backup failed: ${e.message}`);
    }
    store.close();
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
