import { Typography } from 'antd'
import type { ReactNode } from 'react'
import './common.css'

export interface PageHeaderProps {
  title: ReactNode
  description?: ReactNode
  extra?: ReactNode
  breadcrumb?: ReactNode
}

export function PageHeader({ title, description, extra, breadcrumb }: PageHeaderProps) {
  return (
    <header className="common-page-header">
      <div className="common-page-header__main">
        {breadcrumb && <div className="common-page-header__breadcrumb">{breadcrumb}</div>}
        <Typography.Title className="common-page-header__title" level={4}>
          {title}
        </Typography.Title>
        {description && <div className="common-page-header__description">{description}</div>}
      </div>
      {extra && <div className="common-page-header__actions">{extra}</div>}
    </header>
  )
}
