import { randomUUID } from 'node:crypto';
import { cacheGetJson, getRedis, isRedisReady, redisKey } from './redis.js';

type CacheEntry = { value: unknown };
const inflight = new Map<string, Promise<unknown>>();
const RELEASE_LOCK = `if redis.call('GET', KEYS[1]) == ARGV[1] then return redis.call('DEL', KEYS[1]) end
return 0`;
const PUBLISH_CACHE = `if redis.call('GET', KEYS[1]) ~= ARGV[1] then return 0 end
redis.call('SET', KEYS[2], ARGV[2], 'EX', ARGV[3])
redis.call('DEL', KEYS[1])
return 1`;
const cacheName = (key: string) => `catalog:v2:${key}:value`;
const lockName = (key: string) => `catalog:v2:${key}:lock`;

export function staggeredTtl(seconds: number): number {
  return seconds + Math.floor(Math.random() * (Math.floor(seconds / 5) + 1));
}

export async function readCatalog<T>(
  key: string,
  load: () => Promise<T | null>,
  ttl: number,
  negativeTtl = 15
): Promise<T | null> {
  const pending = inflight.get(key);
  if (pending) return pending as Promise<T | null>;

  const loading = loadShared(key, load, ttl, negativeTtl);
  inflight.set(key, loading);
  try {
    return await loading;
  } finally {
    if (inflight.get(key) === loading) inflight.delete(key);
  }
}

async function loadShared<T>(
  key: string, load: () => Promise<T | null>, ttl: number, negativeTtl: number
): Promise<T | null> {
  const redis = getRedis();
  if (!redis || !isRedisReady()) return load();
  const cache = redisKey(cacheName(key));
  const lock = redisKey(lockName(key));
  const owner = randomUUID();
  const deadline = Date.now() + 3000;
  while (Date.now() < deadline) {
    const entry = await cacheGetJson<CacheEntry>(cacheName(key));
    if (entry && Object.hasOwn(entry, 'value')) return entry.value as T | null;
    const acquired = await redis.set(lock, owner, 'PX', 10000, 'NX').catch(() => undefined);
    if (acquired === undefined) return load();
    if (acquired === 'OK') {
      try {
        // Someone may have filled the cache between our read and lock acquisition.
        const latest = await cacheGetJson<CacheEntry>(cacheName(key));
        if (latest && Object.hasOwn(latest, 'value')) return latest.value as T | null;
        const value = await load();
        await redis.eval(PUBLISH_CACHE, 2, lock, cache, owner, JSON.stringify({ value }),
          staggeredTtl(value === null ? negativeTtl : ttl)).catch(() => undefined);
        return value;
      } finally {
        await redis.eval(RELEASE_LOCK, 1, lock, owner).catch(() => undefined);
      }
    }
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  return load();
}

export async function invalidateCatalog(...keys: string[]): Promise<void> {
  for (const key of keys) inflight.delete(key);
  const redis = getRedis();
  if (!keys.length || !redis || !isRedisReady()) return;
  // Removing the lease fences off a loader that started before the database write.
  await redis.del(...keys.flatMap(key => [redisKey(cacheName(key)), redisKey(lockName(key))]))
    .catch(() => undefined);
}
