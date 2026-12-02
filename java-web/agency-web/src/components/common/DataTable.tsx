import { Alert, Button, Table } from 'antd'
import type { ReactNode } from 'react'
import type { TableProps } from 'antd'

export interface DataTableProps<RecordType extends object>
  extends Omit<TableProps<RecordType>, 'locale' | 'loading' | 'rowKey'> {
  rowKey: NonNullable<TableProps<RecordType>['rowKey']>
  loading?: boolean
  error?: string | Error | null
  onRetry?: () => void
  emptyText?: ReactNode
  locale?: TableProps<RecordType>['locale']
}

export function DataTable<RecordType extends object>({
  rowKey,
  loading = false,
  error,
  onRetry,
  emptyText = '暂无数据',
  locale,
  ...tableProps
}: DataTableProps<RecordType>) {
  const errorMessage = error instanceof Error ? error.message : error

  if (errorMessage) {
    return (
      <Alert
        type="error"
        showIcon
        message={errorMessage}
        action={
          onRetry && (
            <Button type="link" onClick={onRetry}>
              重试
            </Button>
          )
        }
        style={{ marginBottom: 'var(--ops-space-3)' }}
      />
    )
  }

  return (
    <Table<RecordType>
      {...tableProps}
      rowKey={rowKey}
      loading={loading}
      locale={{ ...locale, emptyText: locale?.emptyText ?? emptyText }}
    />
  )
}
