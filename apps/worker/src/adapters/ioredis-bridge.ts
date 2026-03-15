import type { RedisCommandExecutor } from './redis-lock.ts';

/**
 * Any ioredis-compatible client (avoids importing ioredis types directly
 * to prevent version conflicts with BullMQ's transitive ioredis).
 */
type RedisLike = {
  set(...args: unknown[]): Promise<string | null>;
  eval(...args: unknown[]): Promise<unknown>;
};

export function createRedisCommandExecutor(client: RedisLike): RedisCommandExecutor {
  return {
    async setNxEx(key, value, ttlSeconds) {
      const result = await client.set(key, value, 'NX', 'EX', ttlSeconds);
      return result === 'OK';
    },
    async eval(script, keys, args) {
      return client.eval(script, keys.length, ...keys, ...args);
    }
  };
}
