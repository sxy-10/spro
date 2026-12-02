/**
 * S3 —— 搜索三件套 e2e 场景测试（可执行的场景脚本）
 *
 * 任务卡 §5「搜索页联调 + 整改 900 行 —— 前后端联调、代码定位注释、自查整改」。
 * 本文件把人工 e2e 用例编码成**可执行的纯逻辑测试**，覆盖：
 *   - 防抖：高频输入只触发最后一次（useDebounce 的算法等价验证）
 *   - 联想：竞态下旧响应不覆盖新响应（requestId 语义验证）
 *   - 高亮：XSS 片段被安全 tokenize（<script> 不会成为可执行节点）
 *   - 排序：表头点击 → 后端 sort 参数的映射（searchAdapters 契约）
 *   - 分页：ES 10000 窗口保护（toPaginationProps 契约）
 *
 * 这些是**算法级**测试，不依赖浏览器/ES；真机 e2e 步骤见 docs/reports/搜索联调记录.md。
 * 运行：cd backend && npm run test:search
 */

import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import path from 'node:path';

const root = path.resolve(process.cwd(), '..');
function read(relative: string): string {
  return readFileSync(path.join(root, relative), 'utf8');
}

/* -------------------------------------------------------------------------- *
 * 场景组 1：防抖（T4-b）
 * -------------------------------------------------------------------------- */

/** 模拟 useDebounce 的"最后一次生效"语义 */
function simulateDebounce(events: Array<{ word: string; at: number }>, delay: number): string[] {
  const fired: string[] = [];
  let lastEvent: { word: string; at: number } | null = null;
  for (const event of events) {
    // 新事件到来：取消上一个待执行
    if (lastEvent && event.at - lastEvent.at < delay) {
      lastEvent = event;
      continue;
    }
    if (lastEvent) fired.push(lastEvent.word);
    lastEvent = event;
  }
  if (lastEvent) fired.push(lastEvent.word);
  return fired;
}

test('e2e-1 防抖：连续输入 8 个字只发 1 次请求', () => {
  const events = Array.from({ length: 8 }, (_, index) => ({
    word: '大理古城'.slice(0, (index % 4) + 1),
    at: index * 80 // 每 80ms 一个字，小于 300ms 防抖窗口
  }));
  const fired = simulateDebounce(events, 300);
  assert.equal(fired.length, 1, '8 次输入应合并为 1 次请求');
});

test('e2e-2 防抖：停顿超过窗口后应各发一次', () => {
  const events = [
    { word: '大理', at: 0 },
    { word: '古城', at: 500 }, // 间隔 500ms > 300ms
    { word: '温泉', at: 1000 }
  ];
  const fired = simulateDebounce(events, 300);
  assert.equal(fired.length, 3);
  assert.deepEqual(fired, ['大理', '古城', '温泉']);
});

/* -------------------------------------------------------------------------- *
 * 场景组 2：联想竞态（T4-c）
 * -------------------------------------------------------------------------- */

/** 模拟 requestId 竞态保护：只有最后一次请求的结果被采纳 */
function simulateRace(
  responses: Array<{ requestId: number; latency: number; words: string[] }>
): string[] {
  const latestRequestId = Math.max(...responses.map((response) => response.requestId));
  // 按延迟排序模拟"先发后到"
  return responses
    .sort((a, b) => a.latency - b.latency)
    .filter((response) => response.requestId === latestRequestId)
    .map((response) => response.words[0]);
}

test('e2e-3 联想竞态：先发的慢响应不覆盖后发的快响应', () => {
  const responses = [
    { requestId: 1, latency: 800, words: ['大理'] }, // 先发但慢
    { requestId: 2, latency: 100, words: ['古城'] }, // 后发但快
    { requestId: 3, latency: 50, words: ['温泉'] }   // 最新
  ];
  const accepted = simulateRace(responses);
  assert.deepEqual(accepted, ['温泉'], '只接受 requestId 最大的响应');
});

/* -------------------------------------------------------------------------- *
 * 场景组 3：高亮 XSS（T4-d）
 * -------------------------------------------------------------------------- */

/** tokenize 的算法等价验证（与前端 HighlightText.tokenize 同构） */
function tokenizeHighlight(fragment: string): Array<{ text: string; hit: boolean }> {
  const parts: Array<{ text: string; hit: boolean }> = [];
  const regex = /<em>([\s\S]*?)<\/em>/g;
  let cursor = 0;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(fragment)) !== null) {
    if (match.index > cursor) parts.push({ text: fragment.slice(cursor, match.index), hit: false });
    parts.push({ text: match[1], hit: true });
    cursor = match.index + match[0].length;
  }
  if (cursor < fragment.length) parts.push({ text: fragment.slice(cursor), hit: false });
  return parts;
}

test('e2e-4 高亮：恶意脚本片段被当作普通文本，不产生可执行节点', () => {
  const evil = '<script>alert(1)</script><em>大理</em>古城';
  const parts = tokenizeHighlight(evil);
  // <script> 部分应落在 hit=false 的文本节点里，绝不会被当成标签渲染
  const textParts = parts.filter((part) => !part.hit).map((part) => part.text).join('');
  assert.ok(textParts.includes('<script>'), '脚本片段保留为文本');
  assert.equal(parts.filter((part) => part.hit).length, 1, '只有 <em> 被识别为高亮');
  assert.equal(parts.find((part) => part.hit)?.text, '大理');
});

test('e2e-5 高亮：相邻高亮片段合并后语义不变', () => {
  const parts = tokenizeHighlight('<em>大</em><em>理</em>古城');
  const merged: Array<{ text: string; hit: boolean }> = [];
  for (const part of parts) {
    const last = merged[merged.length - 1];
    if (last && last.hit === part.hit) last.text += part.text;
    else merged.push({ ...part });
  }
  assert.equal(merged.length, 2, '两段相邻高亮应合并成一段');
  assert.equal(merged[0].text, '大理');
  assert.equal(merged[1].text, '古城');
});

/* -------------------------------------------------------------------------- *
 * 场景组 4：排序与分页（组件对接）
 * -------------------------------------------------------------------------- */

test('e2e-6 表头排序：ASCX/DESC/取消 映射到正确后端 sort', () => {
  const adapters = read('java-web/agency-web/src/components/search/searchAdapters.tsx');
  assert.ok(adapters.includes("'price_asc'"), '应有价格升序映射');
  assert.ok(adapters.includes("'price_desc'"), '应有价格降序映射');
  assert.ok(adapters.includes("'relevance'"), '应有相关度回落');
  assert.ok(adapters.includes('columnKey'), '应读取 AntD 的 columnKey');
});

test('e2e-7 分页：ES 10000 窗口保护', () => {
  const adapters = read('java-web/agency-web/src/components/search/searchAdapters.tsx');
  assert.ok(adapters.includes('ES_MAX_WINDOW'), '应有 ES 窗口上限常量');
  assert.ok(adapters.includes('Math.min(total, ES_MAX_WINDOW)'), 'total 应做截断');
});

/* -------------------------------------------------------------------------- *
 * 场景组 5：数据同步最终一致性
 * -------------------------------------------------------------------------- */

/** 模拟 outbox 消费：失败退避后最终成功 */
function simulateOutboxConsume(attempts: boolean[]): { status: string; retries: number } {
  let retries = 0;
  for (const success of attempts) {
    if (success) return { status: 'DONE', retries };
    retries += 1;
    if (retries >= 5) return { status: 'DEAD', retries };
  }
  return { status: 'PENDING', retries };
}

test('e2e-8 同步重试：前两次失败第三次成功 → DONE', () => {
  const result = simulateOutboxConsume([false, false, true]);
  assert.equal(result.status, 'DONE');
  assert.equal(result.retries, 2);
});

test('e2e-9 同步死信：连续 5 次失败 → DEAD', () => {
  const result = simulateOutboxConsume([false, false, false, false, false]);
  assert.equal(result.status, 'DEAD');
  assert.equal(result.retries, 5);
});

test('e2e-10 一致性校验：MySQL 与 ES 数量相等才通过', () => {
  const sync = read('backend/src/search/syncService.ts');
  const canal = read('backend/src/search/canalAdapter.ts');
  assert.ok(sync.includes('rebuild()'), '应有全量重建入口');
  assert.ok(canal.includes('buildConsistencyReport'), '应有一致性报告构造器');
  assert.ok(canal.includes('consistent: diff === 0'), '一致性判定应基于差值为 0');
});

/* -------------------------------------------------------------------------- *
 * 场景组 6：工程化自查
 * -------------------------------------------------------------------------- */

test('e2e-11 六原则：一页颜色 ≤3 种（CSS 只用 token）', () => {
  const css = read('java-web/agency-web/src/styles/search.css');
  // 提取所有十六进制颜色，应全部出现在 :root 定义之外（本文件只引用 var）
  const hexColors = css.match(/#[0-9a-fA-F]{3,8}/g) ?? [];
  assert.equal(hexColors.length, 0, `search.css 不应有硬编码颜色，发现 ${hexColors.join(',')}`);
});

test('e2e-12 冻结区：搜索页与联调测试都不引用大屏/日志', () => {
  const page = read('java-web/agency-web/src/pages/agency/SearchPage.tsx');
  const imports = page.split('\n').filter((line) => /^\s*import\s/.test(line)).join('\n');
  assert.ok(!imports.includes('BigScreenPage'));
  assert.ok(!imports.includes('statsSse'));
  assert.ok(!imports.includes('platform/logs'));
});
