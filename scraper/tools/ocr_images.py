#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""离线 OCR：对已下载图片跑 RapidOCR，结果写入 data/ocr.db（断点续跑）

用法（scraper/ 目录）:
  python tools/ocr_images.py --article-ids=1,2,3   # 指定文章（按 images.db 映射）
  python tools/ocr_images.py --all                 # 全部已下载图片
  python tools/ocr_images.py --export-only         # 只导出 CSV
"""
import argparse
import csv
import os
import sqlite3
import sys
import time

import cv2
import numpy as np

SCRAPER_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PROJECT_DIR = os.path.dirname(SCRAPER_DIR)

TILE_H = 2000
TILE_OVERLAP = 120

_ENGINE = None


def _engine_kwargs(threads, no_cls, gpu=False, rec_batch=0):
    kw = {}
    if threads > 0:
        kw['intra_op_num_threads'] = threads
        kw['inter_op_num_threads'] = threads
    if no_cls:
        kw['use_cls'] = False
    if gpu:
        kw['det_use_cuda'] = True
        kw['rec_use_cuda'] = True
    if rec_batch > 0:
        kw['rec_batch_num'] = rec_batch
    return kw


def _worker_init(threads, no_cls, gpu=False, rec_batch=0):
    global _ENGINE
    if gpu:
        import onnxruntime as ort
        try:
            ort.preload_dlls()
        except Exception:
            pass
    from rapidocr_onnxruntime import RapidOCR
    _ENGINE = RapidOCR(**_engine_kwargs(threads, no_cls, gpu, rec_batch))


def _worker_run(job):
    url, img_path = job
    st = time.time()
    try:
        text, n_lines, score = ocr_one(_ENGINE, img_path)
        return url, text, n_lines, score, 'rapidocr', int((time.time() - st) * 1000), None
    except Exception as e:
        return url, '', 0, -1.0, 'rapidocr-error:' + str(e)[:200], 0, str(e)


def parse_args():
    p = argparse.ArgumentParser()
    p.add_argument('--images-db', default=os.path.join(PROJECT_DIR, 'data', 'images.db'))
    p.add_argument('--manifest', default=os.path.join(PROJECT_DIR, 'data', 'image_files.db'))
    p.add_argument('--ocr-db', default=os.path.join(PROJECT_DIR, 'data', 'ocr.db'))
    p.add_argument('--out-dir', default=os.path.join(SCRAPER_DIR, 'output', 'images'))
    p.add_argument('--csv', default=os.path.join(SCRAPER_DIR, 'output', 'reports', 'ocr_results.csv'))
    p.add_argument('--article-ids', default='')
    p.add_argument('--all', action='store_true')
    p.add_argument('--max', type=int, default=0)
    p.add_argument('--workers', type=int, default=1)
    p.add_argument('--threads', type=int, default=0)
    p.add_argument('--no-cls', action='store_true')
    p.add_argument('--gpu', action='store_true')
    p.add_argument('--rec-batch', type=int, default=0)
    p.add_argument('--export-only', action='store_true')
    return p.parse_args()


def connect_ro(path):
    return sqlite3.connect(f'file:{path}?mode=ro', uri=True)


def load_worklist(args):
    ids = [int(x) for x in args.article_ids.split(',') if x.strip()] if args.article_ids else []
    img = connect_ro(args.images_db)
    man = connect_ro(args.manifest)
    file_map = {}
    for url, rel in man.execute("SELECT url, local_path FROM downloads WHERE status='ok'").fetchall():
        file_map[url] = rel
    if ids:
        ph = ','.join('?' * len(ids))
        rows = img.execute(f'SELECT DISTINCT url FROM article_images WHERE article_id IN ({ph})', ids).fetchall()
    else:
        rows = img.execute('SELECT DISTINCT url FROM article_images').fetchall()
    img.close()
    man.close()
    work = [(u, file_map[u]) for (u,) in rows if u in file_map]
    work.sort(key=lambda x: x[0])
    return work


def ocr_one(engine, img_path):
    data = np.fromfile(img_path, dtype=np.uint8)
    img = cv2.imdecode(data, cv2.IMREAD_COLOR)
    if img is None:
        raise ValueError('cannot decode image: ' + img_path)
    h, w = img.shape[:2]
    tiles = []
    if h > TILE_H:
        y = 0
        while y < h:
            tiles.append(img[y:min(y + TILE_H, h), :])
            if y + TILE_H >= h:
                break
            y += TILE_H - TILE_OVERLAP
    else:
        tiles.append(img)
    texts = []
    scores = []
    for tile in tiles:
        res, _ = engine(tile)
        if not res:
            continue
        for _box, text, score in res:
            if text:
                texts.append(text)
                scores.append(float(score))
    avg = sum(scores) / len(scores) if scores else 0.0
    return '\n'.join(texts), len(texts), avg


def export_csv(args, ocr, img):
    rows = ocr.execute('SELECT url, text FROM ocr_results').fetchall()
    text_map = {u: t for u, t in rows}
    mapping = img.execute('SELECT article_id, img_index, url FROM article_images ORDER BY article_id, img_index').fetchall()
    out = []
    for aid, idx, url in mapping:
        if url in text_map:
            out.append((aid, idx, url, text_map[url]))
    os.makedirs(os.path.dirname(args.csv), exist_ok=True)
    with open(args.csv, 'w', encoding='utf-8', newline='') as f:
        wr = csv.writer(f)
        wr.writerow(['article_id', 'img_index', 'url', 'text'])
        wr.writerows(out)
    return len(out)


def main():
    args = parse_args()
    ocr = sqlite3.connect(args.ocr_db)
    ocr.execute('''CREATE TABLE IF NOT EXISTS ocr_results (
        url TEXT PRIMARY KEY,
        text TEXT NOT NULL,
        n_lines INTEGER NOT NULL,
        score REAL,
        engine TEXT NOT NULL,
        elapsed_ms INTEGER,
        ts TEXT NOT NULL
    )''')
    ocr.commit()

    if args.export_only:
        img = connect_ro(args.images_db)
        n = export_csv(args, ocr, img)
        img.close()
        ocr.close()
        print(f'CSV 导出行数: {n} -> {args.csv}')
        return

    work = load_worklist(args)
    done_set = {u for (u,) in ocr.execute('SELECT url FROM ocr_results').fetchall()}
    pending_all = [(u, rel) for u, rel in work if u not in done_set]
    pending = pending_all[:args.max] if args.max > 0 else pending_all
    print(f'清单 URL: {len(work)} | 已完成: {len(work) - len(pending_all)} | 本次待处理: {len(pending)}', flush=True)

    if pending:
        t0 = time.time()
        ok = fail = 0

        def record(url, text, n_lines, score, eng, ms):
            nonlocal ok, fail
            ts = time.strftime('%Y-%m-%dT%H:%M:%S')
            ocr.execute(
                'INSERT OR REPLACE INTO ocr_results (url, text, n_lines, score, engine, elapsed_ms, ts) VALUES (?,?,?,?,?,?,?)',
                (url, text, n_lines, score, eng, ms, ts))
            if score < 0:
                fail += 1
            else:
                ok += 1
            done = ok + fail
            if done <= 10 or done % 10 == 0:
                el = time.time() - t0
                rate = done / el if el > 0 else 0
                eta = (len(pending) - done) / rate if rate > 0 else 0
                print(f'[{done}/{len(pending)}] ok={ok} fail={fail} {rate:.2f} img/s ETA {eta / 60:.1f}min', flush=True)
            if done % 20 == 0:
                ocr.commit()

        jobs = [(url, os.path.join(args.out_dir, rel)) for url, rel in pending]
        if args.workers > 1:
            import multiprocessing as mp
            ctx = mp.get_context('spawn')
            with ctx.Pool(args.workers, initializer=_worker_init, initargs=(args.threads, args.no_cls, args.gpu, args.rec_batch)) as pool:
                for url, text, n_lines, score, eng, ms, _err in pool.imap_unordered(_worker_run, jobs, chunksize=1):
                    record(url, text, n_lines, score, eng, ms)
        else:
            if args.gpu:
                import onnxruntime as ort
                try:
                    ort.preload_dlls()
                except Exception:
                    pass
            from rapidocr_onnxruntime import RapidOCR
            engine = RapidOCR(**_engine_kwargs(args.threads, args.no_cls, args.gpu, args.rec_batch))
            for url, img_path in jobs:
                st = time.time()
                try:
                    text, n_lines, score = ocr_one(engine, img_path)
                    record(url, text, n_lines, score, 'rapidocr', int((time.time() - st) * 1000))
                except Exception as e:
                    record(url, '', 0, -1.0, 'rapidocr-error:' + str(e)[:200], 0)
        ocr.commit()

    img = connect_ro(args.images_db)
    n = export_csv(args, ocr, img)
    img.close()
    total = ocr.execute('SELECT COUNT(*) FROM ocr_results').fetchone()[0]
    ocr.close()
    print(f'OCR 库累计: {total} 条 | CSV 导出: {n} 行 -> {args.csv}', flush=True)


if __name__ == '__main__':
    main()
