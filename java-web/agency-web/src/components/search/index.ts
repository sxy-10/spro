/** S3 / T4 搜索组件统一导出（与 P2 common/index.ts 风格一致） */
export { HighlightText } from './HighlightText'
export type { HighlightTextProps } from './HighlightText'
export { SuggestInput } from './SuggestInput'
export type { SuggestInputProps } from './SuggestInput'
export { SearchResultList } from './SearchResultList'
export type { SearchResultListProps } from './SearchResultList'
export { SearchStatePanel } from './SearchStatePanel'
export type { SearchStatePanelProps } from './SearchStatePanel'
export { AggregationPanel, PriceSummary, AggEmptyHint } from './AggregationPanel'
export type { AggregationPanelProps, AggView, PriceStats } from './AggregationPanel'
export { SearchSidebar } from './SearchSidebar'
export type { SearchSidebarProps } from './SearchSidebar'
export {
  SearchDiagnosticsPanel,
  DIAGNOSTICS_TOGGLE_LABEL,
  DIAGNOSTICS_HIDE_LABEL
} from './SearchDiagnosticsPanel'
export type { SearchDiagnosticsPanelProps } from './SearchDiagnosticsPanel'
export {
  toSortableColumns,
  useSearchTableSort,
  toPaginationProps,
  SEARCH_EMPTY_TEXT,
  SEARCH_ERROR_TEXT,
  SEARCH_LOADING_TEXT
} from './searchAdapters'
export type { SearchColumnConfig } from './searchAdapters'
export {
  Leaderboard,
  bucketByPrice,
  PriceHistogram,
  AnalyticsInsight
} from './AnalyticsTrend'
export type {
  LeaderboardProps,
  PriceBucket,
  PriceHistogramProps
} from './AnalyticsTrend'
