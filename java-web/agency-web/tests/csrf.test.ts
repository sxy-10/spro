// @vitest-environment jsdom
import { describe, it, expect, beforeEach } from 'vitest';
import { readCookie, xsrfToken } from '../src/lib/csrf';

describe('csrf - XSRF-TOKEN Cookie 读取', () => {
  beforeEach(() => {
    // jsdom 环境下 document.cookie 可写；每个用例前清空
    document.cookie.split(';').forEach((c) => {
      const name = c.split('=')[0].trim();
      if (name) document.cookie = `${name}=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/`;
    });
  });

  it('无 Cookie 时 readCookie 返回 null，xsrfToken 返回空串', () => {
    expect(readCookie('XSRF-TOKEN')).toBeNull();
    expect(xsrfToken()).toBe('');
  });

  it('能读取普通 XSRF-TOKEN', () => {
    document.cookie = 'XSRF-TOKEN=abc123; path=/';
    expect(readCookie('XSRF-TOKEN')).toBe('abc123');
    expect(xsrfToken()).toBe('abc123');
  });

  it('对编码值做 decodeURIComponent', () => {
    document.cookie = `XSRF-TOKEN=${encodeURIComponent('a b/c')}; path=/`;
    expect(xsrfToken()).toBe('a b/c');
  });

  it('多 Cookie 中只取目标键', () => {
    document.cookie = 'other=xyz; path=/';
    document.cookie = 'XSRF-TOKEN=token-9; path=/';
    expect(xsrfToken()).toBe('token-9');
  });
});
