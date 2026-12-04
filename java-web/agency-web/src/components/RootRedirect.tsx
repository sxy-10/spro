import { Spin } from 'antd'
import { Navigate } from 'react-router-dom'
import { useAuth } from '../lib/auth'
import { PLATFORM_ACCESS_CODES } from './RequirePlatform'

/**
 * 根路径落点：按账号权限分流，不再写死商家端。
 * 有平台权限码的账号（如 super）落平台总览；其余落商家工作台。
 * 未登录时去 /login——不带 from，登录页会按权限选落点。
 */
export default function RootRedirect() {
  const { me, loading } = useAuth()

  if (loading) {
    return (
      <div style={{ display: 'flex', justifyContent: 'center', paddingTop: 120 }}>
        <Spin tip="正在确认登录状态…" />
      </div>
    )
  }

  if (!me) return <Navigate to="/login" replace />

  const codes = me.buttons?.map((b) => b.code) ?? []
  const hasPlatform = PLATFORM_ACCESS_CODES.some((code) => codes.includes(code))
  return <Navigate to={hasPlatform ? '/platform/overview' : '/agency/dashboard'} replace />
}
