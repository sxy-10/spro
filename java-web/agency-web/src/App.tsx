import RolesPage from './pages/platform/RolesPage'
import LogCenterPage from './pages/platform/logs/LogCenterPage'
import ServerErrorPage from './pages/error/ServerErrorPage'
import { Navigate, Route, Routes } from 'react-router-dom'
import AppLayout from './components/AppLayout'
import RequireAuth from './components/RequireAuth'
import { RequirePlatform } from './components/RequirePlatform'
import LoginPage from './pages/login/LoginPage'
import RootRedirect from './components/RootRedirect'
import DashboardPage from './pages/agency/DashboardPage'
import RoutesPage from './pages/agency/RoutesPage'
import RouteFormPage from './pages/agency/RouteFormPage'
import OrdersPage from './pages/agency/OrdersPage'
import AgencyFinancePage from './pages/agency/FinancePage'
import StockPage from './pages/agency/StockPage'
import SeckillPage from './pages/agency/SeckillPage'
import CustomersPage from './pages/agency/CustomersPage'
import LiveDeskPage from './pages/agency/LiveDeskPage'
import BigScreenPage from './pages/agency/BigScreenPage'
import AgenciesPage from './pages/platform/AgenciesPage'
import UsersPage from './pages/platform/UsersPage'
import OverviewPage from './pages/platform/OverviewPage'
import PlatformOrdersPage from './pages/platform/OrdersPage'
import FinancePage from './pages/platform/FinancePage'
import AnalyticsPage from './pages/platform/AnalyticsPage'
import AuditsPage from './pages/platform/AuditsPage'
import AiServicePage from './pages/platform/AiServicePage'
import SystemMetaPage from './pages/platform/SystemMetaPage'
import ForbiddenPage from './pages/error/ForbiddenPage'
import NotFoundPage from './pages/error/NotFoundPage'
import ComponentDemoPage from './pages/component-demo/ComponentDemoPage'
import SearchPage from './pages/agency/SearchPage'
import SearchAnalyticsPage from './pages/agency/SearchAnalyticsPage'
import GuidesPage from './pages/agency/GuidesPage'
import TeamsPage from './pages/agency/TeamsPage'
import PlansPage from './pages/agency/PlansPage'
import PlanDetailPage from './pages/agency/PlanDetailPage'

/**
 * 路由结构：/login 独立，/agency/** 全部走 RequireAuth + AppLayout。
 * 页面级权限由"菜单不出现 + Node 的 requireAction"双层保证，前端守卫只负责体验。
 */
export default function App() {
  return (
    <Routes>
      <Route path="/login" element={<LoginPage />} />
      <Route
        path="/agency"
        element={
          <RequireAuth>
            <AppLayout />
          </RequireAuth>
        }
      >
        <Route index element={<Navigate to="/agency/dashboard" replace />} />
        <Route path="dashboard" element={<DashboardPage />} />
        <Route path="routes" element={<RoutesPage />} />
        <Route path="routes/new" element={<RouteFormPage />} />
        <Route path="routes/:id/edit" element={<RouteFormPage />} />
        <Route path="orders" element={<OrdersPage />} />
        {/* B 端财务对账：KPI + 收支流水 + 退款审批（从 App 管理中台收编） */}
        <Route path="finance" element={<AgencyFinancePage />} />
        <Route path="stock" element={<StockPage />} />
        {/* S1：秒杀活动管理（名额/秒杀价/时间窗/限购/上下架） */}
        <Route path="seckill" element={<SeckillPage />} />
        <Route path="customers" element={<CustomersPage />} />
        <Route path="component-demo" element={<ComponentDemoPage />} />
        {/* S3 / rlzn：全文搜索与搜索分析（ES + 数据同步 + 三件套） */}
        <Route path="search" element={<SearchPage />} />
        <Route path="search/analytics" element={<SearchAnalyticsPage />} />
        {/* 接待台与大屏都是"全幅"页面：AppLayout 对这两条路由取消 Content 内边距 */}
        <Route path="livedesk" element={<LiveDeskPage />} />
        <Route path="bigscreen" element={<BigScreenPage />} />
        {/* S3：导游管理 / 团队管理 / AI 规划 */}
        <Route path="guides" element={<GuidesPage />} />
        <Route path="teams" element={<TeamsPage />} />
        <Route path="plans" element={<PlansPage />} />
        <Route path="plans/:id" element={<PlanDetailPage />} />
      </Route>
      {/* 平台端：只面向 SUPER_ADMIN；RequirePlatform 弹回无平台权限的账号（数据闸门在 Node 403） */}
      <Route
        path="/platform"
        element={
          <RequireAuth>
            <RequirePlatform>
              <AppLayout />
            </RequirePlatform>
          </RequireAuth>
        }
      >
        <Route index element={<Navigate to="/platform/overview" replace />} />
        <Route path="overview" element={<OverviewPage />} />
        <Route path="orders" element={<PlatformOrdersPage />} />
        <Route path="finance" element={<FinancePage />} />
        <Route path="analytics" element={<AnalyticsPage />} />
        {/* 平台超管的实时大屏：复用机构端 BigScreenPage，数据闸门仍是 analytics:live:query */}
        <Route path="bigscreen" element={<BigScreenPage />} />
        <Route path="agencies" element={<AgenciesPage />} />
        <Route path="users" element={<UsersPage />} />
        <Route path="audits" element={<AuditsPage />} />
        <Route path="ai-service" element={<AiServicePage />} />
        <Route path="system-meta" element={<SystemMetaPage />} />
        <Route path="roles" element={<RolesPage />} />
        <Route path="logs" element={<LogCenterPage />} />
        <Route path="logs/operation" element={<Navigate to="/platform/logs?type=operation" replace />} />
        <Route path="logs/login" element={<Navigate to="/platform/logs?type=login" replace />} />
        <Route path="logs/system" element={<Navigate to="/platform/logs?type=system" replace />} />
      </Route>
      <Route path="/403" element={<ForbiddenPage />} />
      <Route path="/500" element={<ServerErrorPage />} />
      <Route path="/" element={<RootRedirect />} />
      <Route path="*" element={<NotFoundPage />} />
    </Routes>
  )
}
