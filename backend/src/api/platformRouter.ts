import { Router, Request } from 'express';
import { z } from 'zod';
import { RowDataPacket, ResultSetHeader } from 'mysql2/promise';
import { pool } from '../db/connection.js';
import { ApiError, id, reply, run, page, list, write, maskMobile } from './core.js';
import { requireAction } from '../auth/rbac.js';
import { chat, llmInfo } from '../agent/llm.js';
import { reviewRefund, listRefundRequests } from './refundReview.js';
import { matchPhone } from '../lib/fieldCrypto.js';

/**
 * 平台端接口 —— 支撑平台方 Web 原型 9 页面的真实数据
 * 依据：demo/Web端原型设计说明.md §4 + 三端实施方案
 *
 * 契约：
 *   GET  /platform/overview                  平台工作台大盘          analytics 只读（analytics:platform:query，super 专属）
 *   GET  /platform/agencies                  机构列表               system:agency:query
 *   POST /platform/agencies                  新增机构               system:agency:add
 *   PUT  /platform/agencies/:id              编辑机构               system:agency:update
 *   PATCH /platform/agencies/:id             启用/禁用机构           system:agency:update
 *   GET  /platform/audits                    审核列表（线路/特产）    analytics:platform:query（只读）
 *   POST /platform/audits/:type/:id          审核结论（幂等写）      route:line:audit / souvenir:audit
 *   GET  /platform/users                     全量用户列表            system:user:query
 *   PATCH /platform/users/:id                启用/禁用账号           system:user:update
 *   POST /platform/users/:id/roles           分配角色（全量覆盖）     system:user:update
 *   GET  /platform/orders                    全量订单               analytics:platform:query
 *   GET  /platform/finance/summary           财务 KPI               finance:platform:query
 *   GET  /platform/settlements               结算单列表             finance:platform:query
 *   POST /platform/settlements               生成结算单（按机构+周期汇总重算） finance:platform:settle
 *   POST /platform/settlements/:id/confirm   确认结算（按周期重算+回填，幂等写） finance:platform:settle
 *   GET  /platform/refunds                   退款记录               finance:platform:query
 *   GET  /platform/ai-service                AI 服务监控            ai:service:query
 *   PUT  /platform/ai-service/config         服务配置               ai:service:config
 *   GET  /platform/analytics                 数据分析中心            analytics:platform:query
 */

export const platform = Router();

const audit = async (conn: import('mysql2/promise').PoolConnection | typeof pool,
  operatorId: number, operatorName: string, action: string, objectType: string, objectNo: string, detail: string) => {
  try {
    await conn.query(
      `INSERT INTO sys_audit_log (operator_id, operator_name, action, object_type, object_no, detail) VALUES (?,?,?,?,?,?)`,
      [operatorId, operatorName, action, objectType, objectNo, detail]);
  } catch { /* 审计失败不阻断业务 */ }
};

const userOf = (req: Request) =>
  (req.res!.locals as { user: { id: number; nickname: string } }).user;

/** 平台佣金比例：应收 × (1 − 0.05) = 应付机构 */
const SETTLE_RATE = 0.05;

/**
 * 解析结算周期标签 → [start, end)（ paid_at 字符串比较用）。
 * 支持 'YYYY-MM 上半月'(01~15) / 'YYYY-MM 下半月'(16~月末) / 'YYYY-MM'(整月)。
 * 解析失败返回 null，调用方据此退化口径（历史种子单保留原值）。
 */
const periodRange = (label: string): { start: string; end: string } | null => {
  const m = /^(\d{4})-(\d{2})(?:\s+(上半月|下半月))?$/.exec(String(label).trim());
  if (!m) return null;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  if (mo < 1 || mo > 12) return null;
  const part = m[3] ?? '';
  const pad = (n: number) => String(n).padStart(2, '0');
  const start = `${y}-${pad(mo)}-${part === '下半月' ? '16' : '01'} 00:00:00`;
  const nextY = mo === 12 ? y + 1 : y;
  const nextMo = mo === 12 ? 1 : mo + 1;
  const end = part === '上半月'
    ? `${y}-${pad(mo)}-16 00:00:00`
    : `${nextY}-${pad(nextMo)}-01 00:00:00`;
  return { start, end };
};

/**
 * 汇总某机构在给定周期内「可结算」订单的金额。
 * 口径：CONFIRMED/COMPLETED、settlement_id IS NULL、paid_at 落在周期内。
 * 应收直接取库，佣金/应付按 SETTLE_RATE 现算，杜绝种子手填死数与订单对不上。
 */
const settleAggregate = async (
  conn: import('mysql2/promise').PoolConnection | typeof pool,
  agencyId: string,
  range: { start: string; end: string } | null,
) => {
  const params: unknown[] = [agencyId];
  let periodCond = '';
  if (range) {
    periodCond = ' AND o.paid_at >= ? AND o.paid_at < ?';
    params.push(range.start, range.end);
  }
  const [rows] = await conn.query<RowDataPacket[]>(
    `SELECT COUNT(*) AS order_count, COALESCE(SUM(o.total_amount),0) AS gross_amount
       FROM tour_order o JOIN travel_product tp ON tp.id=o.product_id
      WHERE tp.agency_id=? AND o.status IN ('CONFIRMED','COMPLETED')
        AND o.settlement_id IS NULL${periodCond}`,
    params,
  );
  const gross = Math.round(Number(rows[0].gross_amount) * 100) / 100;
  const commission = Math.round(gross * SETTLE_RATE * 100) / 100;
  const payable = Math.round((gross - commission) * 100) / 100;
  return {
    order_count: Number(rows[0].order_count),
    gross_amount: gross,
    commission_amount: commission,
    payable_amount: payable,
  };
};

// ---------------------------------------------------------------------------
// 平台工作台大盘
// ---------------------------------------------------------------------------

platform.get('/platform/overview', requireAction('analytics:platform', 'query'), run(async (_req, res) => {
  const [kpiRows] = await pool.query<RowDataPacket[]>(`
    SELECT
      (SELECT COUNT(*) FROM sys_user WHERE role='TOURIST') AS tourist_count,
      (SELECT COUNT(*) FROM travel_agency WHERE status='ACTIVE') AS agency_count,
      (SELECT COUNT(*) FROM travel_product WHERE status='ON_SALE') AS route_onsale,
      (SELECT COUNT(*) FROM souvenir WHERE status='ON_SALE') AS souvenir_onsale,
      (SELECT COUNT(*) FROM tour_order WHERE created_at >= CURDATE()) AS today_orders,
      (SELECT COALESCE(SUM(total_amount),0) FROM tour_order WHERE created_at >= CURDATE()) AS today_amount,
      (SELECT COUNT(*) FROM travel_product WHERE audit_status='PENDING')
        + (SELECT COUNT(*) FROM souvenir WHERE audit_status='PENDING') AS pending_audits,
      (SELECT COUNT(*) FROM tour_order WHERE status='PAID') AS pending_confirms,
      (SELECT COUNT(*) FROM settlement WHERE status='PENDING') AS pending_settlements,
      (SELECT COALESCE(SUM(total_amount),0) FROM tour_order WHERE status='REFUNDED') AS refund_amount
  `);
  const [trend] = await pool.query<RowDataPacket[]>(`
    SELECT d.day, COALESCE(o.orders,0) AS orders, COALESCE(o.amount,0) AS amount, COALESCE(v.visits,0) AS visits
      FROM (SELECT DATE_SUB(CURDATE(), INTERVAL seq DAY) AS day
              FROM (SELECT (@s := @s + 1) AS seq FROM information_schema.columns, (SELECT @s := -1) init LIMIT 14) x) d
      LEFT JOIN (SELECT DATE(created_at) AS day, COUNT(*) AS orders, SUM(total_amount) AS amount
                   FROM tour_order WHERE created_at >= DATE_SUB(CURDATE(), INTERVAL 13 DAY) GROUP BY DATE(created_at)) o
             ON o.day = d.day
      LEFT JOIN (SELECT DATE(occurred_at) AS day, COUNT(*) AS visits
                   FROM product_stat_event WHERE event_type='VISIT' AND occurred_at >= DATE_SUB(CURDATE(), INTERVAL 13 DAY)
                   GROUP BY DATE(occurred_at)) v
             ON v.day = d.day
     ORDER BY d.day`);
  const [topProducts] = await pool.query<RowDataPacket[]>(`
    SELECT p.id AS route_id, p.product_no, p.title, a.agency_name, p.visitor_count, p.order_count, p.conversion_rate
      FROM travel_product p JOIN travel_agency a ON a.id=p.agency_id
      WHERE p.status='ON_SALE' ORDER BY p.conversion_rate DESC, p.order_count DESC LIMIT 5`);
  const [destHeat] = await pool.query<RowDataPacket[]>(`
    SELECT destination, SUM(visitor_count) AS visits FROM travel_product
      WHERE visitor_count > 0 GROUP BY destination ORDER BY visits DESC LIMIT 5`);
  reply(res, { kpi: kpiRows[0], trend, top_products: topProducts, destination_heat: destHeat });
}));

// ---------------------------------------------------------------------------
// 旅行社管理（平台机构治理）
// ---------------------------------------------------------------------------

platform.get('/platform/agencies', requireAction('system:agency', 'query'), run(async (req, res) => {
  const p = page(req.query, ['created_at', 'agency_name'], {
    keyword: z.string().max(50).optional(),
    status: z.enum(['ACTIVE', 'DISABLED']).optional()
  });
  const conds = ['1=1'];
  const params: unknown[] = [];
  if (p.keyword) { conds.push('(a.agency_name LIKE ? OR a.license_no LIKE ?)'); params.push(`%${p.keyword}%`, `%${p.keyword}%`); }
  if (p.status) { conds.push('a.status = ?'); params.push(p.status); }
  const where = ` WHERE ${conds.join(' AND ')}`;
  const data = await list(pool,
    `SELECT a.id AS agency_id, a.agency_name, a.license_no, a.contact_name, a.contact_phone, a.status,
       a.created_at,
       (SELECT COUNT(*) FROM travel_product tp WHERE tp.agency_id=a.id AND tp.status='ON_SALE') AS onsale_products,
       (SELECT COUNT(*) FROM tour_order o JOIN travel_product tp ON tp.id=o.product_id WHERE tp.agency_id=a.id) AS order_count
     FROM travel_agency a${where}`,
    `SELECT COUNT(*) AS total FROM travel_agency a${where}`, params, p);
  reply(res, { ...data, list: data.list.map((r: RowDataPacket) => ({ ...r, contact_phone: maskMobile(r.contact_phone) })) });
}));

const agencyInput = z.object({
  agency_name: z.string().min(1).max(100),
  license_no: z.string().min(4).max(50),
  contact_name: z.string().max(50).optional(),
  contact_phone: z.string().max(20).optional(),
  intro: z.string().max(500).optional()
}).strict();

platform.post('/platform/agencies', requireAction('system:agency', 'add'), run(async (req, res) => {
  const body = agencyInput.parse(req.body);
  const user = userOf(req);
  await write(req, res, async (conn) => {
    try {
      const [rs] = await conn.query<ResultSetHeader>(
        `INSERT INTO travel_agency (agency_name, license_no, contact_name, contact_phone, intro) VALUES (?,?,?,?,?)`,
        [body.agency_name, body.license_no, body.contact_name ?? null, body.contact_phone ?? null, body.intro ?? null]);
      await audit(conn, user.id, user.nickname, '新增机构', 'agency', body.license_no, body.agency_name);
      return { data: { agency_id: String(rs.insertId) }, status: 201 };
    } catch (err: unknown) {
      if ((err as { code?: string }).code === 'ER_DUP_ENTRY') throw new ApiError(409, 20015, '许可证号已存在');
      throw err;
    }
  });
}));

platform.put('/platform/agencies/:id', requireAction('system:agency', 'update'), run(async (req, res) => {
  const agencyId = id.parse(req.params.id);
  const body = agencyInput.partial().parse(req.body);
  await write(req, res, async (conn) => {
    const [rs] = await conn.query<ResultSetHeader>(
      `UPDATE travel_agency SET agency_name=?, license_no=?, contact_name=?, contact_phone=?, intro=? WHERE id=?`,
      [body.agency_name, body.license_no, body.contact_name ?? null, body.contact_phone ?? null, body.intro ?? null, agencyId]);
    if (!rs.affectedRows) throw new ApiError(404, 20016, '机构不存在');
    return { data: { agency_id: String(agencyId) } };
  });
}));

platform.patch('/platform/agencies/:id', requireAction('system:agency', 'update'), run(async (req, res) => {
  const agencyId = id.parse(req.params.id);
  const body = z.object({ status: z.enum(['ACTIVE', 'DISABLED']) }).strict().parse(req.body);
  const user = userOf(req);
  await write(req, res, async (conn) => {
    const [rs] = await conn.query<ResultSetHeader>('UPDATE travel_agency SET status=? WHERE id=?', [body.status, agencyId]);
    if (!rs.affectedRows) throw new ApiError(404, 20016, '机构不存在');
    if (body.status === 'DISABLED') {
      // 禁用机构 → 其名下账号一并禁用（api_session 由 passport 查状态拦截）
      await conn.query(`UPDATE sys_user SET status='DISABLED' WHERE agency_id=? AND role='ADMIN'`, [agencyId]);
    } else {
      await conn.query(`UPDATE sys_user SET status='ACTIVE' WHERE agency_id=? AND role='ADMIN'`, [agencyId]);
    }
    await audit(conn, user.id, user.nickname, body.status === 'DISABLED' ? '禁用机构' : '启用机构', 'agency', String(agencyId), '机构名下管理员账号状态同步变更');
    return { data: { agency_id: String(agencyId), status: body.status } };
  });
}));

platform.get('/platform/agencies/:id', requireAction('system:agency', 'query'), run(async (req, res) => {
  const agencyId = id.parse(req.params.id);
  const [agencies] = await pool.query<RowDataPacket[]>(
    `SELECT id AS agency_id, agency_name, license_no, contact_name, contact_phone, status, intro, created_at FROM travel_agency WHERE id=?`, [agencyId]);
  if (!agencies.length) throw new ApiError(404, 20016, '机构不存在');
  const [members] = await pool.query<RowDataPacket[]>(
    `SELECT u.username, u.nickname, u.status, u.last_login_at FROM sys_user u WHERE u.agency_id=? AND u.role='ADMIN'`, [agencyId]);
  const [statsRows] = await pool.query<RowDataPacket[]>(`
    SELECT (SELECT COUNT(*) FROM travel_product WHERE agency_id=? AND status='ON_SALE') AS onsale_products,
           (SELECT COUNT(*) FROM tour_order o JOIN travel_product tp ON tp.id=o.product_id WHERE tp.agency_id=?) AS order_count,
           (SELECT COALESCE(SUM(o.total_amount),0) FROM tour_order o JOIN travel_product tp ON tp.id=o.product_id WHERE tp.agency_id=? AND o.status IN ('PAID','CONFIRMED','COMPLETED')) AS total_amount`,
    [agencyId, agencyId, agencyId]);
  reply(res, { ...agencies[0], contact_phone: maskMobile(agencies[0].contact_phone), members, stats: statsRows[0] });
}));

// ---------------------------------------------------------------------------
// 产品审核
// ---------------------------------------------------------------------------

platform.get('/platform/audits', requireAction('analytics:platform', 'query'), run(async (req, res) => {
  const p = page(req.query, ['updated_at', 'created_at'], {
    type: z.enum(['route', 'souvenir']).default('route'),
    // ALL = 不按审核状态过滤（前端"全部"选项）
    audit_status: z.enum(['NONE', 'PENDING', 'APPROVED', 'REJECTED', 'ALL']).default('PENDING'),
    keyword: z.string().max(50).optional()
  });
  const conds = ['1=1'];
  const params: unknown[] = [];
  if (p.audit_status !== 'ALL') { conds.push(`t.audit_status='${p.audit_status}'`); }
  if (p.keyword) { conds.push('(t.title LIKE ? OR t.product_no LIKE ?)'); params.push(`%${p.keyword}%`, `%${p.keyword}%`); }
  const where = ` WHERE ${conds.join(' AND ')}`;
  // 排序字段限定到产品表，避免与 travel_agency 同名列二义
  const sortField = p.sort.replace(/^-/, '');
  const p2 = { ...p, sort: p.sort.replace(sortField, sortField === 'created_at' ? 't.created_at' : sortField === 'updated_at' ? 't.updated_at' : sortField) };
  if (p.type === 'route') {
    const data = await list(pool,
      `SELECT t.id AS product_id, t.product_no, t.title, t.destination, a.agency_name, t.base_price_rmb AS price,
         t.audit_status, t.audit_remark, t.status AS product_status, t.updated_at AS submitted_at
       FROM travel_product t JOIN travel_agency a ON a.id=t.agency_id${where}`,
      `SELECT COUNT(*) AS total FROM travel_product t${where}`, params, p2, { tieBreaker: 't.id' });
    return reply(res, { ...data, type: 'route' });
  }
  const data = await list(pool,
    `SELECT t.id AS product_id, t.product_no, t.name AS title, t.category AS destination, a.agency_name, t.price,
       t.audit_status, t.audit_remark, t.status AS product_status, t.updated_at AS submitted_at
     FROM souvenir t JOIN travel_agency a ON a.id=t.agency_id${where}`,
    `SELECT COUNT(*) AS total FROM souvenir t${where}`, params, p2, { tieBreaker: 't.id' });
  reply(res, { ...data, type: 'souvenir' });
}));

platform.post('/platform/audits/:type/:id', run(async (req, res) => {
  const body = z.object({
    result: z.enum(['APPROVED', 'REJECTED']),
    remark: z.string().max(255).optional()
  }).strict().parse(req.body);
  const type = z.enum(['route', 'souvenir']).parse(req.params.type);
  const targetId = id.parse(req.params.id);
  const user = userOf(req);
  await write(req, res, async (conn) => {
    const isRoute = type === 'route';
    // 平台审核权限：线路 route:line:audit / 特产 souvenir:audit —— 用 Casbin 判定
    const { evaluateRequests } = await import('../auth/casbin.js');
    const { toPolicyRequest } = await import('../auth/permissionCode.js');
    const need = isRoute ? toPolicyRequest('route:line', 'audit') : toPolicyRequest('route:souvenir', 'audit');
    const decision = await evaluateRequests(req.user!, [need], 'all');
    if (!decision.allowed) throw new ApiError(403, 20013, '权限不足，禁止访问');

    const table = isRoute ? 'travel_product' : 'souvenir';
    // souvenir 无 title 列（叫 name），与 GET 列表查询保持同一别名口径
    const [own] = await conn.query<RowDataPacket[]>(`SELECT id, product_no, ${isRoute ? 'title' : 'name AS title'}, audit_status, agency_id FROM ${table} WHERE id=?`, [targetId]);
    if (!own.length) throw new ApiError(404, 20016, '待审对象不存在');
    if (own[0].audit_status === 'APPROVED' && body.result === 'APPROVED') throw new ApiError(409, 20010, '该产品已审核通过');
    // 通过 → 上架；驳回 → 维持现态并把理由回传提交方
    await conn.query(
      `UPDATE ${table} SET audit_status=?, audit_remark=?, audited_by=?, audited_at=UTC_TIMESTAMP(),
         status=? WHERE id=?`,
      [body.result, body.remark ?? (body.result === 'REJECTED' ? '未通过平台审核' : null), user.id,
        body.result === 'APPROVED' ? 'ON_SALE' : (isRoute ? 'DRAFT' : 'OFF_SALE'), targetId]);
    await audit(conn, user.id, user.nickname, body.result === 'APPROVED' ? '审核通过' : '审核驳回',
      isRoute ? 'route' : 'souvenir', String(own[0].product_no), body.remark ?? '');
    return { data: { product_id: String(targetId), audit_status: body.result } };
  });
}));

// ---------------------------------------------------------------------------
// 用户管理（全量账号治理）
// ---------------------------------------------------------------------------

platform.get('/platform/users', requireAction('system:user', 'query'), run(async (req, res) => {
  const p = page(req.query, ['created_at', 'last_login_at'], {
    keyword: z.string().max(50).optional(),
    user_type: z.enum(['TOURIST', 'ADMIN']).optional(),
    status: z.enum(['ACTIVE', 'DISABLED']).optional(),
    agency_id: id.optional()
  });
  const conds = ['1=1'];
  const params: unknown[] = [];
  if (p.keyword) {
    const lookup = matchPhone('u.phone', p.keyword, true);
    conds.push(`(u.nickname LIKE ? OR u.username LIKE ? OR ${lookup.sql})`);
    params.push(`%${p.keyword}%`, `%${p.keyword}%`, ...lookup.params);
  }
  if (p.user_type) { conds.push('u.role = ?'); params.push(p.user_type); }
  if (p.status) { conds.push('u.status = ?'); params.push(p.status); }
  if (p.agency_id) { conds.push('u.agency_id = ?'); params.push(p.agency_id); }
  const where = ` WHERE ${conds.join(' AND ')}`;
  const data = await list(pool,
    `SELECT u.id AS user_id, u.nickname, u.username, u.phone AS masked_phone, u.role AS user_type,
       u.agency_id, a.agency_name,
       (SELECT GROUP_CONCAT(r.name) FROM sys_user_role ur JOIN sys_role r ON r.id=ur.role_id WHERE ur.user_id=u.id) AS role_names,
       u.status, u.last_login_at, u.created_at
     FROM sys_user u LEFT JOIN travel_agency a ON a.id=u.agency_id${where}`,
    `SELECT COUNT(*) AS total FROM sys_user u${where}`, params, p, { tieBreaker: 'u.id' });
  reply(res, { ...data, list: data.list.map((r: RowDataPacket) => ({ ...r, masked_phone: maskMobile(r.masked_phone) })) });
}));

platform.patch('/platform/users/:id', requireAction('system:user', 'update'), run(async (req, res) => {
  const userId = id.parse(req.params.id);
  const body = z.object({ status: z.enum(['ACTIVE', 'DISABLED']) }).strict().parse(req.body);
  const user = userOf(req);
  await write(req, res, async (conn) => {
    const [rows] = await conn.query<RowDataPacket[]>('SELECT id, username FROM sys_user WHERE id=?', [userId]);
    if (!rows.length) throw new ApiError(404, 20016, '用户不存在');
    if (rows[0].username === 'super') throw new ApiError(403, 20013, '内置超级管理员账号不可禁用');
    await conn.query('UPDATE sys_user SET status=? WHERE id=?', [body.status, userId]);
    if (body.status === 'DISABLED') {
      // 禁用即撤销会话（与 rbacRouter 同口径）
      await conn.query('UPDATE api_session SET is_revoked=1 WHERE user_id=? AND is_revoked=0', [userId]);
    }
    await audit(conn, user.id, user.nickname, body.status === 'DISABLED' ? '禁用账号' : '启用账号', 'user', String(userId), rows[0].username);
    return { data: { user_id: String(userId), status: body.status } };
  });
}));

platform.post('/platform/users/:id/roles', requireAction('system:user', 'update'), run(async (req, res) => {
  const userId = id.parse(req.params.id);
  const body = z.object({ role_ids: z.array(id).max(5) }).strict().parse(req.body);
  const user = userOf(req);
  await write(req, res, async (conn) => {
    const [rows] = await conn.query<RowDataPacket[]>('SELECT username FROM sys_user WHERE id=?', [userId]);
    if (!rows.length) throw new ApiError(404, 20016, '用户不存在');
    if (rows[0].username === 'super') throw new ApiError(403, 20013, '内置超级管理员角色不可变更');
    await conn.query('DELETE FROM sys_user_role WHERE user_id=?', [userId]);
    for (const rid of body.role_ids) {
      await conn.query('INSERT IGNORE INTO sys_user_role (user_id, role_id) VALUES (?,?)', [userId, rid]);
    }
    await audit(conn, user.id, user.nickname, '分配角色', 'user', String(userId), body.role_ids.join(','));
    return { data: { user_id: String(userId), role_ids: body.role_ids } };
  });
}));

// ---------------------------------------------------------------------------
// 订单与交易管理（全量监督，只读）
// ---------------------------------------------------------------------------

platform.get('/platform/orders', requireAction('analytics:platform', 'query'), run(async (req, res) => {
  const p = page(req.query, ['created_at', 'total_amount'], {
    keyword: z.string().max(50).optional(),
    status: z.enum(['PENDING', 'PAID', 'REFUNDING', 'CONFIRMED', 'CANCELLED', 'COMPLETED', 'REFUNDED']).optional(),
    agency_id: id.optional()
  });
  const conds = ['1=1'];
  const params: unknown[] = [];
  if (p.keyword) {
    const lookup = matchPhone('o.contact_phone', p.keyword, true);
    conds.push(`(o.order_no LIKE ? OR ${lookup.sql})`);
    params.push(`%${p.keyword}%`, ...lookup.params);
  }
  if (p.status) { conds.push('o.status = ?'); params.push(p.status); }
  if (p.agency_id) { conds.push('p.agency_id = ?'); params.push(p.agency_id); }
  const where = ` WHERE ${conds.join(' AND ')}`;
  const data = await list(pool,
    `SELECT o.id, o.id AS order_id, o.order_no, a.agency_name, p.title AS route_title,
       o.traveler_count AS people_count, o.total_amount AS amount,
       o.order_source, o.unit_price_rmb,
       o.status, o.contact_name, o.contact_phone,
       o.travel_date, o.created_at, o.paid_at
     FROM tour_order o JOIN travel_product p ON p.id=o.product_id JOIN travel_agency a ON a.id=p.agency_id${where}`,
    `SELECT COUNT(*) AS total FROM tour_order o JOIN travel_product p ON p.id=o.product_id${where}`, params, p,
    { tieBreaker: 'o.id' });
  reply(res, { ...data, list: data.list.map((r: RowDataPacket) => ({
    ...r, contact_phone: maskMobile(r.contact_phone),
    contact_name: r.contact_name ? String(r.contact_name).replace(/^(.).*/, '$1*') : null
  })) });
}));

// ---------------------------------------------------------------------------
// 财务与结算
// ---------------------------------------------------------------------------

platform.get('/platform/finance/summary', requireAction('finance:platform', 'query'), run(async (_req, res) => {
  const [kpiRows] = await pool.query<RowDataPacket[]>(`
    SELECT
      (SELECT COALESCE(SUM(total_amount),0) FROM tour_order WHERE status IN ('PAID','CONFIRMED','COMPLETED')) AS total_gmv,
      (SELECT COALESCE(SUM(payable_amount),0) FROM settlement WHERE status='PENDING') AS pending_settle,
      (SELECT COUNT(DISTINCT agency_id) FROM settlement WHERE status='PENDING') AS pending_agencies,
      (SELECT COALESCE(SUM(payable_amount),0) FROM settlement WHERE status='SETTLED') AS settled_amount,
      (SELECT COALESCE(SUM(total_amount),0) FROM tour_order WHERE status='REFUNDED') AS refund_amount,
      (SELECT COUNT(*) FROM tour_order WHERE status='REFUNDED') AS refund_count,
      (SELECT COALESCE(SUM(total_amount),0) FROM tour_order
        WHERE order_source='SECKILL' AND status IN ('PAID','CONFIRMED','COMPLETED')) AS seckill_gmv,
      (SELECT COUNT(*) FROM tour_order
        WHERE order_source='SECKILL' AND status IN ('PAID','CONFIRMED','COMPLETED')) AS seckill_order_count,
      (SELECT COALESCE(SUM(total_amount),0) FROM tour_order
        WHERE order_source='SECKILL' AND status='REFUNDED') AS seckill_refund_amount
  `);
  reply(res, kpiRows[0]);
}));

platform.get('/platform/settlements', requireAction('finance:platform', 'query'), run(async (req, res) => {
  const p = page(req.query, ['created_at'], { status: z.enum(['PENDING', 'SETTLED', 'REJECTED']).optional() });
  const conds = ['1=1'];
  const params: unknown[] = [];
  if (p.status) { conds.push('st.status = ?'); params.push(p.status); }
  const where = ` WHERE ${conds.join(' AND ')}`;
  reply(res, await list(pool,
    `SELECT st.id AS settlement_id, st.settlement_no, a.agency_name, st.period_label, st.order_count,
       st.gross_amount, st.commission_rate, st.commission_amount, st.payable_amount, st.status,
       st.reject_reason, st.created_at, st.settled_at
     FROM settlement st JOIN travel_agency a ON a.id=st.agency_id${where}`,
    `SELECT COUNT(*) AS total FROM settlement st${where}`, params, p, { tieBreaker: 'st.id' }));
}));

/**
 * 平台生成结算单（补齐缺口 1）：按机构 + 周期实时汇总可结算订单并算金额。
 * 幂等：同机构同周期只允许一张单（409）；生成时不挂单，确认结算时才锁定订单。
 */
platform.post('/platform/settlements', requireAction('finance:platform', 'settle'), run(async (req, res) => {
  const body = z.object({
    agency_id: id,
    period_label: z.string().trim().min(7).max(30)
      .regex(/^\d{4}-\d{2}(?:\s+(上半月|下半月))?$/, '周期格式应为 YYYY-MM、YYYY-MM 上半月或 YYYY-MM 下半月')
  }).strict().parse(req.body);
  const range = periodRange(body.period_label);
  if (!range) throw new ApiError(400, 20011, '结算周期无法解析');
  const user = userOf(req);
  await write(req, res, async (conn) => {
    const [agencies] = await conn.query<RowDataPacket[]>(
      'SELECT id, agency_name FROM travel_agency WHERE id=?', [body.agency_id]);
    if (!agencies.length) throw new ApiError(404, 20016, '旅行社不存在');

    const [existing] = await conn.query<RowDataPacket[]>(
      'SELECT settlement_no, status FROM settlement WHERE agency_id=? AND period_label=? LIMIT 1',
      [body.agency_id, body.period_label]);
    if (existing.length) {
      throw new ApiError(409, 20010,
        `该机构此周期已存在结算单 ${existing[0].settlement_no}（${existing[0].status}）`);
    }

    const agg = await settleAggregate(conn, body.agency_id, range);
    if (!agg.order_count) {
      throw new ApiError(400, 20011, '该周期内没有可结算订单（需为已确认/已完成且未挂结算单）');
    }

    const ym = body.period_label.slice(0, 7).replace('-', '');
    const prefix = `ST${ym}-`;
    const [noRows] = await conn.query<RowDataPacket[]>(
      'SELECT settlement_no FROM settlement WHERE settlement_no LIKE ? ORDER BY settlement_no DESC LIMIT 1',
      [`${prefix}%`]);
    const seq = noRows.length ? (parseInt(noRows[0].settlement_no.slice(prefix.length), 10) || 0) + 1 : 1;
    const settlementNo = `${prefix}${String(seq).padStart(3, '0')}`;

    const [rs] = await conn.query<ResultSetHeader>(
      `INSERT INTO settlement (settlement_no, agency_id, period_label, order_count, gross_amount,
         commission_rate, commission_amount, payable_amount, status)
       VALUES (?,?,?,?,?,?,?,?,'PENDING')`,
      [settlementNo, body.agency_id, body.period_label, agg.order_count, agg.gross_amount,
        SETTLE_RATE, agg.commission_amount, agg.payable_amount]);

    await audit(conn, user.id, user.nickname, '生成结算单', 'settlement', settlementNo,
      `机构=${agencies[0].agency_name} 周期=${body.period_label} 订单=${agg.order_count} 应付=${agg.payable_amount}`);
    return {
      status: 201,
      data: { settlement_id: String(rs.insertId), settlement_no: settlementNo, ...agg },
    };
  });
}));

platform.post('/platform/settlements/:id/confirm', requireAction('finance:platform', 'settle'), run(async (req, res) => {
  const sid = id.parse(req.params.id);
  const user = userOf(req);
  await write(req, res, async (conn) => {
    const [rows] = await conn.query<RowDataPacket[]>(
      'SELECT id, settlement_no, agency_id, period_label, status FROM settlement WHERE id=? FOR UPDATE', [sid]);
    if (!rows.length) throw new ApiError(404, 20016, '结算单不存在');
    if (rows[0].status === 'SETTLED') throw new ApiError(409, 20010, '该结算单已结算，请勿重复操作');
    if (rows[0].status === 'REJECTED') throw new ApiError(409, 20010, '该结算单已驳回，需先处理争议订单');

    const st = rows[0];
    const range = periodRange(st.period_label);
    const agg = await settleAggregate(conn, st.agency_id, range);

    // 补齐缺口 2：按周期重算金额再写回。
    // 历史种子单若对应该周期无可结算明细，保留种子金额，避免把演示数据清零。
    const amountFields = agg.order_count > 0
      ? ', order_count=?, gross_amount=?, commission_amount=?, payable_amount=?'
      : '';
    const amountParams = agg.order_count > 0
      ? [agg.order_count, agg.gross_amount, agg.commission_amount, agg.payable_amount]
      : [];
    await conn.query(
      `UPDATE settlement SET status='SETTLED', settled_at=UTC_TIMESTAMP()${amountFields} WHERE id=?`,
      [...amountParams, sid]);

    // 回填订单：限定机构 + paid_at 落在结算周期内，
    // 修掉原实现「按 agency_id 把该社所有历史未结算单都吞进去」的缺陷。
    const backfillParams: unknown[] = [sid, st.agency_id];
    let periodCond = '';
    if (range) {
      periodCond = ' AND o.paid_at >= ? AND o.paid_at < ?';
      backfillParams.push(range.start, range.end);
    }
    await conn.query(
      `UPDATE tour_order o JOIN travel_product tp ON tp.id=o.product_id
          SET o.settlement_id=?
        WHERE o.settlement_id IS NULL AND o.status IN ('CONFIRMED','COMPLETED')
          AND tp.agency_id=?${periodCond}`,
      backfillParams);

    await audit(conn, user.id, user.nickname, '确认结算', 'settlement', String(st.settlement_no),
      `周期=${st.period_label} 重算订单=${agg.order_count} 应付=${agg.payable_amount}`);
    return {
      data: {
        settlement_id: String(sid),
        status: 'SETTLED',
        recalculated: agg.order_count > 0,
        order_count: agg.order_count,
        payable_amount: agg.payable_amount,
      },
    };
  });
}));

platform.get('/platform/refunds', requireAction('finance:platform', 'query'), run(async (_req, res) => {
  const [rows] = await pool.query<RowDataPacket[]>(`
    SELECT o.order_no, u.nickname AS customer, o.contact_phone AS masked_phone, a.agency_name,
       o.total_amount AS amount, o.refund_reason, o.refunded_at, o.status,
       pr.trade_no, pr.channel AS pay_channel
     FROM tour_order o
     JOIN travel_product p ON p.id=o.product_id
     JOIN travel_agency a ON a.id=p.agency_id
     LEFT JOIN sys_user u ON u.id=o.user_id
     LEFT JOIN payment_record pr ON pr.order_id=o.id
     WHERE o.status='REFUNDED' ORDER BY o.refunded_at DESC LIMIT 20`);
  reply(res, { list: rows.map((r) => ({ ...r, masked_phone: maskMobile(r.masked_phone) })), total: rows.length, has_more: false });
}));

/**
 * P 端：待审批退款列表（C 端申请后卡在 REFUNDING 的订单，全平台口径）
 */
platform.get('/platform/refunds/pending', requireAction('finance:platform', 'query'), run(async (_req, res) => {
  const rows = await listRefundRequests(pool, { limit: 20 });
  reply(res, { list: rows, total: rows.length });
}));

/**
 * P 端：审批退款（通过 / 驳回），权限 finance:platform:settle
 * 与 B 端商家审批共用 refundReview 实现：库存回补、payment_record、审计都在同一事务里。
 */
for (const action of ['approve', 'reject'] as const) {
  platform.post(`/platform/refunds/:id/${action}`, requireAction('finance:platform', 'settle'), run(async (req, res) => {
    const orderId = id.parse(req.params.id);
    const body = z.object({ remark: z.string().max(200).optional() }).strict().parse(req.body ?? {});
    const user = userOf(req);
    await write(req, res, async (conn) => reviewRefund(conn, {
      orderId,
      action,
      reviewerId: user.id,
      reviewerName: user.nickname,
      remark: body.remark ?? '',
      agencyId: null
    }));
  }));
}

/**
 * P 端财务日结（只读）：直接读 S1 建的 v_payment_daily 视图，避免平台侧再写一份口径。
 * 视图字段：stat_date / paid_count / refund_count / paid_amount / refund_amount
 */
platform.get('/platform/finance/daily', requireAction('finance:platform', 'query'), run(async (req, res) => {
  const limit = Math.min(Number(req.query.limit) || 14, 60);
  const [rows] = await pool.query<RowDataPacket[]>(
    `SELECT stat_date, paid_count, refund_count, paid_amount, refund_amount
       FROM v_payment_daily ORDER BY stat_date DESC LIMIT ?`, [limit]);
  const [totals] = await pool.query<RowDataPacket[]>(
    `SELECT COALESCE(SUM(paid_amount),0) AS paid_amount, COALESCE(SUM(refund_amount),0) AS refund_amount,
            COALESCE(SUM(paid_count),0) AS paid_count, COALESCE(SUM(refund_count),0) AS refund_count
       FROM v_payment_daily`);
  reply(res, { list: rows, totals: totals[0] });
}));

// ---------------------------------------------------------------------------
// 系统元数据：审计日志 + 业务字典（权限与系统管理页）
// ---------------------------------------------------------------------------

platform.get('/platform/system-meta', requireAction('system:agency', 'query'), run(async (_req, res) => {
  // 字段对齐 sys_audit_log 的真实列（actor_id / resource_type / resource_id / request_*），
  // 前端沿用 operator_name / object_type / object_no / detail 这组展示名，故在 SQL 里做别名，
  // 避免页面拿到 undefined 或整页 500。
  const [logs] = await pool.query<RowDataPacket[]>(
    `SELECT u.nickname AS operator_name, a.action,
            a.resource_type AS object_type, a.resource_id AS object_no,
            COALESCE(NULLIF(CONCAT_WS(' ', a.request_method, a.request_path), ''), a.result) AS detail,
            a.trace_id, a.created_at
       FROM sys_audit_log a
       LEFT JOIN sys_user u ON u.id = a.actor_id
      ORDER BY a.created_at DESC LIMIT 50`);
  const [dicts] = await pool.query<RowDataPacket[]>(
    `SELECT dict_type, dict_key, dict_value, sort FROM sys_dict ORDER BY dict_type, sort`);
  reply(res, { audit_logs: logs, dicts });
}));

// ---------------------------------------------------------------------------
// AI 智能服务管理
// ---------------------------------------------------------------------------

platform.get('/platform/ai-service', requireAction('ai:service', 'query'), run(async (_req, res) => {
  const [kpiRows] = await pool.query<RowDataPacket[]>(`
    SELECT
      (SELECT COUNT(*) FROM chat_session WHERE created_at >= CURDATE()) AS today_sessions,
      (SELECT COUNT(*) FROM chat_session WHERE status='ACTIVE') AS active_sessions,
      (SELECT COUNT(*) FROM chat_message WHERE created_at >= CURDATE()) AS today_messages,
      (SELECT COUNT(*) FROM tool_call_log WHERE created_at >= CURDATE()) AS today_tool_calls,
      (SELECT IFNULL(AVG(latency_ms),0) FROM tool_call_log WHERE created_at >= CURDATE() AND response_status='SUCCESS') AS avg_latency_ms,
      (SELECT COUNT(*) FROM chat_session cs WHERE cs.status='ACTIVE' AND cs.message_count > 0 AND cs.last_active_at < DATE_SUB(NOW(), INTERVAL 24 HOUR)) AS unclosed_sessions
  `);
  const [toolDist] = await pool.query<RowDataPacket[]>(`
    SELECT tool_name, COUNT(*) AS calls,
           SUM(CASE WHEN response_status='SUCCESS' THEN 1 ELSE 0 END) AS success_calls,
           SUM(CASE WHEN response_status <> 'SUCCESS' THEN 1 ELSE 0 END) AS failed_calls
      FROM tool_call_log GROUP BY tool_name ORDER BY calls DESC`);
  const [hotQuestions] = await pool.query<RowDataPacket[]>(`
    SELECT content, COUNT(*) AS cnt FROM chat_message
      WHERE sender='USER' GROUP BY content ORDER BY cnt DESC LIMIT 5`);
  const [abnormal] = await pool.query<RowDataPacket[]>(`
    SELECT cs.id AS session_id, cs.title, cs.user_id, cs.status, cs.last_active_at
      FROM chat_session cs
      WHERE EXISTS (SELECT 1 FROM tool_call_log tl WHERE tl.session_id=cs.id AND tl.response_status IN ('FAILED','TIMEOUT'))
         OR (cs.status='ACTIVE' AND cs.message_count > 0 AND cs.last_active_at < DATE_SUB(NOW(), INTERVAL 24 HOUR))
      ORDER BY cs.last_active_at DESC LIMIT 10`);
  const [configRows] = await pool.query<RowDataPacket[]>('SELECT persona, model_params, tools_json, updated_at FROM ai_service_config WHERE id=1');
  reply(res, {
    kpi: kpiRows[0], tool_distribution: toolDist, hot_questions: hotQuestions,
    abnormal_sessions: abnormal, config: configRows[0], llm: llmInfo()
  });
}));

/** 大模型连通性自检：真实发起一次极小请求，返回模型 / 耗时 / 回复 */
platform.post('/platform/ai-service/test', requireAction('ai:service', 'config'), run(async (_req, res) => {
  const info = llmInfo();
  if (!info.key_configured) {
    throw new ApiError(400, 50010, '未检测到 DEEPSEEK_API_KEY 环境变量，请在服务器环境变量中配置后重启后端');
  }
  const started = Date.now();
  const r = await chat(
    [
      { role: 'system', content: '你是连通性自检助手，只回复一个简短中文句子。' },
      { role: 'user', content: '请回复：智能体服务连接正常。' },
    ],
    { temperature: 0.1, maxTokens: 40, timeoutMs: 20000, thinking: false },
  );
  if (!r) throw new ApiError(502, 50011, '大模型调用失败，请检查密钥有效性、余额或网络出口');
  reply(res, {
    ok: true,
    model: r.model,
    latency_ms: Date.now() - started,
    tokens: r.usage?.total_tokens ?? null,
    reply: r.content.slice(0, 120),
    provider: info.provider,
    base_url: info.base_url,
  });
}));

platform.put('/platform/ai-service/config', requireAction('ai:service', 'config'), run(async (req, res) => {
  const body = z.object({
    persona: z.string().max(255).optional(),
    model_params: z.string().max(255).optional(),
    tools: z.object({
      attractions: z.boolean(), transport: z.boolean(), hotel: z.boolean(), food: z.boolean(), weather: z.boolean()
    }).partial().strict().optional()
  }).strict().parse(req.body);
  const user = userOf(req);
  await write(req, res, async (conn) => {
    await conn.query(
      `UPDATE ai_service_config SET
         persona=COALESCE(?, persona), model_params=COALESCE(?, model_params),
         tools_json=COALESCE(JSON_MERGE_PATCH(COALESCE(tools_json,'{}'), JSON_EXTRACT(?, '$')), tools_json),
         updated_by=?
       WHERE id=1`,
      [body.persona ?? null, body.model_params ?? null, body.tools ? JSON.stringify(body.tools) : null, user.id]);
    const [[config]] = await conn.query<RowDataPacket[][]>('SELECT persona, model_params, tools_json, updated_at FROM ai_service_config WHERE id=1');
    await audit(conn, user.id, user.nickname, '更新AI服务配置', 'ai_service', '1', body.persona ?? '');
    return { data: config };
  });
}));

// ---------------------------------------------------------------------------
// 数据分析中心
// ---------------------------------------------------------------------------

platform.get('/platform/analytics', requireAction('analytics:platform', 'query'), run(async (req, res) => {
  const days = z.coerce.number().int().refine((v) => [7, 30, 90].includes(v)).default(30).parse(req.query.days);
  const [funnelRows] = await pool.query<RowDataPacket[]>(`
    SELECT
      (SELECT COUNT(*) FROM product_stat_event WHERE event_type='VISIT' AND occurred_at >= DATE_SUB(CURDATE(), INTERVAL ? DAY)) AS visits,
      (SELECT COUNT(*) FROM product_stat_event WHERE event_type='PLAN_GENERATED' AND occurred_at >= DATE_SUB(CURDATE(), INTERVAL ? DAY)) AS plans,
      (SELECT COUNT(*) FROM product_stat_event WHERE event_type='ORDER' AND occurred_at >= DATE_SUB(CURDATE(), INTERVAL ? DAY)) AS orders,
      (SELECT COUNT(*) FROM tour_order WHERE status IN ('CONFIRMED','COMPLETED') AND created_at >= DATE_SUB(CURDATE(), INTERVAL ? DAY)) AS deals
  `, [days, days, days, days]);
  const funnel = funnelRows[0];
  const [trend] = await pool.query<RowDataPacket[]>(`
    SELECT d.day, COALESCE(o.orders,0) AS orders, COALESCE(o.amount,0) AS amount
      FROM (SELECT DATE_SUB(CURDATE(), INTERVAL seq DAY) AS day
              FROM (SELECT (@s2 := @s2 + 1) AS seq FROM information_schema.columns, (SELECT @s2 := -1) init LIMIT ?) x) d
      LEFT JOIN (SELECT DATE(created_at) AS day, COUNT(*) AS orders, SUM(total_amount) AS amount
                   FROM tour_order WHERE created_at >= DATE_SUB(CURDATE(), INTERVAL ? DAY) GROUP BY DATE(created_at)) o
             ON o.day = d.day ORDER BY d.day`, [days, days]);
  const [destHeat] = await pool.query<RowDataPacket[]>(`
    SELECT destination, SUM(visitor_count) AS visits, SUM(order_count) AS orders
      FROM travel_product WHERE visitor_count > 0 GROUP BY destination ORDER BY visits DESC LIMIT 6`);
  const [productRank] = await pool.query<RowDataPacket[]>(`
    SELECT p.id AS route_id, p.product_no, p.title, a.agency_name, p.visitor_count, p.order_count, p.conversion_rate
      FROM travel_product p JOIN travel_agency a ON a.id=p.agency_id
      ORDER BY p.conversion_rate DESC LIMIT 8`);
  const [tagDist] = await pool.query<RowDataPacket[]>(`
    SELECT tag_value, COUNT(*) AS cnt FROM preference_tag WHERE tag_type='INTEREST' GROUP BY tag_value ORDER BY cnt DESC LIMIT 6`);
  const [cityDist] = await pool.query<RowDataPacket[]>(`
    SELECT default_departure_city AS city, COUNT(*) AS cnt FROM sys_user
      WHERE role='TOURIST' AND default_departure_city IS NOT NULL GROUP BY city ORDER BY cnt DESC LIMIT 6`);
  const [agencyPerf] = await pool.query<RowDataPacket[]>(`
    SELECT a.id AS agency_id, a.agency_name,
       (SELECT COUNT(*) FROM travel_product tp WHERE tp.agency_id=a.id AND tp.status='ON_SALE') AS onsale_products,
       (SELECT COUNT(*) FROM tour_order o JOIN travel_product tp ON tp.id=o.product_id WHERE tp.agency_id=a.id AND o.status IN ('PAID','CONFIRMED','COMPLETED')) AS order_count,
       (SELECT COALESCE(SUM(o.total_amount),0) FROM tour_order o JOIN travel_product tp ON tp.id=o.product_id WHERE tp.agency_id=a.id AND o.status IN ('PAID','CONFIRMED','COMPLETED')) AS total_amount
      FROM travel_agency a WHERE a.status='ACTIVE' ORDER BY order_count DESC LIMIT 6`);
  reply(res, { days, funnel, trend, destination_heat: destHeat, product_rank: productRank, tag_distribution: tagDist, city_distribution: cityDist, agency_performance: agencyPerf });
}));


