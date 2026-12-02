import { Button, Form, Space } from 'antd'
import type { FormInstance, FormProps } from 'antd'
import type { ReactNode } from 'react'

export interface SearchFormProps<Values extends object = Record<string, unknown>>
  extends Omit<FormProps<Values>, 'children' | 'layout' | 'onFinish' | 'onReset'> {
  children?: ReactNode
  onSearch: (values: Values) => void
  onReset?: () => void
  loading?: boolean
  searchText?: string
  resetText?: string
  extraActions?: ReactNode
}

export function SearchForm<Values extends object = Record<string, unknown>>({
  form,
  children,
  onSearch,
  onReset,
  loading = false,
  searchText = '查询',
  resetText = '重置',
  extraActions,
  requiredMark = true,
  ...formProps
}: SearchFormProps<Values>) {
  const [internalForm] = Form.useForm<Values>()
  const activeForm: FormInstance<Values> = form ?? internalForm

  function reset() {
    activeForm.resetFields()
    onReset?.()
  }

  return (
    <Form<Values>
      {...formProps}
      form={activeForm}
      layout="vertical"
      requiredMark={requiredMark}
      onFinish={onSearch}
    >
      {children}
      <Form.Item>
        <Space size={8} wrap>
          <Button type="primary" htmlType="submit" loading={loading}>
            {searchText}
          </Button>
          <Button htmlType="button" disabled={loading} onClick={reset}>
            {resetText}
          </Button>
          {extraActions}
        </Space>
      </Form.Item>
    </Form>
  )
}
