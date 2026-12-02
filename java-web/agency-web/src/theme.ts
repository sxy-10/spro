import type { ThemeConfig } from 'antd'

/**
 * agency-web 统一主题配置（T1 组件规范化 · 第一版）
 *
 * 全应用只在此处配置 ConfigProvider；禁止在页面或组件里再传 theme prop。
 * 色值与 src/styles/tokens.css 保持一致，改色时两处同步。
 * 注意：本文件是手写 CSS 变量的取值基准，AntD 组件样式由 ConfigProvider 生成。
 */
const antdTheme: ThemeConfig = {
  token: {
    // 品牌 / 语义色
    colorPrimary: '#1677ff',
    colorSuccess: '#16a34a',
    colorWarning: '#fa8c16',
    colorError: '#cf1322',
    colorInfo: '#1677ff',

    // 文本
    colorText: '#111827',
    colorTextSecondary: '#4b5563',
    colorTextTertiary: '#6b7280',
    colorTextQuaternary: '#9ca3af',

    // 背景 / 边框
    colorBgContainer: '#ffffff',
    colorBgElevated: '#ffffff',
    colorBgLayout: '#f3f4f6',
    colorBorder: '#e5e7eb',
    colorBorderSecondary: '#f3f4f6',
    colorSplit: '#f3f4f6',

    // 字号（与 tokens.css 六级阶梯一一对应）
    fontSize: 14,
    fontSizeSM: 12,
    fontSizeLG: 16,
    fontSizeXL: 20,
    fontSizeHeading1: 26,
    fontSizeHeading2: 20,
    fontSizeHeading3: 16,
    lineHeight: 1.6,
    fontFamily:
      "-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, 'PingFang SC', 'Hiragino Sans GB', 'Microsoft YaHei', sans-serif",

    // 圆角 / 间距基准
    borderRadius: 8,
    borderRadiusSM: 6,
    borderRadiusLG: 10,
    controlHeight: 32,
    margin: 16,
    marginXS: 8,
    marginSM: 12,
    marginLG: 24,
    padding: 16,
    paddingSM: 12,
    paddingLG: 24,
  },
  components: {
    Button: {
      primaryShadow: 'none',
      fontWeight: 500,
    },
    Table: {
      headerBg: '#f9fafb',
      headerColor: '#4b5563',
      rowHoverBg: '#e6f4ff',
      borderColor: '#f3f4f6',
    },
    Card: {
      headerFontSize: 16,
    },
    Menu: {
      itemHeight: 40,
      itemColor: '#4b5563',
    },
    Modal: {
      titleFontSize: 16,
    },
  },
}

export default antdTheme
