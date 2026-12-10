# 全量图像提取与图像识别（OCR）报告

> 项目：大学生必备网（dxsbb.com）信息提取 — 阶段二：图片下载 + RapidOCR 识别
> 完成时间：2026-12-10 09:15
> 执行环境：Windows 10（26300）、Node v26.14.0、Python 3.12（venv: `D:\AIjob\大学生网站信息\.venv_ocr`）、RTX 3070 8GB（驱动 621.40）

---

## 1. 核心数字

| 指标 | 数值 |
|---|---|
| 提取图片行（阶段一已完成） | 42,951 行 / 19,921 个唯一 URL / 27,300 篇有图文章 |
| 下载成功 | **19,773 / 19,921（99.26%）**，共 4.84 GB |
| 下载失败（站点已删图，HTTP 404/403） | 148 个 URL（涉及 155 个引用行） |
| OCR 完成 | **19,773 / 19,773（100%），0 错误** |
| OCR 文本总行数 | 2,524,344 行 |
| 无文字图片（照片/logo/装饰图） | 659 张（n_lines=0） |
| 文字置信度 | 均值 0.955（有文字图），最低文本行 >0.5，无低置信污染行 |
| 单张耗时 | 中位 0.86 s；>60 s 仅 562 张（全为超大分数表，CPU 阶段），>600 s 为 0 |
| 文章覆盖 | 25,283 / 27,300 篇（92.6%）至少一张图有 OCR 文本 |

## 2. 交付物清单

| 文件 | 说明 |
|---|---|
| `data/ocr.db` | ★ OCR 结果主表（36.2 MB）：`ocr_results(url PK, text, n_lines, score, engine, elapsed_ms, ts)`，19,773 行 |
| `scraper/output/reports/ocr_results.csv` | ★ 文章↔图片↔文本宽表（37.7 MB，42,796 行）：`article_id, img_index, url, text` |
| `data/image_files.db` | 下载清单：`downloads(url PK, local_path, bytes, status, error, ts)` |
| `scraper/output/images/` | 已下载图片 19,773 个文件（4.84 GB，本地保留，不入 zip） |
| `scraper/output/reports/ocr_run.log` | 全量 OCR 运行日志（分块进度、失败计数） |
| `scraper/tools/download_images.js` | 下载器（断点续传、魔数校验、3 并发） |
| `scraper/tools/ocr_images.py` | OCR 管线（断点续跑、多/单进程、tile 切块、CSV 导出） |

## 3. 处理链路

1. **提取**（阶段一，已在 `extract_report.md`）：从 27,764 篇原始 HTML 的正文区 `div.content → div.mark` 提取 `<img>`，规范化 URL、去垃圾图、跨文章去重 → 42,951 行 / 19,921 唯一 URL。
2. **下载**：URL 按域名镜像到本地（`img.dxsbb.com/...` 保持路径；外链进 `_external/{host}/`），魔数校验（JPEG/PNG/GIF/BMP/WEBP）、3 次重试、失败留清单。
3. **OCR**：RapidOCR（PP-OCRv4 det+rec，关闭方向分类器 `use_cls=False`，经 A/B 验证文本相似度 ≥0.978）。高图按 2000px 高、120px 重叠切块后逐块识别，行序拼接。

## 4. 性能与工程记录

- **CPU 阶段**（00:15–05:05）：10 进程 × 2 线程调优配置，普通图约 1.4 img/s；但尾部大分数表图平均 44.7 s/张（最大 417 s），整体无法在期限内完成 → 转 GPU。
- **GPU 启用**：onnxruntime-gpu 1.22.0 + nvidia-cudnn-cu12 9.5.1.17（钉版）+ cublas/cufft/cuda-runtime DLL 经 PATH + `ort.preload_dlls()`。单图重负载 67 s → 1.0 s（CPU→GPU，约 60–100×），质量相似度 0.97–1.0。
- **关键故障与修复（已复现验证）**：4 进程并行 GPU 时 Windows 驱动持续报错（nvlddmkm 事件 ID 13，2 小时 5,467 条），推理超时回退 CPU，单图耗时恶化至 748–3,922 s；**改为单进程 GPU 后驱动事件 0 条**，同 4 张“病态图”耗时降为 0.4–5.0 s。最终采用“单进程 GPU + 每 800 张重建进程”分块跑完剩余 11,770 张（07:35–09:15，峰值 6–12 img/s）。
- **故障窗口数据修复**：05:00–06:30 期间 12 行异常耗时记录已全部用干净单进程重跑覆盖；重跑前后 `n_lines` 与 `score` 完全一致（引擎确定性），证明旧文本本身有效，仅耗时不正常。

## 5. 质量核对记录

1. **超大表验证**：一分一段巨表（3,120×9,817px，切 5 块，1,437 行文本）识别 5.4 s、score 0.993，开头即“天水师范学院2023年省外各省各专业录取分数线一览表 / 文史（历史类）/ 理工（物理类）/ 不分文理 / 备注 / 省控线”，结构正确。
2. **逐字抽样**：文章 111645（一分一段）14/14 图 OCR；文章 939（英语真题）文本与原文人工比对一致。
3. **OCR 候选 56 篇**（正文极少、图片为主的文章）：307/307 张图全部完成 OCR。
4. **确定性验证**：12 张重跑图行数、置信度与首跑完全相同。
5. **数据完整性**：ocr_results 行数 = 下载成功数 19,773，一一对应；engine 全部 `rapidocr`，错误行 0。
6. **主库未被触碰**：`data/dxsbb.db` 全程只读（mtime 保持 2026-12-08 16:58）。

## 6. 已知限制与说明

- **148 张死图**：站点已删除（147 张 404 + 1 张 403→404，两次重试验证），涉及 155 个文章引用行；CSV 中这些行自然缺失，缺口已全量解释。
- **OCR 仅存纯文本**：未保存每行坐标框；表格类图片可按行序辅助还原，但列对齐需人工判断。
- **表格图片方向**：巨表多为无表头线框表格，行文本以 `\n` 分隔、单元格顺序为检测顺序（一般自左向右逐行），跨列单元格可能单独成行。
- 1 张外链图（mbiz.qpic.cn 微信图床，`http://` 协议）URL 保留了原协议形式，与主库口径一致。
- 图片像素极小的二维码/图标类会产生空文本（659 张），属预期。

## 7. 复现命令

```bash
# 下载（断点续传）
node scraper/tools/download_images.js --all
# OCR（日常增量：单进程 GPU 分块，每块 800 张重启进程）
cd scraper
export PATH="D:/AIjob/大学生网站信息/.venv_ocr/Lib/site-packages/nvidia/{cublas,cudnn,cufft,cuda_runtime,cuda_nvrtc}/bin:$PATH"
python tools/ocr_images.py --all --workers=1 --threads=4 --no-cls --gpu --rec-batch=32 --max=800
# 导出 CSV
python tools/ocr_images.py --export-only
```

## 8. 约束合规声明

- 阶段一提取全程不联网；本阶段下载/OCR 为显式授权范围。
- `data/dxsbb.db` 只读，未修改任何现有表与脚本（新增文件均为本任务新增）。
- 全脚本 UTF-8；`ocr_images.py` 零第三方依赖（仅 node:sqlite 同级的 Python 标准库 + RapidOCR/onnxruntime 运行时本身）。
- 未向 Git 仓库推送任何内容，等待用户确认后处理。
