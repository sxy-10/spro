import { Router } from 'express';
import type { PoolConnection, ResultSetHeader, RowDataPacket } from 'mysql2/promise';
import { z } from 'zod';
import { requirePermission } from '../auth/rbac.js';
import { pool } from '../db/connection.js';
import { ApiError, id, reply, run, write } from './core.js';

export const userCenterRouter = Router();
export const publicUserCenterRouter = Router();

const favoriteInput = z.discriminatedUnion('target_type', [
  z.object({target_type:z.literal('ITINERARY'),target_id:z.union([id,z.string().regex(/^[0-9A-HJKMNP-TV-Z]{26}$/i)])}).strict(),
  z.object({target_type:z.enum(['POI','PRODUCT']),target_id:id}).strict()
]);
const topicType = z.enum(['PRODUCT', 'CITY', 'SECKILL', 'POI']);
const pagination = z.object({
  page: z.coerce.number().int().min(1).max(10000).default(1),
  size: z.coerce.number().int().min(1).max(100).default(30)
});
const favoriteFields = `CAST(f.id AS CHAR) AS id, f.target_type, CAST(f.target_id AS CHAR) AS target_id,
  f.is_public, f.created_at, COALESCE(p.title, poi.name, i.title, '内容已下架') AS title,
  COALESCE(p.destination, poi.city_name, i.summary) AS subtitle,
  COALESCE(p.cover_image_url, poi.cover_image_url) AS cover`;
const favoriteJoins = `
  LEFT JOIN travel_product p ON f.target_type='PRODUCT' AND p.id=f.target_id
  LEFT JOIN poi ON f.target_type='POI' AND poi.id=f.target_id
  LEFT JOIN itinerary i ON f.target_type='ITINERARY' AND i.id=f.target_id AND i.user_id=f.user_id`;

const mapPlaceInput = z.object({
  amap_id:z.string().regex(/^[A-Za-z0-9_-]{3,64}$/),
  name:z.string().trim().min(1).max(100),
  city:z.string().trim().max(50),
  address:z.string().trim().max(255).optional(),
  longitude:z.number().min(-180).max(180),
  latitude:z.number().min(-90).max(90)
}).strict();

for (const action of ['favorite','subscribe'] as const) {
  userCenterRouter.post(`/map-places/${action}`,
    requirePermission(action==='favorite' ? 'favorite:add' : 'subscription:add'),
    run(async (req,res)=>{
      const place=mapPlaceInput.parse(req.body);
      await write(req,res,async conn=>{
        const [registered]=await conn.query<ResultSetHeader>(`
          INSERT INTO poi (poi_type,name,city_name,address,latitude,longitude,source_poi_id,data_source,is_estimated)
          VALUES ('ATTRACTION',?,?,?,?,?,?,'AMAP',0)
          ON DUPLICATE KEY UPDATE id=LAST_INSERT_ID(id)`,
        [place.name,place.city,place.address || null,place.latitude,place.longitude,place.amap_id]);
        const [matches]=await conn.query<RowDataPacket[]>(
          "SELECT CAST(id AS CHAR) AS id FROM poi WHERE id=? AND status='ACTIVE'",[registered.insertId]);
        const placeId=matches[0]?.id;
        if (!placeId) throw new ApiError(404,20016,'该地点暂不可用');
        const userId=res.locals.user.id;
        if (action==='favorite') {
          await conn.query(`INSERT INTO user_favorite(user_id,target_type,target_id) VALUES (?,'POI',?)
            ON DUPLICATE KEY UPDATE id=id`,[userId,placeId]);
        } else {
          await conn.query(`INSERT INTO user_subscription(user_id,topic_type,target_id) VALUES (?,'POI',?)
            ON DUPLICATE KEY UPDATE enabled=1,deleted_at=NULL`,[userId,placeId]);
        }
        return {data:{place_id:placeId}};
      });
    }));
}

userCenterRouter.get('/favorites', requirePermission('favorite:query'), run(async (req, res) => {
  const {page, size} = pagination.parse(req.query);
  const [rows] = await pool.query<RowDataPacket[]>(
    `SELECT ${favoriteFields} FROM user_favorite f ${favoriteJoins}
     WHERE f.user_id=? ORDER BY f.created_at DESC,f.id DESC LIMIT ? OFFSET ?`,
    [res.locals.user.id, size, (page - 1) * size]
  );
  reply(res, rows);
}));

userCenterRouter.post('/favorites', requirePermission('favorite:add'), run(async (req, res) => {
  const input = favoriteInput.parse(req.body);
  const userId = res.locals.user.id;
  await write(req, res, async conn => {
    const lookup = {
      PRODUCT: ["SELECT id FROM travel_product WHERE id=? AND status='ON_SALE'", [input.target_id]],
      POI: ["SELECT id FROM poi WHERE id=? AND status='ACTIVE'", [input.target_id]],
      ITINERARY: [
        input.target_id.length===26 ? 'SELECT id FROM itinerary WHERE itinerary_no=? AND user_id=?'
          : 'SELECT id FROM itinerary WHERE id=? AND user_id=?',
        [input.target_id, userId]
      ]
    } as const;
    const [sql, params] = lookup[input.target_type];
    const [targets] = await conn.query<RowDataPacket[]>(sql, [...params]);
    if (!targets.length) throw new ApiError(404, 20016, '收藏对象不存在');
    const [saved] = await conn.query<ResultSetHeader>(
      `INSERT INTO user_favorite(user_id,target_type,target_id) VALUES (?,?,?)
       ON DUPLICATE KEY UPDATE id=LAST_INSERT_ID(id)`, [userId, input.target_type, targets[0].id]);
    return {data: {id: String(saved.insertId)}};
  });
}));

userCenterRouter.patch('/favorites/:id', requirePermission('favorite:update'), run(async (req, res) => {
  const favoriteId = id.parse(req.params.id);
  const {is_public} = z.object({is_public: z.boolean()}).strict().parse(req.body);
  await write(req, res, async conn => {
    const [rows] = await conn.query<RowDataPacket[]>(
      'SELECT target_type FROM user_favorite WHERE id=? AND user_id=? FOR UPDATE', [favoriteId, res.locals.user.id]);
    if (!rows.length) throw new ApiError(404, 20016, '收藏不存在');
    if (is_public && rows[0].target_type === 'ITINERARY') throw new ApiError(409, 20015, '私人行程不能公开');
    await conn.query('UPDATE user_favorite SET is_public=? WHERE id=?', [is_public, favoriteId]);
    return {data: {is_public}};
  });
}));

userCenterRouter.delete('/favorites/:id', requirePermission('favorite:delete'), run(async (req, res) => {
  const favoriteId = id.parse(req.params.id);
  await write(req, res, async conn => {
    await conn.query('DELETE FROM user_favorite WHERE id=? AND user_id=?', [favoriteId, res.locals.user.id]);
    return {data: {id: favoriteId}};
  });
}));

publicUserCenterRouter.get('/explore/collections', run(async (req, res) => {
  const {page, size} = pagination.parse(req.query);
  const [rows] = await pool.query<RowDataPacket[]>(`
    SELECT CAST(u.id AS CHAR) AS id, COALESCE(NULLIF(u.nickname,''),'旅行者') AS nickname,
           COUNT(*) AS item_count, MIN(COALESCE(p.cover_image_url,poi.cover_image_url)) AS cover,
           GROUP_CONCAT(DISTINCT COALESCE(p.title,poi.name) SEPARATOR '、') AS items,
           JSON_ARRAYAGG(JSON_OBJECT('id', CAST(f.target_id AS CHAR), 'type', f.target_type,
             'title', COALESCE(p.title,poi.name), 'city', poi.city_name)) AS entries
      FROM user_favorite f JOIN sys_user u ON u.id=f.user_id ${favoriteJoins}
     WHERE f.is_public=1 AND u.status='ACTIVE' AND (p.status='ON_SALE' OR poi.status='ACTIVE')
     GROUP BY u.id,u.nickname ORDER BY MAX(f.created_at) DESC,u.id DESC LIMIT ? OFFSET ?`,
  [size, (page - 1) * size]);
  reply(res, rows.map(row=>({...row,entries:typeof row.entries==='string' ? JSON.parse(row.entries) : row.entries})));
}));

publicUserCenterRouter.get('/explore/places', run(async (req, res) => {
  const {page,size}=pagination.parse(req.query);
  const [rows]=await pool.query<RowDataPacket[]>(`
    SELECT CAST(id AS CHAR) AS id,name,city_name,poi_type,address,longitude,latitude
      FROM poi WHERE status='ACTIVE' ORDER BY city_name,id LIMIT ? OFFSET ?`,[size,(page-1)*size]);
  reply(res,rows);
}));

userCenterRouter.get('/footprints', requirePermission('footprint:query'), run(async (req, res) => {
  const {page,size} = pagination.parse(req.query);
  const [rows] = await pool.query<RowDataPacket[]>(
    `SELECT CAST(id AS CHAR) AS id,city,province,note,visited_at FROM user_footprint
      WHERE user_id=? AND deleted_at IS NULL ORDER BY visited_at DESC,id DESC LIMIT ? OFFSET ?`,
    [res.locals.user.id,size,(page-1)*size]);
  reply(res, rows);
}));

userCenterRouter.post('/footprints', requirePermission('footprint:add'), run(async (req, res) => {
  const input = z.object({
    city:z.string().trim().min(1).max(50), province:z.string().trim().max(50).optional(),
    note:z.string().trim().max(500).optional(), visited_at:z.string().datetime({offset:true}).optional()
  }).strict().parse(req.body);
  await write(req,res,async conn => {
    const [saved] = await conn.query<ResultSetHeader>(
      `INSERT INTO user_footprint(user_id,city,province,note,visited_at) VALUES (?,?,?,?,COALESCE(?,UTC_TIMESTAMP()))`,
      [res.locals.user.id,input.city,input.province || null,input.note || null,
        input.visited_at ? new Date(input.visited_at).toISOString().slice(0,19).replace('T',' ') : null]);
    return {status:201,data:{id:String(saved.insertId)}};
  });
}));

userCenterRouter.get('/subscriptions', requirePermission('subscription:query'), run(async (req,res) => {
  const {page,size}=pagination.parse(req.query);
  const [rows]=await pool.query<RowDataPacket[]>(`
    SELECT CAST(s.id AS CHAR) AS id,s.topic_type,s.target_id,s.enabled,s.created_at,
           COALESCE(p.title, poi.name, s.target_id) AS title
    FROM user_subscription s
    LEFT JOIN travel_product p ON p.id=CAST(
      CASE WHEN s.topic_type='PRODUCT' AND s.target_id REGEXP '^[1-9][0-9]{0,19}$' THEN s.target_id END AS UNSIGNED
    )
    LEFT JOIN poi ON poi.id=CAST(
      CASE WHEN s.topic_type='POI' AND s.target_id REGEXP '^[1-9][0-9]{0,19}$' THEN s.target_id END AS UNSIGNED
    )
    WHERE s.user_id=? AND s.deleted_at IS NULL ORDER BY s.id DESC LIMIT ? OFFSET ?`,[res.locals.user.id,size,(page-1)*size]);
  reply(res,rows);
}));

userCenterRouter.post('/subscriptions', requirePermission('subscription:add'), run(async (req,res) => {
  const input=z.object({topic_type:topicType,target_id:z.string().trim().min(1).max(100)}).strict().parse(req.body);
  await write(req,res,async conn => {
    if (input.topic_type==='PRODUCT') {
      const productId=id.parse(input.target_id);
      const [rows]=await conn.query<RowDataPacket[]>("SELECT id FROM travel_product WHERE id=? AND status='ON_SALE'",[productId]);
      if (!rows.length) throw new ApiError(404,20016,'线路不存在或已下架');
    }
    if (input.topic_type==='POI') {
      const placeId=id.parse(input.target_id);
      const [rows]=await conn.query<RowDataPacket[]>("SELECT id FROM poi WHERE id=? AND status='ACTIVE'",[placeId]);
      if (!rows.length) throw new ApiError(404,20016,'该地点暂不可用');
    }
    const [saved]=await conn.query<ResultSetHeader>(`
      INSERT INTO user_subscription(user_id,topic_type,target_id) VALUES(?,?,?)
      ON DUPLICATE KEY UPDATE id=LAST_INSERT_ID(id),enabled=1,deleted_at=NULL`,
    [res.locals.user.id,input.topic_type,input.target_id]);
    return {data:{id:String(saved.insertId)}};
  });
}));

userCenterRouter.patch('/subscriptions/:id', requirePermission('subscription:update'), run(async (req,res) => {
  const subscriptionId=id.parse(req.params.id);
  const {enabled}=z.object({enabled:z.boolean()}).strict().parse(req.body);
  await write(req,res,async conn => {
    await conn.query('UPDATE user_subscription SET enabled=? WHERE id=? AND user_id=? AND deleted_at IS NULL',
      [enabled,subscriptionId,res.locals.user.id]);
    return {data:{id:subscriptionId,enabled}};
  });
}));

userCenterRouter.delete('/subscriptions/:id', requirePermission('subscription:delete'), run(async (req,res) => {
  const subscriptionId=id.parse(req.params.id);
  await write(req,res,async conn => {
    await conn.query('UPDATE user_subscription SET deleted_at=UTC_TIMESTAMP() WHERE id=? AND user_id=? AND deleted_at IS NULL',
      [subscriptionId,res.locals.user.id]);
    return {data:{id:subscriptionId}};
  });
}));

userCenterRouter.get('/tickets', requirePermission('ticket:query'), run(async (req,res) => {
  const {page,size,order_id:orderId}=pagination.extend({order_id:id.optional()}).parse(req.query);
  const [rows]=await pool.query<RowDataPacket[]>(`
    SELECT CAST(t.id AS CHAR) AS id, CAST(t.order_id AS CHAR) AS order_id, t.ticket_no,
           CASE WHEN o.status IN ('CANCELLED','REFUNDED') OR t.status='VOID' THEN 'VOID'
                WHEN o.status='COMPLETED' OR t.status='USED' THEN 'USED'
                WHEN t.expires_at<=UTC_TIMESTAMP() THEN 'EXPIRED' ELSE t.status END AS status,
           t.issued_at,t.used_at,t.expires_at,p.title,o.order_no
      FROM user_ticket t JOIN tour_order o ON o.id=t.order_id
      LEFT JOIN travel_product p ON p.id=o.product_id
     WHERE t.user_id=? AND o.user_id=?${orderId ? ' AND t.order_id=?' : ''}
     ORDER BY t.issued_at DESC,t.id DESC LIMIT ? OFFSET ?`,
  [res.locals.user.id,res.locals.user.id,...(orderId ? [orderId] : []),size,(page-1)*size]);
  reply(res,rows);
}));

const notificationCategories = {
  ORDER: ['ORDER','PAYMENT','REFUND'], SECKILL: ['SECKILL'], IM: ['IM'], SYSTEM: ['SYSTEM']
};

userCenterRouter.get('/notifications', requirePermission('notification:query'), run(async (req,res) => {
  const {page,size}=pagination.parse(req.query);
  const type=z.enum(['ORDER','SECKILL','IM','SYSTEM']).optional().parse(req.query.type);
  const categories=type ? notificationCategories[type] : [];
  const filter=categories.length ? `AND n.category IN (${categories.map(() => '?').join(',')})` : '';
  const [rows]=await pool.query<RowDataPacket[]>(`
    SELECT CAST(n.id AS CHAR) AS id,n.category,n.title,n.content,n.biz_no,n.is_read,n.read_at,n.created_at,
       CASE WHEN n.category='IM' THEN 'consult' WHEN n.category IN ('ORDER','PAYMENT','REFUND','SECKILL') THEN 'orders' END AS link,
       CASE WHEN n.category='IM' THEN n.biz_no
            WHEN n.category IN ('ORDER','PAYMENT','REFUND','SECKILL') THEN (
              SELECT CAST(o.id AS CHAR) FROM tour_order o
               WHERE o.user_id=n.user_id AND CAST(o.order_no AS BINARY)=CAST(n.biz_no AS BINARY)
            )
       END AS target_id
      FROM user_notification n WHERE n.user_id=? ${filter} ORDER BY n.created_at DESC,n.id DESC LIMIT ? OFFSET ?`,
    [res.locals.user.id,...categories,size,(page-1)*size]);
  reply(res,rows);
}));

userCenterRouter.get('/notifications/unread-count', requirePermission('notification:query'), run(async (_req,res) => {
  const [[row]]=await pool.query<RowDataPacket[]>(
    'SELECT COUNT(*) AS unread_count FROM user_notification WHERE user_id=? AND is_read=0',[res.locals.user.id]);
  reply(res,{unread_count:Number(row.unread_count)});
}));

userCenterRouter.patch('/notifications/:id/read', requirePermission('notification:update'), run(async (req,res) => {
  const notificationId=id.parse(req.params.id);
  await write(req,res,async conn => {
    await conn.query('UPDATE user_notification SET is_read=1,read_at=UTC_TIMESTAMP() WHERE user_id=? AND id=? AND is_read=0',
      [res.locals.user.id,notificationId]);
    return {data:{id:notificationId}};
  });
}));

userCenterRouter.post('/notifications/read-all', requirePermission('notification:update'), run(async (req,res) => {
  await write(req,res,async conn => {
    const [updated]=await conn.query<ResultSetHeader>(
      'UPDATE user_notification SET is_read=1,read_at=UTC_TIMESTAMP() WHERE user_id=? AND is_read=0',[res.locals.user.id]);
    return {data:{updated:updated.affectedRows}};
  });
}));

userCenterRouter.get('/users/me/overview', requirePermission('favorite:query'), run(async (_req,res) => {
  const userId=res.locals.user.id;
  const [[row]]=await pool.query<RowDataPacket[]>(`SELECT
    (SELECT COUNT(*) FROM user_favorite WHERE user_id=?) AS favorites,
    (SELECT COUNT(*) FROM user_footprint WHERE user_id=? AND deleted_at IS NULL) AS footprints,
    (SELECT COUNT(*) FROM user_subscription WHERE user_id=? AND enabled=1 AND deleted_at IS NULL) AS subscriptions,
    (SELECT COUNT(*) FROM user_ticket WHERE user_id=?) AS tickets`,[userId,userId,userId,userId]);
  reply(res,row);
}));

async function refreshRating(conn: PoolConnection, type: 'PRODUCT'|'POI', targetId: string) {
  const scope=type==='PRODUCT' ? 'r.product_id=?' : `EXISTS (
    SELECT 1 FROM day_plan d JOIN schedule_item pi ON pi.day_plan_id=d.id
    WHERE d.itinerary_id=o.itinerary_id AND pi.poi_id=?)`;
  const weight='EXP(-DATEDIFF(UTC_DATE(),DATE(r.created_at))/180)';
  await conn.query(`
    INSERT INTO rating_agg(target_type,target_id,avg_rating,review_count)
    SELECT ?,?,ROUND(SUM(r.rating*${weight})/SUM(${weight}),2),COUNT(*)
      FROM order_review r JOIN tour_order o ON o.id=r.order_id WHERE ${scope}
    ON DUPLICATE KEY UPDATE avg_rating=VALUES(avg_rating),review_count=VALUES(review_count),updated_at=UTC_TIMESTAMP()`,
  [type,targetId,targetId]);
}

userCenterRouter.get('/orders/:id/review', requirePermission('order:query'), run(async (req,res) => {
  const orderId=id.parse(req.params.id);
  const [rows]=await pool.query<RowDataPacket[]>(
    'SELECT rating,content,created_at FROM order_review WHERE order_id=? AND user_id=?',[orderId,res.locals.user.id]);
  reply(res,rows[0] ?? null);
}));

userCenterRouter.post('/orders/:id/review', requirePermission('review:add'), run(async (req,res) => {
  const orderId=id.parse(req.params.id);
  const userId=res.locals.user.id;
  const input=z.object({rating:z.number().int().min(1).max(5),content:z.string().trim().min(1).max(1000)}).strict().parse(req.body);
  await write(req,res,async conn => {
    const [[order]]=await conn.query<RowDataPacket[]>(
      'SELECT product_id,itinerary_id,status FROM tour_order WHERE id=? AND user_id=? FOR UPDATE',[orderId,userId]);
    if (!order) throw new ApiError(404,20016,'订单不存在');
    if (order.status!=='COMPLETED') throw new ApiError(409,20015,'只有已完成的订单可以评价');
    const [existing]=await conn.query<RowDataPacket[]>('SELECT order_id FROM order_review WHERE order_id=?',[orderId]);
    if (existing.length) throw new ApiError(409,20015,'该订单已评价');
    await conn.query('INSERT INTO order_review(order_id,user_id,product_id,rating,content) VALUES(?,?,?,?,?)',
      [orderId,userId,order.product_id,input.rating,input.content]);
    if (order.product_id) await refreshRating(conn,'PRODUCT',String(order.product_id));
    if (order.itinerary_id) {
      const [pois]=await conn.query<RowDataPacket[]>(
        `SELECT DISTINCT pi.poi_id FROM day_plan d JOIN schedule_item pi ON pi.day_plan_id=d.id
         WHERE d.itinerary_id=? AND pi.poi_id IS NOT NULL ORDER BY pi.poi_id`,[order.itinerary_id]);
      for (const poi of pois) await refreshRating(conn,'POI',String(poi.poi_id));
    }
    return {status:201,data:input};
  });
}));

publicUserCenterRouter.get('/products/:id/reviews', run(async (req,res) => {
  const productId=id.parse(req.params.id);
  const {page,size}=pagination.parse(req.query);
  const [rows]=await pool.query<RowDataPacket[]>(`
    SELECT r.rating,r.content,r.created_at,COALESCE(NULLIF(u.nickname,''),'旅行者') AS nickname
    FROM order_review r JOIN sys_user u ON r.user_id=u.id WHERE r.product_id=?
    ORDER BY r.created_at DESC,r.order_id DESC LIMIT ? OFFSET ?`,[productId,size,(page-1)*size]);
  const [rating]=await pool.query<RowDataPacket[]>(
    "SELECT avg_rating,review_count FROM rating_agg WHERE target_type='PRODUCT' AND target_id=?",[productId]);
  reply(res,{list:rows,rating:rating[0] ?? null});
}));
