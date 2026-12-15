import { describe, it, expect } from 'vitest';
import { groupHistoryByDate, hotLevel, didYouMean, sanitizeHistory } from '../src/hooks/useSearchHistory';
import type { HistoryEntry } from '../src/lib/searchTypes';

const entry = (keyword: string, created_at: string): HistoryEntry =>
  ({ keyword, created_at } as HistoryEntry);

describe('searchHistory - 纯函数', () => {
  it('hotLevel 对数刻度分级，边界值安全', () => {
    expect(hotLevel(0, 100)).toBe(1);
    expect(hotLevel(10, 0)).toBe(1);
    expect(hotLevel(100, 100)).toBe(5);
    expect(hotLevel(1, 100)).toBeGreaterThanOrEqual(1);
    expect(hotLevel(1, 100)).toBeLessThanOrEqual(5);
  });

  it('didYouMean 找最近热词，完全相同/过短不提示', () => {
    expect(didYouMean('大理谷城', ['大理古城', '丽江古城', '成都'])).toBe('大理古城');
    expect(didYouMean('成都', ['成都'])).toBeNull();
    expect(didYouMean('a', ['abc'])).toBeNull();
    expect(didYouMean('xyz', ['abc'])).toBeNull();
  });

  it('groupHistoryByDate 按今天/近7天/更早分组', () => {
    const now = Date.now();
    const today = new Date(now).toISOString();
    const week = new Date(now - 3 * 86400000).toISOString();
    const older = new Date(now - 30 * 86400000).toISOString();
    const groups = groupHistoryByDate([
      entry('today', today),
      entry('week', week),
      entry('older', older),
      entry('bad', 'not-a-date'),
    ]);
    expect(groups.today.map((e) => e.keyword)).toEqual(['today']);
    expect(groups.week.map((e) => e.keyword)).toEqual(['week']);
    expect(groups.older.map((e) => e.keyword).sort()).toEqual(['bad', 'older']);
  });

  it('groupHistoryByDate 空输入返回三个空组', () => {
    const g = groupHistoryByDate([]);
    expect(g.today).toHaveLength(0);
    expect(g.week).toHaveLength(0);
    expect(g.older).toHaveLength(0);
  });

  it('sanitizeHistory 过滤过短/纯数字/重复词', () => {
    // 注意：源码用 trimmed 做去重判断，但 push 原值 word（带空格的 ' 重庆 ' 原样保留）
    expect(sanitizeHistory(['成都', ' a', '12345', '成都', ' 重庆 ', 'ab'])).toEqual(['成都', ' 重庆 ', 'ab']);
  });
});
