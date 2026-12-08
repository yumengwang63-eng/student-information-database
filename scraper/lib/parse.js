// HTML 解析器（从 scrape.js 抽出，保持行为一致）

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

function cleanText(html) {
  if (!html) return '';
  const t = html
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<style[\s\S]*?<\/style>/gi, '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|h[1-6]|li|tr|table|section|article)>/gi, '\n')
    .replace(/<[^>]+>/g, '');
  return decodeEntities(t)
    .replace(/[ \t\u00a0]+/g, ' ')
    .replace(/\n\s*\n+/g, '\n')
    .trim();
}

function parseMeta(html) {
  const title = (html.match(/<title>([\s\S]*?)<\/title>/i) || [])[1] || '';
  const desc = (html.match(/name="description" content="([^"]*)"/i) || [])[1] || '';
  return { title: decodeEntities(title.trim()), description: decodeEntities(desc.trim()) };
}

function parseListArticles(html) {
  let region = html;
  const start = html.indexOf('class="listnews"');
  if (start >= 0) {
    const end = html.indexOf('class="listareaR"', start);
    region = html.slice(start, end > 0 ? end : undefined);
  }

  const events = [];
  const h2Re = /<h2[^>]*>([\s\S]*?)<\/h2>/g;
  let m;
  while ((m = h2Re.exec(region))) {
    const text = cleanText(m[1]).replace(/更多$/, '').trim();
    if (text) events.push({ idx: m.index, type: 'group', text });
  }
  const liRe = /<li>\s*<a href='(\/news\/(\d+)\.html)'[^>]*>([\s\S]*?)<\/a>\s*<\/li>/g;
  while ((m = liRe.exec(region))) {
    const block = m[3];
    const t = (block.match(/<h3>([\s\S]*?)<\/h3>/) || [])[1];
    if (!t) continue;
    const d = (block.match(/<p class='time'>([\s\S]*?)<\/p>/) || [])[1];
    events.push({
      idx: m.index,
      type: 'item',
      id: m[2],
      url: 'https://www.dxsbb.com' + m[1],
      title: cleanText(t),
      date: d ? cleanText(d) : '',
    });
  }
  events.sort((a, b) => a.idx - b.idx);

  const groups = [];
  let currentGroup = '';
  const articles = [];
  for (const e of events) {
    if (e.type === 'group') {
      currentGroup = e.text;
      groups.push(e.text);
    } else {
      articles.push({ ...e, group: currentGroup });
    }
  }
  const seen = new Set();
  const unique = articles.filter((a) => {
    if (seen.has(a.id)) return false;
    seen.add(a.id);
    return true;
  });
  return { groups, articles: unique };
}

function parseSchoolTable(html) {
  const start = html.indexOf('id="school"');
  if (start < 0) return null;
  const region = html.slice(start);
  const heading = cleanText((region.match(/<h2>([\s\S]*?)<\/h2>/) || [])[1] || '');

  const headHtml = (region.match(/<div class="tabHead">([\s\S]*?)<\/div>/) || [])[1] || '';
  const headers = [];
  const spanRe = /<span class="(c\d+)">([\s\S]*?)<\/span>/g;
  let m;
  while ((m = spanRe.exec(headHtml))) {
    headers.push({ key: m[1], label: cleanText(m[2]) });
  }
  headers.sort((a, b) => Number(a.key.slice(1)) - Number(b.key.slice(1)));

  const rows = [];
  const rowRe = /<div class="row[12]">([\s\S]*?)<\/div>/g;
  while ((m = rowRe.exec(region))) {
    const rowHtml = m[1];
    const row = {};
    const cellRe = /<span class="(c\d+)">([\s\S]*?)<\/span>/g;
    let c;
    while ((c = cellRe.exec(rowHtml))) {
      row[c[1]] = cleanText(c[2]);
    }
    const link = (rowHtml.match(/<a href="(\/school\/[^"]+\.html)"/) || [])[1];
    if (link) row.url = 'https://www.dxsbb.com' + link;
    if (Object.keys(row).length) rows.push(row);
  }
  return { heading, headers, rows };
}

function parseArticle(html) {
  const meta = parseMeta(html);
  const h1 = (html.match(/<div id="article">\s*<h1>([\s\S]*?)<\/h1>/) || [])[1];
  const title = h1 ? cleanText(h1) : meta.title.replace(/_大学生必备网.*$/, '');

  const updateHtml = (html.match(/<div class="update">([\s\S]*?)<\/div>/) || [])[1] || '';
  const updateText = cleanText(updateHtml);
  const updateMatch = updateText.match(/更新[：:]\s*([0-9\-/ :]+)/);
  const publishMatch = updateText.match(/发布[：:]\s*(\S+)/);

  let contentHtml = '';
  const cStart = html.indexOf('<div class="content">');
  if (cStart >= 0) {
    const cEnd = html.indexOf('<div class="mark">', cStart);
    contentHtml = html.slice(cStart + '<div class="content">'.length, cEnd > 0 ? cEnd : undefined);
  }

  const tags = [];
  const markStart = html.indexOf('<div class="mark">');
  if (markStart >= 0) {
    const markHtml = html.slice(markStart, html.indexOf('</div>', markStart));
    const tagRe = /<a [^>]*>([\s\S]*?)<\/a>/g;
    let t;
    while ((t = tagRe.exec(markHtml))) {
      const text = cleanText(t[1]);
      if (text) tags.push(text);
    }
  }

  const tables = [];
  const tableRe = /<table[\s\S]*?<\/table>/gi;
  const tableBlocks = contentHtml.match(tableRe) || [];
  for (const tb of tableBlocks) {
    const rows = [];
    const trRe = /<tr[\s\S]*?<\/tr>/gi;
    let tr;
    while ((tr = trRe.exec(tb))) {
      const cells = [];
      const cellRe = /<t[dh][^>]*>([\s\S]*?)<\/t[dh]>/gi;
      let cell;
      while ((cell = cellRe.exec(tr[0]))) cells.push(cleanText(cell[1]));
      if (cells.some((x) => x)) rows.push(cells);
    }
    if (rows.length) tables.push(rows);
  }

  const textOnly = cleanText(contentHtml.replace(tableRe, '\n[表格]\n'));

  let breadcrumb = [];
  const bcIdx = html.indexOf('当前位置');
  if (bcIdx >= 0) {
    const bcHtml = html.slice(bcIdx, bcIdx + 800);
    const bcEnd = bcHtml.indexOf('</div>');
    breadcrumb = cleanText(bcHtml.slice(0, bcEnd > 0 ? bcEnd : undefined))
      .replace(/^当前位置[：:]?\s*/, '')
      .split(/[>＞]/)
      .map((s) => s.trim())
      .filter(Boolean);
  }

  return {
    title,
    description: meta.description,
    update_time: updateMatch ? updateMatch[1].trim() : '',
    publisher: publishMatch ? publishMatch[1] : '',
    breadcrumb,
    tags,
    tables,
    content_text: textOnly,
  };
}

// 院校详情页：/school/{校名}.html
// 20 个模块均为指向 /news/{id}.html 的链接（ul.school_nav）
const SCHOOL_MODULE_MAP = {
  院校介绍: 'intro',
  '985&211': 'tier_985_211',
  双一流吗: 'tier_syl',
  公办民办: 'nature',
  招生章程: 'zs_charter',
  招生专业: 'zs_majors',
  选科要求: 'subject_req',
  一流学科: 'syl_disciplines',
  学科评估: 'discipline_eval',
  重点学科: 'key_disciplines',
  一流专业: 'first_class_majors',
  特色专业: 'featured_majors',
  王牌专业: 'ace_majors',
  招生计划: 'zs_plan',
  录取分数: 'admission_scores',
  录取规则: 'admission_rules',
  就业情况: 'employment',
  收费标准: 'tuition',
  奖助学金: 'scholarships',
  校区地址: 'campus',
};

function parseSchoolPage(html) {
  const navStart = html.indexOf("class='school_nav'");
  if (navStart < 0) return null;
  const navEnd = html.indexOf('</ul>', navStart);
  const navHtml = html.slice(navStart, navEnd > 0 ? navEnd : undefined);

  const modules = [];
  const liRe = /<li><a href='(\/news\/(\d+)\.html)'[^>]*>([\s\S]*?)<\/a><\/li>/g;
  let m;
  while ((m = liRe.exec(navHtml))) {
    const label = cleanText(m[3]);
    const code = SCHOOL_MODULE_MAP[label];
    if (!code) continue;
    modules.push({ module_code: code, label, article_id: Number(m[2]), url: 'https://www.dxsbb.com' + m[1] });
  }

  let breadcrumb = [];
  const bcIdx = html.indexOf('当前位置');
  if (bcIdx >= 0) {
    const bcHtml = html.slice(bcIdx, bcIdx + 500);
    const bcEnd = bcHtml.indexOf('</div>');
    breadcrumb = cleanText(bcHtml.slice(0, bcEnd > 0 ? bcEnd : undefined))
      .replace(/^当前位置[：:]?\s*/, '')
      .split(/[>＞]/)
      .map((s) => s.trim())
      .filter(Boolean);
  }
  return { modules, breadcrumb };
}

const MAJOR_MODULE_MAP = {
  专业介绍: 'mj_intro',
  开设院校: 'mj_universities',
  就业方向: 'mj_employment',
  选科要求: 'mj_subject_req',
  特色专业: 'mj_featured',
  学科排名: 'mj_discipline_rank',
  专业排名: 'mj_major_rank',
};

function parseMajorPage(html) {
  const t = html.match(/<h1>([^<]+)/);
  const name = t ? cleanText(t[1]) : '';
  const boxStart = html.indexOf('class="listBox"');
  if (boxStart < 0) return null;
  const boxEnd = html.indexOf('class="listareaR"', boxStart);
  const boxHtml = html.slice(boxStart, boxEnd > 0 ? boxEnd : undefined);

  const modules = [];
  const liRe = /<li>([\s\S]*?)<\/li>/g;
  let m;
  while ((m = liRe.exec(boxHtml))) {
    const block = m[1];
    const a = block.match(/<a href='(\/news\/(\d+)\.html)'/);
    const h2 = block.match(/<h2>【([^】]+)】([\s\S]*?)<\/h2>/);
    if (!a || !h2) continue;
    const label = cleanText(h2[1]);
    const code = MAJOR_MODULE_MAP[label];
    if (!code) continue;
    modules.push({
      module_code: code,
      label,
      article_id: Number(a[2]),
      url: 'https://www.dxsbb.com' + a[1],
      title: cleanText(h2[2]),
    });
  }
  return { name, modules };
}

const KAOYAN_MODULE_MAP = {
  '985-211': 'ky_tier_985_211',
  双一流吗: 'ky_tier_syl',
  一流学科: 'ky_syl_disciplines',
  重点学科: 'ky_key_disciplines',
  学科评估: 'ky_discipline_eval',
  招生简章: 'ky_charter',
  专业目录: 'ky_catalog',
  招生计划: 'ky_plan',
  参考书目: 'ky_books',
  报考条件: 'ky_requirements',
  报录比例: 'ky_ratio',
  收费标准: 'ky_tuition',
  奖助学金: 'ky_scholarships',
  复试分数: 'ky_retest_scores',
  复试内容: 'ky_retest_content',
};

function parseKaoyanPage(html) {
  const idx = html.indexOf('最近更新');
  if (idx < 0) return null;
  const ulEnd = html.indexOf('</ul>', idx);
  const block = html.slice(idx, ulEnd > 0 ? ulEnd : undefined);

  const modules = [];
  const liRe = /<li>([\s\S]*?)<\/li>/g;
  let m;
  while ((m = liRe.exec(block))) {
    const b = m[1];
    const a = b.match(/<a href='(\/news\/(\d+)\.html)'/);
    const h3 = b.match(/<h3>【([^】]+)】([\s\S]*?)<\/h3>/);
    if (!a || !h3) continue;
    const label = cleanText(h3[1]);
    const code = KAOYAN_MODULE_MAP[label];
    if (!code) continue;
    modules.push({
      module_code: code,
      label,
      article_id: Number(a[2]),
      url: 'https://www.dxsbb.com' + a[1],
      title: cleanText(h3[2]),
    });
  }
  return { modules };
}

module.exports = {
  decodeEntities,
  cleanText,
  parseMeta,
  parseListArticles,
  parseSchoolTable,
  parseArticle,
  parseSchoolPage,
  parseMajorPage,
  parseKaoyanPage,
  SCHOOL_MODULE_MAP,
  MAJOR_MODULE_MAP,
  KAOYAN_MODULE_MAP,
};
