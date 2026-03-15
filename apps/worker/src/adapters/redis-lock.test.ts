import test from 'node:test';
import assert from 'node:assert/strict';
import { RedisDistributedLock, type RedisCommandExecutor } from './redis-lock.ts';

// --- Fake Redis executor with in-memory store ---

type StoreEntry = { value: string; expiresAt: number };

function createFakeRedis(): RedisCommandExecutor & { store: Map<string, StoreEntry> } {
  const store = new Map<string, StoreEntry>();

  return {
    store,

    async setNxEx(key: string, value: string, ttlSeconds: number): Promise<boolean> {
      const now = Date.now();
      const existing = store.get(key);

      // Evict if expired
      if (existing && existing.expiresAt <= now) {
        store.delete(key);
      }

      if (store.has(key)) {
        return false;
      }

      store.set(key, { value, expiresAt: now + ttlSeconds * 1000 });
      return true;
    },

    async eval(script: string, keys: string[], args: string[]): Promise<unknown> {
      // Only the release script is used; simulate its semantics
      const key = keys[0];
      const expectedValue = args[0];
      const entry = store.get(key);

      if (entry && entry.value === expectedValue) {
        store.delete(key);
        return 1;
      }
      return 0;
    }
  };
}

// --- Tests ---

test('acquire succeeds on empty key', async () => {
  const redis = createFakeRedis();
  const lock = new RedisDistributedLock(redis);

  const acquired = await lock.acquire('lock:test', 5000);

  assert.equal(acquired, true);
  assert.equal(redis.store.has('lock:test'), true);
});

test('acquire fails when key already held', async () => {
  const redis = createFakeRedis();
  const lock = new RedisDistributedLock(redis);

  const first = await lock.acquire('lock:test', 5000);
  const second = await lock.acquire('lock:test', 5000);

  assert.equal(first, true);
  assert.equal(second, false);
});

test('release deletes owned key', async () => {
  const redis = createFakeRedis();
  const lock = new RedisDistributedLock(redis);

  await lock.acquire('lock:test', 5000);
  assert.equal(redis.store.has('lock:test'), true);

  await lock.release('lock:test');
  assert.equal(redis.store.has('lock:test'), false);
});

test('release is safe if key not held', async () => {
  const redis = createFakeRedis();
  const lock = new RedisDistributedLock(redis);

  // Should not throw when releasing a key that was never acquired
  await assert.doesNotReject(() => lock.release('lock:nonexistent'));
});

test('two lock instances: second cannot acquire while first holds', async () => {
  const redis = createFakeRedis();
  const lockA = new RedisDistributedLock(redis);
  const lockB = new RedisDistributedLock(redis);

  const firstAcquired = await lockA.acquire('lock:shared', 5000);
  const secondAcquired = await lockB.acquire('lock:shared', 5000);

  assert.equal(firstAcquired, true);
  assert.equal(secondAcquired, false);

  // lockB cannot release lockA's key (different ownerId)
  await lockB.release('lock:shared');
  assert.equal(redis.store.has('lock:shared'), true, 'lockB must not be able to release lockA key');

  // lockA can release its own key
  await lockA.release('lock:shared');
  assert.equal(redis.store.has('lock:shared'), false);

  // Now lockB can acquire
  const retryAcquired = await lockB.acquire('lock:shared', 5000);
  assert.equal(retryAcquired, true);
});
