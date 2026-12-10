# 文章图片 URL 提取报告（离线）

- 执行日期：2026-12-10
- 执行脚本：`scraper/tools/extract_images.js`（零第三方依赖，仅 `node:fs` / `node:path` / `node:sqlite`）
- 数据来源：`scraper/output/raw/article_{ID}.html` 原始 HTML 归档（全程未联网）

## 1. 前置检查

| 检查项 | 结果 | 判定 |
|---|---|---|
| raw HTML 数量 | 27,764 个 `article_*.html`（约 859MB） | ✅ ≥ 20,000 |
| 主库 `data/dxsbb.db` | 358,854,656 bytes（约 342MB） | ✅ ≥ 100MB |
| Node 版本 | v26.14.0（`node:sqlite` 可用） | ✅ ≥ v24 |

## 2. 运行方式

```bash
cd scraper
node tools/extract_images.js            # 默认：output/raw -> ../data/images.db + output/reports/*.csv
node tools/extract_images.js --max=200  # 小样本模式（按 article_id 数字序取前 N 个文件）
```

路径默认值均相对 `scraper/` 目录；`--max=0`（默认）处理全部。全量耗时约 2.3–2.4 秒（磁盘缓存热）。

## 3. 全量统计

- 扫描文件数：**27,764**
- 有正文文件数：**27,764**（全部命中 `<div class="content">` 区域）
- 无正文文件数：**0**
- 解析错误数：**0**（`errors.csv` 仅有表头）
- 图片总条数（去重后）：**42,951**
- 有图文章数：**27,300**（占 98.3%）
- 无图文章数（有正文）：**464**
- raw 文件名中的 article_id 在主库中不存在：**0**
- OCR 候选（图片 ≥1 且正文字数 <60）：**56**

### Top 10 图片域名

| 域名 | 条数 |
|---|---|
| img.dxsbb.com | 42,949 |
| www.ynjgy.edu.cn | 1 |
| mbiz.qpic.cn（实际为 http://mmbiz.qpic.cn，见 §6） | 1 |

### 单篇图片数 Top 10

| article_id | 图片数 |
|---|---|
| 2466 | 136 |
| 147595 | 126 |
| 147597 | 98 |
| 106442 | 68 |
| 147524 | 43 |
| 106449 | 38 |
| 147522 | 35 |
| 147520 | 34 |
| 106444 | 31 |
| 110688 | 30 |

## 4. 验收查询结果（在 `data/images.db` 上执行）

```sql
SELECT COUNT(*) FROM article_images;                      -- 42951
SELECT COUNT(DISTINCT article_id) FROM article_images;    -- 27300
SELECT substr(url, 9, instr(substr(url, 9), '/')-1) AS 域名, COUNT(*) n
FROM article_images GROUP BY 域名 ORDER BY n DESC LIMIT 10;
-- img.dxsbb.com 42949 / www.ynjgy.edu.cn 1 / mbiz.qpic.cn 1
SELECT article_id, COUNT(*) n FROM article_images
GROUP BY article_id ORDER BY n DESC LIMIT 10;             -- 见 §3 Top10 表
```

`source` 字段分布：content = 42,951（全部为正文图，本任务只收正文区域）。

## 5. 抽样核对（与 raw 原文逐 URL 比对）

| 类型 | article_id / 标题 | 原文 content 区 | 库中结果 | 结论 |
|---|---|---|---|---|
| 普通文章 | 1096 英语四六级考试内容和分数占比 | 1 个 `<img>` | 1 条，URL/alt 一致 | ✅ |
| 图多文章 | 2466 豆瓣好书推荐排行榜 | 140 个 `<img>`，其中 4 个 URL 重复 → 136 唯一 | 136 条，顺序与文档一致 | ✅（去重符合规格） |
| 正文是图（一分一段） | 111645 2021年天津春季高考一分一段表（中职生），正文字数 39 | 14 个 `<img>` | 14 条，14 个 URL 全部一致 | ✅ |

另在小样本（前 200 文件）阶段核对过：article_817（3 图）、article_816（2 图）、article_173（1 图），URL、alt、`img_index` 文档顺序均与原文一致。

## 6. 异常与已知问题

1. **无正文 0 篇、解析错误 0 篇**：raw 归档完整，未出现需跳过或记录错误的文件。
2. **非主域名图片 2 张**（均为主文真实引用，非跟踪像素，按规格保留）：
   - article_21325：`http://mmbiz.qpic.cn/...`（微信公众号图床的 http 外链，原文如此）；
   - article_57000：`https://www.ynjgy.edu.cn/UploadFiles/gkgs.png`（外站图片）。
3. **验收 SQL 的域名截取规则假定 `https://` 前缀（8 字符）**，上述唯一一条 `http://` URL 因此在聚合结果中显示为 `mbiz.qpic.cn`（少了首个 m），属展示层小瑕疵，`url` 字段本身完整无误。
4. **464 篇无图文章**：正文确实不含 `<img>`（纯文字/表格类），属正常分布。
5. 过滤规则（`.ico`、stat/pixel/beacon/track/counter/hm.baidu/google-analytics 黑名单、`data:` base64）在本站数据中命中极少，未产生误杀报告。

## 7. 幂等验证

| 验证项 | 第 1 次 | 第 2 次 | 第 3 次 | 结论 |
|---|---|---|---|---|
| 小样本前 200 文件 `COUNT(*)` | 14 | 14 | 14 | ✅ 一致 |
| 全量 27,764 文件 `COUNT(*)` | 42,951 | 42,951 | — | ✅ 一致 |

机制：每个文件先 `DELETE FROM article_images WHERE article_id=?` 再批量插入，外层每 500 文件一个事务

## 8. 主库未被改动（证据）

```
data/dxsbb.db | 358,854,656 bytes | mtime 2026-12-08 16:58:56 +0800   （提取前后一致）
```

全程仅以 `readOnly: true` 连接查询 `articles`（title / length(content_text)）。

## 9. 产出物清单

| 产出 | 路径 | 规模 |
|---|---|---|
| 图片库 | `data/images.db`（表 `article_images`，DDL 按任务书第 4 节照抄） | 42,951 行 / 约 10MB |
| 明细 CSV | `scraper/output/reports/article_images.csv`（article_id,img_index,url,alt） | 42,951 行 + 表头，RFC4180 转义 |
| OCR 候选 | `scraper/output/reports/ocr_candidates.csv`（article_id,title,image_count,text_len,first_image_url） | 56 行 + 表头 |
| 错误表 | `scraper/output/reports/errors.csv`（article_id,error） | 0 条（仅表头） |
| 本报告 | `scraper/output/reports/extract_report.md` | — |

未来用法：`ATTACH 'dxsbb.db'` 于 `images.db` 上即可 JOIN `articles` 取标题/栏目，无需改动主库。
