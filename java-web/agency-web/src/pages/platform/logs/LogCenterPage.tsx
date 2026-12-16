import { Segmented, Space } from 'antd'
import { useEffect } from 'react'
import { useSearchParams } from 'react-router-dom'
import LogPage from './LogPage'

const LOG_TYPES = ['login', 'operation', 'system'] as const
type LogType = (typeof LOG_TYPES)[number]

const OPTIONS: Array<{ label: string; value: LogType }> = [
  { label: '登录日志', value: 'login' },
  { label: '操作日志', value: 'operation' },
  { label: '系统日志', value: 'system' },
]

function isLogType(value: string | null): value is LogType {
  return LOG_TYPES.some((type) => type === value)
}

export default function LogCenterPage() {
  const [searchParams, setSearchParams] = useSearchParams()
  const queryType = searchParams.get('type')
  const type: LogType = isLogType(queryType) ? queryType : 'login'

  useEffect(() => {
    if (!isLogType(queryType)) {
      const next = new URLSearchParams(searchParams)
      next.set('type', 'login')
      setSearchParams(next, { replace: true })
    }
  }, [queryType, searchParams, setSearchParams])

  return (
    <Space direction="vertical" size={16} style={{ width: '100%' }}>
      <Segmented
        aria-label="日志类型"
        value={type}
        options={OPTIONS}
        onChange={(value) => {
          if (!isLogType(value)) return
          const next = new URLSearchParams(searchParams)
          next.set('type', value)
          setSearchParams(next, { replace: true })
        }}
      />
      <LogPage key={type} type={type} />
    </Space>
  )
}
