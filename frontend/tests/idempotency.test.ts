// @vitest-environment node
import { describe, it, expect } from 'vitest';
import { newIdempotencyKey } from '../src/lib/idempotency';

describe('newIdempotencyKey 幂等键工具', () => {
  it('连续两次生成的 key 不同（每次保存必须换新 key）', () => {
    const a = newIdempotencyKey();
    const b = newIdempotencyKey();
    expect(a).not.toBe(b);
  });

  it('key 长度落在契约要求的 8–128 字符内', () => {
    for (let i = 0; i < 50; i++) {
      const key = newIdempotencyKey();
      expect(key.length).toBeGreaterThanOrEqual(8);
      expect(key.length).toBeLessThanOrEqual(128);
    }
  });

  it('批量生成无重复', () => {
    const keys = new Set(Array.from({ length: 200 }, () => newIdempotencyKey()));
    expect(keys.size).toBe(200);
  });
});
