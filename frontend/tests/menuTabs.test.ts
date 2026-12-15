// @vitest-environment node
/**
 * menuTabs 三角色 Tab 过滤（对应手册 1.2「三角色菜单过滤」）。
 * 口径以源码为准：拉取阶段1~3代码后 C 端统一 5 个 Tab，
 * 「管理中台入口」用 hasConsoleAccess 判定，不能只看 Tab 数。
 */
import { describe, it, expect } from 'vitest';
import {
  deriveVisibleTabs,
  hasConsoleAccess,
  isScreenAllowed,
  deriveAllowedScreens,
  PUBLIC_TAB_KEYS,
  ALL_TAB_KEYS
} from '../src/lib/menuTabs';
import type { AuthPermissions, MenuNode } from '../src/lib/session';

const menu = (over: Partial<MenuNode>): MenuNode => ({
  permission_id: '1', parent_id: null, name: '菜单', code: 'menu',
  path: null, icon: null, sort: 1, children: [], ...over
});
const button = (code: string): AuthPermissions['buttons'][number] => ({
  permission_id: code, name: code, code, resource_type: 'BUTTON'
});

/** 游客：08 脚本授的 C 端按钮 + 被后端补齐的祖先菜单 */
const tourist: AuthPermissions = {
  menus: [menu({ code: 'order', path: '/orders', children: [menu({ code: 'order:booking', path: '/orders/booking' })] })],
  buttons: ['chat:session:query', 'itinerary:plan:add', 'order:booking:add', 'order:booking:query'].map(button)
};
/** 社管：route/order 管理类按钮 */
const agency: AuthPermissions = {
  menus: [menu({ code: 'route', path: '/routes' })],
  buttons: ['route:line:add', 'route:line:query', 'order:manage:query'].map(button)
};
/** 超管：system 菜单 + 全按钮 */
const superAdmin: AuthPermissions = {
  menus: [menu({ code: 'system', path: '/admin' })],
  buttons: ['system:role:query', 'route:line:add', 'order:manage:query'].map(button)
};

const keys = (p: AuthPermissions | null, loggedIn: boolean) =>
  deriveVisibleTabs(p, loggedIn).map((tab) => tab.key);

describe('menuTabs 三角色过滤', () => {
  it('Tab 常量固定 5 个', () => {
    expect(PUBLIC_TAB_KEYS).toHaveLength(5);
    expect(ALL_TAB_KEYS).toHaveLength(5);
  });

  it('未登录游客看到 5 个前台 Tab', () => {
    expect(keys(null, false)).toEqual(['plan', 'itinerary', 'agent', 'explore', 'profile']);
  });

  it('游客/社管/超管登录后都是 5 个 Tab', () => {
    const expected = ['plan', 'itinerary', 'agent', 'explore', 'profile'];
    expect(keys(tourist, true)).toEqual(expected);
    expect(keys(agency, true)).toEqual(expected);
    expect(keys(superAdmin, true)).toEqual(expected);
  });

  it('中台入口：游客无 / 社管超管有（关键回归，不误判游客）', () => {
    expect(hasConsoleAccess(tourist)).toBe(false);
    expect(hasConsoleAccess(agency)).toBe(true);
    expect(hasConsoleAccess(superAdmin)).toBe(true);
  });

  it('下钻页可达但 admin 屏已从 C 端移除（收归 Web 管理中台）', () => {
    expect(isScreenAllowed(tourist, true, 'agent')).toBe(true);
    expect(deriveAllowedScreens(tourist, true)).not.toContain('admin');
    expect(deriveAllowedScreens(superAdmin, true)).not.toContain('admin');
    expect(isScreenAllowed(superAdmin, true, 'admin')).toBe(false);
  });
});
