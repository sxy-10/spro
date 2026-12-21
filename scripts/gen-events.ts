#!/usr/bin/env node
/**
 * S6 · T5 造数脚本：把行为流回放进 POST /v1/events（埋点入水口）。
 *
 * 为什么需要它：真机/网页点不出 200 条行为，而 Flink 窗口要有量才有画像。
 *
 * 用法（仓库根目录，Node 22 直接跑，零依赖）：
 *   node scripts/gen-events.ts
 *   node scripts/gen-events.ts --count 200 --user 7 --prefer 21,12
 *   node scripts/gen-events.ts --base http://127.0.0.1:3001 --count 500
 *
 * 也可以走 tsx（backend 里已有 tsx）：
 *   cd backend && npx tsx ../scripts/gen-events.ts --count 200
 *
 * 参数：
 *   --base     后端根地址，默认 http://127.0.0.1:3001（不含 /v1）
 *   --count    事件条数，默认 200
 *   --user     埋点 userId，默认 7（匿名提交，脚本不登录）
 *   --items    可选线路 id，逗号分隔，默认 11,12,21,14,1,2
 *   --prefer   偏好线路 id，70% 的事件打给它，默认 21,12（为了让画像有明显倾向）
 *   --token    可选 access token；带 token 时 userId 必须等于登录用户，否则后端 403
 *   --batch    每包条数，默认 50（后端上限就是 50）
 *
 * 重要：`--items` 必须是 travel_product 表里**真实存在且 ON_SALE 的 id**
 * （当前可用：1、2、11、12、14、21、23）。早期默认值 1~6 是线路号，
 * 其中 3 是下架、4~6 不存在，画像写进 Redis 后会被 /v1/rec/home 过滤掉，
 * 看起来就是"画像有分、推荐里没有"，验收时会被误判成链路不一致。
 *
 * 说明：脚本只信 HTTP 202，不校验 Kafka。Kafka 挂了接口仍然 202（埋点允许失败），
 * 所以造完数一定要按 README 第 5 节去 Kafka/Redis 看一眼。
 */

const argv = process.argv.slice(2);
const args = {};
for (let i = 0; i < argv.length; i += 1) {
  const token = argv[i];
  if (!token.startsWith('--')) continue;
  const key = token.slice(2);
  const next = argv[i + 1];
  if (next === undefined || next.startsWith('--')) {
    args[key] = 'true';
  } else {
    args[key] = next;
    i += 1;
  }
}

const base = String(args.base || process.env.API_BASE_URL || 'http://127.0.0.1:3001').replace(/\/+$/, '');
const count = Math.max(1, Number(args.count || 200));
const userId = String(args.user || '7');
const items = String(args.items || '11,12,21,14,1,2')
  .split(',')
  .map((value) => value.trim())
  .filter(Boolean);
const prefer = String(args.prefer || '21,12')
  .split(',')
  .map((value) => value.trim())
  .filter(Boolean);
const batchSize = Math.min(50, Math.max(1, Number(args.batch || 50)));
const token = args.token && args.token !== 'true' ? String(args.token) : '';

if (!items.length) {
  console.error('--items 不能为空');
  process.exit(1);
}

const sessionId = `gen-${Date.now()}`;
const pick = (list) => list[Math.floor(Math.random() * list.length)];

/** 70% 打偏好项：让偏好商品在画像里分数明显高于其它 */
function pickItem() {
  if (prefer.length && Math.random() < 0.7) return pick(prefer);
  return pick(items);
}

/** 事件类型分布：浏览多、转化少（和真实行为一致） */
function pickType() {
  const roll = Math.random();
  if (roll < 0.42) return 'impression';
  if (roll < 0.68) return 'click';
  if (roll < 0.82) return 'dwell';
  if (roll < 0.90) return 'like';
  if (roll < 0.95) return 'favorite';
  if (roll < 0.98) return 'share';
  return 'order';
}

function makeEvent(index) {
  const type = pickType();
  const event = {
    userId,
    itemType: 'route',
    itemId: pickItem(),
    eventType: type,
    ts: new Date().toISOString(),
    sessionId
  };
  if (type === 'dwell') {
    event.extra = { dwellSeconds: 5 + Math.floor(Math.random() * 55) };
  }
  return event;
}

async function postBatch(events, index, total) {
  const response = await fetch(`${base}/v1/events`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {})
    },
    body: JSON.stringify(events)
  });
  const text = await response.text();
  if (!response.ok) {
    throw new Error(`第 ${index} 包失败 HTTP ${response.status}：${text.slice(0, 300)}`);
  }
  let accepted = '?';
  try {
    const body = JSON.parse(text);
    accepted = body?.data?.accepted ?? '?';
  } catch {
    /* 非 JSON 也当作成功，下面打印原文 */
  }
  console.log(`[${index}/${total}] HTTP ${response.status} accepted=${accepted} 累计=${index * batchSize} 条`);
}

async function main() {
  console.log(`目标 ${base}/v1/events，userId=${userId}，共 ${count} 条，每包 ${batchSize} 条，偏好项 ${prefer.join(',')}`);
  const batches = Math.ceil(count / batchSize);
  let sent = 0;
  for (let i = 0; i < batches; i += 1) {
    const size = Math.min(batchSize, count - sent);
    const events = Array.from({ length: size }, (_, offset) => makeEvent(sent + offset));
    await postBatch(events, i + 1, batches);
    sent += size;
  }
  console.log(`完成：${sent} 条已提交。下一步：等一个 Flink 窗口（默认 600s，演示用 60s）后查 Redis rec:profile:v2:${userId}`);
}

main().catch((error) => {
  console.error('造数失败：', error.message);
  console.error('排查：后端是否在 3001 起、/v1/events 是否 202、--token 与 --user 是否一致');
  process.exit(1);
});
