/**
 * S3 / T4 —— 搜索历史 / 热词侧栏组件
 *
 * 任务卡明细："搜索历史 / 热词模块 400 行 —— 搜索记录、热词榜"。
 * 本组件把两个能力合并为一个侧栏：
 *   1. 热门搜索榜（来自后端 search_query_log 的 terms 聚合，带排名徽标与耗时）
 *   2. 最近搜索（当前用户个人历史，来自后端 /history + 本地 localStorage 兜底）
 *
 * 设计要点：
 *   - 空态友好：无数据时显示引导文案，不显示空白卡片；
 *   - 折叠：历史/热词各自可折叠，避免长时间不用占满侧栏；
 *   - 点击回调：点击任一词直接回填搜索框并触发搜索（扁平化：1 次点击）；
 *   - 清空历史：带二次确认（Popconfirm），防误删；
 *   - 全部颜色/字号走 P1 token。
 */

import { useState } from 'react'
import { Badge, Button, Empty, List, Popconfirm, Space, Tag, Typography } from 'antd'
import {
  ClockCircleOutlined,
  DeleteOutlined,
  FireOutlined,
  DownOutlined,
  RightOutlined,
  SearchOutlined
} from '@ant-design/icons'
import type { HistoryEntry, HotWord } from '../../lib/searchTypes'

const { Text } = Typography

export interface SearchSidebarProps {
  hotWords: HotWord[]
  history: HistoryEntry[]
  /** 本地历史兜底（后端不可用时的字符串数组） */
  localHistory?: string[]
  onWordClick: (word: string) => void
  onClearLocalHistory?: () => void
}

/** 排名颜色：前三名用暖色，其余灰 */
const RANK_COLORS = ['#cf1322', '#fa8c16', '#d97706']

export function SearchSidebar({
  hotWords,
  history,
  localHistory = [],
  onWordClick,
  onClearLocalHistory
}: SearchSidebarProps) {
  const [hotOpen, setHotOpen] = useState(true)
  const [historyOpen, setHistoryOpen] = useState(true)

  const hasHot = hotWords.length > 0
  const hasHistory = history.length > 0 || localHistory.length > 0

  return (
    <div className="search-sidebar">
      {/* ---------- 热词榜 ---------- */}
      <div className="search-sidebar-card">
        <div
          className="search-sidebar-title"
          role="button"
          tabIndex={0}
          onClick={() => setHotOpen((value) => !value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter' || event.key === ' ') setHotOpen((value) => !value)
          }}
        >
          <Space size={6}>
            <FireOutlined style={{ color: 'var(--ops-color-warning)' }} />
            <Text strong>热门搜索</Text>
          </Space>
          {hotOpen ? <DownOutlined /> : <RightOutlined />}
        </div>
        {hotOpen && (
          <div className="search-sidebar-body">
            {hasHot ? (
              <List
                size="small"
                dataSource={hotWords.slice(0, 10)}
                renderItem={(item, index) => (
                  <List.Item className="search-sidebar-item">
                    <Space size={8} align="center">
                      <Badge
                        count={index + 1}
                        showZero
                        style={{ backgroundColor: RANK_COLORS[index] ?? 'var(--ops-color-text-quaternary)' }}
                      />
                      <Text
                        className="search-sidebar-word"
                        ellipsis
                        onClick={() => onWordClick(item.keyword)}
                      >
                        {item.keyword}
                      </Text>
                    </Space>
                    <Text type="secondary" className="search-sidebar-meta">
                      {item.count} 次
                    </Text>
                  </List.Item>
                )}
              />
            ) : (
              <Empty
                image={Empty.PRESENTED_IMAGE_SIMPLE}
                description="暂无热词数据，多搜几次就有了"
              />
            )}
          </div>
        )}
      </div>

      {/* ---------- 搜索历史 ---------- */}
      <div className="search-sidebar-card">
        <div
          className="search-sidebar-title"
          role="button"
          tabIndex={0}
          onClick={() => setHistoryOpen((value) => !value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter' || event.key === ' ') setHistoryOpen((value) => !value)
          }}
        >
          <Space size={6}>
            <ClockCircleOutlined style={{ color: 'var(--ops-color-text-tertiary)' }} />
            <Text strong>最近搜索</Text>
          </Space>
          <Space size={8}>
            {onClearLocalHistory && localHistory.length > 0 && (
              <Popconfirm title="清空本地搜索历史？" onConfirm={onClearLocalHistory}>
                <Button
                  type="text"
                  size="small"
                  danger
                  icon={<DeleteOutlined />}
                  onClick={(event) => event.stopPropagation()}
                />
              </Popconfirm>
            )}
            {historyOpen ? <DownOutlined /> : <RightOutlined />}
          </Space>
        </div>
        {historyOpen && (
          <div className="search-sidebar-body">
            {hasHistory ? (
              <>
                {history.slice(0, 6).map((entry, index) => (
                  <div
                    key={`${entry.keyword}-${index}`}
                    className="search-sidebar-history-item"
                    onClick={() => onWordClick(entry.keyword)}
                  >
                    <SearchOutlined style={{ color: 'var(--ops-color-text-quaternary)' }} />
                    <Text ellipsis className="search-sidebar-word">{entry.keyword}</Text>
                    <Text type="secondary" className="search-sidebar-meta">
                      {entry.result_count} 条
                    </Text>
                  </div>
                ))}
                {/* 后端无历史时，用本地 localStorage 兜底 */}
                {history.length === 0 && localHistory.slice(0, 6).map((word) => (
                  <div
                    key={word}
                    className="search-sidebar-history-item"
                    onClick={() => onWordClick(word)}
                  >
                    <SearchOutlined style={{ color: 'var(--ops-color-text-quaternary)' }} />
                    <Text ellipsis className="search-sidebar-word">{word}</Text>
                    <Tag bordered={false} className="search-sidebar-local-tag">本地</Tag>
                  </div>
                ))}
              </>
            ) : (
              <Empty
                image={Empty.PRESENTED_IMAGE_SIMPLE}
                description="还没有搜索记录"
              />
            )}
          </div>
        )}
      </div>
    </div>
  )
}
