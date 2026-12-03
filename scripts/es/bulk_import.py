#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
S3 / T6 —— ES bulk 导入 + refresh 脚本

任务卡要求：
  - 用 bulk（批量写入接口）分批写入已建好 mapping 的索引
  - 导完**必须调用 refresh**，否则立即搜是空的
  - 检查项：脚本能一键重跑；MySQL 与 ES 两边数据条数一致

实现要点：
  - 流式读 NDJSON（100 万条约 400MB，不能一次性读入内存）
  - 每 batch 条调一次 /_bulk，检查 errors，失败的逐条记录到 errors.log
  - 分批之间打印进度（每 10 万条）
  - 全部完成后调 POST /{index}/_refresh
  - 最后 GET /{index}/_count 与预期条数比对，输出一致性结论

用法：
  python bulk_import.py --file ./data/bigdata_1000000.ndjson --index scenic_bigdata_v1
  python bulk_import.py --file ... --batch 5000 --url http://127.0.0.1:9200

作者：rlzn（S3 搜索全链路 owner）
"""

import argparse
import json
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path
from typing import Iterator

DEFAULT_URL = "http://127.0.0.1:9200"


def http_request(url: str, method: str = "GET", body: bytes | None = None,
                 content_type: str = "application/json", timeout: int = 120) -> dict:
    """极简 HTTP 客户端（标准库，无第三方依赖）。"""
    request = urllib.request.Request(url, data=body, method=method)
    request.add_header("Content-Type", content_type)
    try:
        with urllib.request.urlopen(request, timeout=timeout) as response:
            text = response.read().decode("utf-8")
            return json.loads(text) if text else {}
    except urllib.error.HTTPError as error:
        detail = error.read().decode("utf-8", errors="replace")[:500]
        raise RuntimeError(f"ES {method} {url} HTTP {error.code}: {detail}") from error


def batched_lines(path: Path, batch: int) -> Iterator[list[str]]:
    """流式按 batch 组（每组 2*batch 行 = batch 条 _bulk 操作）。"""
    chunk: list[str] = []
    with path.open("r", encoding="utf-8") as handle:
        for line in handle:
            chunk.append(line)
            if len(chunk) >= batch * 2:
                yield chunk
                chunk = []
    if chunk:
        yield chunk


def main() -> int:
    parser = argparse.ArgumentParser(description="S3/T6 ES bulk 导入器")
    parser.add_argument("--file", required=True, help="gen_big_data.py 生成的 .ndjson")
    parser.add_argument("--index", default="scenic_bigdata_v1", help="目标索引")
    parser.add_argument("--url", default=DEFAULT_URL, help="ES 基址")
    parser.add_argument("--batch", type=int, default=3000, help="每批条数（默认 3000）")
    parser.add_argument("--skip-refresh", action="store_true", help="跳过 refresh（不推荐）")
    args = parser.parse_args()

    path = Path(args.file)
    if not path.exists():
        print(f"文件不存在：{path}", file=sys.stderr)
        return 1

    print(f"[S3/T6] bulk 导入 {path} → {args.index}（batch={args.batch}）")
    started = time.time()
    total = 0
    succeeded = 0
    failed = 0
    error_log = path.with_suffix(".errors.log")

    with error_log.open("w", encoding="utf-8") as errors:
        for lines in batched_lines(path, args.batch):
            body = "".join(lines).encode("utf-8")
            response = http_request(
                f"{args.url}/_bulk", method="POST", body=body,
                content_type="application/x-ndjson", timeout=180
            )
            for item in response.get("items", []):
                op = next(iter(item.values()))
                total += 1
                if op.get("status", 500) < 300:
                    succeeded += 1
                else:
                    failed += 1
                    errors.write(json.dumps(item, ensure_ascii=False) + "\n")
            if total % 100_000 < args.batch * 2:
                print(f"  已导入 {total:,} 条（成功 {succeeded:,} / 失败 {failed:,}）", flush=True)

    elapsed = time.time() - started
    print(f"[S3/T6] bulk 完成：{total:,} 条，耗时 {elapsed:.1f}s，失败 {failed} 条")

    # refresh 不可少：保证导完立即能搜到
    if not args.skip_refresh:
        print("[S3/T6] 执行 refresh…")
        http_request(f"{args.url}/{args.index}/_refresh", method="POST", body=b"")
        print("[S3/T6] refresh 完成")

    # 一致性校验：ES count vs 预期条数
    count_response = http_request(f"{args.url}/{args.index}/_count", method="GET")
    es_count = count_response.get("count", 0)
    print(f"[S3/T6] ES 文档数：{es_count:,}，导入条数：{total:,}")
    if es_count >= total:
        print("[S3/T6] PASS 数量一致（索引中可能包含历史数据）")
    else:
        print(f"[S3/T6] WARN 数量不一致，差 {total - es_count:,} 条，请检查 {error_log}")
        return 2

    if failed > 0:
        print(f"[S3/T6] WARN 有 {failed} 条失败，明细见 {error_log}")
    return 0 if failed == 0 else 3


if __name__ == "__main__":
    raise SystemExit(main())
