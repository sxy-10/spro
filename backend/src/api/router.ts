import { Router } from 'express';
import { randomUUID } from 'node:crypto';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import svgCaptcha from 'svg-captcha';
import { z } from 'zod';
import { PoolConnection, RowDataPacket } from 'mysql2/promise';
import { pool } from '../db/connection.js';
import { TravelPlannerAgent } from '../agent/planner.js';
import { generateUlid, saveExportRecord } from '../db/repository.js';
import { travelDate, lockSeats, releaseSeats, restoreSoldSeats } from './stock.js';
import { decidePay, decideRefund, normalizeAmount, PAID_STATUS, REFUND_STATUS } from './orderState.js';
import { buildExportContent } from '../archive_routes/exportFormatter.js';
import type { TravelPlanItinerary } from '../models/types.js';
import { ApiError, id, mobile, utc, money, reply, run, page, list, write, secret, maskMobile, rateLimit, serialize } from './core.js';
import { authenticateJwt } from '../auth/passport.js';
import { requirePermission } from '../auth/rbac.js';
import { rbac } from './rbacRouter.js';
import { agencyExt } from './agencyExtRouter.js';
import { platform } from './platformRouter.js';
import { chatRouter } from './chatRouter.js';
import { aiAgentRouter } from './aiAgentRouter.js';
import { invalidatePolicyCache } from '../auth/casbin.js';
import { hashPassword, verifyPasswordConstantTime, checkLoginLockout, recordLoginFailure, clearLoginLockout } from '../auth/security.js';
import { bearerToken, dropCachedUser, dropUserSessions } from '../auth/sessionCache.js';
import { listDict, isDictType } from '../db/dict.js';
import { cacheDel } from '../db/redis.js';
import { getHotRoutes, getHotSpots } from '../db/warmup.js';
// S3 / rlzn：全文搜索事务内双写 outbox（与业务写同事务，保证不丢变更）
import { enqueueSearchSync, routeRowToPayload } from '../search/outbox.js';

export const api = Router();
const planner = new TravelPlannerAgent();
const credentials = z.object({ mobile, password: z.string().min(8).max(72) }).strict();
const userFields = 'id AS user_id,nickname,phone,avatar_url,role,default_departure_city,created_at';
const routeFields = 'id,id AS route_id,product_no,title,destination,default_days,style_tag,base_price_rmb,cover_image_url,status,is_active,created_at';
// 搜索文档口径：与 syncService.rebuild 的 SELECT 字段保持一致（routeFields 少 agency_id/description）
const SEARCH_PAYLOAD_FIELDS = 'SELECT id,product_no,title,destination,description,style_tag,base_price_rmb,status,agency_id FROM travel_product WHERE id=?'
const planFields = 'id,itinerary_no AS plan_id,title,status,version,days_count,start_date,end_date,total_budget_rmb,is_estimated,created_at';
const orderFields = `id,id AS order_id,product_id AS route_id,travel_date,traveler_count AS people_count,total_amount AS amount,
  CASE status WHEN 'PENDING' THEN 'CREATED' WHEN 'CANCELLED' THEN 'CANCELED' ELSE status END AS status,created_at`;
const text = (max: number) => z.string().trim().min(1).max(max);

/* ------------------------------------------------------------------ *
 * 组员4 补丁：图形验证码 / 短信验证码 / 令牌刷新
 * 1. 图形验证码为「服务端存 captcha_id → code，5 分钟过期，校验即消费」，
 *    登录时必须带 X-Captcha-Id，按图片上的字符校验（忽略大小写与首尾空格）。
 *    已移除历史遗留的固定 aaaa 后门——它让验证码形同虚设。
 * 2. 短信验证码由 /auth/sms/send 下发 6 位随机码，登录/重置密码按该码校验；
 *    同样已移除固定 123456 后门，只有真正收到的码才能通过。
 * 3. 新增 /auth/refresh，供前端 401 时静默换票（滑动续期，复用 api_session）。
 * 单体演示用内存表足够；多实例部署请换成 Redis（ioredis 已在依赖内）。
 * ------------------------------------------------------------------ */
const captchaStore = new Map<string, { code: string; expiresAt: number }>();
const smsCodeStore = new Map<string, { code: string; expiresAt: number }>();
const CAPTCHA_TTL_MS = 5 * 60 * 1000;
const SMS_TTL_MS = 5 * 60 * 1000;
const codeStores = [captchaStore, smsCodeStore];
const sweepTimer = setInterval(() => {
  const now = Date.now();
  for (const store of codeStores) {
    for (const [key, value] of store) if (value.expiresAt <= now) store.delete(key);
  }
}, 60_000);
sweepTimer.unref();

/**
 * 校验并消费一次性验证码。
 * 一次性：无论对错都立即删除该 key，避免同一张图/同一个码被反复尝试（防重放）。
 * 图形验证码按图片字符比对，统一转小写后比较，因此大小写都能通过。
 */
const consumeCode = (
  store: Map<string, { code: string; expiresAt: number }>,
  key: string,
  code: string
): boolean => {
  const record = store.get(key);
  store.delete(key);
  if (!record || record.expiresAt <= Date.now()) return false;
  return record.code === code.trim().toLowerCase();
};

/** 签发 access token + refresh token（refresh 用 typ 标记，避免被当成 access token 使用） */
const issueTokens = (userId: string, sessionId: string) => ({
  token: jwt.sign({}, secret(), { algorithm: 'HS256', subject: userId, jwtid: sessionId, expiresIn: '30m', issuer: 'travel-agent', audience: 'travel-client' }),
  refresh_token: jwt.sign({ typ: 'refresh' }, secret(), { algorithm: 'HS256', subject: userId, jwtid: sessionId, expiresIn: '7d', issuer: 'travel-agent', audience: 'travel-client' }),
  expires_in: 1800
});

api.get('/health', (_req, res) => reply(res, { status: 'ok' }));
api.use((req, _res, next) => { rateLimit(`ip:${req.ip}`, 120).then(() => next(), next); });

api.post('/auth/register', run(async (req, res) => {
  const body = credentials.parse(req.body);
  await rateLimit(`auth:${req.ip}`, 10);
  const passwordHash = await hashPassword(body.password);
  await write(req, res, async conn => {
    const [existing] = await conn.query<RowDataPacket[]>('SELECT id FROM sys_user WHERE phone=? LIMIT 1', [body.mobile]);
    if (existing.length) throw new ApiError(400, 10001, '该手机号已注册，请直接登录');
    await conn.query('INSERT INTO sys_user(username,phone,password_hash) VALUES (?,?,?)', [body.mobile, body.mobile, passwordHash]);
    const [rows] = await conn.query<RowDataPacket[]>('SELECT CAST(id AS CHAR) AS user_id FROM sys_user WHERE phone=?', [body.mobile]);
    const newUserId = rows[0]?.user_id;
    if (newUserId) {
      try {
        const [roleRows] = await conn.query<RowDataPacket[]>('SELECT id FROM sys_role WHERE code = ? LIMIT 1', ['TOURIST']);
        if (roleRows.length > 0) {
          await conn.query('INSERT IGNORE INTO sys_user_role(user_id, role_id) VALUES (?, ?)', [newUserId, roleRows[0].id]);
          invalidatePolicyCache('auth.register.tourist');
        }
      } catch {
        // 若 RBAC 基础表尚未初始化，平滑降级保证基础注册成功
      }
    }
    return { data: rows[0], status: 201 };
  }, false);
}));
api.post('/auth/login', run(async (req, res) => {
  const body = credentials.parse(req.body);
  await rateLimit(`auth:${req.ip}`, 10);
  await checkLoginLockout(body.mobile);
  const [rows] = await pool.query<RowDataPacket[]>('SELECT id,password_hash FROM sys_user WHERE phone=? AND status=\'ACTIVE\'', [body.mobile]);
  const valid = await verifyPasswordConstantTime(body.password, rows[0]?.password_hash);
  if (!rows.length || !valid) {
    await recordLoginFailure(body.mobile);
    // 契约：/auth/login 400 → 10001「手机号或密码错误」（不能用 401/20012，那是"未登录"的语义）
    throw new ApiError(400, 10001, '手机号或密码错误');
  }
  await clearLoginLockout(body.mobile);
  const userId = String(rows[0].id), sessionId = randomUUID();
  const tokens = issueTokens(userId, sessionId);
  await write(req, res, async conn => {
    await conn.query('INSERT INTO api_session(session_id,user_id,expires_at) VALUES (?,?,DATE_ADD(UTC_TIMESTAMP(),INTERVAL 7 DAY))', [sessionId, userId]);
    await conn.query('UPDATE sys_user SET last_login_at=UTC_TIMESTAMP() WHERE id=?', [userId]);
    return { data: { ...tokens, user_id: userId } };
  }, false);
}));

// 手机号短信登录
api.post('/auth/login/sms', run(async (req, res) => {
    const body = z.object({ mobile, sms_code: z.string().length(6) }).strict().parse(req.body);
    await rateLimit(`auth:${req.ip}`, 10);
    await checkLoginLockout(body.mobile);

    // 短信验证码：只认 /auth/sms/send 实际下发的 6 位码（已移除固定 123456 后门）
    if (!consumeCode(smsCodeStore, `${body.mobile}:login`, body.sms_code)) {
        await recordLoginFailure(body.mobile);
        throw new ApiError(400, 10001, '验证码错误或已过期');
    }

    const [rows] = await pool.query<RowDataPacket[]>('SELECT id FROM sys_user WHERE phone=? AND status=\'ACTIVE\'', [body.mobile]);
    if (!rows.length) {
        await recordLoginFailure(body.mobile);
        throw new ApiError(400, 10001, '该手机号尚未注册，请先注册');
    }

    await clearLoginLockout(body.mobile);
    const userId = String(rows[0].id), sessionId = randomUUID();
    const tokens = issueTokens(userId, sessionId);

    await write(req, res, async conn => {
        await conn.query('INSERT INTO api_session(session_id,user_id,expires_at) VALUES (?,?,DATE_ADD(UTC_TIMESTAMP(),INTERVAL 7 DAY))', [sessionId, userId]);
        await conn.query('UPDATE sys_user SET last_login_at=UTC_TIMESTAMP() WHERE id=?', [userId]);
        return { data: { ...tokens, user_id: userId } };
    }, false);
}));

// 重置密码（防枚举：不暴露用户是否存在）
api.post('/auth/reset-password', run(async (req, res) => {
    const body = z.object({ mobile, sms_code: z.string().length(6), new_password: z.string().min(8).max(72) }).strict().parse(req.body);
    await rateLimit(`auth:${req.ip}`, 10);

    // 短信验证码：与登录共用一套下发/校验逻辑（scene=reset），只认实际下发的码
    if (!consumeCode(smsCodeStore, `${body.mobile}:reset`, body.sms_code)) {
        throw new ApiError(400, 10001, '验证码错误或已过期');
    }

    // 防枚举：查询用户，无论是否存在都返回成功
    const [rows] = await pool.query<RowDataPacket[]>('SELECT id FROM sys_user WHERE phone=?', [body.mobile]);

    if (rows.length > 0) {
        const newPasswordHash = await hashPassword(body.new_password);
        await write(req, res, async conn => {
            await conn.query('UPDATE sys_user SET password_hash=? WHERE id=?', [newPasswordHash, rows[0].id]);
            // 重置密码后，作废该用户所有现有登录会话
            await conn.query('UPDATE api_session SET is_revoked=1 WHERE user_id=?', [rows[0].id]);
            return { data: null };
        }, false);
        // 阶段六补丁：MySQL 里的会话已吊销，但 Redis 里还缓存着"这个人是谁、有什么权限"，
        // 不一起清掉的话，旧 token 在 TTL（5 分钟）内仍然能通过认证 —— 相当于改密码没生效。
        await dropUserSessions(rows[0].id);
    } else {
        // 用户不存在：假装成功，延迟保持响应时间一致，防止通过响应时间枚举用户
        await new Promise(r => setTimeout(r, 120));
        reply(res, null);
    }
}));
// 获取图形验证码
api.get('/auth/captcha', run(async (_req, res) => {
    const captcha = svgCaptcha.create({
        size: 4,
        noise: 3,
        color: true,
        background: '#f0f0f0',
        ignoreChars: '0o1ilI'
    });
    const captchaId = randomUUID();
    captchaStore.set(captchaId, {
        code: captcha.text.toLowerCase(),
        expiresAt: Date.now() + CAPTCHA_TTL_MS
    });
    reply(res, {
        captcha_id: captchaId,
        captcha_image: captcha.data,
        // 生产环境必须返回 undefined：不能把答案送给前端
        dev_code: process.env.NODE_ENV === 'production' ? undefined : captcha.text.toLowerCase()
    });
}));

// 发送短信验证码（开发环境直接把码回传，生产环境需接真实短信网关）
api.post('/auth/sms/send', run(async (req, res) => {
    const body = z.object({ mobile, scene: z.enum(['login', 'reset']).default('login') }).strict().parse(req.body);
    await rateLimit(`sms:ip:${req.ip}`, 10);
    await rateLimit(`sms:mobile:${body.mobile}`, 3);
    const smsCode = String(Math.floor(100000 + Math.random() * 900000));
    smsCodeStore.set(`${body.mobile}:${body.scene}`, { code: smsCode, expiresAt: Date.now() + SMS_TTL_MS });
    reply(res, {
        sent: true,
        expires_in: 300,
        ...(process.env.NODE_ENV === 'production' ? {} : { dev_code: smsCode })
    });
}));

// 统一身份认证登录（账号+密码+图形验证码）
api.post('/auth/login/account', run(async (req, res) => {
    const body = z.object({
        account: z.string().min(4).max(64),
        password: z.string().min(8).max(72),
        captcha_code: z.string().min(4).max(6)
    }).strict().parse(req.body);

    await rateLimit(`auth:${req.ip}`, 10);

    // 图形验证码：必须带 captcha_id（请求头 X-Captcha-Id；放进请求体会被 .strict() 拒掉），
    // 按该 id 对应的图片答案校验，忽略大小写，校验一次即消费。
    const captchaId = String(req.get('X-Captcha-Id') ?? '');
    if (!captchaId) {
        throw new ApiError(400, 10001, '图形验证码已失效，请点击图片刷新后重试');
    }
    if (!consumeCode(captchaStore, captchaId, body.captcha_code)) {
        throw new ApiError(400, 10001, '图形验证码错误或已过期');
    }

    await checkLoginLockout(body.account);

    const [rows] = await pool.query<RowDataPacket[]>(
        `SELECT id, phone, password_hash FROM sys_user 
     WHERE (phone = ? OR username = ?) AND status = 'ACTIVE'`,
        [body.account, body.account]
    );

    const valid = await verifyPasswordConstantTime(body.password, rows[0]?.password_hash);
    if (!rows.length || !valid) {
        await recordLoginFailure(body.account);
        throw new ApiError(400, 10001, '账号或密码错误');
    }

    await clearLoginLockout(body.account);
    const userId = String(rows[0].id), sessionId = randomUUID();
    const tokens = issueTokens(userId, sessionId);

    await write(req, res, async conn => {
        await conn.query('INSERT INTO api_session(session_id,user_id,expires_at) VALUES (?,?,DATE_ADD(UTC_TIMESTAMP(),INTERVAL 7 DAY))', [sessionId, userId]);
        await conn.query('UPDATE sys_user SET last_login_at=UTC_TIMESTAMP() WHERE id=?', [userId]);
        return { data: { ...tokens, user_id: userId, login_type: 'unified_account' } };
    }, false);
}));


api.get('/routes', run(async (req, res) => {
  const p = page(req.query, ['created_at','base_price_rmb','default_days'], { destination: text(100).optional() });
  if (!p.destination && p.page === 1 && p.size === 20 && p.sort === '-created_at') {
    reply(res, await getHotRoutes());
    return;
  }
  const where = `FROM travel_product WHERE status='ON_SALE'${p.destination ? ' AND destination=?' : ''}`;
  reply(res, await list(pool, `SELECT ${routeFields} ${where}`, `SELECT COUNT(*) total ${where}`, p.destination ? [p.destination] : [], p));
}));
api.get('/routes/:id', run(async (req, res) => {
  const [rows] = await pool.query<RowDataPacket[]>(`SELECT ${routeFields},description FROM travel_product WHERE id=? AND status='ON_SALE'`, [id.parse(req.params.id)]);
  if (!rows.length) throw new ApiError(404, 20016, '线路不存在');
  reply(res, rows[0]);
}));
api.get('/routes/:id/stock', run(async (req, res) => {
  const routeId=id.parse(req.params.id);
  const query=z.object({travel_date:travelDate}).strict().parse(req.query);
  res.setHeader('Cache-Control','no-store');
  const [routes]=await pool.query<RowDataPacket[]>(`SELECT id FROM travel_product WHERE id=? AND status='ON_SALE'`,[routeId]);
  if(!routes.length) throw new ApiError(404,20016,'线路不存在或已下架');
  const [rows]=await pool.query<RowDataPacket[]>(`SELECT total_seats,total_seats-locked_seats-sold_seats AS available_seats
    FROM route_stock WHERE route_id=? AND travel_date=?`,[routeId,query.travel_date]);
  const stock=rows[0] ?? {total_seats:0,available_seats:0};
  reply(res,{...stock,is_sellable:stock.available_seats>0});
}));
api.get('/spots', run(async (req, res) => {
  const p = page(req.query, ['created_at','name','rating'], { city_name: text(50).optional() });
  if (!p.city_name && p.page === 1 && p.size === 20 && p.sort === '-created_at') {
    reply(res, await getHotSpots());
    return;
  }
  const where = `FROM poi WHERE poi_type='ATTRACTION' AND status='ACTIVE'${p.city_name ? ' AND city_name=?' : ''}`;
  reply(res, await list(pool, `SELECT id,id AS spot_id,name,city_name,address,rating,opening_hours,cover_image_url,created_at ${where}`, `SELECT COUNT(*) total ${where}`, p.city_name ? [p.city_name] : [], p));
}));

// 基础字典（组员1 · 阶段一）：民族 / 出发城市 / 旅行风格 / 餐饮偏好 / 季节
// 公开接口，不需要登录——注册页和筛选器在未登录时也要用。
// 走 Redis 缓存（dict:{type}，1 小时），所以这里可以放心放开 Cache-Control。
api.get('/dict/:type', run(async (req, res) => {
  const type = String(req.params.type ?? '').trim();
  if (!isDictType(type)) throw new ApiError(400, 10001, '不支持的字典类型');
  res.setHeader('Cache-Control', 'public, max-age=3600');
  reply(res, await listDict(type));
}));

// 刷新令牌（组员4 补丁）：前端 401 时静默换票。
// 必须放在 authenticateJwt 之前——换票请求本身是匿名的（只带 refresh_token）。
api.post('/auth/refresh', run(async (req, res) => {
  const body = z.object({ refresh_token: z.string().min(20) }).strict().parse(req.body);
  await rateLimit(`refresh:${req.ip}`, 20);

  let payload: jwt.JwtPayload;
  try {
    payload = jwt.verify(body.refresh_token, secret(), {
      algorithms: ['HS256'], issuer: 'travel-agent', audience: 'travel-client'
    }) as jwt.JwtPayload;
  } catch {
    throw new ApiError(401, 20012, '刷新凭证已失效，请重新登录');
  }
  // typ 缺失说明这是一枚 access token，不能拿来换票
  if (payload.typ !== 'refresh' || !payload.sub || !payload.jti) {
    throw new ApiError(401, 20012, '刷新凭证无效');
  }

  const [rows] = await pool.query<RowDataPacket[]>(
    `SELECT 1 FROM api_session s JOIN sys_user u ON u.id = s.user_id
      WHERE s.session_id = ? AND s.user_id = ? AND s.is_revoked = 0
        AND s.expires_at > UTC_TIMESTAMP() AND u.status = 'ACTIVE'`,
    [payload.jti, payload.sub]
  );
  if (!rows.length) throw new ApiError(401, 20012, '登录已失效，请重新登录');

  // 滑动续期：会话再推后 30 分钟（不新增表）
  await pool.query(
    'UPDATE api_session SET expires_at = DATE_ADD(UTC_TIMESTAMP(), INTERVAL 7 DAY) WHERE session_id = ?',
    [payload.jti]
  );

  const subject = String(payload.sub), session = String(payload.jti);
  reply(res, {
    token: jwt.sign({}, secret(), { algorithm: 'HS256', subject, jwtid: session, expiresIn: '30m', issuer: 'travel-agent', audience: 'travel-client' }),
    refresh_token: jwt.sign({ typ: 'refresh' }, secret(), { algorithm: 'HS256', subject, jwtid: session, expiresIn: '7d', issuer: 'travel-agent', audience: 'travel-client' }),
    expires_in: 1800
  });
}));

// 智能体与 DeepSeek 大模型核心对话（游客与登录用户均可使用）
api.use('/ai', aiAgentRouter);

api.use(authenticateJwt);
api.use((req, res, next) => { res.setHeader('Cache-Control', 'no-store'); rateLimit(`user:${res.locals.user.id}`, 90).then(() => next(), next); });
api.use('/chat', chatRouter);
// RBAC 管理接口（角色/权限/当前用户），见 api/rbacRouter.ts
api.use(rbac);
// Web 端（B 端旅行社 + 平台方）扩展接口，见 agencyExtRouter.ts / platformRouter.ts
api.use(agencyExt);
api.use(platform);
api.post('/auth/logout', run(async (req, res) => {
  await write(req, res, async conn => {
    await conn.query('UPDATE api_session SET is_revoked=1 WHERE session_id=?', [res.locals.sessionId]);
    return { data: null };
  });
  // 阶段一：MySQL 里的会话已吊销，Redis 缓存也要立刻删掉，否则在 TTL 内仍能通过认证
  const token = bearerToken(req.headers.authorization);
  if (token) await dropCachedUser(token);
}));
api.get('/users/:id', run(async (req, res) => {
  const userId = id.parse(req.params.id);
  if (userId !== String(res.locals.user.id)) throw new ApiError(403, 20013, '无权访问该用户');
  const [rows] = await pool.query<RowDataPacket[]>(`SELECT ${userFields} FROM sys_user WHERE id=?`, [userId]);
  const {phone, ...user} = rows[0]; reply(res, { ...user, mobile: maskMobile(phone) });
}));
api.put('/users/:id', (req, res, next) => {
  const userId = id.parse(req.params.id);
  if (userId === String(res.locals.user.id)) { next(); return; }
  requirePermission('system:user:update')(req, res, next);
}, run(async (req, res) => {
  const userId = id.parse(req.params.id);
  const body = z.object({ nickname: text(50), avatar_url: z.string().url().max(512).nullable(), default_departure_city: text(50).nullable() }).strict().parse(req.body);
  await write(req, res, async conn => {
    await conn.query('UPDATE sys_user SET nickname=?,avatar_url=?,default_departure_city=? WHERE id=?', [body.nickname,body.avatar_url,body.default_departure_city,userId]);
    return { data: { user_id: userId, ...body } };
  });
}));

const planInput = z.object({ destination: text(50), start_date: utc, end_date: utc,
  budget: z.string().regex(/^\d{1,9}(\.\d{1,2})?(-\d{1,9}(\.\d{1,2})?)?$/).optional(), tags: z.array(text(30)).max(20).optional(), prompt: text(2000).optional()
}).strict().superRefine((v, ctx) => {
  const days = (Date.parse(v.end_date) - Date.parse(v.start_date)) / 86400000;
  if (days < 0 || days >= 30 || !Number.isInteger(days)) ctx.addIssue({ code:'custom', message:'行程必须为1至30天，起止时间应一致' });
  if (v.budget) { const b=v.budget.split('-').map(Number); if (b.some(n=>n<=0) || (b.length===2 && b[0]>b[1])) ctx.addIssue({code:'custom',message:'预算范围错误'}); }
});
async function ownedPlan(conn: typeof pool | PoolConnection, planId: unknown, userId: string, lock=false) {
  const no = z.string().regex(/^[0-9A-HJKMNP-TV-Z]{26}$/).parse(planId);
  const [rows] = await conn.query<RowDataPacket[]>(`SELECT * FROM itinerary WHERE itinerary_no=? AND user_id=? AND is_deleted=0${lock?' FOR UPDATE':''}`, [no,userId]);
  if (!rows.length) throw new ApiError(404,20016,'行程不存在');
  return rows[0];
}
async function planDetail(conn: typeof pool | PoolConnection, row: RowDataPacket) {
  const [versions] = await conn.query<RowDataPacket[]>('SELECT snapshot FROM itinerary_version WHERE itinerary_id=? AND version=?', [row.id,row.version]);
  const value = versions[0]?.snapshot;
  const snapshot = typeof value === 'string' ? JSON.parse(value) : value;
  return { ...snapshot, plan_id: row.itinerary_no, version: row.version, status: row.status, is_estimated: Boolean(row.is_estimated) };
}
function internalPlan(value: any): any {
  if (Array.isArray(value)) return value.map(internalPlan);
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k,v]) =>
    [k.replace(/_([a-z])/g, (_match, c) => c.toUpperCase()), internalPlan(v)]));
  return value;
}
api.post('/plans', requirePermission('itinerary:plan:add'), run(async (req,res) => {
  const body = planInput.parse(req.body);
  await write(req,res,async conn => {
    const preference = await planner.extractPreferenceFromText(body.prompt ?? body.destination);
    preference.destinationCities=[body.destination];
    preference.daysCount=Math.round((Date.parse(body.end_date)-Date.parse(body.start_date))/86400000)+1;
    preference.nightsCount=preference.daysCount-1;
    preference.budgetTotalRmb=body.budget ? Number(body.budget.split('-').at(-1)) : 5000;
    preference.travelStyle=body.tags?.join('、') || '休闲';
    const plan=await planner.generatePlan(preference);
    plan.itineraryId=generateUlid();
    plan.days.forEach((day,i)=>{day.dateString=new Date(Date.parse(body.start_date)+i*86400000).toISOString();});
    // S1：工具层有没有降级决定 is_estimated —— 有真数据时不加"约"，降级时必须加
    const estimated = plan.isEstimated !== false;
    const snapshot = { ...serialize(plan), plan_id:plan.itineraryId, start_date:body.start_date, end_date:body.end_date, is_estimated:estimated };
    await conn.query(`INSERT INTO itinerary(itinerary_no,user_id,title,summary,status,days_count,nights_count,start_date,end_date,total_budget_rmb,is_estimated)
      VALUES (?,?,?,?,'PENDING_CONFIRM',?,?,?,?,?,?)`, [plan.itineraryId,res.locals.user.id,plan.planTitle,plan.summaryDescription,preference.daysCount,preference.nightsCount,body.start_date.slice(0,10),body.end_date.slice(0,10),String(preference.budgetTotalRmb),estimated?1:0]);
    await conn.query(`INSERT INTO itinerary_version(itinerary_id,version,change_type,snapshot,created_by)
      SELECT id,1,'GENERATE',?,user_id FROM itinerary WHERE itinerary_no=?`, [JSON.stringify(snapshot),plan.itineraryId]);
    return { data:{ ...snapshot, version:1, status:'PENDING_CONFIRM' }, status:201 };
  });
}));
api.get('/plans', requirePermission('itinerary:plan:query'), run(async(req,res)=>{
  const p=page(req.query,['created_at','title'],{status:z.enum(['DRAFT','PLANNING','PENDING_CONFIRM','OPTIMIZING','CONFIRMED','EXPORTED','ARCHIVED']).optional()});
  const where=`FROM itinerary WHERE user_id=? AND is_deleted=0${p.status?' AND status=?':''}`;
  reply(res,await list(pool,`SELECT ${planFields} ${where}`,`SELECT COUNT(*) total ${where}`,[res.locals.user.id,...(p.status?[p.status]:[])],p));
}));
api.get('/plans/:id', requirePermission('itinerary:plan:query'), run(async(req,res)=>{ reply(res,await planDetail(pool,await ownedPlan(pool,req.params.id,res.locals.user.id))); }));
api.patch('/plans/:id', requirePermission('itinerary:plan:update'), run(async(req,res)=>{
  const body=z.object({title:text(100).optional(),instruction:text(500).optional()}).strict().refine(v=>v.title||v.instruction).parse(req.body);
  await write(req,res,async conn=>{
    const row=await ownedPlan(conn,req.params.id,res.locals.user.id,true);
    if (!['DRAFT','PENDING_CONFIRM'].includes(row.status)) throw new ApiError(409,20011,'当前行程状态不允许修改');
    const detail=await planDetail(conn,row);
    const updated = body.instruction ? await planner.optimizeItinerary(internalPlan(detail), body.instruction) : internalPlan(detail);
    const snapshot={...serialize(updated),plan_title:body.title ?? updated.planTitle,version:row.version+1};
    await conn.query('UPDATE itinerary SET title=?,summary=?,version=version+1 WHERE id=?',[snapshot.plan_title.slice(0,100),String(snapshot.summary_description??'').slice(0,500),row.id]);
    await conn.query(`INSERT INTO itinerary_version(itinerary_id,version,change_type,adjustment_instruction,snapshot,created_by) VALUES (?,?,'OPTIMIZE',?,?,?)`,[row.id,row.version+1,body.instruction??null,JSON.stringify(snapshot),res.locals.user.id]);
    return {data:snapshot};
  });
}));
api.delete('/plans/:id', requirePermission('itinerary:plan:delete'), run(async(req,res)=>{
  z.string().regex(/^[0-9A-HJKMNP-TV-Z]{26}$/).parse(req.params.id);
  await pool.query('UPDATE itinerary SET is_deleted=1 WHERE itinerary_no=? AND user_id=?',[req.params.id,res.locals.user.id]);
  res.status(204).end();
}));
api.post('/orders', requirePermission('order:add'), run(async(req,res)=>{
  const body=z.object({route_id:id,travel_date:travelDate,people_count:z.number().int().min(1).max(100),contact_mobile:mobile}).strict().parse(req.body);
  await write(req,res,async conn=>{
    const [routes]=await conn.query<RowDataPacket[]>('SELECT id,base_price_rmb FROM travel_product WHERE id=? AND status=\'ON_SALE\' FOR UPDATE',[body.route_id]);
    if(!routes.length) throw new ApiError(404,20016,'线路不存在或已下架');
    const cents=BigInt(String(routes[0].base_price_rmb).replace('.',''))*BigInt(body.people_count);
    if(cents>999999999999n) throw new ApiError(400,10002,'订单金额超出允许范围');
    await lockSeats(conn,body.route_id,body.travel_date,body.people_count);
    const orderNo=generateUlid();
    // MySQL DECIMAL arithmetic retains cents exactly.
    await conn.query(`INSERT INTO tour_order(order_no,user_id,product_id,traveler_count,total_amount,contact_phone,travel_date,is_stock_locked,expires_at) VALUES (?,?,?,?,CAST(? AS DECIMAL(12,2))*?,?,?,1,DATE_ADD(UTC_TIMESTAMP(),INTERVAL 15 MINUTE))`,[orderNo,res.locals.user.id,body.route_id,body.people_count,routes[0].base_price_rmb,body.people_count,body.contact_mobile,body.travel_date]);
    const [rows]=await conn.query<RowDataPacket[]>(`SELECT ${orderFields} FROM tour_order WHERE order_no=?`,[orderNo]);
    return {data:rows[0],status:201};
  });
}));
api.get('/orders', requirePermission('order:query'), run(async(req,res)=>{
  const p=page(req.query,['created_at','total_amount'],{status:z.enum(['CREATED','PAID','CANCELED','COMPLETED','REFUNDED']).optional()});
  const status=({CREATED:'PENDING',CANCELED:'CANCELLED'} as Record<string,string>)[p.status]??p.status;
  const where=`FROM tour_order WHERE user_id=?${status?' AND status=?':''}`;
  reply(res,await list(pool,`SELECT ${orderFields} ${where}`,`SELECT COUNT(*) total ${where}`,[res.locals.user.id,...(status?[status]:[])],p));
}));
api.get('/orders/:id', requirePermission('order:query'), run(async(req,res)=>{
  const [rows]=await pool.query<RowDataPacket[]>(`SELECT ${orderFields},contact_phone,paid_at,cancelled_at,refunded_at,refund_reason FROM tour_order WHERE id=? AND user_id=?`,[id.parse(req.params.id),res.locals.user.id]);
  if(!rows.length) throw new ApiError(404,20016,'订单不存在');
  const {contact_phone,...order}=rows[0]; reply(res,{...order,contact_mobile:maskMobile(contact_phone)});
}));
api.post('/orders/:id/cancel',run(async(req,res)=>{
  const orderId=id.parse(req.params.id); z.object({}).strict().parse(req.body);
  await write(req,res,async conn=>{
    const [rows]=await conn.query<RowDataPacket[]>('SELECT * FROM tour_order WHERE id=? AND user_id=? FOR UPDATE',[orderId,res.locals.user.id]);
    if(!rows.length) throw new ApiError(404,20016,'订单不存在');
    if(rows[0].status!=='PENDING') throw new ApiError(409,20011,'订单当前状态不允许取消');
    await releaseSeats(conn,rows[0]);
    await conn.query(`UPDATE tour_order SET status='CANCELLED',cancelled_at=UTC_TIMESTAMP(),is_stock_locked=0 WHERE id=?`,[orderId]);
    return {data:{order_id:orderId,status:'CANCELED'}};
  });
}));

/* ------------------------------------------------------------------ *
 * S1 / 组员1：支付闭环（A1）
 *
 *  POST /orders/:id/pay    PENDING → PAID，只允许一次；重复点击走幂等重放
 *  POST /orders/:id/refund PAID/CONFIRMED/COMPLETED → REFUNDED，写 refund_reason
 *
 * 四道保险，缺一不可：
 *   1. 外层 write() 用 Idempotency-Key 重放整个响应 —— 同一次点击两次，第二次不碰业务表；
 *   2. 事务内 SELECT ... FOR UPDATE 锁订单行 —— 并发两次点击被串行化；
 *   3. payment_record.order_id 唯一 —— 即使绕过前两层，DB 也插不进第二条流水；
 *   4. orderState 的纯函数状态机 —— 拒绝跳级（CANCELLED/REFUNDED 不能再付）。
 * ------------------------------------------------------------------ */
const paymentChannels = ['WECHAT', 'ALIPAY', 'BALANCE'] as const;

api.post('/orders/:id/pay', requirePermission('order:query'), run(async(req,res)=>{
  const orderId=id.parse(req.params.id);
  const body=z.object({channel:z.enum(paymentChannels).default('WECHAT')}).strict().parse(req.body ?? {});
  // 幂等键既是 api_idempotency 的 scope，也是 payment_record 的审计字段
  const idempotencyKey=z.string().min(8).max(128).parse(req.get('Idempotency-Key'));
  await write(req,res,async conn=>{
    const [rows]=await conn.query<RowDataPacket[]>(
      `SELECT *,expires_at<=UTC_TIMESTAMP() AS is_expired FROM tour_order WHERE id=? AND user_id=? FOR UPDATE`,
      [orderId,res.locals.user.id]
    );
    if(!rows.length) throw new ApiError(404,20016,'订单不存在');
    const order=rows[0];
    // 注意：连接池 bigNumberStrings=true，SQL 比较表达式会以字符串返回（"0"/"1"），
      // 直接 Boolean("0") 会得到 true，导致支付被误判超时。必须显式转数字。
      const decision=decidePay(order.status,Number(order.is_expired)===1);

    // 重放：订单已是已支付族状态，返回既有流水，不再写库（连点两次只留一行）
    if(decision==='REPLAY'){
      const [payments]=await conn.query<RowDataPacket[]>(
        'SELECT id,channel,trade_no,paid_at,amount,status FROM payment_record WHERE order_id=?',[orderId]
      );
      const payment=payments[0];
      return {data:{
        order_id:orderId,order_no:order.order_no,status:PAID_STATUS,
        amount:normalizeAmount(order.total_amount),
        channel:payment?.channel ?? body.channel,
        trade_no:String(payment?.trade_no ?? ''),
        paid_at:payment?.paid_at ?? order.paid_at ?? null,
        payment_id:payment?.id ?? null,replayed:true
      }};
    }
    if(decision==='REJECT'){
      throw new ApiError(409,20011,order.status==='PENDING'
        ? '订单已超过 15 分钟支付时限，请重新下单'
        : '订单当前状态不允许支付');
    }

    // PENDING：锁定名额转已售 → 写支付流水 → 订单置 PAID，三步同一事务，任一失败全回滚
    await releaseSeats(conn,order,true);
    const tradeNo=`PAY-${generateUlid()}`;
    await conn.query(
      `INSERT INTO payment_record(order_id,order_no,user_id,channel,amount,status,idempotency_key,trade_no,paid_at)
       VALUES (?,?,?,?,CAST(? AS DECIMAL(12,2)),'PAID',?,?,UTC_TIMESTAMP())`,
      [orderId,order.order_no,res.locals.user.id,body.channel,normalizeAmount(order.total_amount),idempotencyKey,tradeNo]
    );
    await conn.query(`UPDATE tour_order SET status='PAID',paid_at=UTC_TIMESTAMP(),is_stock_locked=0 WHERE id=?`,[orderId]);
    const [payments]=await conn.query<RowDataPacket[]>(
      'SELECT id,paid_at FROM payment_record WHERE order_id=?',[orderId]
    );
    const payment=payments[0] ?? {};
    return {data:{
      order_id:orderId,order_no:order.order_no,status:PAID_STATUS,
      amount:normalizeAmount(order.total_amount),channel:body.channel,
      trade_no:tradeNo,paid_at:payment.paid_at ?? null,
      payment_id:payment.id ?? null,replayed:false
    }};
  });
}));

api.post('/orders/:id/refund', requirePermission('order:query'), run(async(req,res)=>{
  const orderId=id.parse(req.params.id);
  const body=z.object({refund_reason:text(255)}).strict().parse(req.body ?? {});
  await write(req,res,async conn=>{
    const [rows]=await conn.query<RowDataPacket[]>('SELECT * FROM tour_order WHERE id=? AND user_id=? FOR UPDATE',[orderId,res.locals.user.id]);
    if(!rows.length) throw new ApiError(404,20016,'订单不存在');
    const order=rows[0];
    const decision=decideRefund(order.status);

    // 已退款：重放既有结果（退款按钮连点两次也只退一次）
    if(decision==='REPLAY'){
      const [payments]=await conn.query<RowDataPacket[]>(
        'SELECT id,refunded_at,refund_reason,amount FROM payment_record WHERE order_id=?',[orderId]
      );
      const payment=payments[0];
      return {data:{
        order_id:orderId,status:REFUND_STATUS,
        amount:normalizeAmount(order.total_amount),
        refund_reason:payment?.refund_reason ?? order.refund_reason ?? null,
        refunded_at:payment?.refunded_at ?? order.refunded_at ?? null,
        replayed:true
      }};
    }
    if(decision==='REJECT'){
      throw new ApiError(409,20011,'订单当前状态不允许退款（只有已支付订单可退）');
    }

    await restoreSoldSeats(conn,order);
    await conn.query(
      `UPDATE tour_order SET status='REFUNDED',refunded_at=UTC_TIMESTAMP(),refund_reason=? WHERE id=?`,
      [body.refund_reason,orderId]
    );
    await conn.query(
      `UPDATE payment_record SET status='REFUNDED',refunded_at=UTC_TIMESTAMP(),refund_reason=? WHERE order_id=?`,
      [body.refund_reason,orderId]
    );
    const [payments]=await conn.query<RowDataPacket[]>(
      'SELECT id,refunded_at FROM payment_record WHERE order_id=?',[orderId]
    );
    const payment=payments[0] ?? {};
    return {data:{
      order_id:orderId,status:REFUND_STATUS,
      amount:normalizeAmount(order.total_amount),
      refund_reason:body.refund_reason,
      refunded_at:payment.refunded_at ?? null,
      replayed:false
    }};
  });
}));

/**
 * S1 / 组员1：行程导出落库（A6）
 * POST /itineraries/:id/export
 * body: { format: 'WECHAT_LONG_TEXT' | 'PRINT' }，默认微信长文
 *
 * 与 archive_routes/itineraryRouter.ts 的导出共用 exportFormatter：
 *   - 内容从 DB 里的最新版本快照生成（不信任前端传的字符串，避免"导出内容与方案不一致"）；
 *   - 同一份文本写 export_record（user_id 取当前登录人，历史默认值 2 已废弃）；
 *   - 返回可下载/可打印的文本 + 记录 ID，前端据此做「复制 / 下载.md / 打印版」。
 */
api.post('/itineraries/:id/export', requirePermission('itinerary:plan:export'), run(async(req,res)=>{
  const planNo=z.string().regex(/^[0-9A-HJKMNP-TV-Z]{26}$/).parse(req.params.id);
  const body=z.object({format:z.enum(['WECHAT_LONG_TEXT','PRINT']).default('WECHAT_LONG_TEXT')}).strict().parse(req.body ?? {});
  const row=await ownedPlan(pool,planNo,res.locals.user.id);
  const detail=await planDetail(pool,row);
  const itinerary=internalPlan(detail) as TravelPlanItinerary;
  const content=buildExportContent(itinerary,body.format);
  const recordId=await saveExportRecord(planNo,body.format,content,Number(res.locals.user.id));
  reply(res,{
    export_record_id:String(recordId),
    plan_id:planNo,
    format:body.format,
    formatted_content:content
  });
}));
api.post('/spots/:id/comments', requirePermission('comment:add'), run(async(req,res)=>{
  const spotId=id.parse(req.params.id);
  const body=z.object({content:text(2000),rating:z.number().int().min(1).max(5)}).strict().parse(req.body);
  await write(req,res,async conn=>{
    const [spots]=await conn.query<RowDataPacket[]>(`SELECT id FROM poi WHERE id=? AND poi_type='ATTRACTION' AND status='ACTIVE'`,[spotId]);
    if(!spots.length) throw new ApiError(404,20016,'景点不存在');
    await conn.query('INSERT INTO spot_comment(spot_id,user_id,content,rating) VALUES (?,?,?,?)',[spotId,res.locals.user.id,body.content,body.rating]);
    const [rows]=await conn.query<RowDataPacket[]>('SELECT CAST(LAST_INSERT_ID() AS CHAR) AS comment_id');
    return {data:{...rows[0],spot_id:spotId,...body},status:201};
  });
}));

// 管理端统一由 RBAC 权限码守卫：不再硬编码角色判断，权限来源改为 sys_user_role → sys_role_permission
// 数据级隔离（agency_id）仍由各 handler 自行按 res.locals.user.agency_id 收口
api.get('/admin/routes', requirePermission('route:line:query'), run(async(req,res)=>{
  const p=page(req.query,['created_at','base_price_rmb','conversion_rate'],{
    keyword:z.string().max(100).optional(),
    status:z.enum(['DRAFT','ON_SALE','OFF_SALE']).optional()
  });
  const conds=['agency_id=?']; const params:any[]=[res.locals.user.agency_id];
  if(p.keyword){conds.push('(title LIKE ? OR product_no LIKE ?)');params.push(`%${p.keyword}%`,`%${p.keyword}%`);}
  if(p.status){conds.push('status=?');params.push(p.status);}
  const where='WHERE '+conds.join(' AND ');
  const fields=`${routeFields},visitor_count,plans_generated_count,order_count,conversion_rate,audit_status,audit_remark`;
  reply(res,await list(pool,`SELECT ${fields} FROM travel_product ${where}`,`SELECT COUNT(*) total FROM travel_product ${where}`,params,p));
}));
api.post('/admin/routes', requirePermission('route:line:add'), run(async(req,res)=>{
  const body=z.object({title:text(100),destination:text(100),default_days:z.number().int().min(1).max(30),style_tag:text(30),base_price_rmb:money}).strict().parse(req.body);
  await write(req,res,async conn=>{
    const no=generateUlid();
    await conn.query(`INSERT INTO travel_product(product_no,agency_id,title,destination,default_days,style_tag,base_price_rmb,status,created_by) VALUES (?,?,?,?,?,?,?,'ON_SALE',?)`,[no,res.locals.user.agency_id,body.title,body.destination,body.default_days,body.style_tag,body.base_price_rmb,res.locals.user.id]);
    const [rows]=await conn.query<RowDataPacket[]>(`SELECT ${routeFields} FROM travel_product WHERE product_no=?`,[no]);
    await conn.query(
      `INSERT INTO sys_audit_log
        (actor_id, action, resource_type, resource_id, request_method, request_path, after_data, trace_id)
       VALUES (?, 'CREATE', 'ROUTE', ?, ?, ?, ?, ?)`,
      [res.locals.user.id, String(rows[0].id), req.method, req.originalUrl, JSON.stringify(rows[0]), res.locals.traceId]
    );
    // S3 双写：与线路 INSERT 同事务写 outbox，ES 同步 worker 会在秒级内建索引
    // 注意：payload 必须按"全量 rebuild 的字段口径"取（含 agency_id/description），
    // 否则增量文档会比全量文档少字段——机构隔离搜索会因 agency_id 为空而看不到新线路。
    const [docRows] = await conn.query<RowDataPacket[]>(SEARCH_PAYLOAD_FIELDS, [rows[0].id]);
    await enqueueSearchSync(conn, 'route', String(rows[0].id), 'UPSERT', routeRowToPayload(docRows[0]), res.locals.traceId);
    return {data:rows[0],status:201};
  });
  await cacheDel('routes:hot');
}));
api.patch('/admin/routes/:id', requirePermission('route:line:update'), run(async(req,res)=>{
  const routeId=id.parse(req.params.id);
  const body=z.object({
    title:text(100).optional(),
    destination:text(100).optional(),
    default_days:z.number().int().min(1).max(30).optional(),
    style_tag:text(30).nullable().optional(),
    base_price_rmb:money.optional(),
    description:z.string().max(5000).nullable().optional(),
    status:z.enum(['DRAFT','ON_SALE','OFF_SALE']).optional()
  }).strict().refine(value=>Object.keys(value).length>0,'至少提供一个待修改字段').parse(req.body);
  await write(req,res,async conn=>{
    const [existing]=await conn.query<RowDataPacket[]>(
      'SELECT * FROM travel_product WHERE id=? AND agency_id=? FOR UPDATE',
      [routeId,res.locals.user.agency_id]
    );
    if(!existing.length) throw new ApiError(404,20016,'线路不存在');

    const columns:Record<string,string> = {
      title:'title',
      destination:'destination',
      default_days:'default_days',
      style_tag:'style_tag',
      base_price_rmb:'base_price_rmb',
      description:'description',
      status:'status'
    };
    const updates=Object.entries(body);
    await conn.query(
      `UPDATE travel_product SET ${updates.map(([field])=>`${columns[field]}=?`).join(',')} WHERE id=? AND agency_id=?`,
      [...updates.map(([,value])=>value),routeId,res.locals.user.agency_id]
    );
    const [updated]=await conn.query<RowDataPacket[]>(
      `SELECT ${routeFields} FROM travel_product WHERE id=? AND agency_id=?`,
      [routeId,res.locals.user.agency_id]
    );
    await conn.query(
      `INSERT INTO sys_audit_log
        (actor_id, action, resource_type, resource_id, request_method, request_path, before_data, after_data, trace_id)
       VALUES (?, 'UPDATE', 'ROUTE', ?, ?, ?, ?, ?, ?)`,
      [res.locals.user.id, routeId, req.method, req.originalUrl, JSON.stringify(existing[0]), JSON.stringify(updated[0]), res.locals.traceId]
    );
    // S3 双写：状态/标题/价格任何变更都要反映到 ES（同样按全量字段口径取快照）
    const [docRows] = await conn.query<RowDataPacket[]>(SEARCH_PAYLOAD_FIELDS, [routeId]);
    await enqueueSearchSync(conn, 'route', routeId, 'UPSERT', routeRowToPayload(docRows[0]), res.locals.traceId);
    return {data:updated[0]};
  });
  await cacheDel('routes:hot');
}));
api.get('/admin/orders', requirePermission('order:manage:query'), run(async(req,res)=>{
  const p=page(req.query,['created_at','total_amount'],{status:z.enum(['CREATED','PAID','CANCELED','COMPLETED','REFUNDED']).optional()});
  const status=({CREATED:'PENDING',CANCELED:'CANCELLED'} as Record<string,string>)[p.status]??p.status;
  const where=`FROM tour_order WHERE product_id IN (SELECT id FROM travel_product WHERE agency_id=?)${status?' AND status=?':''}`;
  const result=await list(
    pool,
    `SELECT ${orderFields},contact_phone ${where}`,
    `SELECT COUNT(*) AS total ${where}`,
    [res.locals.user.agency_id,...(status?[status]:[])],
    p
  );
  reply(res,{
    ...result,
    list:result.list.map(row=>{
      const {contact_phone,...order}=row;
      return {...order,contact_mobile:maskMobile(contact_phone)};
    })
  });
}));
api.get('/admin/analytics', requirePermission('order:manage:query'), run(async(req,res)=>{
  const agencyId=res.locals.user.agency_id;
  const [orderRows]=await pool.query<RowDataPacket[]>(
    `SELECT COUNT(*) AS order_count,
            COALESCE(SUM(status='PAID'),0) AS paid_order_count,
            COALESCE(SUM(status='CANCELLED'),0) AS canceled_order_count,
            COALESCE(SUM(CASE WHEN status IN ('PAID','COMPLETED') THEN total_amount ELSE 0 END),0) AS revenue_rmb
       FROM tour_order
      WHERE product_id IN (SELECT id FROM travel_product WHERE agency_id=?)`,
    [agencyId]
  );
  const [routeRows]=await pool.query<RowDataPacket[]>(
    `SELECT COUNT(*) AS route_count,
            COALESCE(SUM(status='ON_SALE'),0) AS on_sale_route_count,
            COALESCE(SUM(visitor_count),0) AS visitor_count,
            COALESCE(SUM(plans_generated_count),0) AS plans_generated_count
       FROM travel_product WHERE agency_id=?`,
    [agencyId]
  );
  const [todayRows]=await pool.query<RowDataPacket[]>(
    `SELECT COALESCE(SUM(DATE(created_at)=CURRENT_DATE()),0) AS today_order_count
       FROM tour_order
      WHERE product_id IN (SELECT id FROM travel_product WHERE agency_id=?)`,
    [agencyId]
  );
  reply(res,{...orderRows[0],...routeRows[0],...todayRows[0]});
}));
