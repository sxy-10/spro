import { test, type APIRequestContext, type APIResponse } from '@playwright/test';

export const C_BASE = process.env.E2E_C_BASE_URL || 'http://127.0.0.1:5173';
export const WEB_BASE = process.env.E2E_WEB_BASE_URL || 'http://127.0.0.1:5174';
export const NODE_BASE = process.env.E2E_NODE_BASE_URL || 'http://127.0.0.1:3001';

/** 带超时的服务探测：连不上返回 false，由用例决定 skip 还是 mock 降级。 */
export async function serviceUp(url: string, timeout = 1500): Promise<boolean> {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(timeout) });
    return res.status < 500;
  } catch {
    return false;
  }
}

/** 在报告里明确标注真实链路 / mock 契约 / 条件跳过，避免“假绿”。 */
export function annotate(mode: 'real' | 'mock' | 'skip', detail: string) {
  test.info().annotations.push({ type: `mode:${mode}`, description: detail });
}

export async function json<T = any>(
  request: APIRequestContext,
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
  url: string,
  data?: unknown,
  headers: Record<string, string> = {},
): Promise<{ status: number; body: T }> {
  const res: APIResponse = await request.fetch(url, { method, data, headers });
  const text = await res.text();
  let body: any = text;
  try { body = text ? JSON.parse(text) : null; } catch { /* 保留原文 */ }
  return { status: res.status(), body: body as T };
}
