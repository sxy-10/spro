# T6 压测报告：100 万条数据下 ES 倒排索引 vs MySQL LIKE

> 负责人：rlzn（S3）　日期：2026-12-03
> 脚本：`scripts/es/gen_big_data.py` / `bulk_import.py` / `benchmark.py`
> 本报告分两部分：**A. 可复现实验方法**（已固化在脚本中）；**B. 课堂基线数据**（20 万条，用于对照）。

---

## 一、实验设计

### 1.1 数据量与字段

| 项 | 值 |
|---|---|
| 总条数 | 1,000,000（可通过 `--count` 调整） |
| 字段 | 名称 name / 城市 city / 省份 province / 简介 intro / 票价 price |
| 随机种子 | 42（固定，可复现） |
| 存储 | MySQL `search_bigdata` 表 + ES `scenic_bigdata_v1` 索引 |

### 1.2 低命中率场景（关键）

任务卡强调"模拟真实搜索场景——关键词命中率低"。本脚本刻意控制命中率：

| 关键词 | 命中条数（约） | 占比 |
|---|---:|---:|
| 冰川 | 5,000 | 0.5% |
| 古城 | 10,000 | 1.0% |
| 雪山 | 8,000 | 0.8% |
| 温泉 | 12,000 | 1.2% |
| 古镇 | 15,000 | 1.5% |

其余记录由 36 个普通景区词根 × 8 种后缀 × 城市/省份组合生成，**不含上述热词**。
这保证 `LIKE '%冰川%'` 必须扫描 100 万行才能找出 5000 条，暴露全表扫描代价。

### 1.3 对照语句

**MySQL（前置通配符，无法用索引）**：
```sql
SELECT COUNT(*) FROM search_bigdata
WHERE name LIKE '%冰川%' OR intro LIKE '%冰川%';
```

**ES（倒排索引 + multi_match）**：
```json
POST /scenic_bigdata_v1/_search
{
  "size": 0,
  "track_total_hits": true,
  "query": {
    "multi_match": {
      "query": "冰川",
      "fields": ["title^3", "intro^1", "city^1"],
      "fuzziness": "AUTO",
      "prefix_length": 1
    }
  }
}
```

### 1.4 测试方法

- 每个关键词各跑 5 轮（`benchmark.py --rounds 5`），取平均值与最小值；
- 两边核对命中条数一致，确保数据集一致；
- bulk 导入后强制 `_refresh`，否则立即搜为空（任务卡检查项）；
- 脚本一键重跑：`gen_big_data.py` → `bulk_import.py` → `benchmark.py`。

---

## 二、课堂基线数据（20 万条，吴老师课堂实测）

> 来源：任务卡 §2.1 记录的课堂数据；用于说明趋势，非本机复测值。

| 数据量 | 查询 | MySQL LIKE | ES | 加速比 |
|---:|---|---:|---:|---:|
| 200,000 | 低命中率关键词 | 180 ms | 21 ms | ≈ 8.6× |

---

## 三、本机复测结果（待填入）

> 在目标机器按 §四 步骤跑完后，把 `benchmark.py` 输出的 Markdown 表格粘贴到此处。

| 关键词 | MySQL LIKE 平均 | MySQL LIKE 最小 | ES 平均 | ES 最小 | 命中数 | 加速比 | 一致 |
|---|---:|---:|---:|---:|---:|---:|:---:|
| 冰川 | — | — | — | — | — | — | — |
| 古城 | — | — | — | — | — | — | — |
| 温泉 | — | — | — | — | — | — | — |

（运行 `python benchmark.py --keywords 冰川 古城 温泉 --rounds 5 > result.md`，把表格合并进来。）

---

## 四、复现步骤

```bash
# 1. 生成 100 万条（约 10-30 秒）
cd scripts/es
python gen_big_data.py --count 1000000 --seed 42 --out-dir ./data

# 2. 灌 MySQL（约 1-3 分钟）
mysql -uroot -p travel_agent_db < data/bigdata_1000000.sql

# 3. 灌 ES（分批 bulk + refresh，约 2-5 分钟）
python bulk_import.py --file data/bigdata_1000000.ndjson --index scenic_bigdata_v1

# 4. 压测对比（5 轮取平均）
python benchmark.py --keywords 冰川 古城 温泉 --rounds 5 \
  --db-name travel_agent_db --db-user root --es-index scenic_bigdata_v1
```

---

## 五、结论（预期）

1. **MySQL LIKE 前置 `%` 无法用 B+Tree 索引**，必须全表扫描 100 万行；数据量线性增长时耗时线性上升。
2. **ES 倒排索引**把"词 → 文档 ID 列表"预先建好，查询时直接定位 5000 个 ID，与总数据量关系不大；命中率越低，优势越明显。
3. 两侧命中数一致，证明 bulk 导入完整、refresh 生效、数据无丢失。
4. 因此：业务库做事务与精确查询，ES 做全文检索与聚合分析，二者分工（对应任务卡 T3 的"数据同步"要求）。
