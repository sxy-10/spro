import { useMemo } from 'react'
import type { TableProps } from 'antd'
import type { ColumnType, ColumnsType, SorterResult } from 'antd/es/table/interface'
import type { DataTableProps } from './DataTable'
import { DataTable } from './DataTable'

export type TableSortState<RecordType> = SorterResult<RecordType> | SorterResult<RecordType>[]

type SortableTableBaseProps<RecordType extends object> = Omit<
  DataTableProps<RecordType>,
  'columns' | 'onChange'
> & {
  columns: ColumnsType<RecordType>
  onChange?: TableProps<RecordType>['onChange']
  onSortChange?: (sorter: TableSortState<RecordType>) => void
}

export type SortableTableProps<RecordType extends object> =
  | (SortableTableBaseProps<RecordType> & {
      mode: 'server'
      sortState: TableSortState<RecordType> | undefined
      onSortChange: (sorter: TableSortState<RecordType>) => void
    })
  | (SortableTableBaseProps<RecordType> & {
      mode?: 'client'
      sortState?: TableSortState<RecordType>
    })

function getSortState<RecordType extends object>(
  sortState: TableSortState<RecordType> | undefined,
  columnKey: ColumnType<RecordType>['key'],
) {
  const sorters = sortState ? (Array.isArray(sortState) ? sortState : [sortState]) : []
  return sorters.find((sorter) => sorter.columnKey === columnKey)?.order ?? null
}

export function SortableTable<RecordType extends object>(props: SortableTableProps<RecordType>) {
  const {
    columns,
    mode = 'client',
    sortState,
    onSortChange,
    onChange,
    ...tableProps
  } = props

  const sortableColumns = useMemo(
    () =>
      columns.map((column) => {
        if ('children' in column) return column

        const typedColumn = column as ColumnType<RecordType>
        if (!typedColumn.sorter) return column

        const controlledColumn = {
          ...typedColumn,
          sortOrder: sortState === undefined ? undefined : getSortState(sortState, typedColumn.key),
        }

        if (mode === 'client') return controlledColumn

        const multiple =
          typeof typedColumn.sorter === 'object' ? typedColumn.sorter.multiple : undefined
        return { ...controlledColumn, sorter: { multiple } }
      }),
    [columns, mode, sortState],
  )

  const handleChange: NonNullable<TableProps<RecordType>['onChange']> = (
    pagination,
    filters,
    sorter,
    extra,
  ) => {
    onSortChange?.(sorter)
    onChange?.(pagination, filters, sorter, extra)
  }

  return (
    <DataTable<RecordType>
      {...tableProps}
      columns={sortableColumns}
      onChange={handleChange}
    />
  )
}
