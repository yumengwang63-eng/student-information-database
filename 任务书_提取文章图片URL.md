# 任务书：从 raw HTML 离线提取文章图片 URL（无需联网）

> 交付对象：接手本任务的 Qoder 实例。
> 执行地点：一台保存着本项目**全量原始 HTML** 的电脑（项目目录下应有约 27,764 个 `scraper/output/raw/article_*.html`）。
> 请在开始前完整阅读本文件与项目根目录的 `PROJECT_HANDOFF.md`，然后按顺序执行。

---

## 0. 任务背景（30 秒版）

- 项目抓取 dxsbb.com（大学生必备网），文章正文、表格已入 `data/dxsbb.db`（约 343MB，SQLite）。
- 抓取时把每篇文章的原始 HTML 存到了 `scraper/output/raw/article_{ID}.html`。
- **当初遗漏了图片**：解析器把 `<img>` 标签整个剥掉了，图片 URL 没有入库。
- 本任务：**纯离线**扫描这些 HTML，把正文里的图片 URL 提取出来，写入独立的 `data/images.db`，并导出 CSV 和报告。

## 1. 硬性约束（必须遵守）

1. **不联网**：全程不得对 dxsbb.com 或任何外站发起请求。
2. **不改主库**：禁止写入/修改 `data/dxsbb.db`，对它只允许只读查询（例如查文章标题）。
3. **不改现有表和脚本**：只新增文件（新表在新库里；如需在 `scraper/db/schema.sql` 追加 DDL 注释性记录可不做，优先不做）。
4. **幂等**：脚本重复运行结果必须一致（先删后插或 INSERT OR IGNORE）。
5. **UTF-8**：所有文件按 UTF-8 读写。
6. **零第三方依赖**：只用 Node.js 内置模块（`node:fs`、`node:path`、`node:sqlite`）。

## 2. 前置检查（先做，结果写进报告）

在项目根目录执行（Git Bash 或 PowerShell 均可）：

```bash
# 1) raw HTML 数量（预期 27,000+）
ls scraper/output/raw/article_*.html | wc -l

# 2) 主库是否是真库（预期几百 MB）
ls -la data/dxsbb.db

# 3) Node 版本（预期 v24+，需要 node:sqlite）
node -v
```

**停止条件**：如果 raw HTML 数量 < 20,000，或 `dxsbb.db` 小于 100MB，立即停下，向用户汇报实际情况，不要继续。

## 3. 产出物（全部新增，不覆盖任何已有文件）

| 产出 | 路径 | 说明 |
|---|---|---|
| 图片库 | `data/images.db` | SQLite，只有一张表 `article_images` |
| 明细 CSV | `scraper/output/reports/article_images.csv` | 每行一张图 |
| OCR 候选 | `scraper/output/reports/ocr_candidates.csv` | 正文极短但带图的文章清单 |
| 执行报告 | `scraper/output/reports/extract_report.md` | 统计、抽样核对记录、异常说明 |

## 4. 表结构（DDL 照抄）

```sql
CREATE TABLE IF NOT EXISTS article_images (
  article_id INTEGER NOT NULL,
  img_index  INTEGER NOT NULL,   -- 该文章内第几张图（去重后、按文档顺序，从 0 开始）
  url        TEXT    NOT NULL,
  alt        TEXT,               -- 原始 alt 属性，可为空字符串
  source     TEXT    NOT NULL DEFAULT 'content',  -- content=正文图 / page=其他（本任务默认只收 content）
  PRIMARY KEY (article_id, img_index)
);
CREATE UNIQUE INDEX IF NOT EXISTS ux_article_images ON article_images(article_id, url);
```

## 5. 脚本规格：`scraper/tools/extract_images.js`

### 5.1 命令行参数

```bash
# 在 scraper/ 目录下运行
node tools/extract_images.js \
  --raw-dir output/raw \
  --out ../data/images.db \
  --csv output/reports/article_images.csv \
  --max=0
```

- `--max=N`：只处理前 N 个文件（0 = 全部），用于小样本验证；
- 默认值即上面的路径（相对 `scraper/` 目录），保证不带参数也能跑。

### 5.2 解析规则

1. **文件遍历**：`article_{ID}.html`，正则取 `article_id`；忽略其他文件名。
2. **只扫正文区域**：与 `lib/parse.js` 的 `parseArticle` 一致——从 `<div class="content">` 开始，到 `<div class="mark">` 结束（找不到 content 则跳过并计入“无正文”统计）。**不要扫整页**，避免页头 logo、二维码等模板图。
3. **提取标签**：在正文区域内匹配
   - `<img ...>`：依次取 `src`、`data-src`、`data-original`（取第一个非空值）；
   - `<source ...>` 的 `srcset`（取逗号分隔的第一项）；
   - `srcset` 属性：同样取第一项；
   - `alt` 属性：保留原文（HTML 实体解码后）。
4. **URL 归一化**：
   - `//img.dxsbb.com/...` → `https://img.dxsbb.com/...`
   - `/upload/...` → `https://www.dxsbb.com/upload/...`
   - 相对路径 → 以 `https://www.dxsbb.com/news/{article_id}.html` 为基准解析；
   - `&amp;` 等 HTML 实体解码；
   - **跳过** `data:` 开头的内嵌图（base64）。
5. **过滤垃圾图**：
   - 扩展名 `.ico` 直接跳过；
   - URL 命中黑名单（`/stat|pixel|beacon|track|counter|hm\.baidu|google-analytics/`，不区分大小写）跳过；
   - 其余全部保留，不要按文件名猜尺寸。
6. **去重与顺序**：同一文章内按文档顺序收集，URL 完全相同的只保留第一次出现，重排 `img_index`（0,1,2…）。
7. **写库**：每个文件一个事务：`DELETE FROM article_images WHERE article_id=?` 后批量 INSERT；每 500 个文件 COMMIT 一次外层批次或保持每文件事务均可，保证中断可续（重跑幂等）。
8. **容错**：单个文件解析异常不得中断全量——记入内存错误表，最后写入 `errors.csv`（列：article_id, error）。

### 5.3 统计输出（终端 + 报告）

- 扫描文件数 / 有正文文件数 / 无正文文件数 / 解析错误数；
- 图片总条数（去重后）、有图文章数、无图文章数；
- Top 10 图片域名及条数（预期 `img.dxsbb.com` 占绝对多数，若出现大量陌生域名要提示用户）；
- 单篇图片数 Top 10（article_id + 数量）；
- 运行耗时。

### 5.4 OCR 候选导出

从主库**只读**查询每篇文章的 `title` 与 `length(content_text)`，筛选：

```
图片数 >= 1 且 正文字数 < 60
```

导出 `ocr_candidates.csv`，列：`article_id, title, image_count, text_len, first_image_url`。
用途：这些基本就是“一分一段表”这类正文为图片的文章，将来做 OCR 的候选池。**本任务不做 OCR。**

## 6. 实施步骤（按顺序执行并逐步验证）

1. **写脚本** `scraper/tools/extract_images.js`（按第 5 节规格，零依赖）；
2. **小样本跑**：
   ```bash
   cd scraper
   node tools/extract_images.js --max=200
   ```
   抽查 3 篇：
   - 一篇普通文章（raw 里随便挑，如 `article_1096.html`，预期 0 或少量图）；
   - 一篇图多的文章（按 raw 文件里 `<img` 数量排序挑一篇，预期多图）；
   - 一篇“正文是图”的文章（如一分一段类，预期正文文字很短、图片 ≥1）。
   核对 URL 与页面原文一致、`img_index` 顺序正确。
3. **幂等验证**：对同一批 200 个文件连跑两次，`SELECT COUNT(*) FROM article_images` 数量必须一致；
4. **全量跑**（确保磁盘可用空间 > 1GB）：
   ```bash
   node tools/extract_images.js
   ```
5. **验收查询**（在 `images.db` 上执行，结果抄进报告）：
   ```sql
   SELECT COUNT(*) AS 图片总数 FROM article_images;
   SELECT COUNT(DISTINCT article_id) AS 有图文章数 FROM article_images;
   SELECT substr(url, 9, instr(substr(url, 9), '/')-1) AS 域名, COUNT(*) n
   FROM article_images GROUP BY 域名 ORDER BY n DESC LIMIT 10;
   SELECT article_id, COUNT(*) n FROM article_images GROUP BY article_id ORDER BY n DESC LIMIT 10;
   ```
6. **导出 CSV**：`article_images.csv` 表头固定为 `article_id,img_index,url,alt`；用脚本内置导出即可（写文件时做 RFC4180 引号转义）。
7. **写报告** `scraper/output/reports/extract_report.md`：
   - 前置检查结果（raw 数量、DB 大小、Node 版本）；
   - 全量统计（第 5.3 节各项）；
   - 抽样核对的 3 篇：article_id、抽查到的 URL 与原文是否一致；
   - 幂等验证结果；
   - 异常与已知问题（无正文件数、解析错误列表）。

## 7. 验收标准

- [ ] `data/images.db` 存在，`article_images` 行数 > 0 且有图文章占比合理（正文多为图文混排，预期有图文章数千篇以上）；
- [ ] 全量运行 0 崩溃；解析错误单独记录，不吞掉；
- [ ] 重复运行后行数不变（幂等）；
- [ ] Top 域名以 `img.dxsbb.com` 为主；
- [ ] 四件产出物齐全：`images.db`、`article_images.csv`、`ocr_candidates.csv`、`extract_report.md`；
- [ ] `data/dxsbb.db` 的修改时间与大小未变化（证明主库未被改动）。

## 8. 完成后的交付动作

1. 将 `data/images.db`、`scraper/output/reports/article_images.csv`、`scraper/output/reports/ocr_candidates.csv`、`scraper/output/reports/extract_report.md` 四个文件打包为一个 zip（预计只有几 MB）：
   ```bash
   cd /项目根目录
   zip -r images_extract_result.zip data/images.db \
       scraper/output/reports/article_images.csv \
       scraper/output/reports/ocr_candidates.csv \
       scraper/output/reports/extract_report.md
   ```
2. 向用户汇报：zip 路径 + 报告里的核心数字（图片总数、有图文章数、OCR 候选数）。
3. **不要**把任何内容推送到 Git 仓库，等待用户确认。

## 9. 备注

- 本任务假设 raw HTML 已覆盖全部已抓文章；若发现 raw 文件名里的 article_id 有少量在库中不存在，按“以文件为准”收录，并在报告中列出数量。
- 图片文件本身不下载、不镜像，本任务只记录 URL。
- 将来若要用图片：在 `images.db` 上 `ATTACH 'dxsbb.db'`，即可 JOIN `articles` 得到标题/栏目，无需改动主库。
