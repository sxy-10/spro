/**
 * S3 / T4-a —— 全文搜索页（主页面）
 *
 * 三件套全部在这里落地：
 *   T4-b 防抖：SuggestInput 内部 useDebouncedCallback + 本页 useDebounce(keyword)
 *   T4-c 下拉联想：<SuggestInput> 键盘导航 + 竞态保护
 *   T4-d 高亮：<HighlightText> 渲染 ES 返回的 <em> 片段
 *
 * 工程化六原则对照：
 *   1 一致性：用 P1 token + P2 组件；确认/返回按钮位置与其它页一致
 *   2 视觉层次：标题 20px / 正文 14px / 辅助 12px，≤6 级
 *   3 扁平化：搜索 → 结果 → 查看，2 次点击
 *   4 对齐：Grid 布局，标签在输入框上方
 *   5 对比度：正文 --ops-color-text，辅助 --ops-color-text-secondary
 *   6 反馈状态可见：加载骨架 / 空结果引导 / 错误重试 / 防重复提交
 *
 * 红线：不改 BigScreenPage / statsSse / logs；不改 P1 theme.ts/main.tsx；不改 P2 common 组件。
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Alert, Badge, Button, Card, Col, Form, InputNumber, Row, Select, Space, Tag, Tooltip, Typography, message } from 'antd'
import {
  CheckCircleOutlined,
  DatabaseOutlined,
  ReloadOutlined,
  SearchOutlined,
  WarningOutlined
} from '@ant-design/icons'
import { PageHeader } from '../../components/common'
import { SuggestInput } from '../../components/search/SuggestInput'
import { SearchResultList } from '../../components/search/SearchResultList'
import { SearchStatePanel } from '../../components/search/SearchStatePanel'
import { HighlightText } from '../../components/search/HighlightText'
import { useDebounce, useDebouncedHistory, useThrottleCallback } from '../../hooks/useDebounce'
import { SearchSidebar } from '../../components/search/SearchSidebar'
import {
  SearchDiagnosticsPanel,
  DIAGNOSTICS_TOGGLE_LABEL,
  DIAGNOSTICS_HIDE_LABEL
} from '../../components/search/SearchDiagnosticsPanel'
import { hotWords, rebuildIndex, replayDeadLetters, search, searchHistory, searchStatus } from '../../lib/searchApi'
import type {
  HotWord,
  HistoryEntry,
  SearchHit,
  SearchQuery,
  SearchResult,
  SearchStatus as SearchStatusType
} from '../../lib/searchTypes'
import '../../styles/search.css'

const { Paragraph, Text, Title } = Typography

const DEFAULT_QUERY: SearchQuery = {
  keyword: '',
  page: 1,
  size: 10,
  sort: 'relevance'
}

const SORT_OPTIONS = [
  { value: 'relevance', label: '相关度优先' },
  { value: 'price_asc', label: '价格从低到高' },
  { value: 'price_desc', label: '价格从高到低' },
  { value: 'title_asc', label: '名称 A-Z' }
]

export default function SearchPage() {
  const [keyword, setKeyword] = useState('')
  const [query, setQuery] = useState<SearchQuery>(DEFAULT_QUERY)
  const [result, setResult] = useState<SearchResult | null>(null)
  const [state, setState] = useState<'idle' | 'loading' | 'error' | 'success'>('idle')
  const [error, setError] = useState('')
  const [hots, setHots] = useState<HotWord[]>([])
  const [history, setHistory] = useState<HistoryEntry[]>([])
  const [status, setStatus] = useState<SearchStatusType | null>(null)
  const [activeHit, setActiveHit] = useState<SearchHit | null>(null)
  const [rebuilding, setRebuilding] = useState(false)
  const [showDiagnostics, setShowDiagnostics] = useState(false)
  const [form] = Form.useForm()

  // search_after 游标分页：cursorStack[i] 是第 i 页的起始游标，第 0 页为 null（=from 模式）。
  // 用 ref 存栈、用 state 存索引，避免把数组放进 useCallback 依赖导致重复搜索。
  const cursorStackRef = useRef<Array<unknown[] | null>>([null])
  const [cursorIndex, setCursorIndex] = useState(0)
  const resetCursor = useCallback(() => {
    cursorStackRef.current = [null]
    setCursorIndex(0)
  }, [])

  // 防抖：输入停止 400ms 后才把 keyword 纳入查询，避免每字请求
  const debouncedKeyword = useDebounce(keyword, 400)
  // T4-b：本地搜索历史（后端不可用时的兜底）+ 重建按钮节流防重复提交
  const localHistory = useDebouncedHistory()
  const rebuildRef = useRef<() => void>(() => undefined)
  const throttledRebuild = useThrottleCallback(() => rebuildRef.current(), 3000)

  /** 拉取元信息（热词 / 历史 / ES 状态），失败静默降级 */
  const loadMeta = useCallback(() => {
    void hotWords()
      .then((data) => setHots(data.hot_words ?? []))
      .catch(() => undefined)
    void searchHistory()
      .then((data) => setHistory(data.history ?? []))
      .catch(() => undefined)
    void searchStatus()
      .then(setStatus)
      .catch(() => setStatus(null))
  }, [])

  useEffect(() => {
    loadMeta()
  }, [loadMeta])

  /** 核心搜索：debouncedKeyword 或 query 变化时触发 */
  const doSearch = useCallback(async (next?: Partial<SearchQuery>) => {
    // 游标：优先用显式传入的（翻页按钮），否则取当前 cursorIndex 对应的栈值
    const cursor = next?.searchAfter !== undefined
      ? next.searchAfter
      : (cursorStackRef.current[cursorIndex] ?? undefined)
    const merged: SearchQuery = { ...query, ...next, keyword: debouncedKeyword, searchAfter: cursor }
    if (!merged.keyword.trim()) {
      setState('idle')
      setResult(null)
      return
    }
    setState('loading')
    setError('')
    try {
      const data = await search(merged)
      setResult(data)
      setState('success')
      // 记录本页起始游标与下一页游标：翻页时直接用，不用重算
      cursorStackRef.current[cursorIndex] = cursor ?? null
      if (data.next_search_after) cursorStackRef.current[cursorIndex + 1] = data.next_search_after
      // 搜索成功后写入本地历史（后端不可用也能显示）+ 刷新服务端历史/热词
      localHistory.add(merged.keyword)
      loadMeta()
    } catch (err) {
      setError(err instanceof Error ? err.message : '搜索失败')
      setState('error')
    }
  }, [query, debouncedKeyword, loadMeta, localHistory, cursorIndex])

  /** 游标翻页：仅在栈里已有对应游标时允许前进，避免越界重复请求 */
  function goPrev() {
    if (cursorIndex <= 0) return
    setCursorIndex((i) => i - 1)
    void doSearch({ searchAfter: cursorStackRef.current[cursorIndex - 1] ?? undefined })
  }
  function goNext() {
    const nextCursor = result?.next_search_after
    if (!nextCursor || nextCursor.length === 0) return
    cursorStackRef.current[cursorIndex + 1] = nextCursor
    setCursorIndex((i) => i + 1)
    void doSearch({ searchAfter: nextCursor })
  }

  useEffect(() => {
    resetCursor()
    void doSearch({ searchAfter: undefined })
    // 只依赖防抖后的关键词与筛选项；doSearch 已包含这些依赖
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [debouncedKeyword, query.size, query.sort, query.kind, query.city, query.status, query.minPrice, query.maxPrice])

  function handleSubmit() {
    resetCursor()
    setQuery((prev) => ({ ...prev, keyword: debouncedKeyword, page: 1 }))
    void doSearch({ page: 1, searchAfter: undefined })
  }

  function handleReset() {
    form.resetFields()
    setKeyword('')
    setQuery(DEFAULT_QUERY)
    resetCursor()
    setResult(null)
    setState('idle')
    setActiveHit(null)
  }

  function patchQuery(patch: Partial<SearchQuery>) {
    resetCursor()
    setQuery((prev) => ({ ...prev, ...patch }))
  }

  async function handleRebuild() {
    setRebuilding(true)
    try {
      const data = await rebuildIndex()
      message.success(`索引重建完成：${data.indexed} 条，${data.consistent ? '数量一致' : '数量不一致，请检查'}`)
      loadMeta()
      // 重建后旧游标指向的排序位置已失效，回到第一页
      resetCursor()
      void doSearch({ searchAfter: undefined })
    } catch (err) {
      message.error(err instanceof Error ? err.message : '重建失败')
    } finally {
      setRebuilding(false)
    }
  }
  // 节流入口调用最新的 handleRebuild（避免闭包捕获旧状态）
  rebuildRef.current = () => void handleRebuild()

  async function handleReplay() {
    try {
      const data = await replayDeadLetters()
      message.success(`已重放 ${data.replayed} 条失败同步任务`)
      loadMeta()
    } catch (err) {
      message.error(err instanceof Error ? err.message : '重放失败')
    }
  }

  const hotKeywords = useMemo(() => hots.map((item) => item.keyword), [hots])
  const sync = status?.sync
  const esHealthy = status?.es?.status === 'green' || status?.es?.status === 'yellow'

  return (
    <div className="search-page">
      <PageHeader
        title="全文搜索"
        description="基于 Elasticsearch + IK 中文分词，业务库变更秒级同步；支持防抖、联想与关键词高亮。"
        extra={
          <Space>
            <Tooltip title={status ? `索引 ${status.index} / 待同步 ${sync?.pending ?? 0} 条` : '状态未知'}>
              <Tag
                icon={esHealthy ? <CheckCircleOutlined /> : <WarningOutlined />}
                color={esHealthy ? 'success' : 'warning'}
              >
                ES {esHealthy ? '正常' : '未连接'}
              </Tag>
            </Tooltip>
            <Button icon={<ReloadOutlined />} loading={rebuilding} onClick={throttledRebuild}>
              重建索引
            </Button>
            <Button onClick={() => void handleReplay()} disabled={!sync?.dead}>
              重放失败({sync?.dead ?? 0})
            </Button>
            <Button
              onClick={() => {
                setShowDiagnostics((value) => !value)
                // 打开诊断时带 explain 重新搜一次，确保有评分明细
                if (!showDiagnostics) {
                  setQuery((prev) => ({ ...prev, explain: true }))
                }
              }}
            >
              {showDiagnostics ? DIAGNOSTICS_HIDE_LABEL : DIAGNOSTICS_TOGGLE_LABEL}
            </Button>
          </Space>
        }
      />

      {/* 同步状态条：让"数据同步"可见（T3 验收项） */}
      {sync && (
        <Alert
          className="search-sync-alert"
          type={sync.consistent && sync.dead === 0 ? 'info' : 'warning'}
          showIcon
          icon={<DatabaseOutlined />}
          message={
            <Space wrap size={12}>
              <Text>索引：{sync.index}</Text>
              <Text>文档数：{sync.docCount}</Text>
              <Text>待同步：{sync.pending}</Text>
              <Text>死信：{sync.dead}</Text>
              <Text>同步延迟：{sync.lagSeconds}s</Text>
              {!sync.consistent && <Text type="warning">数据不一致，建议重建索引</Text>}
            </Space>
          }
        />
      )}

      <Row gutter={[16, 16]}>
        {/* 左：搜索 + 筛选 */}
        <Col xs={24} lg={7}>
          <Card title="搜索条件" size="small">
            <Form form={form} layout="vertical" onFinish={handleSubmit}>
              <Form.Item label="关键词">
                <SuggestInput
                  value={keyword}
                  onChange={setKeyword}
                  onSearch={(value) => {
                    setKeyword(value)
                    setQuery((prev) => ({ ...prev, keyword: value, page: 1 }))
                  }}
                />
              </Form.Item>

              <Form.Item label="来源类型">
                <Select
                  allowClear
                  placeholder="全部"
                  value={query.kind}
                  onChange={(value) => patchQuery({ kind: value, page: 1 })}
                  options={[
                    { value: 'route', label: '线路' },
                    { value: 'poi', label: '景区' },
                    { value: 'big', label: '压测数据' }
                  ]}
                />
              </Form.Item>

              <Row gutter={8}>
                <Col span={12}>
                  <Form.Item label="城市">
                    <Select
                      allowClear
                      placeholder="全部"
                      value={query.city}
                      onChange={(value) => patchQuery({ city: value, page: 1 })}
                      options={(result?.aggs?.city ?? []).map((bucket) => ({
                        value: bucket.key,
                        label: `${bucket.key} (${bucket.doc_count})`
                      }))}
                    />
                  </Form.Item>
                </Col>
                <Col span={12}>
                  <Form.Item label="状态">
                    <Select
                      allowClear
                      placeholder="全部"
                      value={query.status}
                      onChange={(value) => patchQuery({ status: value, page: 1 })}
                      options={[
                        { value: 'ON_SALE', label: '在售' },
                        { value: 'OFF_SALE', label: '下架' },
                        { value: 'ACTIVE', label: '有效' }
                      ]}
                    />
                  </Form.Item>
                </Col>
              </Row>

              <Row gutter={8}>
                <Col span={12}>
                  <Form.Item label="最低价">
                    <InputNumber
                      style={{ width: '100%' }}
                      min={0}
                      placeholder="不限"
                      value={query.minPrice}
                      onChange={(value) => patchQuery({ minPrice: value ?? undefined, page: 1 })}
                    />
                  </Form.Item>
                </Col>
                <Col span={12}>
                  <Form.Item label="最高价">
                    <InputNumber
                      style={{ width: '100%' }}
                      min={0}
                      placeholder="不限"
                      value={query.maxPrice}
                      onChange={(value) => patchQuery({ maxPrice: value ?? undefined, page: 1 })}
                    />
                  </Form.Item>
                </Col>
              </Row>

              <Form.Item label="排序">
                <Select
                  value={query.sort}
                  onChange={(value) => patchQuery({ sort: value, page: 1 })}
                  options={SORT_OPTIONS}
                />
              </Form.Item>

              <Form.Item>
                <Space>
                  <Button type="primary" htmlType="submit" icon={<SearchOutlined />} loading={state === 'loading'}>
                    搜索
                  </Button>
                  <Button onClick={handleReset}>重置</Button>
                </Space>
              </Form.Item>
            </Form>
          </Card>

          {/* 热词榜 + 搜索历史（可折叠、点击即搜、本地兜底） */}
          <Card size="small" className="search-side-card">
            <SearchSidebar
              hotWords={hots}
              history={history}
              localHistory={localHistory.history}
              onWordClick={(word) => {
                setKeyword(word)
                setQuery((prev) => ({ ...prev, keyword: word, page: 1 }))
              }}
              onClearLocalHistory={localHistory.clear}
            />
          </Card>
        </Col>

        {/* 右：结果 */}
        <Col xs={24} lg={17}>
          <Card size="small" title={
            <Space>
              <span>搜索结果</span>
              {result && <Badge count={result.total} showZero color="var(--ops-color-primary)" />}
              {result && <Text type="secondary">耗时 {result.took_ms} ms</Text>}
            </Space>
          }>
            <SearchStatePanel
              state={state}
              error={error}
              keyword={debouncedKeyword}
              resultCount={result?.hits.length ?? 0}
              hotWords={hotKeywords}
              onRetry={() => void doSearch()}
              onClearFilters={handleReset}
              onHotWordClick={(word) => {
                setKeyword(word)
                setQuery((prev) => ({ ...prev, keyword: word, page: 1 }))
              }}
            />

            {state === 'success' && result && result.hits.length > 0 && (
              <>
                <SearchResultList
                  hits={result.hits}
                  loading={false}
                  query={query}
                  onSortChange={(sort) => patchQuery({ sort })}
                  onOpen={setActiveHit}
                />
                {/* search_after 游标分页：不依赖 from/page，规避 ES max_result_window=10000 上限。
                    保留页码指示与"上一页"，前进用后端返回的 next_search_after。 */}
                <div className="search-pagination">
                  <Space>
                    <Button size="small" disabled={cursorIndex === 0} onClick={goPrev}>
                      上一页
                    </Button>
                    <Text type="secondary">第 {cursorIndex + 1} 页 · 游标分页</Text>
                    <Button
                      size="small"
                      type="primary"
                      disabled={!result.next_search_after || result.next_search_after.length === 0}
                      onClick={goNext}
                    >
                      下一页
                    </Button>
                    <Tooltip title="基于 Elasticsearch search_after 游标翻页，不受 1 万条深分页上限限制">
                      <Text type="secondary" className="search-pagination-hint">search_after</Text>
                    </Tooltip>
                  </Space>
                </div>
                <SearchDiagnosticsPanel
                  result={result}
                  visible={showDiagnostics}
                  activeHitId={activeHit?.id}
                />
              </>
            )}
          </Card>
        </Col>
      </Row>

      {/* 结果详情抽屉（用 Card 内嵌代替 Drawer，减少一层点击） */}
      {activeHit && (
        <Card className="search-detail" size="small" title="结果详情" extra={<Button size="small" onClick={() => setActiveHit(null)}>关闭</Button>}>
          <Title level={5}>
            <HighlightText fragments={activeHit.highlight?.title} fallback={activeHit.source.title} />
          </Title>
          <Space direction="vertical" size={4}>
            <Text>城市：<HighlightText fragments={activeHit.highlight?.city} fallback={activeHit.source.city} /></Text>
            <Text>票价：¥{activeHit.source.price.toFixed(2)}</Text>
            <Text type="secondary">来源：{activeHit.source.kind} · ID：{activeHit.id}</Text>
            <Paragraph>
              <HighlightText fragments={activeHit.highlight?.intro} fallback={activeHit.source.intro} maxFragments={4} />
            </Paragraph>
            {activeHit.explanation !== null && (
              <pre className="search-explain">{JSON.stringify(activeHit.explanation, null, 2)}</pre>
            )}
          </Space>
        </Card>
      )}
    </div>
  )
}
