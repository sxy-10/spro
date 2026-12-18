# 期末答辩 · 按 git 提交人划分技术答辩板块（附逐条证据）

> 用途：老师要求"每个人讲自己负责的业务功能、严禁冒用他人成果"。本清单以 **git 提交记录**为唯一客观依据，把 6 位提交人各自改过的代码映射到评分标准「技术答辩（70 分）」的 10 个板块。
> 生成时间：2026-12-16　数据源：`git log main`（主线 113 条提交）
> 评分标准原文：`《软件工程》期末答辩评分标准（2024级）(定稿).xls`

---

## 0. 口径与检验方法（先看这里）

**统计口径**
- 只统计 `main` 主线的 **113 条**提交。`backup-local-20261115` / `backup-local-20261214` 两个备份分支的另 70 条不计入。
- 按**邮箱**归并同一人的多个昵称/邮箱；归并后恰好 **6 人**（见下表）。
- 每条证据给出 `日期 + 提交哈希前 8 位 + 标题`，你可以用命令亲自复核。

**如何检验任意一条**
```bash
# 看某人的全部提交（把邮箱换成下表任一邮箱）
cd E:/colledge/three/软件工程/spro/spro
git log main --author='2836811712@qq.com' --date=short --pretty=format:'%ad %h %s'

# 看某条提交具体改了哪些文件（哈希用文档里的前 8 位）
git show --stat 2625f478
```

**⚠️ 一个必须知道的坑（避免你核对时误判）**
提交标题里的 `S1/S2/.../S6` 和"组员N"是**阶段(Stage)/棒次代号，不是提交人本人**。实例：
- `yanshiru` 提交过 `Complete member 2 RBAC backend delivery`（11-11）和 `feat: 完成组员4平台日志与定时任务`（12-12）——同一个人替不同"组员"提交过。
- `Nanfang12` 提交过 `feat(S6): ...（组员6）`（11-29）和 `feat(S1): 秒杀...`（12-09）——同一个人跨多个阶段。
- 结论：**谁负责 ≠ 标题里写的组员号**。答辩时按本人真实写过的代码讲，不要照标题认领别人的活（评分标准特殊说明第 2 条：冒用他人成果计 0 分）。

---

## 1. 六人身份对照（git 客观数据）

| git 身份（归并后） | 归并的邮箱 | main 提交数 | 提交时间跨度 |
|---|---|---|---|
| Nanfang12 | 2836811712@qq.com | 26 | 09-15 ~ 12-09 |
| yanshiru | yanshiru20060609@163.com | 21 | 09-13 ~ 12-13 |
| sxy-10（你，仓库 owner） | 1464618392@qq.com + 17177800+sxy-10@user.noreply.gitee.com | 18 | 11-04 ~ 12-15 |
| Pxy0903 / Raf0306 | 2311824629@qq.com | 18 | 09-15 ~ 12-12 |
| 热列子牛 / rlzn-rlzn | 3502604968@qq.com + rlzn-rlzn@users.noreply.github.com + relieziniu@users.noreply.github.com | 16 | 09-15 ~ 12-13 |
| chen-jiao-1 | 1526127080@qq.com（另有"陈姣"身份在备份分支） | 14 | 09-13 ~ 12-10 |

合计 26+21+18+18+16+14 = **113 条**，与主线总数吻合。

---

## 2. 技术答辩 10 板块 × 主责人（反向索引）

判定依据：提交标题 + 该提交改动的文件路径。板块编号与评分标准 xls 完全一致。

| 评分标准板块 | 主要贡献者（按提交证据） | 支撑提交（日期·哈希） |
|---|---|---|
| ① 项目搭建与数据持久化 | **Pxy0903**（Spring Boot BFF 骨架、B端/平台端）、**sxy-10**（数据库 24 表+设计说明书） | 11-24 `1691e665` BFF骨架；11-04 `364bff10` 24表物理模型 |
| ② RBAC 权限控制 | **sxy-10（你）**（Casbin 授权引擎、requireAction 守卫、RBAC 管理接口）——本板块你的证据最硬 | 11-04 `97495e0a` 接Casbin；11-04 `407b48a2` RBAC接口；11-04 `a7b24d99` 授权中间件 |
| ③ 内存数据库 Redis | **Nanfang12**（Redis 底座：登录态/字典缓存、Lua 库存预扣） | 11-10 `9f469261` Redis底座；11-17 `33e77986` Redis原子性加固 |
| ④ 数据大屏与实时推荐 | **Pxy0903**（大屏页面+预聚合快照）、**热列子牛**（Flink 实时画像/热榜）、Nanfang12（大屏真数据） | 12-08 `093804c0` 大屏快照；12-13 `b5c53518` Flink热榜；11-18 `2e5ff5bf` 大屏真数据 |
| ⑤ 日志技术 | **yanshiru**（日志归一、审计写入、平台端日志三页） | 12-13 `6a769c84` 逐映射清单；12-12 `0bc0c379` 平台日志与定时任务；12-13 `806847b9` 审计SQL修复 |
| ⑥ 安全策略 | **Nanfang12**（安全扫描报告、CSRF/单jar 实测）、chen-jiao-1（前端鉴权）、sxy-10（安全扫描汇总） | 11-29 `cce3472e` 安全扫描报告；11-30 `f4cb8041` CSRF实测；11-04 `4023b276` 鉴权设置 |
| ⑦ 文件分片与断点续传 | **无人专门实现（全库缺口）**——现有只是普通 multipart 上传，无分块校验/乱序重组/秒传 | 无对应提交；我在逐项自查清单中标为 ❌ |
| ⑧ 全文检索 ES | **热列子牛 / rlzn**（S5 搜索全链路、IK 分词、outbox 同步、百万数据压测、0停机重建） | 12-02 `3732738a` 全文搜索全链路；12-03 `60c8d5f9` 百万数据benchmark；12-13 `b5c53518` 0停机重建 |
| ⑨ 消息队列 Kafka | **Nanfang12**（秒杀队列可靠性、限流）、**热列子牛**（Kafka+Flink 实时链路、Stream 削峰） | 11-17 `33e77986` 秒杀队列可靠性；12-13 `8ef457ac` Kafka+Flink实跑；11-11 `d4b21f86` Stream削峰 |
| ⑩ 实时聊天 WebSocket | **chen-jiao-1**（游客端 WS 客户端、重连、消息同步）、**Nanfang12**（WS 服务端底座/心跳/握手鉴权）、sxy-10（msg/ack/sync + MQ离线通知） | 11-21 `9c752989` WS客户端底座；11-18 `2e5ff5bf` WS服务端底座；11-20 `aca6c837` msg/ack/sync |
| ★ 整体设计 / 系统部署（小组分） | **sxy-10**（S6 测试基线、E2E、一键部署自愈、四类安全扫描、Nginx 压测） | 12-15 `dfbf5b6e` 测试基线+16条E2E+部署自愈；11-19 `82b6418e` Nginx配置+压测报告 |

---

## 3. 逐人提交明细（逐条可检验）

### 3.1 Nanfang12 — 26 条（09-15 ~ 12-09）
覆盖最广：Redis 底座、IM WS 服务端、秒杀全链路（S1）、搜索修复、推荐/安全扫描/压测（S6）。
```
12-09 22d44a4d [15f] chore: 同步最新前端资源到 Android assets 并重打 debug APK
12-09 1c1cd874 [ 6f] feat(S1): C 端订单补「秒杀」来源标签与秒杀单价
12-09 de92e0c0 [ 1f] docs(S1): 修正过程记录里的提交状态
12-09 e0f7c7f5 [17f] chore: 重新构建 Android H5 资源并同步 index.html
12-09 df5d0872 [18f] docs(S1): S1 报告拆分、五张功能矩阵、三端联调与压测原始数据
12-09 2625f478 [69f] feat(S1): 秒杀活动与限购、秒杀价落库、支付退款、智能体会话与附件
12-08 06e6bf5d [38f] fix(S1): 修复支付被误判超时（bigNumberStrings 导致 is_expired 为字符串）
12-06 9d9ddba7 [33f] fix(S6): 修复搜索增量同步三处缺陷并补齐端到端验收证据
12-06 d6d68775 [ 3f] docs(S6): 补齐 P5 自查/验收三件套
11-30 d20782fb [ 1f] docs(S6): 对齐安全扫描报告与最终验收状态
11-30 5387e87d [ 3f] test(S6/T10): 判据5 修复后重跑 A/C 两组压测，补齐 T10 真实数据
11-30 79f58ab5 [ 2f] test(S6): 判据8 公网侧补验通过
11-30 cbe8cf56 [ 3f] docs(S6): APK 本机重打成功 + 修正 08 权限丢失根因
11-30 f4cb8041 [ 1f] docs(S6): 补测通过判据1/2/3/7 —— 单jar、Cookie、CSRF、Quartz 四项实测
11-30 961234b1 [16f] fix(S6): 判据5 转绿 —— 补 order:seckill 权限码
11-30 6311970f [ 7f] test(S6): 本机起 KRaft Kafka + Flink 本地真跑，判据6/10 转绿
11-29 5ff11b58 [ 4f] test(S6): 补依赖后完成回归 —— 埋点/画像/推荐一致
11-29 cce3472e [20f] feat(S6): T5 实时推荐链路 + T6 安全扫描报告 + T10 压测方法（组员6）
11-18 2e5ff5bf [ 9f] feat(im): WS 底座 —— 协议帧/握手鉴权/心跳超时/在线状态/大屏真数据
11-17 33e77986 [26f] feat(gateway+redis+mq): 阶段六加固 —— Nginx限流/Redis原子性/秒杀队列可靠性
11-10 9f469261 [10f] feat(redis): 阶段一 Redis 底座 — 登录态缓存/字典缓存/Lua 库存预扣
11-10 b583e4a5 [ 6f] fix(auth): 图形/短信验证码改为按真实值校验
11-05 27d365e4 [25f] feat(auth): 组员4 前端认证流+网络层；补后端验证码真校验/短信下发
09-20 10e25049 [ 1f] Add files via upload
09-15 73e353d7 [ 0f] Merge branch 'main'
09-15 064ba808 [ 1f] 添加git忽略配置
```

### 3.2 yanshiru — 21 条（09-13 ~ 12-13）
核心：日志归一、平台端日志与审计（S4）；也有代提交痕迹。
```
12-13 6a769c84 [ 2f] S4: 补齐逐映射清单至 29 行并复核四条验收锚点（日志三Tab/13页矩阵/四任务台账）
12-13 806847b9 [ 5f] S4: 补齐 comment:add 权限码与退款审批审计写入，修掉审计 SQL 列名全错的静默失败
12-13 dfd1d484 [ 2f] S4: 补权限码表与通知/审计动态证据
12-13 2ccfd58a [ 6f] S4: 补齐三端秒杀/退款串联、P端退款审批，修秒杀退款名额不回补
12-12 9c1db3ca [ 4f] S4: 修正后台建号的账号类型，补浏览器 13 页与写接口实测证据
12-12 282f975d [ 8f] S4: 修掉内部接口签名/台账/系统参数与播种脚本缺陷
12-12 be2644c6 [ 3f] docs: 补齐 S4 路由与验收记录
12-12 0bc0c379 [19f] feat: 完成组员4平台日志与定时任务
12-02 952278fb [11f] feat(web): add reusable S2 components
11-27 1187b539 [ 1f] docs: mark analytics permission issue resolved
11-25 a0dfc001 [34f] feat: add group 3 phase one infrastructure
11-23 a9421524 [ 1f] chore: preserve workspace lockfile metadata
11-23 5889f238 [29f] feat: deliver group six performance improvements
11-11 6393ce21 [ 0f] Merge latest remote main
11-11 0812cfd3 [11f] Complete member 2 RBAC backend delivery
11-08 f2c7c944 [ 1f] docs: 结项报告精简
11-08 7b9ce31b [ 2f] test(phase4): 压测已实测通过 - 30并发25次429限流拦截
11-08 c00ec20f [ 7f] chore: 移除误入库的 __pycache__ 缓存
11-08 5992b5d9 [ 9f] test(phase4): 修正为Node技术栈 - 删除误写的pytest/JMeter路径
11-08 17dc54c4 [ 5f] test: 第四阶段验收交付
09-13 354e7f40 [24f] feat: replace scaffold with travel planning app
```

### 3.3 sxy-10（你）— 18 条（11-04 ~ 12-15）
核心：RBAC 授权层（Casbin/守卫/管理接口）、数据库设计、S6 测试部署收口。
```
12-15 2ac37d31 [ 2f] S6: 同步 terser 压缩版 build 实测数字（2.0MB/gzip631k，降56%）
12-15 f81f7668 [ 3f] S6: 文档细修（任务4标题、搜索IK根因、Kafka BLOCKED 标注）
12-15 dfbf5b6e [137f] S6: 测试基线+16条E2E+一键部署自愈+四类安全扫描+测试总报告
12-05 14d1516e [10f] feat(agency): 7页组件规范化改造与联调修复
11-27 4e2f169f [34f] S3: 平台方与日志审计（BFF修复/角色页/日志三页/文档同步）
11-20 aca6c837 [11f] 第3棒: WS msg/ack/sync + MQ离线通知 + 幂等/批量已读验证脚本
11-19 730985ee [ 2f] docs(阶段二): 压测基线配置转存档并标注归属
11-19 83b38029 [ 0f] Merge branch 'main'
11-19 82b6418e [47f] 入库联调记录，Nginx配置与执行记录，压测报告，Apifox集合
11-17 c41bd53a [61f] 前端授权部分
11-16 06dcfcbc [ 0f] Merge branch 'main'
11-16 50049d1d [ 4f] docs(rbac): 恢复组员2 演示材料与授权演示脚本
11-05 b8f84016 [ 5f] fix(api): 业务错误码对齐接口契约
11-04 cf69e157 [ 1f] docs(rbac): 补充真实库联调实测结果与建库编码注意事项
11-04 97495e0a [11f] feat(rbac): 接入 Casbin 授权引擎，requireAction 统一守卫
11-04 407b48a2 [ 3f] feat(rbac): RBAC 管理接口全量落地（角色/权限/用户）
11-04 a7b24d99 [ 6f] feat(rbac): 授权层中间件 + 管理端改用权限码守卫
11-04 364bff10 [10f] 数据库：24表物理模型 + 设计说明书 + RBAC权限表
```

### 3.4 Pxy0903 / Raf0306 — 18 条（09-15 ~ 12-12）
核心：Java BFF 工程骨架、B端/平台端前端、实时大屏、在线客服、shared-auth。
```
12-12 9547869c [20f] S3: 补全 B 端导游/团队/AI规划全功能与超时修复
12-08 cdf49e7e [ 0f] merge: 合并 pxy 分支到 main
12-08 093804c0 [11f] feat(bigscreen): 预聚合每轮留快照 + 24 小时消息分布柱状图
12-07 2e0967a0 [42f] chore: 修复启动脚本、会话外置 Redis、补平台大屏入口与迁移脚本
12-04 d1227901 [21f] P4: platform 10 页组件化改造完成 + 验收自查报告
12-01 9ea5ee59 [38f] chore: 清理已迁移旧前端并同步课程文档
11-26 9541a2ae [40f] feat: B端迁移实时大屏/在线客服 + 平台端9页补全 + 权限收紧
11-25 342b8561 [45f] feat(java-web): 完成 S2 阶段 BFF 与 B 端六页（真实登录+聚合接口）
11-25 4de8e0f1 [ 1f] fix(backend): 补齐 kafkajs 依赖锁定
11-24 836df52e [ 4f] docs(plan): 第12次课两份分工文档落定
11-24 1691e665 [73f] feat(java-web): 新增 Spring Boot BFF 工程骨架与六阶段分工文档
11-22 c0ba46cf [29f] 完成web端在线客服+数据实时大屏
11-17 e11580e3 [69f] refactor: 抽取 shared-auth 共享鉴权包，prototype 迁根目录
11-14 e35fef51 [72f] feat: 平台端/机构端全量联调 + DeepSeek AI 行程生成
11-12 55d9effb [20f] 阶段4：组员5 前端权限与菜单驱动 + 角色权限管理页骨架
11-08 821b6ca0 [ 9f] feat(frontend): add RBAC route and button guards
10-28 811f8710 [21f] feat: 按照接口规范文档修改代码
09-15 8cc7d0e7 [ 1f] 项目开发规范
```

### 3.5 热列子牛 / rlzn-rlzn — 16 条（09-15 ~ 12-13）
核心：S5 全文检索与实时推荐（ES 全链路、Flink、Kafka 实时链路、百万数据压测）。
```
12-13 cb2cacb6 [ 8f] S5: 独立 Flink 集群实跑（JobManager+TaskManager、checkpoint、崩溃恢复）
12-13 8ef457ac [ 6f] S5: Kafka+Flink 实时链路本机实跑（200 条埋点全链路 10 项断言 PASS）
12-13 59eb72ff [12f] S5: 本机实测回填（ES 8.9.2 + MySQL 8.0.28）并修复 reindex 超时
12-13 b5c53518 [24f] S5: 全局搜索 0 停机重建与 503 降级，Flink 实时热榜/作业心跳
12-04 d43a4502 [ 1f] fix(S3/SearchPage): 修复基线 4 个 TypeScript 类型错误
12-03 60c8d5f9 [ 5f] feat(S3): complete T6 million-record search benchmark
12-02 3732738a [57f] feat(S3): 全文搜索全链路（ES + 数据同步 + 搜索页三件套 + 百万数据）
11-28 7d129cbb [27f] S4: 一次性 ticket / Quartz 四定时器 / 大屏读预聚合与 ECharts
11-18 6c5bc54e [ 9f] feat: complete IM messaging and live stats
11-18 0c5df0d2 [22f] feat: complete RBAC and IM foundation
11-11 d4b21f86 [ 9f] 阶段2：秒杀后端全链路 - Redis Lua预扣 + Stream削峰 + 乐观锁落库
11-05 05599fe1 [ 1f] Add SMS login and password reset endpoints
09-20 549ab389 [ 1f] Add files via upload
09-15 1a90777f [ 1f] Delete 项目规范文档.docx
09-15 9ec920f3 [ 1f] Delete 项目编码规范文档.docx
09-15 4b46d12b [ 2f] Add files via upload
```

### 3.6 chen-jiao-1 — 14 条（09-13 ~ 12-10）
核心：C 端游客 APP / Android 打包、WS 客户端与聊天重连。
```
12-10 ed6a6a13 [92f] 更新 Android App 探索地图、旅行助手和个人中心
12-07 a229601f [16f] 修复游客端聊天重连、消息同步和登录入口
12-02 16a1e020 [ 6f] 组件规范化
11-29 0d70275e [147f] 完成Androidapp
11-24 4cace328 [121f] 游客咨询链路打通 + 统一图标系统 + 移动端启动图与素材
11-21 9c752989 [15f] 游客端聊天全链路 + WS客户端底座
11-15 7b53e066 [25f] 完善五大页面全量交互与前端秒杀
11-09 237bd5e2 [28f] 用户登录注册最终检查版
11-04 4023b276 [15f] 鉴权和安全设置
10-27 1f35bbfa [25f] 第三次: 集成 MySQL 持久化与完善移动端界面
09-22 b7c574b0 [14f] 脚手架第二版
09-17 4e19e415 [ 2f] chore: add app prototype image
09-15 229d67ef [ 0f] merge: resolve .gitignore conflict
09-13 42684521 [24f] Initial commit
```

---

## 4. 用这份表答老师提问的注意点

1. **主讲 = 写的人**：老师点某个板块，由上表"主要贡献者"里排第一的人主讲（如 RBAC→你、日志→yanshiru、全文检索→热列子牛、Redis→Nanfang12）。
2. **备份 = 调过的人**：同板块的第二贡献者做备份，只说"我在业务里怎么调用它的接口"。
3. **⑦ 文件分片与断点续传全库无人写过**：老师若抽检到这题，全组都没有代码可指——这是最需要提前补课或准备"诚实说明+替代方案"的点。
4. **整体设计/系统部署是小组分**：由组长统一讲架构，你（sxy-10）有 S6 测试部署的提交证据，适合讲"测试与部署"这一段。
5. **严禁冒用**：因为 git 提交人和标题里的"组员N"不一致，答辩前务必让每个人对照第 3 节确认"哪些提交真是自己写的"，别照标题认领。
