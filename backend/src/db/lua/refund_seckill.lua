-- 秒杀预扣回补：库存加回、每人已用计数减回。
-- KEYS[1] stock:route:date  KEYS[2] seckill:user:uid:route:date
-- ARGV[1] need
-- 返回 {code, remaining, used}；code=-1 表示库存 key 不存在（未预热）
if not redis.call('EXISTS', KEYS[1]) then
  return {-1, 0, 0}
end

local need = tonumber(ARGV[1])
local remaining = redis.call('INCRBY', KEYS[1], need)
local used = redis.call('DECRBY', KEYS[2], need)
if used < 0 then
  used = 0
  redis.call('SET', KEYS[2], '0', 'KEEPTTL')
end
return {1, remaining, used}
