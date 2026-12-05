import { Redis } from '@upstash/redis';
import type { Env } from '../env.js';

export interface RateLimitResult {
  allowed: boolean;
  retryAfter: number;
}

const RATE_LIMIT_SCRIPT = `
local count = redis.call('INCR', KEYS[1])
if count == 1 then
  redis.call('EXPIRE', KEYS[1], ARGV[1])
end
local ttl = redis.call('TTL', KEYS[1])
return { count, ttl }
`;

function redisFor(env: Env): Redis {
  return new Redis({
    url: env.UPSTASH_REDIS_URL,
    token: env.UPSTASH_REDIS_TOKEN,
  });
}

export async function rateLimit(
  env: Env,
  ip: string,
  route: string,
  limit = 30,
  windowSeconds = 60,
): Promise<RateLimitResult> {
  const key = `ratelimit:${ip}:${route}`;
  const result = await redisFor(env).eval<number[]>(
    RATE_LIMIT_SCRIPT,
    [key],
    [windowSeconds],
  );
  const count = Number(result?.[0] ?? 0);
  const ttl = Math.max(1, Number(result?.[1] ?? windowSeconds));

  return {
    allowed: count <= limit,
    retryAfter: ttl,
  };
}

export async function getCache<T>(env: Env, key: string): Promise<T | null> {
  return redisFor(env).get<T>(key);
}

export async function setCache<T>(
  env: Env,
  key: string,
  value: T,
  ttlSeconds: number,
): Promise<void> {
  await redisFor(env).set(key, value, { ex: ttlSeconds });
}
