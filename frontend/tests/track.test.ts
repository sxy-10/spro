// @vitest-environment jsdom
/**
 * track 埋点：字段完整、时间戳格式、非法输入不发送。
 * track.ts 模块加载时就读 sessionStorage / 注册 pagehide。
 * 用 vi.mock 在加载前替换 session 和 config，隔离共享鉴权包的初始化。
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

// 用 vi.hoisted 保证 mock 变量在模块加载前就绪
const mockState = vi.hoisted(() => ({
  session: { user: null as null | { user_id: string } },
  token: '' as string,
  posted: [] as Array<{ url: string; init: RequestInit }>,
}));

vi.mock('../src/lib/config', () => ({ API_BASE_URL: 'http://test.local/v1' }));
vi.mock('../src/lib/session', () => ({
  getSession: () => mockState.session,
  getAccessToken: () => mockState.token,
}));

import { track } from '../src/lib/track';

describe('track 埋点', () => {
  beforeEach(() => {
    mockState.session.user = null;
    mockState.token = '';
    mockState.posted.length = 0;
    vi.stubGlobal('fetch', vi.fn((url: string, init: RequestInit) => {
      mockState.posted.push({ url, init });
      return Promise.resolve({ ok: true });
    }));
  });

  it('未登录（无 token）不发送埋点', () => {
    mockState.session.user = { user_id: '12345' };
    mockState.token = '';
    track('click', 'route', 'r1');
    expect(mockState.posted).toHaveLength(0);
  });

  it('非法 userId / itemType 不进入 buffer', () => {
    mockState.session.user = { user_id: 'not-a-number' };
    mockState.token = 'tk';
    track('click', 'route', 'r1');
    expect(mockState.posted).toHaveLength(0);
  });

  it('合法埋点字段完整、时间戳为 ISO 格式', async () => {
    vi.useFakeTimers();
    mockState.session.user = { user_id: '12345' };
    mockState.token = 'tk';
    // 触发 pagehide 让 buffer 立即 flush
    track('click', 'route', 'r1', { source: 'home' });
    window.dispatchEvent(new Event('pagehide'));
    await Promise.resolve();

    expect(mockState.posted.length).toBeGreaterThan(0);
    const { url, init } = mockState.posted[0];
    expect(url).toBe('http://test.local/v1/events');
    expect(init.method).toBe('POST');
    expect(init.headers).toMatchObject({ 'Content-Type': 'application/json' });
    const body = JSON.parse(String(init.body));
    expect(body[0]).toMatchObject({
      userId: '12345', itemType: 'route', itemId: 'r1', eventType: 'click'
    });
    expect(body[0].ts).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
    expect(body[0].extra.source).toBe('home');
    vi.useRealTimers();
  });

  it('Kafka 暂不可用时重新发送相同批次', async () => {
    vi.useFakeTimers();
    try {
      mockState.session.user = { user_id: '12345' };
      mockState.token = 'tk';
      const post = vi.fn()
        .mockResolvedValueOnce({ ok: false, status: 503 })
        .mockResolvedValueOnce({ ok: true, status: 202 });
      vi.stubGlobal('fetch', post);
      track('click', 'PRODUCT', '7');
      window.dispatchEvent(new Event('pagehide'));
      await vi.advanceTimersByTimeAsync(1000);
      expect(post).toHaveBeenCalledTimes(2);
      expect(post.mock.calls[1][1].body).toBe(post.mock.calls[0][1].body);
    } finally {
      vi.useRealTimers();
    }
  });
});
