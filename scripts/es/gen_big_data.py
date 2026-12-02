#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
S3 / T6 —— 100 万条模拟景区数据生成脚本

任务卡要求：
  - "用脚本造 100 万条数据" —— 一键重跑、固定随机种子、数据可复现
  - 字段：名称 / 城市 / 省份 / 简介 / 票价
  - 关键：模拟真实搜索场景——关键词命中率低，大部分记录不含目标词、
    只有少部分命中，MySQL 全表扫描的代价才会暴露

命中率设计（为什么这样造数）：
  - 100 万条里，只有约 0.5%（5000 条）包含"冰川"这个词；
  - 只有约 1% 包含"古城"；大部分是普通景区名（山/湖/公园/古镇...）；
  - 这样 LIKE '%冰川%' 必须扫描全部 100 万行才能找出 5000 条，
    而 ES 倒排索引直接定位这 5000 个 doc id，差距才明显。

输出：
  - SQL 文件：bigdata_1m.sql          （灌 MySQL，批量 INSERT）
  - NDJSON 文件：bigdata_1m.ndjson    （bulk 灌 ES，每行一个 JSON）

用法：
  python gen_big_data.py --count 1000000 --seed 42 --out-dir ./data
  python gen_big_data.py --count 10000 --dry-run   # 快速自检

作者：rlzn（S3 搜索全链路 owner）
"""

import argparse
import json
import random
import sys
import time
from datetime import datetime
from pathlib import Path
from typing import Iterator

# ---------------------------------------------------------------------------
# 词库：所有组合都在下面这些词里挑，保证可复现且命中率可控
# ---------------------------------------------------------------------------

PROVINCES = [
    "云南", "四川", "贵州", "广西", "湖南", "浙江", "江苏", "安徽",
    "福建", "江西", "山东", "河南", "湖北", "广东", "海南", "新疆",
    "西藏", "青海", "甘肃", "陕西", "山西", "河北", "辽宁", "吉林",
    "黑龙江", "内蒙古", "宁夏", "重庆", "北京", "上海", "天津"
]

CITY_BY_PROVINCE = {
    "云南": ["昆明", "大理", "丽江", "西双版纳", "香格里拉", "曲靖"],
    "四川": ["成都", "九寨沟", "乐山", "绵阳", "甘孜", "阿坝"],
    "贵州": ["贵阳", "遵义", "黔东南", "安顺", "铜仁"],
    "广西": ["桂林", "南宁", "北海", "阳朔", "柳州"],
    "湖南": ["长沙", "张家界", "湘西", "岳阳", "衡阳"],
    "浙江": ["杭州", "嘉兴", "温州", "绍兴", "舟山"],
    "江苏": ["南京", "苏州", "无锡", "扬州", "徐州"],
    "安徽": ["合肥", "黄山", "安庆", "芜湖", "阜阳"],
    "福建": ["福州", "厦门", "泉州", "武夷山", "漳州"],
    "江西": ["南昌", "九江", "景德镇", "庐山", "赣州"],
    "山东": ["济南", "青岛", "泰安", "曲阜", "烟台"],
    "河南": ["郑州", "洛阳", "开封", "焦作", "南阳"],
    "湖北": ["武汉", "宜昌", "襄阳", "恩施", "荆州"],
    "广东": ["广州", "深圳", "珠海", "佛山", "韶关"],
    "海南": ["海口", "三亚", "儋州", "琼海", "万宁"],
    "新疆": ["乌鲁木齐", "喀什", "伊犁", "阿勒泰", "吐鲁番"],
    "西藏": ["拉萨", "日喀则", "林芝", "山南", "阿里"],
    "青海": ["西宁", "海东", "海南州", "海西", "黄南"],
    "甘肃": ["兰州", "敦煌", "张掖", "甘南", "天水"],
    "陕西": ["西安", "宝鸡", "咸阳", "延安", "汉中"],
    "山西": ["太原", "大同", "平遥", "忻州", "临汾"],
    "河北": ["石家庄", "承德", "秦皇岛", "保定", "张家口"],
    "辽宁": ["沈阳", "大连", "丹东", "锦州", "鞍山"],
    "吉林": ["长春", "吉林市", "延吉", "四平", "通化"],
    "黑龙江": ["哈尔滨", "牡丹江", "齐齐哈尔", "伊春", "大兴安岭"],
    "内蒙古": ["呼和浩特", "包头", "呼伦贝尔", "赤峰", "鄂尔多斯"],
    "宁夏": ["银川", "中卫", "吴忠", "固原", "石嘴山"],
    "重庆": ["渝中", "江北", "武隆", "大足", "黔江"],
    "北京": ["东城", "西城", "海淀", "怀柔", "延庆"],
    "上海": ["黄浦", "徐汇", "浦东", "青浦", "崇明"],
    "天津": ["和平", "河东", "滨海", "蓟州", "西青"]
}

# 普通景区词根（绝大多数记录从这里取 → 不含测试热词）
NORMAL_ROOTS = [
    "青石山", "碧水湖", "翠竹园", "龙潭谷", "白云峰", "望江楼", "古松岭",
    "清溪湾", "红叶坡", "石门洞", "明月岛", "飞瀑沟", "卧龙湾", "天鹅湖",
    "紫云阁", "金沙滩", "原始林", "风车草原", "彩虹桥", "映月潭",
    "长寿村", "百花园", "龙门峡", "栖霞寺", "仙人桥", "卧佛山",
    "玲珑塔", "珍珠泉", "翡翠谷", "银杏村", "梅花山", "芦苇荡",
    "香格里拉庄园", "云顶牧场", "茶马古道", "梯田公园", "湿地公园"
]

# 低频命中词（人工植入，构造低命中率场景）
RARE_HOT_WORDS = ["冰川", "古城", "雪山", "温泉", "古镇"]
RARE_HIT_RATE = {
    "冰川": 0.005,   # 0.5% → 5000 条
    "古城": 0.010,   # 1.0% → 10000 条
    "雪山": 0.008,
    "温泉": 0.012,
    "古镇": 0.015
}

SUFFIXES = ["景区", "公园", "风景区", "旅游区", "度假区", "生态园", "乐园", ""]

DESC_TEMPLATES = [
    "位于{city}的{name}，以自然风光著称，是当地知名的休闲旅游目的地。",
    "{name}坐落于{province}{city}，景区内植被茂密，四季景色各异，适合亲子出游。",
    "来到{city}必打卡的{name}，融合了人文历史与自然生态，游览约需2-3小时。",
    "{province}{city}的{name}是一处小众景点，游客较少，适合摄影爱好者。",
    "{name}位于{province}{city}近郊，交通便利，配套完善，是周边游的热门选择。",
    "走进{name}，感受{city}独有的山水气质；这里也是研学与团建的理想场所。",
    "{city}{name}以其清澈的湖水和清新的空气吸引着大量游客，门票价格亲民。",
    "如果去{province}旅行，{name}值得一去——它保留了完好的自然风貌与古迹。"
]


def make_name(rng: random.Random) -> str:
    """按低命中率设计生成景区名：绝大多数不含热词，少数植入热词。"""
    for word, rate in RARE_HIT_RATE.items():
        if rng.random() < rate:
            root = f"{rng.choice(CITY_BY_PROVINCE.get(rng.choice(PROVINCES), []))}{word}"
            return root + rng.choice(SUFFIXES)
    root = rng.choice(NORMAL_ROOTS)
    suffix = rng.choice(SUFFIXES)
    return root + suffix


def generate_rows(count: int, seed: int) -> Iterator[dict]:
    """生成记录（惰性迭代器，避免百万条一次性占满内存）。"""
    rng = random.Random(seed)
    for i in range(1, count + 1):
        province = rng.choice(PROVINCES)
        city = rng.choice(CITY_BY_PROVINCE[province])
        name = make_name(rng)
        # 票价：20-380 元，两位小数
        price = round(rng.uniform(20, 380), 2)
        intro = rng.choice(DESC_TEMPLATES).format(
            city=city, province=province, name=name
        )
        yield {
            "id": i,
            "name": name,
            "city": city,
            "province": province,
            "intro": intro,
            "price": price
        }


def escape_sql(value: str) -> str:
    """MySQL 字符串转义（数据均由本脚本生成，不含恶意内容）。"""
    return value.replace("\\", "\\\\").replace("'", "\\'")


def write_sql(path: Path, rows: Iterator[dict], count: int, batch: int) -> None:
    """批量写 SQL：每 batch 条一条 INSERT，减少往返。"""
    with path.open("w", encoding="utf-8") as handle:
        handle.write("-- S3/T6 百万数据自动生成（固定种子，可重跑）\n")
        handle.write("USE travel_agent_db;\n")
        handle.write("SET autocommit=0;\n")
        written = 0
        chunk: list[dict] = []
        for row in rows:
            chunk.append(row)
            if len(chunk) >= batch:
                handle.write(_insert_statement(chunk))
                written += len(chunk)
                chunk = []
                if written % 100000 == 0:
                    print(f"  SQL 已写 {written}/{count}", flush=True)
        if chunk:
            handle.write(_insert_statement(chunk))
        handle.write("COMMIT;\n")
        print(f"  SQL 完成：{written} 条 → {path}", flush=True)


def _insert_statement(chunk: list[dict]) -> str:
    values = []
    for row in chunk:
        values.append(
            "({},'{}','{}','{}','{}',{:.2f})".format(
                row["id"],
                escape_sql(row["name"]),
                escape_sql(row["city"]),
                escape_sql(row["province"]),
                escape_sql(row["intro"]),
                row["price"]
            )
        )
    return (
        "INSERT INTO search_bigdata(id,name,city,province,intro,price) VALUES\n"
        + ",\n".join(values)
        + ";\n"
    )


def write_ndjson(path: Path, rows: Iterator[dict], index: str) -> None:
    """写 ES bulk 可直接使用的内容（含 action 行与 source 行）。"""
    with path.open("w", encoding="utf-8") as handle:
        written = 0
        for row in rows:
            action = {"index": {"_index": index, "_id": str(row["id"])}}
            source = {
                "kind": "big",
                "title": row["name"],
                "city": row["city"],
                "province": row["province"],
                "intro": row["intro"],
                "price": row["price"],
                "tags": [],
                "status": "ACTIVE",
                "agency_id": "",
                "ref_id": str(row["id"]),
                "synced_at": datetime.utcnow().isoformat(timespec="milliseconds") + "Z"
            }
            handle.write(json.dumps(action, ensure_ascii=False) + "\n")
            handle.write(json.dumps(source, ensure_ascii=False) + "\n")
            written += 1
            if written % 100000 == 0:
                print(f"  NDJSON 已写 {written}", flush=True)
        print(f"  NDJSON 完成：{written} 条 → {path}", flush=True)


def main() -> int:
    parser = argparse.ArgumentParser(description="S3/T6 百万景区数据生成器")
    parser.add_argument("--count", type=int, default=1_000_000, help="生成条数（默认 100 万）")
    parser.add_argument("--seed", type=int, default=42, help="随机种子（保证可复现）")
    parser.add_argument("--out-dir", default="./data", help="输出目录")
    parser.add_argument("--batch", type=int, default=1000, help="SQL 每批 INSERT 条数")
    parser.add_argument("--index", default="scenic_bigdata_v1", help="ES 索引名")
    parser.add_argument("--dry-run", action="store_true", help="不写文件，只打印前 5 条")
    args = parser.parse_args()

    if args.count <= 0:
        print("条数必须 > 0", file=sys.stderr)
        return 1

    print(f"[S3/T6] 生成 {args.count:,} 条数据（seed={args.seed}）")
    started = time.time()

    if args.dry_run:
        for row in generate_rows(5, args.seed):
            print(json.dumps(row, ensure_ascii=False))
        return 0

    out = Path(args.out_dir)
    out.mkdir(parents=True, exist_ok=True)
    sql_path = out / f"bigdata_{args.count}.sql"
    ndjson_path = out / f"bigdata_{args.count}.ndjson"

    # 需要同时写两份：用 tee 迭代器（同一份数据写两遍；生成逻辑相同，种子固定保证一致）
    write_sql(sql_path, generate_rows(args.count, args.seed), args.count, args.batch)
    write_ndjson(ndjson_path, generate_rows(args.count, args.seed), args.index)

    elapsed = time.time() - started
    print(f"[S3/T6] 完成，耗时 {elapsed:.1f}s")
    print(f"  MySQL: mysql -uroot -p travel_agent_db < {sql_path}")
    print(f"  ES:    python bulk_import.py --file {ndjson_path}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
