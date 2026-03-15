import { randomBytes } from 'node:crypto';
import type { DistributedLock } from '../handlers/match-evaluation-handler.ts';

/**
 * Minimal interface for the Redis commands used by the lock.
 * Maps to `SET key value NX EX ttl` and `EVAL script keys args`.
 */
export interface RedisCommandExecutor {
  setNxEx(key: string, value: string, ttlSeconds: number): Promise<boolean>;
  eval(script: string, keys: string[], args: string[]): Promise<unknown>;
}

const RELEASE_SCRIPT = `
if redis.call("get", KEYS[1]) == ARGV[1] then
  return redis.call("del", KEYS[1])
else
  return 0
end
`;

export class RedisDistributedLock implements DistributedLock {
  private readonly ownerId: string;

  constructor(private readonly redis: RedisCommandExecutor) {
    this.ownerId = randomBytes(16).toString('hex');
  }

  async acquire(key: string, ttlMs: number): Promise<boolean> {
    const ttlSeconds = Math.ceil(ttlMs / 1000);
    return this.redis.setNxEx(key, this.ownerId, ttlSeconds);
  }

  async release(key: string): Promise<void> {
    await this.redis.eval(RELEASE_SCRIPT, [key], [this.ownerId]);
  }
}
