import type { LoggerEnvironment } from './lib/logger.js';

export interface Env extends LoggerEnvironment {
  DATABASE_URL: string;
  UPSTASH_REDIS_URL: string;
  UPSTASH_REDIS_TOKEN: string;
}
