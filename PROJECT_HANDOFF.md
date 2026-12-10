# 项目交接说明 — 大学生必备网（dxsbb.com）信息提取

> 本文件用于替代 Qoder 记忆文件跨设备迁移。新电脑 / 新会话的 Qoder 请先完整阅读本文件，再打开 `大学生必备网_全站信息清单.xlsx`、`scraper/db/schema.sql` 和 `scraper/scrape.js`。
> 最后更新：2026-12-08（院校/专业/考研管线 + 数值表结构化完成）

## 1. 项目背景与目标

- 从 dxsbb.com（大学生必备网）提取全站栏目与内容数据，落地为本地 SQLite 数据库，供本人分析使用。
- 最终交付：SQLite 主库 + 按需导出的 Excel（中文列名 + 摘要页，给本人看）+ 原始 HTML 归档。
- 合规边界：**正文全文只入库做本地分析，不对外发布；对外只使用自主整理的统计表。** 项目仓库/数据保持私有。

## 2. 用户已拍板的决策（2026-12-07）

1. **用途**：仅本地分析，不对外发布正文。
2. **抓取范围**：清单里全部 ~120 个栏目；历史文章通过标签页/文章 ID 遍历补齐；纳入院校详情页（约 2000–3000 校 × 20 模块）、专业详情页（845+ 专科）、考研院校 18 维度、数值表（分数线/一分一段/投档线/排名榜单）。
3. **更新策略**：一次性全量 + 每月增量（按 article_id upsert）；数值表保留"抓取批次"字段。
4. **建模粒度**：分数类拆标准字段（省份/年份/批次/科类/分数）；院校 20 个模块采用"一校一模块一行"长表；文章正文纯文本与表格 JSON 分开存。
5. **图片**：只存 URL，不下载。
6. **存储与技术**：SQLite 主库 + 按需 Excel 导出；DB 放项目目录并自动备份；字段命名用英文；允许 `npm install`。

## 3. 站点事实与抓取要点（已实测）

- **首页** `https://www.dxsbb.com/` 对脚本请求持续返回 HTTP 500（"新建会话失败"，2026-12-07 多次验证），栏目页/文章页/院校页正常。这是站点自身问题，与网络无关；换机器后先跑小样本验证。
- 访问方式：完整浏览器 UA + HTTP/1.1 + Accept-Language 即可；**不需要 cookie**；页面为服务端渲染 UTF-8 HTML，无 JS 依赖。
- robots.txt 仅禁止 `/m/`、`/xcx/`；移动站 m.dxsbb.com 栏目页可用，部分栏目比 PC 多子栏目（选科要求、试卷类型）。
- **三个频道，顶部导航互相独立**：
  - 高考频道：入口 `/`（数据型，最大）
  - 考研频道：入口 `/news/list_86.html`
  - 大学四年频道：入口 `/news/list_4.html`（含四六级、计算机二级、求职就业）
- **URL 规律**：
  - 栏目列表：`/news/list_{ID}.html`
  - 文章详情：`/news/{文章ID}.html`
  - 院校详情：`/school/{校名}.html`
  - 专业详情：`/zhuanye/benke|zhuanke|zhiben/{专业名}.html`
  - 标签聚合：`/news/?list_mark-{标签}.html`；专题：`/news/?list_topic-{ID}.html`
- **栏目页是聚合页**：每个分组只展示前 N 篇（通常 5 篇），无翻页（`list_97_2.html` → 404）。补齐历史文章必须走标签页或按文章 ID 遍历；文章 ID 为连续数字（数万到十几万量级）。
- **文章 HTML 结构**：`div#article` > `h1`（标题）+ `div.update`（"更新：... 发布：大学生必备网"）+ `div.content`（正文，可能含多个 `<table>`）+ `div.mark`（标签）。
- 文章自带面包屑（`当前位置`），可能与进入它的栏目不一致（文章归属自己的栏目），入库时栏目字段与文章面包屑都要保留。
- **院校详情页 = 20 个模块**：院校介绍、是否 985/211、是否双一流、公办民办、招生章程、招生专业、选科要求、双一流学科、学科评估、重点学科、一流本科专业建设点、特色专业、王牌专业、招生计划、录取分数、录取规则、就业情况、学费标准、奖助学金、校区地址。
- **专业详情页 = 7 个模块**：专业介绍、开设院校、就业方向、选科要求、特色专业、学科排名、专业排名。
- **大学名单页**（list_88）：服务端渲染的筛选表，默认展示双一流 147 行；字段：序号/学校/省份/城市/层次/性质/985/211/双一流/详情；筛选维度：省份、城市、办学层次、办学性质（公办/民办/中外合作）、主管部门（教育部属/其他部属/省部共建/地方主管）、重点建设（985/211/双一流/保研资格/双高计划）。全量院校需按筛选参数获取或直接遍历 /school/ 页面。
- 图片域名：img.dxsbb.com（只存 URL）。
- 学科评估共 13 门类（哲学 766、经济学、法学、教育学、文学、历史学、理学、工学、农学、医学、管理学 776、艺术学 777、专业学位 884；中间门类 ID 未逐一记录，可在 list_712 页面导航确认）。

## 4. 已完成的产出（2026-12-07 已升级为 DB 版）

```
大学生网站信息\
├── PROJECT_HANDOFF.md                  ← 本文件
├── 大学生必备网_全站信息清单.xlsx       ← 全站清单，6 个工作表：
│     频道总览 / 高考频道 / 考研频道 / 大学四年频道 / 详情页与数据表 / 页面URL与规模
├── data\
│   ├── dxsbb.db                        ← ★ SQLite 主库（WAL 模式）
│   ├── backups\                        ← 每批次自动备份（VACUUM INTO）
│   └── *.html                          ← 早期样本 HTML（含 cookies 临时文件可删）
└── scraper\
    ├── scrape.js                       ← ★ DB 版抓取器（sample/lists/articles/full 四种模式）
    ├── config\columns.js               ← ★ 全量栏目配置（3 频道 ~180 栏目条目）
    ├── lib\
    │   ├── http.js                     ← 请求（UA/重试/重定向/超时）
    │   └── parse.js                    ← 三种解析器（列表/文章/院校名单表）
    ├── db\
    │   ├── schema.sql                  ← ★ 17 表 + FTS5 schema
    │   ├── init.js                     ← DB 初始化（node:sqlite 内置驱动）
    │   ├── store.js                    ← DB 存取层（批次/upsert/日志）
    │   └── smoke.js                    ← 冒烟测试（8 项全通过）
    └── output\raw\                     ← 抓取的原始 HTML（DB 里存相对路径）
```

**环境**：Node 已通过 winget 安装（`C:\Program Files\nodejs`，v26.14.0），使用内置 `node:sqlite`（DatabaseSync），FTS5 trigram 可用，零 npm 依赖。
**DB 初始化**：`cd scraper && node db/init.js`；冒烟测试：`node db/smoke.js`。
**小样本验证（DB 版）**：列表面 97/712/88 + 分数线 180/一分一段 223/投档线 1001，识别 stub 412 篇、详情 5 篇、院校 147 行、0 错误；FTS 中文搜索、表格 JSON、批次/日志/备份均验证通过。

## 5. 脚本说明（DB 版）

- `node scrape.js sample`：小样本（97/712/88 三栏 + 每栏 3 篇）。
- `node scrape.js lists [--columns=97,712]`：抓栏目列表页 → 文章 stub 入库（fetched_at 为空=待抓）+ 院校名单表入库。
- `node scrape.js articles [--max=N]`：抓全部待抓文章详情（断点续抓：只抓 fetched_at IS NULL）。
- `node scrape.js schools [--max=N]`：院校详情页 20 模块 → school_modules + 文章 stub。
- `node scrape.js majors [--max=N]`：专业目录页 7 模块 → major_modules + 文章 stub。
- `node scrape.js kaoyan [--max=N]`：考研院校页 15 维度 → kaoyan_school_info + 文章 stub。
- `node scrape.js sitemap`：抓 sitemap.xml 补发现历史文章（只落 stub）。
- `node scrape.js full`：lists + schools + majors + kaoyan + articles。
- 每批次自动：写 crawl_batches / fetch_log / fetch_errors，结束 VACUUM INTO 备份到 data/backups。
- 解析器行为与旧版一致（lib/parse.js）；请求间隔 0.9s、重试 2 次、浏览器 UA。

## 6. 已实测的重要站点事实（2026-12-07 DB 版新发现）

- **一分一段表文章正文是图片**（img.dxsbb.com），无表格 → `one_score_one_rank` 无法从正文提取，只能存 URL/图片。此类数值表待用户定夺处理方式。
- **投档线文章表格很大**（单篇 6678 行 × 6 列，含院校代号/专业组/投档最低分），表格 JSON 入库可行。
- 学科评估类文章为真表格（如 59 行×4 列），可直接结构化。
- 栏目页一次可发现 70–108 篇文章（如 list_180 分组 36 个、文章 108 条），比旧样本多。

## 7. 下一步计划（待实施）

> **2026-12-08 抓取完成快照**（全站一次性全量已收尾，三类名单发现已收敛）：
> 1. ✅ 全量列表（172 栏目）+ **27,764 篇文章详情全部入库**（0 待抓；含各院校/专业/考研模块文章）。
> 2. ✅ 数值表 4 类：一分一段 25,662 / 投档线 60,342 / 分数线 477 / 排名榜单 9,144 行（全站文章表格 20,507 张）。
> 3. ✅ 院校 **1,127 所**（147 名单页 + 980 文章链接发现，含二轮 128 所），全部抓取完成；school_modules 17,072 行。
> 4. ✅ 专业 887 个（764 成功 + 123 站点 404）；major_modules 3,315 行。
> 5. ✅ 考研院校 296 所（290 成功 + 5×404 + 1 老版页）；kaoyan_school_info 3,792 行。
> 6. ✅ 发现已收敛：以 27,764 篇全量 HTML 重跑 discover_schools/majors/kaoyan，新增均为 0。
> 7. ✅ 终版 Excel 已导出（14 sheet）。
> 待办：data/backups 已达 2.8GB / 23 份（每批次整库备份），清理策略待用户确认；标签页仍 500，历史补抓依赖 sitemap；艺考类一分一段/分数线细分格式留待后续；每月增量（articles.fetched_at IS NULL + upsert）机制可直接复用现有工具链。

## 6b. 2026-12-08 新增站点事实与实现

- **列表筛选接口不可用**：list_88 的“省份/城市/层次/性质/主管部门/重点建设”筛选走 `POST /school/`（form-data，值经 JS `escape()`），该接口与首页同样返回站点级 500（"新建会话失败"），GET 也一样 → 全量院校名单只能靠文章内 `/school/` 链接挖掘（999 唯一）。
- **专业目录页不可枚举**：`/zhuanye/` 返回 500，`/zhuanye/benke/` 为 IIS 403.14 目录禁止；专业名只能从文章内 `/zhuanye/` 链接挖掘（887 唯一）。专业详情页 URL `https://www.dxsbb.com/zhuanye/{benke|zhuanke|zhiben}/{专业名}.html` 可直连，无 referer 要求。
- **专业详情页 = 模块目录页**：页面本身只列出【专业介绍/开设院校/就业方向/选科要求/特色专业/学科排名/专业排名】各一篇 /news 文章的链接；major_modules 的 value_json 存 `{article_id,title,url}` 关联，正文在 articles 表。
- **考研院校页**：`https://www.dxsbb.com/kaoyan/{校名}.html`，新版页面含"最近更新"块（15 个【标签】维度文章：985-211/双一流吗/一流学科/重点学科/学科评估/招生简章/专业目录/招生计划/参考书目/报考条件/报录比例/收费标准/奖助学金/复试分数/复试内容），module_code 前缀 `ky_`；少量老版页面（约 8.9KB）无该块，只能跳过。考研院校名单同样靠文章内 `/kaoyan/` 链接挖掘（296 唯一）。
- **院校页无互链**、sitemap 只含 /news/ URL → 院校/专业/考研三类名单都是"文章链接挖掘"路线；后续若抓到新文章可重跑 tools/discover_*.js 增量补充。
- 新增模式：`node scrape.js majors`（专业目录 7 模块）、`node scrape.js kaoyan`（考研院校 15 维度）；`full` = lists+schools+majors+kaoyan+articles。
- 新增工具：`tools/discover_majors.js`、`tools/discover_kaoyan.js`（从 output/raw/*.html 挖链接入队，默认 dry-run，`--write` 落库）。

## 8. 用户协作偏好

- 中文交流；偏好分阶段交付，抓取类任务先小样本再放量。
- 技术选型已定：SQLite 主库 + Excel 导出 + 原始 HTML 归档；字段英文、列名中文。
- 决策问题先问清再动手；不要求时不要额外扩展功能。

## 9. 注意事项

- 抓取内容有版权：仓库私有，不发布正文；对外只用整理后的统计表。
- 首页 500 属站点问题，栏目页可直接访问；新机器先验证小样本再全量。
- `data\cookies*.txt` 为临时文件，可直接删除。
- 项目已建 git 仓库（main 分支）并推送至私有仓库 https://github.com/yumengwang63-eng/student-information-database ，DB 经 Git LFS 管理；data/backups 与 scraper/output/raw 不入库。
- 新 Qoder 接手建议：先读本文件 → 看 Excel 清单 → 读 scrape.js → 再与用户确认 SQLite schema 开工。

## 10. 2026-12-10 阶段二：图片下载 + 全量 OCR 完成

- **产出**：`data/ocr.db`（19,773 行，36 MB）+ `scraper/output/reports/ocr_results.csv`（42,796 行，37.7 MB）+ `data/image_files.db`（下载清单）+ `scraper/output/reports/ocr_report.md`（完整报告）+ 项目根 `ocr_full_result.zip`（17 MB）。图片文件 `scraper/output/images/`（4.84 GB，19,773 个）本地保留不打包。
- **数字**：19,921 唯一图片 URL，下载成功 19,773（99.26%，148 张死图 404/403 已核实）；RapidOCR 全量识别 19,773/19,773，0 错误，文本 252 万行，均值置信度 0.955，中位 0.86 s/张；25,283/27,300 篇有图文章有 OCR 文本。
- **关键工程结论**：RapidOCR 用 GPU 需 onnxruntime-gpu 1.22.0 + nvidia-cudnn-cu12 9.5.1.17 钉版 + nvidia/*/bin 加 PATH + preload_dlls()；**必须单进程**——多进程并发 CUDA 会触发 Windows 驱动 nvlddmkm 事件风暴导致推理回退 CPU（单图恶化到千秒级）。全量运行方式：单进程 GPU + 每 800 张重建进程分块。
- **工具**：`scraper/tools/extract_images.js`（阶段一提取）、`download_images.js`（下载，断点续传）、`ocr_images.py`（OCR，断点续跑，--export-only 导出 CSV）。
- 主库 `data/dxsbb.db` 全程只读未改动；内容未推送 Git，待用户确认。
