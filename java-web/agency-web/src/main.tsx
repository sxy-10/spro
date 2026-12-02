import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { BrowserRouter } from 'react-router-dom'
import { ConfigProvider } from 'antd'
import zhCN from 'antd/locale/zh_CN'
import App from './App'
import { AuthProvider } from './lib/auth'
// T1 组件规范化：设计变量（手写 CSS 使用）+ 统一 AntD 主题（唯一 ConfigProvider 来源）
import './styles/tokens.css'
import antdTheme from './theme'
// 客服台与大屏的专属样式（类名前缀 bs-/livedesk-/conv-/chat-，与 AntD 无冲突）
import './styles/ops.css'

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ConfigProvider locale={zhCN} theme={antdTheme}>
      <BrowserRouter>
        <AuthProvider>
          <App />
        </AuthProvider>
      </BrowserRouter>
    </ConfigProvider>
  </StrictMode>,
)
