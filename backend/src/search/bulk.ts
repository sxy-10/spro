/**
 * S3 / T6 —— bulk NDJSON 纯函数构造器
 *
 * 单独成文件的原因：这些是无副作用的纯函数，测试时不需要加载 esClient
 * （esClient 依赖 pino 日志，而离线环境可能没装全依赖）。拆开后单元测试
 * 可以只 import 本文件，不触发任何运行时依赖。
 *
 * 关键约定：
 *   - action 行与 source 行成对出现；
 *   - 每行独立 JSON，末尾必须有换行符，否则 ES 报 Malformed action/metadata line；
 *   - 用 _id 作为文档 id，保证重复导入幂等。
 */

/** 构造 bulk 写入 NDJSON */
export function buildBulkLines(
  index: string,
  docs: Array<{ id: string; source: Record<string, unknown> }>,
  op: 'index' | 'create' = 'index'
): string {
  let body = '';
  for (const doc of docs) {
    body += `${JSON.stringify({ [op]: { _index: index, _id: doc.id } })}\n`;
    body += `${JSON.stringify(doc.source)}\n`;
  }
  return body;
}

/** 构造 bulk 删除 NDJSON */
export function buildBulkDeleteLines(index: string, ids: string[]): string {
  let body = '';
  for (const id of ids) {
    body += `${JSON.stringify({ delete: { _index: index, _id: id } })}\n`;
  }
  return body;
}
