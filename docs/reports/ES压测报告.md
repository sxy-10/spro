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

## 三、本机复测结果（2026-12-03）

| 关键词 | MySQL LIKE 平均 | MySQL LIKE 最小 | ES 平均 | ES 最小 | 命中数 | 加速比 | 一致 |
|---|---:|---:|---:|---:|---:|---:|:---:|
| 冰川 | 624.0 ms | 604.1 ms | 24.4 ms | 4.6 ms | 4,899 | 25.6x | PASS |
| 古城 | 621.7 ms | 601.9 ms | 9.4 ms | 4.5 ms | 10,071 | 66.1x | PASS |
| 温泉 | 635.1 ms | 591.3 ms | 10.2 ms | 4.5 ms | 12,038 | 62.5x | PASS |

实测两边均为 1,000,000 条；结果取每个关键词 5 轮平均值，命中数一致。
本机 MySQL 使用 Docker 容器内客户端，主机映射端口为 3307。

> **分词器说明：** 本次环境无法从 GitHub 下载 Elasticsearch IK 插件，因此独立压测索引使用 Elasticsearch 内置的 2 字 bigram 分析器。该设置对本次三个双字关键词实现精确子串命中，命中数与 MySQL `LIKE` 一致；它不等同于业务索引的 IK 分词配置，也不代表 IK 场景下的性能结果。

---

## 四、复现步骤

```bash
# 1. 生成 100 万条（约 10-30 秒）
cd scripts/es
python gen_big_data.py --count 1000000 --seed 42 --out-dir ./data

# 2. 创建/验证无额外插件的双字 bigram 压测索引
python create_bigdata_index.py --url http://127.0.0.1:9200 --index scenic_bigdata_v1

# 3. 灌 MySQL（约 1-3 分钟）
mysql -uroot -p travel_agent_db < data/bigdata_1000000.sql

# 4. 灌 ES（分批 bulk + refresh，约 2-5 分钟）
python bulk_import.py --file data/bigdata_1000000.ndjson --index scenic_bigdata_v1

# 5. 压测对比（5 轮取平均）
python benchmark.py --keywords 冰川 古城 温泉 --rounds 5 \
  --db-name travel_agent_db --db-user root --mysql-container deploy-mysql-1 \
  --es-index scenic_bigdata_v1
```

Windows PowerShell 下从仓库根目录运行容器压测：

```powershell
$line = Get-Content .\deploy\.env | Where-Object { $_ -like 'DB_PASSWORD=*' } | Select-Object -First 1
$env:MYSQL_PWD = $line.Substring('DB_PASSWORD='.Length)
python .\scripts\es\benchmark.py --keywords 冰川 古城 温泉 --rounds 5 `
  --db-name travel_agent_db --db-user root --mysql-container deploy-mysql-1 `
  --es-index scenic_bigdata_v1
Remove-Item Env:MYSQL_PWD
```

脚本会将该变量传递给容器内的 MySQL 客户端，并强制使用 `utf8mb4`，避免中文 LIKE 查询字符集不一致。

---

## 五、结论

1. **MySQL LIKE 前置 `%` 无法用 B+Tree 索引**，需扫描 100 万行；本次三词平均约 622–635 ms。
2. **ES 倒排索引**在本次 bigram 配置下平均约 9–24 ms，加速约 25.6–66.1 倍；该数字只适用于本次机器、数据和分析器配置。
3. 两边各有 1,000,000 条记录，三组关键词命中数一致；bulk 导入成功且 refresh 后可查询。
4. 因此：业务库做事务与精确查询，ES 做全文检索与聚合分析，二者分工（对应任务卡 T3 的"数据同步"要求）。
