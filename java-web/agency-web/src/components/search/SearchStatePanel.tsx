/**
 * S3 / T4 —— 搜索页状态反馈组件（加载骨架 / 空结果引导 / 错误重试）
 *
 * 对应工程化六原则第 6 条"反馈状态可见"：
 *   - 加载中：骨架屏而不是空白，明确告诉用户"正在搜"
 *   - 空结果：不是干巴巴一句"暂无数据"，而是给可操作的引导（换词 / 清条件 / 看热词）
 *   - 失败：展示错误原因 + 重试按钮（禁用态由搜索页控制）
 */

import { Button, Empty, Result, Skeleton, Space, Tag, Typography } from 'antd'
import { ReloadOutlined, SearchOutlined } from '@ant-design/icons'

const { Text, Paragraph } = Typography

export interface SearchStatePanelProps {
  state: 'idle' | 'loading' | 'error' | 'success'
  error?: string
  keyword?: string
  resultCount?: number
  hotWords?: string[]
  onRetry?: () => void
  onClearFilters?: () => void
  onHotWordClick?: (word: string) => void
}

export function SearchStatePanel({
  state,
  error,
  keyword,
  resultCount = 0,
  hotWords = [],
  onRetry,
  onClearFilters,
  onHotWordClick
}: SearchStatePanelProps) {
  if (state === 'loading') {
    return (
      <div className="search-skeleton" aria-busy="true" aria-label="搜索加载中">
        <Skeleton active paragraph={{ rows: 2 }} />
        <Skeleton active paragraph={{ rows: 2 }} />
        <Skeleton active paragraph={{ rows: 1 }} />
      </div>
    )
  }

  if (state === 'error') {
    return (
      <Result
        status="warning"
        title="搜索服务暂时不可用"
        subTitle={error ?? '请稍后重试；如持续失败，请检查 ES 服务与数据同步状态。'}
        extra={
          <Space direction="vertical" size={10} align="center">
            {onRetry && (
              <Button type="primary" icon={<ReloadOutlined />} onClick={onRetry}>
                重试
              </Button>
            )}
            {/* S5 降级出口：ES 503 时不让用户卡死，热点词仍可点（热词来自 MySQL，不依赖 ES） */}
            {hotWords.length > 0 && (
              <Space size={[4, 8]} wrap style={{ justifyContent: 'center' }}>
                <Text type="secondary">也可以看看大家都在搜：</Text>
                {hotWords.slice(0, 6).map((word) => (
                  <Tag
                    key={word}
                    className="search-hot-tag"
                    icon={<SearchOutlined />}
                    onClick={() => onHotWordClick?.(word)}
                  >
                    {word}
                  </Tag>
                ))}
              </Space>
            )}
          </Space>
        }
      />
    )
  }

  if (state === 'idle') {
    return (
      <div className="search-idle">
        <Empty
          image={Empty.PRESENTED_IMAGE_SIMPLE}
          description={
            <Space direction="vertical" size={4} align="center">
              <Text type="secondary">输入关键词开始搜索</Text>
              <Text type="secondary" className="search-idle-hint">
                试试「大理」「古城」「亲子」等关键词
              </Text>
            </Space>
          }
        />
        {hotWords.length > 0 && (
          <div className="search-idle-hot">
            <Text type="secondary">热门搜索：</Text>
            <Space size={[4, 8]} wrap>
              {hotWords.slice(0, 8).map((word) => (
                <Tag
                  key={word}
                  className="search-hot-tag"
                  icon={<SearchOutlined />}
                  onClick={() => onHotWordClick?.(word)}
                >
                  {word}
                </Tag>
              ))}
            </Space>
          </div>
        )}
      </div>
    )
  }

  if (state === 'success' && resultCount === 0) {
    return (
      <div className="search-empty-result">
        <Empty
          image={Empty.PRESENTED_IMAGE_SIMPLE}
          description={
            <Space direction="vertical" size={4} align="center">
              <Paragraph style={{ marginBottom: 0 }}>
                没有找到与「{keyword || '当前条件'}」相关的内容
              </Paragraph>
              <Text type="secondary">换个关键词，或清除筛选条件再试</Text>
            </Space>
          }
        />
        <Space>
          {onClearFilters && <Button onClick={onClearFilters}>清除筛选条件</Button>}
          {hotWords.length > 0 && (
            <Text type="secondary">
              大家都在搜：{hotWords.slice(0, 3).join('、')}
            </Text>
          )}
        </Space>
      </div>
    )
  }

  return null
}
