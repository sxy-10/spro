/**
 * S3 / T3-c —— 搜索查询诊断与响应格式化
 *
 * 任务卡 T3-c 要求 explain（评分明细）。ES 原始 explain 是一棵嵌套很深的树，
 * 前端没法直接看。这里把它压平成"人类可读的评分路径"，并附带查询诊断信息：
 *   - 每个命中为什么得分（title 命中 vs intro 命中各贡献多少）
 *   - 高亮片段来自哪个字段
 *   - DSL 的关键参数（权重/fuzziness/过滤条件）回显，便于答辩时说明
 *
 * 用途：搜索页勾选"显示评分明细"后，详情面板展示 formatExplanation() 的结果；
 *       /v1/search/status 展示 describeQueryProfile() 的当前查询配置。
 */

import type { SearchParams } from './queryBuilder.js';

/** 压平后的评分节点 */
export interface FlatScoreNode {
  depth: number;
  description: string;
  value: number;
  matched: boolean;
}

/** 压平后的评分明细 */
export interface FormattedExplanation {
  query: string;
  docId: string;
  totalScore: number;
  matched: boolean;
  nodes: FlatScoreNode[];
  summary: string;
}

/** ES explain 原始结构（只声明用到的字段） */
interface RawExplanation {
  value?: number;
  description?: string;
  matched?: boolean;
  details?: RawExplanation[];
}

/**
 * 把 ES explain 树压平成数组。
 * 只保留 description/value/matched，去掉 ES 内部噪声（如 match_similarity 的字节级细节），
 * 让老师能一眼看出"标题命中权重 5 倍"这个设计意图。
 */
export function formatExplanation(
  docId: string,
  query: string,
  raw: RawExplanation | unknown
): FormattedExplanation {
  const root = (raw ?? {}) as RawExplanation;
  const nodes: FlatScoreNode[] = [];

  function walk(node: RawExplanation, depth: number): void {
    if (depth > 12) return; // 防御：极端嵌套不展开
    const description = String(node.description ?? '').slice(0, 200);
    // 过滤 ES 内部细节，只留有意义的评分节点
    const meaningful = description && !/^(weight|norm|queryBoost|boost|idf|tf|termFreq)/.test(description);
    if (meaningful) {
      nodes.push({
        depth,
        description,
        value: Number(node.value ?? 0),
        matched: node.matched !== false
      });
    }
    for (const child of node.details ?? []) walk(child, depth + 1);
  }
  walk(root, 0);

  const totalScore = Number(root.value ?? 0);
  const topNodes = nodes.slice(0, 30);
  return {
    query,
    docId,
    totalScore,
    matched: root.matched !== false,
    nodes: topNodes,
    summary: buildSummary(topNodes, totalScore)
  };
}

/** 用中文概括评分来源，如"标题命中贡献 8.2 分，简介命中贡献 1.6 分" */
function buildSummary(nodes: FlatScoreNode[], total: number): string {
  if (nodes.length === 0) return `得分 ${total.toFixed(3)}，无可用评分明细`;
  const titleNode = nodes.find((node) => /title/.test(node.description));
  const introNode = nodes.find((node) => /intro/.test(node.description));
  const parts: string[] = [];
  if (titleNode) parts.push(`标题命中 ${titleNode.value.toFixed(2)} 分`);
  if (introNode) parts.push(`简介命中 ${introNode.value.toFixed(2)} 分`);
  if (parts.length === 0) {
    parts.push(nodes.slice(0, 2).map((node) => node.description).join('、'));
  }
  return `${parts.join('，')}，合计 ${total.toFixed(3)} 分`;
}

/** 高亮片段来源汇总：告诉前端"哪些字段命中了关键词" */
export interface HighlightSource {
  field: string;
  fragments: string[];
  hitCount: number;
}

export function summarizeHighlights(highlight: Record<string, string[]> | undefined): HighlightSource[] {
  if (!highlight) return [];
  return Object.entries(highlight)
    .filter(([, fragments]) => Array.isArray(fragments) && fragments.length > 0)
    .map(([field, fragments]) => ({
      field,
      fragments,
      hitCount: fragments.reduce((sum, fragment) => sum + countOccurrences(fragment, '<em>'), 0)
    }))
    .sort((a, b) => b.hitCount - a.hitCount);
}

function countOccurrences(text: string, token: string): number {
  let count = 0;
  let index = 0;
  while ((index = text.indexOf(token, index)) !== -1) {
    count += 1;
    index += token.length;
  }
  return count;
}

/** 查询配置回显：答辩时能当场说明"当前用了什么权重/fuzziness/过滤" */
export interface QueryProfile {
  fields: Array<{ field: string; weight: number }>;
  fuzziness: string;
  operator: string;
  analyzer: string;
  searchAnalyzer: string;
  highlightFields: string[];
  aggregationDimensions: string[];
  sort: string;
  filters: string[];
}

export function describeQueryProfile(params: SearchParams): QueryProfile {
  const filters: string[] = [];
  if (params.agencyId) filters.push('agency_id（机构数据隔离）');
  if (params.kinds?.length) filters.push(`kind IN (${params.kinds.join(',')})`);
  if (params.city) filters.push(`city.keyword = ${params.city}`);
  if (params.province) filters.push(`province = ${params.province}`);
  if (params.status) filters.push(`status = ${params.status}`);
  if (params.minPrice !== undefined) filters.push(`price >= ${params.minPrice}`);
  if (params.maxPrice !== undefined) filters.push(`price <= ${params.maxPrice}`);

  return {
    fields: [
      { field: 'title', weight: 5 },
      { field: 'city', weight: 3 },
      { field: 'province', weight: 2 },
      { field: 'tags', weight: 1.5 },
      { field: 'intro', weight: 1 }
    ],
    fuzziness: 'AUTO',
    operator: 'or（minimum_should_match 30%）',
    analyzer: 'ik_max_word（建索引）',
    searchAnalyzer: 'ik_smart（查询）',
    highlightFields: ['title', 'intro', 'city'],
    aggregationDimensions: ['city', 'province', 'kind', 'status', 'price(min/avg/max)'],
    sort: params.sort ?? 'relevance',
    filters
  };
}

/**
 * 搜索质量自检：给定命中列表，检查是否出现"高亮字段与关键词无关"的异常。
 * 例如搜"大理"，高亮却出现在intro里且标题完全不含"大理"——可能是 fuzziness 放宽过度。
 */
export interface QualityCheck {
  totalHits: number;
  titleHits: number;
  introOnlyHits: number;
  ratio: number;
  verdict: string;
}

export function checkSearchQuality(
  hits: Array<{ highlight?: Record<string, string[]> }>,
  keyword: string
): QualityCheck {
  let titleHits = 0;
  let introOnlyHits = 0;
  for (const hit of hits) {
    const titleHit = Boolean(hit.highlight?.title?.length);
    const introHit = Boolean(hit.highlight?.intro?.length);
    if (titleHit) titleHits += 1;
    else if (introHit) introOnlyHits += 1;
  }
  const total = hits.length;
  const ratio = total > 0 ? titleHits / total : 0;
  return {
    totalHits: total,
    titleHits,
    introOnlyHits,
    ratio: Number(ratio.toFixed(3)),
    verdict: total === 0
      ? '无命中，检查关键词或过滤条件'
      : ratio >= 0.6
        ? `质量良好：${(ratio * 100).toFixed(0)}% 命中来自标题（关键词「${keyword}」）`
        : `质量偏低：仅 ${(ratio * 100).toFixed(0)}% 命中来自标题，考虑降低 fuzziness 或提高 title 权重`
  };
}
