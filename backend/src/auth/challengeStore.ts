import { createHmac } from 'node:crypto';
import { ApiError, secret } from '../api/core.js';
import { getRedis, redisKey, waitForRedis } from '../db/redis.js';

export const CHALLENGE_TTL_SECONDS = 300;
type ChallengeType = 'captcha' | 'sms';

const hash = (value: string) => createHmac('sha256', secret()).update(value).digest('hex');
const keyFor = (type: ChallengeType, id: string) => redisKey(`auth:challenge:${type}:${hash(id)}`);
const digest = (type: ChallengeType, id: string, answer: string) =>
  hash(`${type}:${id}:${answer.trim().toLowerCase()}`);

function redisUnavailable() {
  return new ApiError(503, 50001, '验证码服务暂不可用，请稍后重试');
}

export async function saveChallenge(type: ChallengeType, id: string, answer: string): Promise<void> {
  const redis = getRedis();
  if (!redis || !(await waitForRedis(1000))) throw redisUnavailable();
  try {
    await redis.set(keyFor(type, id), digest(type, id, answer), 'EX', CHALLENGE_TTL_SECONDS);
  } catch {
    throw redisUnavailable();
  }
}

export async function consumeChallenge(type: ChallengeType, id: string, answer: string): Promise<boolean> {
  const redis = getRedis();
  if (!redis || !(await waitForRedis(1000))) throw redisUnavailable();
  try {
    const result = await redis.eval(
      `local value = redis.call('GET', KEYS[1])
       if not value then return 0 end
       redis.call('DEL', KEYS[1])
       if value == ARGV[1] then return 1 end
       return 0`,
      1, keyFor(type, id), digest(type, id, answer)
    );
    return result === 1;
  } catch {
    throw redisUnavailable();
  }
}
