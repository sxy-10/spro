-- 秒杀预扣：库存 + 每人限购一次原子完成。
-- KEYS[1] stock:route:date  KEYS[2] seckill:user:uid:route:date
-- ARGV[1] need  ARGV[2] perUserLimit  ARGV[3] userKeyTtlSeconds
-- 返回 {code, remaining, used}
--   code=1 成功；0 超限购；2 库存不足；-1 未预热
local stock = tonumber(redis.call('GET', KEYS[1]))
if not stock then
  return {-1, 0, 0}
end

local need = tonumber(ARGV[1])
local limit = tonumber(ARGV[2])
local ttl = tonumber(ARGV[3])
local used = tonumber(redis.call('GET', KEYS[2]) or '0')

if used + need > limit then
  return {0, stock, used}
end
if stock < need then
  return {2, stock, used}
end

local remaining = redis.call('DECRBY', KEYS[1], need)
used = redis.call('INCRBY', KEYS[2], need)
redis.call('EXPIRE', KEYS[2], ttl)
return {1, remaining, used}
