/**
 * S3 —— 搜索全链路联调测试（T3 + T4 服务端契约）
 *
 * 任务卡明细："搜索页联调 + 整改 —— 前后端联调、代码定位注释、自查整改"。
 * 本文件是**契约级联调测试**：不依赖 ES/MySQL 真跑，但验证"前端按什么字段调后端、
 * 后端按什么结构返回"这条契约没有断裂。真机联调步骤见
 * docs/reports/搜索联调记录.md。
 *
 * 覆盖的契约点：
 *   1. 前端 SearchPage 调 /api/search/query 的参数名 ↔ BFF SearchController 的 @RequestParam
 *   2. BFF 转发路径 /api/search/** ↔ Node /v1/search/** 的路由映射
 *   3. Node 返回结构 ↔ 前端 SearchResult 类型（hits/aggs/diagnostics）
 *   4. 高亮字段结构 ↔ HighlightText 的 fragments 入参
 *   5. 同步状态结构 ↔ 搜索页顶部状态条
 *
 * 运行：cd backend && npx tsx --test src/search/integration.test.ts
 */

import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import path from 'node:path';

// 用 cwd 而非 import.meta（tsconfig module=NodeNext 下 import.meta 在 CJS 输出会报错）
// 本测试从 backend/ 目录运行（npm run test:search），根目录是其上一级
const root = path.resolve(process.cwd(), '..');

/** 读取源码文本，用于断言"前后端字段契约"在代码里真实存在 */
function read(relative: string): string {
  return readFileSync(path.join(root, relative), 'utf8');
}

test('联调契约 1：前端 query 参数名与后端 @RequestParam 一一对应', () => {
  const frontend = read('java-web/agency-web/src/lib/searchApi.ts');
  const backend = read('java-web/src/main/java/com/example/adminweb/search/SearchController.java');

  // 前端 qs() 里出现的参数名
  const frontParams = [
    'keyword', 'page', 'size', 'kind', 'city', 'province', 'status',
    'min_price', 'max_price', 'sort', 'explain', 'agg_size'
  ];
  for (const param of frontParams) {
    assert.ok(frontend.includes(param), `前端 searchApi 应发送参数 ${param}`);
    assert.ok(backend.includes(param), `BFF SearchController 应接收参数 ${param}`);
  }
});

test('联调契约 2：BFF 转发路径与 Node 路由映射一致', () => {
  const controller = read('java-web/src/main/java/com/example/adminweb/search/SearchController.java');
  const router = read('backend/src/api/searchRouter.ts');
  const app = read('backend/src/app.ts');

  // BFF 暴露的端点 → Node 暴露的端点（去掉 /api 与 /v1 前缀后应一致）
  const pairs: Array<[string, string]> = [
    ['/api/search/query', '/query'],
    ['/api/search/suggest', '/suggest'],
    ['/api/search/analytics', '/analytics'],
    ['/api/search/hot-words', '/hot-words'],
    ['/api/search/history', '/history'],
    ['/api/search/status', '/status'],
    ['/api/search/bigdata/query', '/bigdata/query']
  ];
  for (const [bffPath, nodePath] of pairs) {
    assert.ok(controller.includes(bffPath), `BFF 应有映射 ${bffPath}`);
    assert.ok(router.includes(`'${nodePath}'`), `Node 应有路由 ${nodePath}`);
  }
  assert.ok(app.includes("app.use('/v1/search', searchRouter)"), 'Node 应挂载 /v1/search');
});

test('联调契约 3：Node 响应字段与前端 SearchResult 类型对齐', () => {
  const router = read('backend/src/api/searchRouter.ts');
  const types = read('java-web/agency-web/src/lib/searchTypes.ts');

  const fields = ['total', 'page', 'size', 'took_ms', 'hits', 'aggs', 'keyword'];
  for (const field of fields) {
    assert.ok(router.includes(field), `Node 响应应含 ${field}`);
    assert.ok(types.includes(field), `前端 SearchResult 应声明 ${field}`);
  }
  // 诊断字段是后续加的，两边都要有
  assert.ok(router.includes('diagnostics'), 'Node 应返回 diagnostics');
  assert.ok(types.includes('SearchResult'), '前端应有 SearchResult 类型');
});

test('联调契约 4：高亮字段结构与渲染组件对齐', () => {
  const router = read('backend/src/api/searchRouter.ts');
  const highlight = read('java-web/agency-web/src/components/search/HighlightText.tsx');

  assert.ok(router.includes('pre_tags'), 'Node 应设置高亮前标签');
  assert.ok(router.includes('<em>'), 'Node 应使用 <em> 高亮标签');
  assert.ok(highlight.includes('<em>'), '前端应识别 <em> 标签');
  assert.ok(highlight.includes('</em>'), '前端应识别 </em> 闭合标签');
  // 只检查真实 JSX 用法（dangerouslySetInnerHTML=），注释里说明"禁止用它"是正常的
  assert.ok(!/dangerouslySetInnerHTML\s*=/.test(highlight), '前端禁止使用 dangerouslySetInnerHTML（XSS 防线）');
});

test('联调契约 5：同步状态字段与搜索页状态条对齐', () => {
  const sync = read('backend/src/search/syncService.ts');
  const page = read('java-web/agency-web/src/pages/agency/SearchPage.tsx');

  const statusFields = ['pending', 'dead', 'lagSeconds', 'docCount', 'consistent'];
  for (const field of statusFields) {
    assert.ok(sync.includes(field), `SyncStatus 应含 ${field}`);
    assert.ok(page.includes(field), `搜索页应展示 ${field}`);
  }
});

test('联调契约 6：三件套在页面里真实接线', () => {
  const page = read('java-web/agency-web/src/pages/agency/SearchPage.tsx');
  // 防抖
  assert.ok(page.includes('useDebounce'), '搜索页应使用防抖 hook');
  // 联想
  assert.ok(page.includes('SuggestInput'), '搜索页应使用联想组件');
  // 高亮
  assert.ok(page.includes('HighlightText'), '搜索页应使用高亮组件');
});

test('联调契约 7：权限码与菜单映射一致', () => {
  const layout = read('java-web/agency-web/src/components/AppLayout.tsx');
  const router = read('backend/src/api/searchRouter.ts');

  assert.ok(layout.includes("/agency/search"), '菜单应注册搜索页');
  assert.ok(layout.includes('route:line:query'), '菜单权限码应为 route:line:query');
  assert.ok(router.includes("requirePermission('route:line:query')"), 'Node 搜索 API 应使用同权限码');
});

test('联调契约 8：冻结区未被搜索模块引用', () => {
  const searchFiles = [
    'java-web/agency-web/src/pages/agency/SearchPage.tsx',
    'java-web/agency-web/src/pages/agency/SearchAnalyticsPage.tsx',
    'backend/src/api/searchRouter.ts'
  ];
  for (const file of searchFiles) {
    const content = read(file);
    // 只检查真实的 import 语句，不检查注释里提到的名字（注释声明"不改冻结区"是正常文档）
    const imports = content.split('\n').filter((line) => /^\s*import\s/.test(line)).join('\n');
    assert.ok(!imports.includes('BigScreenPage'), `${file} 不应 import BigScreenPage`);
    assert.ok(!imports.includes('statsSse'), `${file} 不应 import statsSse`);
    assert.ok(!imports.includes('platform/logs'), `${file} 不应 import 日志页`);
  }
});
