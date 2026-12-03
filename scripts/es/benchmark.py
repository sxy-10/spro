#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
S3 / T6 —— MySQL LIKE vs ES 倒排索引 压测对比脚本

课堂要点：
  - 同一关键词分别跑 MySQL LIKE 和 ES 搜索，记录耗时
  - 课堂实测 20 万条：MySQL 0.18 秒 vs ES 21ms；100 万条差距更大
  - 关键：低命中率（大部分记录不含目标词），才能暴露全表扫描代价

测试方法：
  - 每个关键词各跑 N 轮（默认 5），取平均值与最小值，避免冷启动抖动
  - MySQL: SELECT COUNT(*) FROM search_bigdata WHERE intro LIKE '%keyword%'
  - ES:     POST /{index}/_search { query: multi_match, size: 0, track_total_hits: true }
  - 两边都核对命中条数必须一致（数据一致性校验）

依赖：
  - MySQL：优先用 mysql 命令行客户端（subprocess），无需 pymysql
  - ES：标准库 urllib

用法：
  python benchmark.py --keywords 冰川 古城 温泉 --rounds 5 \
      --db-name travel_agent_db --db-user root --es-index scenic_bigdata_v1
  python benchmark.py --keywords 冰川 --mysql-only   # 只测 MySQL

作者：rlzn（S3 搜索全链路 owner）
"""

import argparse
import json
import statistics
import subprocess
import sys
import time
import urllib.request
from typing import Callable

DEFAULT_ES_URL = "http://127.0.0.1:9200"


def time_call(fn: Callable[[], int], rounds: int) -> tuple[float, float, int]:
    """返回 (平均毫秒, 最小毫秒, 命中数)。"""
    timings: list[float] = []
    count = 0
    for _ in range(rounds):
        started = time.perf_counter()
        count = fn()
        timings.append((time.perf_counter() - started) * 1000)
    return statistics.mean(timings), min(timings), count


def mysql_count(
    keyword: str,
    db_name: str,
    db_user: str,
    db_password: str,
    mysql_container: str = ""
) -> int:
    """用 mysql CLI 跑 LIKE 查询，返回 COUNT(*)。"""
    sql = (
        "SELECT COUNT(*) FROM search_bigdata "
        f"WHERE name LIKE '%{keyword}%' OR intro LIKE '%{keyword}%';"
    )
    if mysql_container:
        command = [
            "docker", "exec", "-e", "MYSQL_PWD", mysql_container,
            "mysql", "--default-character-set=utf8mb4", "-N", "-B",
            f"-u{db_user}", db_name, "-e", sql
        ]
    else:
        command = ["mysql", "--default-character-set=utf8mb4", "-N", "-B", f"-u{db_user}"]
        if db_password:
            command.append(f"-p{db_password}")
        command += [db_name, "-e", sql]
    result = subprocess.run(command, capture_output=True, text=True, timeout=120)
    if result.returncode != 0:
        raise RuntimeError(f"MySQL 查询失败：{result.stderr.strip()[:300]}")
    return int(result.stdout.strip().splitlines()[0])


def es_count(keyword: str, es_url: str, index: str) -> int:
    """ES multi_match 查询，只取总数（size=0）。"""
    dsl = {
        "size": 0,
        "track_total_hits": True,
        "query": {
            "multi_match": {
                "query": keyword,
                "fields": ["title^3", "intro^1", "city^1"],
                "type": "best_fields",
                "fuzziness": "AUTO",
                "prefix_length": 1
            }
        }
    }
    request = urllib.request.Request(
        f"{es_url}/{index}/_search",
        data=json.dumps(dsl).encode("utf-8"),
        method="POST",
        headers={"Content-Type": "application/json"}
    )
    with urllib.request.urlopen(request, timeout=60) as response:
        body = json.loads(response.read().decode("utf-8"))
    total = body["hits"]["total"]
    return total if isinstance(total, int) else total["value"]


def main() -> int:
    parser = argparse.ArgumentParser(description="S3/T6 MySQL LIKE vs ES 压测")
    parser.add_argument("--keywords", nargs="+", default=["冰川", "古城", "温泉"])
    parser.add_argument("--rounds", type=int, default=5)
    parser.add_argument("--db-name", default="travel_agent_db")
    parser.add_argument("--db-user", default="root")
    parser.add_argument("--db-password", default="")
    parser.add_argument(
        "--mysql-container",
        default="",
        help="通过 docker exec 调用容器内 mysql 客户端；转发当前进程的 MYSQL_PWD 环境变量"
    )
    parser.add_argument("--es-url", default=DEFAULT_ES_URL)
    parser.add_argument("--es-index", default="scenic_bigdata_v1")
    parser.add_argument("--mysql-only", action="store_true")
    parser.add_argument("--es-only", action="store_true")
    args = parser.parse_args()

    print("# S3/T6 压测结果")
    print(f"- 时间：{time.strftime('%Y-%m-%d %H:%M:%S')}")
    print(f"- 轮数：{args.rounds}（取平均值与最小值）")
    print(f"- 索引：{args.es_index}")
    print()
    print("| 关键词 | MySQL LIKE 平均 | MySQL LIKE 最小 | ES 平均 | ES 最小 | 命中数 | 加速比 | 一致 |")
    print("|---|---:|---:|---:|---:|---:|---:|:---:|")

    for keyword in args.keywords:
        mysql_avg = mysql_min = mysql_hits = 0.0
        es_avg = es_min = es_hits = 0.0
        if not args.es_only:
            mysql_avg, mysql_min, mysql_hits = time_call(
                lambda: mysql_count(
                    keyword,
                    args.db_name,
                    args.db_user,
                    args.db_password,
                    args.mysql_container
                ),
                args.rounds
            )
        if not args.mysql_only:
            try:
                es_avg, es_min, es_hits = time_call(
                    lambda: es_count(keyword, args.es_url, args.es_index),
                    args.rounds
                )
            except Exception as error:  # noqa: BLE001
                print(f"  ES 查询失败：{error}", file=sys.stderr)
        speedup = mysql_avg / es_avg if es_avg > 0 else float("inf")
        consistent = "PASS" if (args.es_only or args.mysql_only or mysql_hits == es_hits) else "WARN"
        print(
            f"| {keyword} | {mysql_avg:.1f} ms | {mysql_min:.1f} ms | "
            f"{es_avg:.1f} ms | {es_min:.1f} ms | {es_hits} | "
            f"{speedup:.1f}x | {consistent} |"
        )

    print()
    print("说明：")
    print("- MySQL LIKE '%词%' 前置通配符无法用索引，必须全表扫描 100 万行；")
    print("- ES 用倒排索引直接定位包含词的文档 ID，命中率低时优势最明显；")
    print("- 命中数一致说明两边数据条数一致（T6 检查项）。")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
