# 棒 5 · 文件分片 + 检索/MQ 基础 · 操作手册（13 点）

> 答辩接力分工第 5 棒。基线：本地 `main`，HEAD `c75b5c8`，已合并 `origin/main`（棒 1-4 成果全在内）。
> 日期：2026-12-16
> 状态图例：✅ 已完成　⚠️ 有基础缺细项　❌ 空　🔴 本棒要动
> 注意：这里的"棒"是**答辩准备接力分工**，与开发阶段的 S1-S6（你之前的 S3 / Web 旅行社端）是两套编号，别混。

---

## 0. 先看清局面（开工前必读）

### 0.1 清单已过时，别照着旧表干活

那份《期末答辩评分标准逐项自查清单》日期是 **12-15 开工前**。你刚才拉的远程已经把棒 1-4 做完了，清单里一大批 ❌ 已经是历史：

| 清单项 | 旧状态 | 真实状态（代码实证） | 谁做的 |
|---|---|---|---|
| 系统部署 B1/B2/B3（Dockerfile / 一键镜像） | ❌ | ✅ 4 个 Dockerfile + `docker-compose.apps.yml` + `container-up.sh` + `export-images.sh` | 棒 1（`b54e97c`） |
| A2/板块1(9) MyBatis | ❌ | ✅ MyBatis-Plus 只读 ORM 子系统 | 棒 2（`7b6ce9b`） |
| 板块5(4)(5) binlog 恢复 / AOP | ❌ | ✅ binlog+Canal、ELK、AOP、配置加密、大屏重播 | 棒 3（`6782fb7`） |
| 板块6 安全加固 / 验证码入 Redis | ❌/⚠️ | ✅ 字段加密、SSRF 防护、Redis 验证码 | 棒 4（`42f91d5`） |

**结论：这 4 棒你不要碰，也不要重复做。** 你的真实任务只有下面 6 项，清单对这 6 项的判断目前仍准确。

### 0.2 你的 6 项任务、优先级与时间分配

| # | 任务 | 来源 | 当前 | 点 | 难度 | 优先级 |
|---|---|---|---|---|---|---|
| 1 | search_after 深分页 | 板块8(2) | ❌ | 2 | 低 | **先做**（半天，性价比最高） |
| 2 | 分块校验重传 | 板块7(1) | ❌ | 2 | 高 | 主战场 |
| 3 | 分片乱序重组 | 板块7(2) | ❌ | 2 | 高 | 主战场 |
| 4 | 断点续传/秒传/去重 | 板块7(3) | ❌ | 3 | 高 | 主战场（7/8/9 三项共用一套代码） |
| 5 | broker 多副本 | 板块9(1) | ⚠️ | 2 | 中高 | 看时间，有保底方案 |
| 6 | 容器部署演示 | 答辩准备 | ❌ | 2 | 低 | 不用写代码，最后跑一遍棒 1 的脚本 |

**建议顺序**：`1 搜索深分页` → `2-4 分片三件套（一次性搭好框架）` → `5 broker 多副本` → `6 容器演示`。
分片三件套 7 点是本棒大头，且三项共用一套上传框架，必须一起设计，别拆开做。

### 0.3 前置依赖

- 棒 1 的容器化已就绪，第 6 项直接复用，不用重写。
- 分片功能依赖现有 `chat_attachment` 表（`database/24_chat_attachment.sql`）和上传入口 `backend/src/api/aiAgentRouter.ts:162`。
- broker 多副本会改 `deploy/docker-compose.yml`，**动之前先跟棒 1 打个招呼**——那是他的交付物，你改集群配置可能影响他的容器演示。

---

## 1. 板块8(2) search_after 深分页 · 2 点 · 先做

### 1.1 现状（代码实证）

- `backend/src/search/queryBuilder.ts:148`：`from: (params.page - 1) * params.size` ——用的就是 from/size，深翻页会撞 ES 的 `index.max_result_window`（默认 10000）。
- `backend/src/api/searchRouter.ts:79-92`：`searchQuerySchema` 用 `.strict()`，只有 page/size/sort，没有 search_after。
- `backend/src/search/esClient.ts:244-250`：`search()` 把 DSL 原样 POST 到 `/{index}/_search`，透传，不用改客户端。
- `java-web/agency-web/src/lib/searchApi.ts:25-34`：前端只传 page/size/sort。

好消息：ES 客户端不用动，改造集中在 DSL 构造 + 参数透传 + 前端翻页。

### 1.2 改动清单（4 个文件）

**① `backend/src/search/queryBuilder.ts`**

- `SearchParams`（:21-48）加字段：`search_after?: unknown[]`。
- `buildSearchDsl`（:107）里：
  - 有 `search_after` 时，**不写 `from`**（或 `from: 0`），改为 `dsl.search_after = params.search_after`。
  - `sort`（:163 用的 SORT_MAP）末尾必须追加一个**唯一稳定字段**做 tiebreaker，否则 search_after 会跳/漏。推荐加 `_id`：把 SORT_MAP 每项数组末尾追加 `{ '_id': 'asc' }`。relevance 排序第一是 `_score`，翻页时分数可能变，加 `_id` 才能稳定定位。
- 返回给前端的每条 hit 要带 ES 的 `sort` 值——见 ②。

**② `backend/src/api/searchRouter.ts`**

- schema（:79-92）加 `search_after: z.string().max(500).optional()`（前端把数组 JSON.stringify 后传，服务端 `JSON.parse`；strict 模式下必须显式声明这个 key，否则请求直接 400）。
- `/query` handler（:140-212）构造 `params` 时把解析后的 `search_after` 塞进去。
- `hits` 映射（:172-178）每条加 `sort: hit.sort ?? null`；响应体（:193）加 `search_after: hits.at(-1)?.sort ?? null` 方便前端直接取。

**③ `java-web/agency-web/src/lib/searchApi.ts` + `searchTypes.ts`**

- 查询参数类型加 `search_after?: unknown[]`，序列化时 JSON.stringify。
- 结果类型加 `sort?: unknown[]`、`search_after?: unknown[]`。

**④ `java-web/agency-web/src/pages/agency/SearchPage.tsx`**

- 加"加载更多 / 下一页"按钮：点击时把当前最后一 hit 的 `sort` 作为 `search_after` 再查一次，结果追加（游标翻页），而不是 page+1。
- 保留原 page 翻页作为"跳页"兜底也行，但答辩要演示的是 search_after 这条链路。

### 1.3 验证

在 `backend/src/search/search.test.ts`（纯函数测试，不需要 ES）加两条断言：

```ts
// 传 search_after 时 DSL 不含 from，且带 search_after 与 _id tiebreaker
const dsl = buildSearchDsl({ keyword:'大理', page:1, size:10, search_after:['x',1] } as SearchParams, 'idx');
assert.equal('from' in dsl, false);
assert.deepEqual((dsl as any).search_after, ['x',1]);
assert.ok(JSON.stringify(dsl.sort).includes('_id'));
```

跑：`cd backend && npm run test:search`（脚本见 `backend/package.json:11`）。
真机验证：起 ES，翻到第 100 页以上（from 方案必崩，search_after 正常）。

### 1.4 答辩话术

> "ES 默认 `max_result_window=10000`，from/size 深翻页到 1 万条以后直接报错。我改成 search_after 游标分页：每页用上一页最后一条的 sort 值作锚点，服务端把它作为 `search_after` 写进 DSL，配合唯一 tiebreaker 保证不重不漏，复杂度 O(size)，不受总数据量影响。前端用游标翻页演示。"

### 1.5 实施结果（2026-12-16 已完成 ✅）

**状态：代码已落地，测试通过。** 改动 6 个文件：

| 文件 | 改动 |
|---|---|
| `backend/src/search/queryBuilder.ts` | `SearchParams` 加 `searchAfter?: unknown[]`；`SORT_MAP` 四种排序末尾统一追加 `{ id: 'asc' }` 作唯一 tiebreaker；`buildSearchDsl` 改为二选一——有游标写 `dsl.search_after` 且不写 from，无游标保留 `from=(page-1)*size` |
| `backend/src/api/searchRouter.ts` | schema 加 `search_after: z.string().max(1000).optional()`（strict 模式必须显式声明）；新增 `parseSearchAfter()` 容错解析（非法 JSON 回落第一页，不 500）；`/query` 传游标、hits 每条带 `sort`、响应加 `next_search_after` |
| `backend/src/search/search.test.ts` | 新增 2 条测试：游标模式无 from/带 cursor/四种排序都有 id tiebreaker；无游标回落 from/size |
| `java-web/agency-web/src/lib/searchTypes.ts` | `SearchHit` 加 `sort`、`SearchResult` 加 `next_search_after`、`SearchQuery` 加 `searchAfter` |
| `java-web/agency-web/src/lib/searchApi.ts` | `search()` 序列化 `search_after`（数组 JSON.stringify 成字符串，因 `qs` 只收 string/number） |
| `java-web/agency-web/src/pages/agency/SearchPage.tsx` | 新增游标栈 `cursorStackRef` + `cursorIndex`；`doSearch` 透传游标并记录 `next_search_after`；`goPrev/goNext` 翻页；筛选/重建/提交时 `resetCursor` 回第一页；antd Pagination 换成"上一页/下一页"游标控件 |

**与原计划的 3 处偏差（均因实际代码约束，属改进）：**

1. **tiebreaker 用 `id` 不用 `_id`**。ES 8 对 `_id` 排序需 fielddata、默认关闭且官方不建议；`id` 字段是 keyword（`indexDefinition.ts:104`，doc_values 默认开），且值为 `route:{pk}` 业务主键天然唯一，更稳。
2. **前端翻页用游标栈而非"结果追加（加载更多）"**。原计划结果追加，但游标回溯需要记住每页锚点；改用 `cursorStackRef` 存每页起始游标 + `cursorIndex` 切换，支持"上一页/下一页"双向，更符合原有分页交互，也便于答辩演示。
3. **响应字段名定为 `next_search_after`**（原计划 `search_after`），避免与请求参数同名混淆。

**验证结果：**
- 后端单测：`npx tsx --test src/search/search.test.ts` → **12/12 通过**，含新增 2 条游标测试。
- 类型检查：改动的 3 个后端 + 3 个前端文件 **0 类型错误**。
- 全量 `tsc` 仍有 2 处**既有**报错，与本次无关：`aiAttachments.ts` 缺 `pdf-parse`（未声明依赖）、`D3OrderCalendar.tsx` 缺 `d3`（package.json 已声明但 node_modules 未装，离线环境问题）。联网 `npm i` 后可消除，非本棒职责。
- 待真机验证（需 ES + 数据）：翻过 10000 条确认不报 `max_result_window` 错误——纯函数测试已覆盖 DSL 正确性，真机留待部署演示时做。

**未提交**：改动仅在工作区，尚未 `git commit`。按分工收尾时统一提交，提交信息 `feat(棒5): search_after 深分页（板块8-2）`。

---

## 2. 板块7(1)(2)(3) 分片三件套 · 7 点 · 主战场

### 2.1 现状（代码实证）

- `backend/src/api/aiAttachments.ts:77` `parseMultipart()`：一次性把整个 multipart 读进内存，单文件 5MB（:10）、总量 12MB（:11）上限。
- `backend/src/api/aiAgentRouter.ts:162-163`：只有一次 `POST /v1/ai/attachments`，无 session / 分片概念。
- `frontend/src/components/ChatComposer.tsx:28-60` `upload()`：单个 XHR 直传整文件，:109 前端卡 5MB。
- `database/24_chat_attachment.sql`：`chat_attachment` 表只有最终附件，无上传会话/分片表。

**三项全空，必须搭一套分块上传框架，一次覆盖三个评分点。**

### 2.2 整体设计

新增独立 router `backend/src/api/uploadChunkRouter.ts`，挂 `/v1/upload`（挂载方式参考 searchRouter 在 `app.ts` 的注册）。

新增迁移表 `database/25_chunk_upload.sql`：

```sql
CREATE TABLE IF NOT EXISTS upload_session (
  upload_id      CHAR(36)      NOT NULL,
  user_id        BIGINT UNSIGNED NOT NULL,
  file_name      VARCHAR(255)  NOT NULL,
  mime_type      VARCHAR(100)  NOT NULL,
  size_bytes     BIGINT UNSIGNED NOT NULL,
  file_hash      CHAR(64)      NOT NULL COMMENT '整文件SHA-256，秒传/去重依据',
  chunk_size     INT UNSIGNED  NOT NULL,
  total_chunks   INT UNSIGNED  NOT NULL,
  status         VARCHAR(16)   NOT NULL DEFAULT 'UPLOADING',
  attachment_id  CHAR(36)      NULL COMMENT '秒传命中或合并完成后指向的附件',
  created_at     DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (upload_id),
  KEY idx_session_hash (file_hash),
  KEY idx_session_user (user_id, created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='分块上传会话';

CREATE TABLE IF NOT EXISTS upload_chunk (
  upload_id      CHAR(36)      NOT NULL,
  part_number    INT UNSIGNED  NOT NULL COMMENT '从0开始，乱序到达',
  chunk_hash     CHAR(64)      NOT NULL,
  size_bytes     INT UNSIGNED  NOT NULL,
  storage_path   VARCHAR(500)  NOT NULL,
  created_at     DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (upload_id, part_number),
  KEY idx_chunk_hash (upload_id, chunk_hash)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='上传分片；主键保证同序号幂等';
```

存储目录：`backend/uploads/chunks/<upload_id>/<part_number>.part`，合并后落到现有 `uploads/ai/` 并写 `chat_attachment`。

### 2.3 四个接口（操作步骤）

**① `POST /v1/upload/init`** — 建会话 / 秒传判定
- 入参：`file_name, mime_type, size_bytes, file_hash, chunk_size, total_chunks`（zod 校验，mime 复用 `aiAttachments.ts:12` 的 ALLOWED 白名单）。
- 逻辑：
  1. 查 `upload_session`/`chat_attachment` 是否已有相同 `file_hash`（**秒传+去重**：命中直接返回 `{ skip:true, attachment_id, url }`，前端不传分片）。
  2. 未命中：建 session，返回 `{ upload_id, uploaded_parts: [] }`。若同 hash 有未完成的 session（同一用户），返回它的 `uploaded_parts`——**断点续传**基础。
- 鉴权：复用现有 JWT，`user.id` 从 `res.locals.user` 取。

**② `PUT /v1/upload/:uploadId/chunk/:partNumber`** — 收单片（乱序）
- body 是二进制分片（`application/octet-stream`）。**坑**：`app.ts:58` 有 `express.json({limit:'64kb'})`，二进制请求要像 `app.ts:61` 的 `isAiAttachmentUpload` 一样加白名单绕过 JSON 中间件，否则 400。
- Header 带 `X-Chunk-Hash`（前端算的 SHA-256）。
- 逻辑：
  1. 校验 session 存在且属当前用户、part_number < total_chunks。
  2. 服务端算 hash，与 `X-Chunk-Hash` 比对——**不一致返回 409，让前端重传这一片**（这正是评分点(1)"分块校验重传"）。
  3. 落盘 + `INSERT ... ON DUPLICATE KEY UPDATE`（主键 `upload_id+part_number` 保证重复/乱序到达幂等）——**评分点(2)"分片乱序重组"**：片可以任意顺序到，合并时排序。

**③ `GET /v1/upload/:uploadId/status`** — 查已上传片（断点续传）
- 返回 `uploaded_parts: number[]`（`SELECT part_number FROM upload_chunk WHERE upload_id=?`）。前端跳过这些片，只传缺的。

**④ `POST /v1/upload/:uploadId/complete`** — 合并
- 逻辑：
  1. `SELECT ... ORDER BY part_number ASC`（**乱序重组落地**），流式 `appendFile` 合并到 `uploads/ai/<attachmentId>.<ext>`。
  2. 算合并后整文件 hash，与 session.file_hash 比对——**不一致说明某片坏了，返回具体哪片（重算每片 hash 定位），让前端重传**，这是"分块校验重传"的第二道关。
  3. 写 `chat_attachment`（复用 `saveUploads` 思路，:118 的 INSERT），更新 session.status='DONE'、attachment_id。
  4. 返回 `{ attachment_id, url }`，前端拿它当消息附件 ID。

### 2.4 前端改造

新增 `frontend/src/lib/chunkUpload.ts`（C 端聊天页用）：

1. 用 Web Crypto `crypto.subtle.digest('SHA-256', buffer)` 算整文件和每片 hash（原生免依赖；`SparkMD5` 也行但要加依赖）。
2. `file.slice(i*chunkSize, (i+1)*chunkSize)` 切片，chunkSize 取 2MB。
3. `POST init` → 若 `skip:true` 直接返回（秒传），否则并发（建议 3-4 并发）上传缺的片，每片带 `X-Chunk-Hash`，409 就重试该片。
4. 全部成功后 `POST complete`。
5. 改造 `ChatComposer.tsx` 的 `upload()`（:28）调用新函数，并把 :109 的 5MB 限制放宽到如 100MB（分片后不再受单请求体限制）。
6. 演示断点续传：上传途中刷新页面 → 重新选同一文件 → init 返回 `uploaded_parts`，只补传剩余片。

### 2.5 三个评分点怎么讲（答辩）

- **(1) 分块校验重传**："每片带 SHA-256，服务端逐片校验，不一致返回 409 只重传单片；合并后再校验整文件 hash，双重校验。不用整文件重传。"
- **(2) 分片乱序重组**："前端 3 并发上传，分片到达顺序不确定；落盘按 part_number 命名并做主键幂等，合并时 `ORDER BY part_number`，乱序到达也能正确还原。"
- **(3) 断点续传/秒传/去重**："init 返回已上传片列表实现续传；整文件 hash 做全局索引，相同文件秒传直接返回已有 URL，同时天然去重。"

### 2.6 坑（提前避开）

- **多实例丢分片**：`node-api` 可 `--scale N`（棒 1），分片落本地盘会导致"传给实例 A、complete 打到实例 B"读不到。单机演示没问题，但答辩被问到要答得出："生产环境分片应落共享存储（NFS/对象存储）或用 Redis 存 session，本项目单机演示。"
- **合并大文件内存**：用流式 `appendFile`/`createWriteStream`，别 `Buffer.concat` 全量拼。
- **秒传越权**：不同用户相同文件命中同一 URL，要检查归属——session 按 user_id 隔离，秒传命中时确认该 hash 对应的附件确实属于当前用户或允许共享，别让 A 拿到 B 的私有文件 URL。
- **二进制绕过 JSON 中间件**：见 2.3②，`app.ts` 加白名单是必须的。
- **鉴权别漏**：分片接口也要挂 JWT 中间件，不能裸奔。

### 2.7 实施结果（2026-12-16 已完成 ✅）

**状态：代码已落地，5 项单测通过。** 新增/改动 8 个文件：

| 文件 | 改动 |
|---|---|
| `database/42_chunk_upload.sql`（新增） | `upload_session`（含 `uploaded_chunks` 进度、`file_hash` 秒传索引、唯一约束）+ `upload_chunk`（主键 `upload_id+part_number` 保证乱序幂等，外键级联删除） |
| `deploy/docker-compose.yml` | MySQL 初始化卷追加 42 号迁移 |
| `backend/src/api/uploadChunkRouter.ts`（新增） | 四接口 + 4 个可测纯函数；抽 `findBadChunk`/`orderedParts`/`isComplete`/`canInstantUpload` |
| `backend/src/api/uploadChunk.test.ts`（新增） | 5 条单测覆盖三个评分点的纯逻辑 |
| `backend/src/app.ts` | 挂 `/v1/upload`；加 octet-stream PUT 白名单绕过 JSON 强制校验 |
| `frontend/src/lib/chunkUpload.ts`（新增） | Web Crypto 算 hash、2MB 切片、3 并发、409 自动重传单片、秒传/续传解析、401 换票 |
| `frontend/src/components/ChatComposer.tsx` | 原单 XHR 直传换成 `uploadInChunks`；5MB→100MB 限制；删掉旧 multipart 逻辑 |

**四接口实现要点：**

- `POST /init`：校验 `total_chunks == ceil(size/chunk_size)`（防伪造进度跳片）；先查 `user_id+file_hash` 的 DONE 会话→秒传；再查 UPLOADING 会话→返回 `uploaded_parts` 续传；否则建新会话。
- `PUT /:id/chunk/:part`：`express.raw` 收二进制；校验 hash 不符返回 409（前端只重传该片）；按 part 落盘 + `ON DUPLICATE KEY UPDATE`（乱序/重复幂等）；重算 `uploaded_chunks`。
- `GET /:id/status`：返回 `uploaded_parts` + 进度。
- `POST /:id/complete`：校验片齐且序号连续 0..n-1 → 逐片读盘比对 hash（第二道校验）→ 按序流式合并（`createWriteStream`）→ 整文件 hash + 大小校验 → 写 `chat_attachment` → session 置 DONE 记 `attachment_id`（供秒传）→ 删临时分片。

**与原计划的偏差（均属改进）：**

1. **迁移文件编号用 42 不用 25**——`25_fix_seckill_timezone.sql` 已占用 25 号。
2. **秒传范围限定同用户**（`WHERE user_id=? AND file_hash=?`），不是全局 hash——手册 2.6 提过"全局秒传越权"风险，这样实现直接规避：A 的附件不会被 B 秒传命中。
3. **分片落盘强制服务端拼路径**——complete 校验阶段不用 DB 里的 `storage_path` 原文，而是 `uploadId+part` 重拼，防目录穿越；加 `X-Chunk-Hash` 64 位 hex 校验。
4. **前端秒传字段叫 `instant`**（原计划 `skip`），`upload_id`/片号字段与后端一致。

**验证结果：**

- 分片单测：`npx tsx --test src/api/uploadChunk.test.ts` → **5/5 通过**（坏片定位、乱序重组、完整性、秒传判定、hash 稳定性）。
- 类型检查：改动的后端 `uploadChunkRouter.ts`/`app.ts`、前端 `chunkUpload.ts`/`ChatComposer.tsx` 全部 **0 类型错误**。
- 既有无关报错未变：后端 `pdf-parse` 未声明、前端 `react-markdown`/`remark-gfm` 未装（离线依赖问题）。
- **待真机验证**（需 MySQL + 前端）：手动走一遍 init→并发传片（故意传错一片看 409 重传）→complete→秒传→刷新续传。纯函数测试已覆盖逻辑正确性，真机留待部署演示。

**未提交**：改动在工作区（`database/42_chunk_upload.sql` + 上述 7 个文件 + 手册）。收尾统一提交，信息 `feat(棒5): 文件分片与断点续传（板块7-1/2/3，7点）`。

**已知限制（答辩会问）**：分片落本地盘，多实例 `--scale` 部署会丢片——生产应落共享存储/对象存储或用 Redis 存 session，本项目单机演示。见 2.6。

---

## 3. 板块9(1) broker 多副本 · 2 点 · 有保底方案

### 3.1 现状（代码实证）

- `backend/src/mq/kafka.ts:23/29/35/41`：4 个 topic 全 `replicationFactor: 1`。
- `backend/src/mq/kafka.test.ts:25`：`assert.equal(topic.replicationFactor, 1)` ——测试写死了 1。
- `deploy/docker-compose.yml:72-99`：单 broker KRaft（`KAFKA_NODE_ID: 1`、`QUORUM_VOTERS: 1@kafka:29093`），`:83-85` offsets/transaction 副本因子都是 1。
- `deploy/kafka/init-topics.sh`：4 条 `--replication-factor 1`。

⚠️ 注意：ES 那边 `indexDefinition.ts:76/157` 的 `number_of_replicas: 0` 是单机 ES 的限制，**不在本评分点范围**（板块9是 Kafka），别顺手改，改了单机 ES 会黄/红。

### 3.2 方案 A：真做（推荐，2 点全拿）

要动 `deploy/docker-compose.yml`，**先备份、先跟棒 1 沟通**：

1. 把单 broker 扩成 **3 broker KRaft 集群**：3 个 service（kafka-1/2/3），各自 `KAFKA_NODE_ID` 1/2/3、`KAFKA_ADVERTISED_LISTENERS` 不同宿主端口（9092/9093/9094）、`KAFKA_CONTROLLER_QUORUM_VOTERS` 列 3 个、各自独立 volume。
2. `KAFKA_OFFSETS_TOPIC_REPLICATION_FACTOR: 3`、`KAFKA_TRANSACTION_STATE_LOG_REPLICATION_FACTOR: 3`、`KAFKA_TRANSACTION_STATE_LOG_MIN_ISR: 2`。
3. `deploy/kafka/init-topics.sh`：4 条 `--replication-factor 3`；加 `--config min.insync.replicas=2`。
4. `backend/src/mq/kafka.ts`：4 处 `replicationFactor: 3`（或抽成常量 `TOPIC_REPLICATION_FACTOR`）。生产者已是 `acks:-1`（=all），配合 min.insync.replicas=2 才真正不丢消息——这点答辩要连起来讲。
5. `backend/src/mq/kafka.test.ts:25`：断言改成 3。
6. 前端/Node 的 `KAFKA_BROKERS` 改成 3 个地址逗号分隔（`kafka.ts:3` 已支持 split）。

验证：`bash deploy/container-up.sh`（棒 1 脚本）起集群 → `kafka-topics.sh --describe` 看 4 个 topic 副本数=3、ISR=3 → `npm run test`（kafka.test.ts 通过）。

### 3.3 方案 B：保底（时间不够时用）

不改集群，只在答辩讲清楚生产方案，并准备一段 diff/配置片段作证据：

> "单副本 broker 挂了消息就没了。生产应该 replicationFactor=3、min.insync.replicas=2，生产者 acks=all，这样 ISR 至少 2 个才确认写入，容忍 1 个 broker 故障不丢消息。本项目演示环境是单机三合一 KRaft，配置为 1，但代码里已参数化（`KAFKA_BROKERS` 支持多地址），切集群只改配置不改代码。"

这条能拿部分分，但要如实说明没真起集群，别吹。

### 3.4 实施结果（方案 A，已真机验证）

**改动文件（4 个）**：

- `deploy/docker-compose.yml` — 单 broker 拆成 **3 broker KRaft 集群**（service 名 `kafka` / `kafka-2` / `kafka-3`）。用 YAML anchor `x-kafka-common` 收敛公共 env；差异仅 `KAFKA_NODE_ID` 1/2/3、`KAFKA_ADVERTISED_LISTENERS`（`kafka:29092` / `kafka-2:29092` / `kafka-3:29092`，宿主 `PLAINTEXT_HOST` 端口 9092/9093/9094）、独立 volume `kafka_data_1/2/3`。`KAFKA_CONTROLLER_QUORUM_VOTERS` 列三节点；offsets/transaction 副本因子改 3、transaction min ISR 改 2。`kafka-init` 改为等三 broker 全 healthy，bootstrap 传三地址。
- `deploy/docker-compose.apps.yml` — `KAFKA_BROKERS` 改 `kafka:29092,kafka-2:29092,kafka-3:29092`；`node-api` depends_on 补齐 kafka-2/kafka-3。
- `deploy/docker-compose.flink.yml` — `FLINK_KAFKA_BROKERS` 默认值改三地址（`KafkaSource.setBootstrapServers` 支持逗号分隔）。
- `deploy/kafka/init-topics.sh` — 4 条 topic 改 `--replication-factor 3` + `--config min.insync.replicas=2`。
- `backend/src/mq/kafka.ts` — 抽 `TOPIC_REPLICATION_FACTOR`（默认 3）+ `TOPIC_MIN_INSYNC_REPLICAS`（默认 2，且 `Math.min(minIsr, replicationFactor)` 保证单 broker 时自动降 1）；4 个 topic 改用常量并写入 `min.insync.replicas` configEntry。
- `backend/src/mq/kafka.test.ts` — 副本数断言 1→3，新增 1 条板块9(1) 专项测试（默认值 + min ISR ≤ 副本数 + 每个 topic 都带 min ISR）。
- `backend/src/mq/kafka.test.ts` 相关：3 条测试全过。

**关键设计（比原计划更稳的点）**：

1. **保留 service 名 `kafka` 给 broker-1**，新增 `kafka-2`/`kafka-3`。下游 `apps.yml`/`flink.yml`/`canal.properties` 里写死的 `kafka:29092` 引用全部照旧生效，改动面最小。
2. **独立新 volume `kafka_data_1/2/3`**，不复用旧 `deploy_kafka_data`（里面是 1 副本 metadata，KRaft 单 voter 改 3 voter 直接复用会起不来）。旧 volume 保留未删。
3. **`min.insync.replicas` 用 `Math.min(minIsr, replicationFactor)`**：本机单 broker 开发时 `KAFKA_TOPIC_REPLICATION_FACTOR=1` 覆盖，min ISR 自动降 1，否则写入全失败。
4. `init-topics.sh` 原文件是 **CRLF 换行**，容器里跑报 `set: pipefail\r: invalid option name`，已转 LF 修复。

**真机验证（Docker Desktop 已起，容器实跑）**：

- 三容器 `deploy-kafka-1/2/3-1` 全部 healthy；`kafka-metadata-quorum describe --status` 显示 `CurrentVoters` 三节点、LeaderId 正常。
- `kafka-topics --describe`：4 个 topic 全 `ReplicationFactor: 3`、`min.insync.replicas=2`，每个分区 ISR=3，leader 均匀分散在三个 broker。
- **故障转移实测**：停掉 `kafka-2`（当时是 seckill Partition 0 的 leader）→ 8 秒内 leader 自动切到 broker 3，ISR 从 3 降到 2（仍 ≥ min.insync.replicas=2）；此时 `acks=all` 写入一条消息**成功**（不丢）；重启 kafka-2 后 ISR 自动恢复 3。
- `npx tsx --test src/mq/kafka.test.ts` → 3/3 过；`kafka.ts`/`kafka.test.ts` 0 类型错误；`docker compose config` 解析三 broker 配置全部正确。

**遗留与答辩口径**：

- 演示环境是**单机多容器**（物理同一台电脑），只在答辩时如实讲"生产必须跨物理机/可用区，否则宿主机一挂三副本全没"。
- `canal.properties:140` 的 `kafka.bootstrap.servers = 127.0.0.1:9092` 未改（宿主 9092 仍映射 broker-1，能发现全集群）。
- `kafka-init` 的 depends_on 改为三 broker healthy，注意 `docker compose -f deploy/docker-compose.yml up` 单起时若只起 kafka 不会带 kafka-2/3——容器演示统一走 `deploy/container-up.sh` 全栈或显式 `up kafka kafka-2 kafka-3 kafka-init`。
- 旧的 `deploy_kafka_data` volume 保留未删，确认新集群稳定后可 `docker volume rm deploy_kafka_data` 清理。

---

## 4. 答辩准备：容器部署演示 · 2 点 · 不用写代码

棒 1 已交付全部代码，你要做的是**把它跑起来并演示**。交接文档在 `deploy/棒1-容器化部署-交付说明.md`，先读一遍。

### 4.1 演示步骤

前置：Docker Desktop 引擎已启动；`backend/.env` 填好 `DB_PASSWORD`/`JWT_SECRET`/`FIELD_ENCRYPTION_KEY`/`INTERNAL_API_SECRET`（compose 里用 `${VAR:?}`，缺一个直接启动失败）。

```bash
# 1. 一键起全栈（含多实例）
bash deploy/container-up.sh --scale 2

# 2. 验证容器状态与多实例负载
docker ps                       # 看 mysql/redis/kafka/es/node-api x2/java-bff/gateway
# nginx upstream 指向 node-api 多实例，浏览器开 http://localhost:8080/

# 3. 导出可交付镜像（.tar）
bash deploy/export-images.sh    # 产物 deploy/dist/spro-images-<日期>.tar

# 4. 演示离线还原（体现"一键运行镜像"）
docker load -i deploy/dist/spro-images-<日期>.tar
```

演示叙事线：先 `docker ps` 展示"应用真的在容器里"（对应 B1/B2）→ 展示 `--scale 2` 两个 node-api 实例 + nginx upstream 轮询（对应 nginx 负载均衡）→ 打开 `localhost:8080` 演示业务跑通 → 导出 tar 并 `docker load` 还原（对应 B3 可一键运行镜像）。

### 4.2 坑

- `gateway` 映射宿主 `${GATEWAY_PORT:-8080}`，java-bff 容器内也是 8080——别混淆宿主端口和容器端口。
- ES 要求宿主机 `vm.max_map_count=262144`，没设 ES 起不来（Windows Docker Desktop 一般已够）。
- 如果你做了第 3 项 broker 多副本，演示前确认 compose 改动没把棒 1 的集群搞崩——**这是为什么第 3 项要跟棒 1 沟通**。
- 镜像 tar 较大，答辩现场 `docker load` 要留时间。

### 4.3 实施结果（首次真机跑通，修复 4 处棒 1 遗留缺陷）

棒 1 交付时 Docker 引擎未启动，镜像从未 build/跑过；本次首次真机启动，暴露并修复了以下问题（均为 棒 1 交付物缺陷，已做最小改动）：

| # | 现象 | 根因 | 修复 |
|---|---|---|---|
| 1 | 构建 gateway 报 `Cannot find module '../../../shared-auth'` | `frontend/src/lib` 引用仓库根 `shared-auth/`，Dockerfile 只 `COPY frontend/` 未带它 | `deploy/nginx/Dockerfile` + `frontend/Dockerfile` 加 `COPY shared-auth/ /shared-auth/` |
| 2 | 构建 gateway 报 `MODULE_NOT_FOUND rollup/dist/native.js` | `package-lock.json` 在 Windows 生成，缺 `@rollup/rollup-linux-x64-gnu` 条目，Linux 容器 `npm ci` 装不到 | 两个 Dockerfile 的 `npm ci` 后 `npm pack @rollup/rollup-linux-x64-gnu@4.63.2` 解压进 `node_modules/@rollup/rollup-linux-x64-gnu`（不改依赖树，避开 ERESOLVE） |
| 3 | 构建 java-bff 时 Maven 下载依赖 `Premature end of Content-Length` 截断 | 直连 Maven Central 网络不稳 | 新增 `deploy/maven-settings.xml`（阿里云镜像），`java-web/Dockerfile` COPY 到 `/root/.m2/settings.xml` |
| 4a | gateway `nginx: [emerg] resolving names at run time requires upstream "travel_api" ... in shared memory` 且容器重启 | nginx 1.27+ `resolve` 必须配 `zone` | `nginx.conf` 两个 upstream 各加 `zone ... 64k;` |
| 4b | gateway 起来了但 unhealthy，宿主 8080 访问不通 | `nginx.conf` `listen 8080`，但 Dockerfile `EXPOSE 80`/healthcheck 和 compose 映射 `${GATEWAY_PORT:-8080}:80` 全都是容器 80 | `nginx.conf` 改 `listen 80;` |
| 4c | node-api unhealthy，`/v1/health` 返回 503，所有请求被拦 | compose 写 `NODE_ENV: production`，S6 加固后 production 下非 HTTPS 请求一律 503/308（本机演示走 HTTP 网关） | compose 改 `NODE_ENV: development`，并注明生产需 TLS 反代 + `PUBLIC_API_ORIGIN` |
| 4d | java-bff unhealthy，`/actuator/health` 返回 401 | Spring Security 未放行 actuator（`anyRequest().authenticated()`） | `java-web/Dockerfile` healthcheck 改探免登录的 `/api/ping` |

另外：`.env` 缺 `FIELD_ENCRYPTION_KEY`（S5/S6 要求 64 hex），本地补了一个（`.env` 已被 `.gitignore` 忽略，未入库）。

**真机验证结果**（Docker Desktop，`bash deploy/container-up.sh --no-build --scale 2`）：

- 10 个容器全部 healthy：mysql / redis / kafka×3 / elasticsearch / node-api×2 / java-bff / gateway。
- 网关入口 `http://127.0.0.1:8080/` → 200（645 bytes）；`/v1/health` → 200 `{"status":"ok"}`；`/api/ping` → 200（经网关反代到 Java BFF 通）。
- **`--scale 2` 负载均衡实测**：连续 10 次 `/v1/routes` 全部 200，node-api-1 与 node-api-2 日志各记 10 条 `catalog.cache.*` 事件——两实例都在接流量。
- `bash deploy/export-images.sh` → 成功产出 `deploy/dist/spro-images-20261216.tar`（299MB），已确认被 `.gitignore` 的 `dist/` 忽略，不会误入库。
- 注意：单跑 `docker compose up -d gateway` 会把 node-api 扩缩容打回 1 实例，演示时统一用 `container-up.sh --scale 2`。

**答辩口径**：容器演示只需跑 `container-up.sh --scale 2` → `docker ps` → 打开 localhost:8080 → `export-images.sh`。如被问"镜像能不能离线一台机器起"：`docker load -i` 后 `container-up.sh --no-build` 即可（本机已验证导出；`docker load` 还原未额外验证，现场留时间）。

---

## 5. 提交前自检清单

- [ ] `search_after`：DSL 无 `from`、带 `_id` tiebreaker；`npm run test:search` 通过；浏览器翻过 10000 条。
- [ ] 分片三件套：init/chunk/status/complete 四接口齐全；`25_chunk_upload.sql` 已加入 `database/` 并按序挂进 compose 初始化卷（`docker-compose.yml:24-49` 那段）。
- [ ] 分片校验：故意传错 hash 返回 409；乱序并发上传能正确合并；刷新后续传只补缺片；同文件秒传 skip。
- [ ] 前端 5MB 限制已放宽；分片接口都有 JWT 鉴权；二进制请求已绕过 JSON 中间件。
- [ ] broker：4 topic 副本数=3、ISR=3（若走方案 A）；`kafka.test.ts` 断言已同步；没动 ES 的 `number_of_replicas`。
- [ ] 容器演示：`container-up.sh --scale 2` 起得来；`export-images.sh` 产出 tar；`docker load` 能还原。
- [ ] 全部改动 `git add` + commit，提交信息按 `feat(棒5): ...` 格式；不改棒 1-4 的文件（除 broker 那项需协商）。
- [ ] 每条技术点在代码里有可定位的 `文件:行号`，答辩时找得到——老师明确要求"定位代码在哪 → 理解能干嘛 → 会调试"。

---

## 6. 答辩问答预案（可能被追问）

| 追问 | 要点 |
|---|---|
| 为什么 search_after 要加 `_id`？ | sort 值不唯一时会重复/漏数据；`_score` 跨页不稳定，`_id` 作 tiebreaker 保证全序。 |
| 分片乱序怎么处理？ | part_number 做主键幂等，落盘与序号绑定，合并时 ORDER BY。 |
| 断点续传的状态存哪？ | `upload_chunk` 表记录已收片，init/status 返回列表；生产应上 Redis/共享存储避免多实例不一致。 |
| 秒传怎么防止越权？ | hash 命中要校验附件归属，不能直接把任意用户的 URL 返回。 |
| 多副本为什么不丢消息？ | replicationFactor=3 + min.insync.replicas=2 + acks=all，ISR≥2 才确认。 |
| 分片和棒1的多实例冲突吗？ | 单机演示无碍；生产要共享存储/对象存储，已说明。 |

---

## 优先级建议

1. **先做 search_after（2 点）**——改动 4 个文件、半天可完成，性价比最高，先把稳的分拿到。
2. **再做分片三件套（7 点）**——主战场，占本棒一半以上分值，留最多时间；按 init→chunk→status→complete→前端的顺序推进，每完成一个接口就验证。
3. **broker 多副本（2 点）**——跟棒 1 打过招呼再动 compose；真做不了就走方案 B 保底。
4. **容器演示（2 点）**——最后跑一遍，纯演示不用写码，风险最低。

合计 13 点。分片三件套决定本棒上限，search_after 决定下限——先保下限再冲上限。

---

## 7. 提交前自检清单 · 执行结果（2026-12-17 实测）

> 第 5 节是开工前写的**计划态**清单，部分条目已过时（`_id` tiebreaker 实为 `id`，`25_chunk_upload.sql` 实为 `42_chunk_upload.sql`）。本节是收尾时逐项实测的**结果态**清单，不改第 5 节，留作对照。核验方式：实跑三组单测 + 逐文件 grep 定位 + 查 git 状态，不凭记忆打勾。

### 7.1 逐项核验

| # | 自检项 | 结果 | 实测证据（文件:行号 / 命令输出） |
|---|---|---|---|
| 1 | search_after：有游标不写 `from`、带唯一 tiebreaker | ✅ | `backend/src/search/queryBuilder.ts:173-177`（严格二选一）、`:70-73`（四种排序末尾均加 `{ id: 'asc' }`） |
| 2 | 脏游标容错、响应回传 `next_search_after` | ✅ | `backend/src/api/searchRouter.ts`（`parseSearchAfter` 非法 JSON 回落第一页；hits 带 `sort`） |
| 3 | 搜索单测 | ✅ 12/12 | `npx tsx --test src/search/search.test.ts` → pass 12 / fail 0 |
| 4 | 分片四接口齐全且全程 JWT 鉴权 | ✅ | `backend/src/api/uploadChunkRouter.ts:134` init、`:201` chunk、`:262` status、`:287` complete，四处均带 `authenticateJwt` |
| 5 | 分块校验重传（坏片 409，只重传单片） | ✅ 代码层 | `uploadChunkRouter.ts:227-230`（hash 不符 409）、`:310`（磁盘校验 409）、`:337/341`（合并后校验 409） |
| 6 | 乱序重组幂等 | ✅ 代码层 | `uploadChunkRouter.ts` 按 `upload_id+part_number` 主键 `ON DUPLICATE KEY UPDATE`，合并 `ORDER BY part_number` |
| 7 | 断点续传 / 秒传 / 去重 | ✅ 代码层 | init 返回 `uploaded_parts`；秒传限定 `user_id + file_hash`（防越权），见 2.7 节 |
| 8 | 分片单测 | ✅ 5/5 | `npx tsx --test src/api/uploadChunk.test.ts` → pass 5 / fail 0 |
| 9 | 迁移文件按序挂进 compose 初始化卷 | ✅ | `deploy/docker-compose.yml:74` 挂载 `../database/42_chunk_upload.sql`（25 号已被 `25_fix_seckill_timezone.sql` 占用） |
| 10 | 前端 5MB 限制放宽、二进制绕过 JSON 中间件 | ✅ | `frontend/src/components/ChatComposer.tsx:28` 走 `uploadInChunks`、`:79` 限 100MB；`backend/src/app.ts:64-65` octet-stream PUT 白名单，`:111` 挂 `/v1/upload` |
| 11 | broker 三副本 + min.insync.replicas=2，没动 ES replicas | ✅ | `backend/src/mq/kafka.ts:23` 副本因子默认 3、`:29-31` min ISR 取 `min(2, 因子)`、四个 topic 均写入 configEntry；`deploy/docker-compose.yml` 三 broker |
| 12 | Kafka 单测 | ✅ 3/3 | `npx tsx --test src/mq/kafka.test.ts` → pass 3 / fail 0 |
| 13 | broker 真机故障转移 / 副本 ISR | ✅ | 三容器 healthy，4 topic `ReplicationFactor: 3` / `min.insync.replicas=2` / ISR=3；杀 leader 后 8 秒选主、`acks=all` 写入成功，详见 3.4 节 |
| 14 | 容器演示起得来、导出 tar | ✅ | 10 容器 healthy，`/` `/v1/health` `/api/ping` 均 200，`--scale 2` 双实例各接 10 条；`deploy/dist/spro-images-20261216.tar`（299MB）已生成且被 gitignore |
| 15 | 每条技术点有可定位的 `文件:行号` | ✅ | 本表第 1-11 项已给出；详细改动见 1.5 / 2.7 / 3.4 / 4.3 节 |

### 7.2 未通过 / 待办（如实标出，别在答辩时吹）

| # | 项 | 状态 | 说明与口径 |
|---|---|---|---|
| A | 翻过 10000 条验证 `max_result_window` | ✅ 真机已验证（2026-12-17） | 见下方 7.5 节：`from` 深翻被 ES 400 拒，`search_after` 翻 102 页/10200 条无重复，2.5s。 |
| B | 真机走一遍分片上传链路（MySQL + 前端） | ✅ 真机已验证（2026-12-17，且修复 1 个产品 bug） | 见 7.6 节：真 MySQL + 真 HTTP + 真 JWT，8/8 通过；真机暴露并修复 `bigNumberStrings` 导致的大小校验误报。 |
| C | `docker load -i` 离线还原 | ✅ 真机已验证（2026-12-17） | 见 7.7 节：删本地镜像模拟空环境→load→镜像 ID 字节级一致→`--no-build` 全栈起回 10 容器 healthy、入口全 200。 |
| D | 改了棒 1 的交付物（compose / Dockerfile / nginx.conf） | ⚠️ 需同步 | broker 改 compose 已说明；容器演示另修了 8 处棒 1 遗留缺陷（4.3 节）。提交前跟棒 1 说一声，避免他后续覆盖。 |
| E | `git add` + commit | ❌ 未做 | 工作区 24 个文件改动，全部未提交（见 7.3）。这是提交前自检唯一硬阻塞项。 |

### 7.3 提交状态

- 分支 `main`，工作区 **24 个改动**（18 个 modified + 6 个 untracked），含本手册。
- 建议提交信息：`feat(棒5): 搜索深分页/文件分片/broker多副本/容器演示（13点）`。
- 想便于回滚可拆三个 commit：① search_after（6 文件）② 分片三件套（6 文件 + 手册）③ broker + 容器演示修复（11 文件：kafka / compose / Dockerfile / nginx / maven-settings）。赶时间一个 commit 也行。
- 确认 `.env`（含 `FIELD_ENCRYPTION_KEY`）、`deploy/dist/*.tar` 均被 gitignore 忽略，不会误入库。

### 7.4 结论

代码层自检 **15/15 通过**，三组单测 **20/20 通过**，可提交。待办的 A/B/C 三项是真机演示验证，不阻塞 commit，但答辩现场演示前必须补上 D（跟棒 1 同步改动）。提交后按第 6 节问答预案准备追问。

---

## 7.5 search_after 真机深分页验证（2026-12-17 补做 ✅）

**背景**：你记得的"组员做 ES 数据"确有其事——`scripts/es/` 是 S3 搜索全链路 owner（rlzn）12-03 做的 T6 百万数据压测（报告见 `docs/reports/ES压测报告.md`，本机曾实跑 100 万条）。数据文件 `scripts/es/data/` 被 gitignore 不入库、当前磁盘已清空，但**脚本齐全、seed=42 可复现**，重造只要几秒。

**数据准备**（本次造 1.2 万条，够翻过 1 万边界即可）：

```bash
cd /d/Projects/software-engineering-8/spro
# 用现成脚本造数（索引名指到业务索引）
python scripts/es/gen_big_data.py --count 12000 --seed 42 --out-dir scripts/es/data --index travel_search_v1
# 坑：原脚本把 id 只写在 bulk action 行的 _id，_source 里没有 id。
# 但业务索引 tiebreaker 用的是 id keyword（queryBuilder.ts 的 SORT_MAP 末尾 {id:'asc'}），
# 缺它游标会跳/漏 —— 补一个 id 字段（big:<数字>）再导入。
python - <<'PY'
import json
src='scripts/es/data/bigdata_12000.ndjson'; dst='scripts/es/data/bigdata_12000_with_id.ndjson'
with open(src,encoding='utf-8') as f, open(dst,'w',encoding='utf-8') as g:
    lines=f.readlines()
    for i in range(0,len(lines),2):
        a=json.loads(lines[i]); s=json.loads(lines[i+1]); s['id']='big:'+a['index']['_id']
        g.write(lines[i]); g.write(json.dumps(s,ensure_ascii=False)+'\n')
PY
python scripts/es/bulk_import.py --file scripts/es/data/bigdata_12000_with_id.ndjson --index travel_search_v1 --url http://127.0.0.1:9200 --batch 2000
```

前置：Docker Desktop 引擎起来后，`docker compose --env-file backend/.env -f deploy/docker-compose.yml up -d elasticsearch`（务必带 `--env-file backend/.env`，否则 `${DB_PASSWORD:?}` 插值失败起不来）。ES 8.13.4 + `analysis-ik` 插件就绪，`travel_search` 别名已绑 `travel_search_v1`，`id`=keyword，映射全匹配。

**验证脚本**：`backend/scripts/verify-search-after.ts`（一次性，用真实 `buildSearchDsl` + `createEsClientFromEnv()` + 真实 ES，不 mock）。跑法：`cd backend && npx tsx scripts/verify-search-after.ts`。

**实测结果**：

| 对照 | 结果 |
|---|---|
| `from=10000` 深翻（page=101, size=100） | ES **HTTP 400** `search_phase_execution_exception / all shards failed` —— 即撞 `index.max_result_window=10000`，from 方案确实不可用 |
| `search_after` 游标翻页 | 连续翻 **102 页 / 10200 条**，逐页校验 DSL 带 `search_after` 且**无 `from`**、id 全程无重复（tiebreaker 生效），耗时 **2552ms**，最后一页游标 `["青石山",1,"big:6748"]` |
| 索引总量 | `travel_search_v1` = 12016 条（12000 灌入 + 16 原有种子） |

**结论**：`from/size` 深翻在 1 万条处崩、`search_after` 正常翻过且无重漏——深分页修复拿到真机硬证据，不只是单测。答辩可现场跑该脚本。

**注意**：`scripts/es/data/` 与 `deploy/dist/` 一样被 gitignore，测试数据和 NDJSON 不会误入库；`verify-search-after.ts` 是一次性验证脚本，若要长期保留作答辩演示可随棒 5 一起提交，否则提交前删除。灌入的 12000 条测试文档在 ES 卷里，答辩演示后若污染业务数据可按 `_id` 前缀清理（本次 `_id` 是纯数字 `1..12000`，与原有 `route:*`/`poi:*` 文档 id 不冲突）。

---

## 7.6 分片上传真机链路验证（2026-12-17 补做 ✅，修复 1 个产品 bug）

**环境准备**：本地 MySQL 8.4（3306）里分片表原本不存在——42 迁移只挂进了 compose 初始化卷，宿主机直连库不会自动建。手动执行 `database/42_chunk_upload.sql` 建 `upload_session`/`upload_chunk` 两表（8.4 支持迁移里的 `utf8mb4_0900_ai_ci`，无需改排序规则）。起本地后端 `cd backend && npx tsx src/server.ts`（3001）。

**验证脚本**：`backend/scripts/verify-chunk-upload.ts`（真 MySQL + 真 HTTP 接口 + 真 JWT，不 mock）。JWT 用测试脚本惯用手法：直接往 `api_session` 插一条 + `jwt.sign`（复用 `seckill-e2e.ts` 的 `setupSession` 套路），绕开演示账号密码。造 1MB 文件切 4 片（256KB）。跑法：`cd backend && npx tsx scripts/verify-chunk-upload.ts`。

**实测 8 项全通过**：init 建会话 / 坏片 409 / 坏片重传+乱序上传 2→0→3→1 / status 已传片 / complete 合并 / 合并文件字节级还原（sha 与原始一致）/ 秒传命中 / 断点续传复用会话+已传片。

**真机暴露的产品 bug（已修）**：

| 项 | 内容 |
|---|---|
| 现象 | `complete` 恒定返回 409「合并后文件大小不符，请重新上传」，即使 4 片齐全、hash 校验通过 |
| 根因 | `src/db/connection.ts` 的 pool 配了 `bigNumberStrings: true`，`size_bytes`（BIGINT UNSIGNED）以**字符串**返回；原代码 `merged.length !== session.size_bytes` 用严格比较，`1048576 !== "1048576"` 永远为真 |
| 修复 | 抽纯函数 `sizeMatches(actual, stored)` 用 `Number(stored)` 归一化后比较，`complete` 改调它 |
| 回归测试 | `uploadChunk.test.ts` 新增 1 条覆盖「字符串尺寸判等/数字判等/不符拒绝」，分片单测 **6/6** 通过 |
| 意义 | 这是纯函数单测（5 条全过）抓不到、只有真机 HTTP+MySQL 才能暴露的 bug——正好证明真机链路验证的价值 |

**清理**：验证脚本产生的会话（file_name 以 `verify-` 开头）、附件、`uploads/chunks/` 临时片已清理；落地附件 `uploads/ai/<id>.txt` 是有效产物（字节级还原成功），可留可删。`verify-chunk-upload.ts` 是一次性脚本，提交前决定保留（答辩演示用）或删除。

---

## 7.7 docker load 离线还原验证（2026-12-17 补做 ✅）

**为什么要真删镜像**：只对已有镜像跑 `docker load` 没说服力（镜像本来就在）。要证明"换一台离线机器能一键还原"，必须模拟空环境——先删本地三镜像再 load。

**步骤与实测**：

| 步骤 | 命令 | 结果 |
|---|---|---|
| 1. 记录基线 | `docker images --format '{{.ID}}' \| grep spro-` | gateway `aa63799e4dd4` / java-bff `d267ee98e112` / node-api `c063d558d06f` |
| 2. 停全栈（卷保留） | `bash deploy/container-up.sh --down` | 10 容器移除，`compose down` 不带 `-v`，MySQL/Kafka/ES 数据卷保留 |
| 3. 删三镜像模拟空环境 | `docker rmi spro-node-api:latest spro-java-bff:latest spro-gateway:latest` | 删除的 sha256 与基线 ID **完全一致**，确认删的是同一批 |
| 4. 离线 load | `docker load -i deploy/dist/spro-images-20261216.tar` | `Loaded image` ×3（299MB tar，无需联网/构建） |
| 5. 对比还原 ID | `docker images ... \| grep spro-` | 三个 ID 与步骤 1/3 **完全一致**（字节级还原，不是重新构建） |
| 6. `--no-build` 起回全栈 | `bash deploy/container-up.sh --no-build --scale 2` | 10 容器全 healthy（mysql/redis/kafka×3/es/node-api×2/java-bff/gateway） |
| 7. 业务探活 | `curl localhost:8080/{,v1/health,api/ping}` | 全 200；10 次 `/v1/routes` 双实例各记 15 条事件，负载分发正常 |

**结论**：`export-images.sh` 产出的 tar 可离线还原出**字节级一致**的镜像，`--no-build` 一键起全栈成功——B3「可一键运行镜像」拿到真机硬证据。答辩叙事：导出 tar → 删镜像模拟新机器 → `docker load` → `container-up.sh --no-build` → 打开 localhost:8080。

**注意**：tar 是 12-16 导出的，包含当时的容器演示修复；今天的产品代码改动（`sizeMatches` bug 修复等）在**本地源码**里，不在旧 tar 中——正式交付前若重新 `export-images.sh` 才会把新代码打进镜像。本次 C 项验证的是"load 还原机制可用"，不验证最新业务代码在容器里的表现。
