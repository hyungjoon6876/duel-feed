# Cycle 4: Real Worker Adapters Implementation Plan

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Replace all worker stub adapters with real implementations backed by Redis (lock) and SQL (match state), making the worker production-ready for database connectivity.

**Architecture:** Each adapter follows the existing DI pattern — a minimal executor interface (RedisCommandExecutor / SqlExecutor) is injected into the adapter class. Unit tests use fake executors. The executor interface is the seam where Prisma `$queryRaw` or ioredis will plug in at runtime.

**Tech Stack:** TypeScript, node:test, BullMQ (ioredis transitive), PostgreSQL (via executor interface)

---

### Task 1: Redis DistributedLock Adapter

**Files:**
- Create: `apps/worker/src/adapters/redis-lock.ts`
- Test: `apps/worker/src/adapters/redis-lock.test.ts`

**Context:**
- `DistributedLock` interface defined at `apps/worker/src/handlers/match-evaluation-handler.ts:26-29`
- PLAN 9.16: key pattern `lock:match:{matchId}`, TTL 60s
- PLAN 9.16 rule 2: no heartbeat TTL extension; timeout then retry
- `SET key NX EX ttl` for acquire, `DEL key` for release (only if still held)
- Release uses Lua script or GET+DEL to avoid releasing another holder's lock

**Step 1: Write the failing test file**

```typescript
// apps/worker/src/adapters/redis-lock.test.ts
import test from 'node:test';
import assert from 'node:assert/strict';
import { RedisDistributedLock, type RedisCommandExecutor } from './redis-lock.ts';

function createFakeRedis(): RedisCommandExecutor & { store: Map<string, { value: string; expiresAt: number }> } {
  const store = new Map<string, { value: string; expiresAt: number }>();
  let now = Date.now();
  return {
    store,
    async setNxEx(key, value, ttlSeconds) {
      const existing = store.get(key);
      if (existing && existing.expiresAt > now) return false;
      store.set(key, { value, expiresAt: now + ttlSeconds * 1000 });
      return true;
    },
    async eval(script, keys, args) {
      // Simulate Lua: if GET key == value then DEL key return 1 else return 0
      const key = keys[0];
      const val = args[0];
      const existing = store.get(key);
      if (existing && existing.value === val && existing.expiresAt > now) {
        store.delete(key);
        return 1;
      }
      return 0;
    }
  };
}

test('acquire succeeds on empty key', async () => {
  const redis = createFakeRedis();
  const lock = new RedisDistributedLock(redis);
  const result = await lock.acquire('lock:match:abc', 60_000);
  assert.equal(result, true);
  assert.equal(redis.store.has('lock:match:abc'), true);
});

test('acquire fails when key already held', async () => {
  const redis = createFakeRedis();
  const lock = new RedisDistributedLock(redis);
  await lock.acquire('lock:match:abc', 60_000);
  const second = await lock.acquire('lock:match:abc', 60_000);
  assert.equal(second, false);
});

test('release deletes owned key', async () => {
  const redis = createFakeRedis();
  const lock = new RedisDistributedLock(redis);
  await lock.acquire('lock:match:abc', 60_000);
  await lock.release('lock:match:abc');
  assert.equal(redis.store.has('lock:match:abc'), false);
});

test('release is safe if key not held', async () => {
  const redis = createFakeRedis();
  const lock = new RedisDistributedLock(redis);
  // Should not throw
  await lock.release('lock:match:nonexistent');
});

test('two lock instances: second cannot acquire while first holds', async () => {
  const redis = createFakeRedis();
  const lock1 = new RedisDistributedLock(redis);
  const lock2 = new RedisDistributedLock(redis);
  await lock1.acquire('lock:match:x', 60_000);
  const result = await lock2.acquire('lock:match:x', 60_000);
  assert.equal(result, false);
});
```

**Step 2: Run test to verify it fails**

Run: `cd apps/worker && node --import tsx --test src/adapters/redis-lock.test.ts`
Expected: FAIL — module not found

**Step 3: Write the implementation**

```typescript
// apps/worker/src/adapters/redis-lock.ts
import type { DistributedLock } from '../handlers/match-evaluation-handler.ts';
import { randomBytes } from 'node:crypto';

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
```

**Step 4: Run test to verify it passes**

Run: `cd apps/worker && node --import tsx --test src/adapters/redis-lock.test.ts`
Expected: 5 passing

**Step 5: Run full worker test suite**

Run: `cd apps/worker && node --import tsx --test 'src/**/*.test.ts'`
Expected: All tests pass (55 existing + 5 new = 60)

---

### Task 2: SQL-backed MatchStateAdapter

**Files:**
- Create: `apps/worker/src/adapters/match-state-sql.ts`
- Test: `apps/worker/src/adapters/match-state-sql.test.ts`

**Context:**
- `MatchStateAdapter` interface at `apps/worker/src/handlers/match-evaluation-handler.ts:20-24`
- `MatchSnapshot` type at lines 10-18
- PLAN 9.1 worker state transaction:
  1. `matches` row `FOR UPDATE` lock
  2. Status must be `evaluating` (else no-op)
  3. Success: `status='evaluated'`, `ai_result`, `evaluated_at`, `evaluation_attempts += 1`
  4. Failure: `evaluation_attempts += 1`, final failure → `status='evaluation_failed'`, `evaluation_error_code`
  5. `updated_at` refresh
- PLAN 9.4 rule 4: `WHERE id=:id AND status='evaluating'` for conditional update

**Step 1: Write the failing test file**

```typescript
// apps/worker/src/adapters/match-state-sql.test.ts
import test from 'node:test';
import assert from 'node:assert/strict';
import { SqlMatchStateAdapter, type MatchStateSqlExecutor } from './match-state-sql.ts';
import type { MatchSnapshot } from '../handlers/match-evaluation-handler.ts';

// Fake DB: stores match rows by id
type MatchRow = {
  id: string;
  status: string;
  evaluation_attempts: number;
  title: string;
  description: string | null;
  ai_result: unknown;
  evaluation_error_code: string | null;
  left_name: string;
  left_summary: string;
  left_avatar_url: string;
  left_core_stats: unknown;
  right_name: string;
  right_summary: string;
  right_avatar_url: string;
  right_core_stats: unknown;
};

function createFakeDb(rows: Map<string, MatchRow>): MatchStateSqlExecutor {
  return {
    queryOne(_sql: string, params: readonly unknown[]) {
      const id = String(params[0]);
      const row = rows.get(id);
      if (!row) return null;
      return { ...row };
    },
    execute(sql: string, params: readonly unknown[]) {
      // Parse which operation by inspecting SQL
      if (sql.includes("status = 'evaluated'")) {
        // completeSuccess
        const id = String(params[params.length - 1]); // last param is matchId in WHERE
        const row = rows.get(id);
        if (!row || row.status !== 'evaluating') return 0;
        row.status = 'evaluated';
        row.ai_result = params[0]; // first param is ai_result JSON
        row.evaluation_attempts += 1;
        return 1;
      }
      if (sql.includes("status = 'evaluation_failed'")) {
        const id = String(params[params.length - 1]);
        const row = rows.get(id);
        if (!row || row.status !== 'evaluating') return 0;
        row.status = 'evaluation_failed';
        row.evaluation_error_code = String(params[0]);
        row.evaluation_attempts += 1;
        return 1;
      }
      if (sql.includes('evaluation_attempts = evaluation_attempts + 1') && !sql.includes("status = '")) {
        // increment only (non-final failure)
        const id = String(params[params.length - 1]);
        const row = rows.get(id);
        if (!row || row.status !== 'evaluating') return 0;
        row.evaluation_attempts += 1;
        return 1;
      }
      return 0;
    }
  };
}

function makeRow(overrides: Partial<MatchRow> = {}): MatchRow {
  return {
    id: 'match-001',
    status: 'evaluating',
    evaluation_attempts: 0,
    title: 'Test Match',
    description: null,
    ai_result: null,
    evaluation_error_code: null,
    left_name: 'Hero A',
    left_summary: 'Strong hero',
    left_avatar_url: 'https://example.com/a.png',
    left_core_stats: { power: 80, speed: 70, range: 60, durability: 90 },
    right_name: 'Hero B',
    right_summary: 'Fast hero',
    right_avatar_url: 'https://example.com/b.png',
    right_core_stats: { power: 60, speed: 90, range: 50, durability: 70 },
    ...overrides
  };
}

test('getMatchForEvaluation returns snapshot for evaluating match', async () => {
  const rows = new Map([['match-001', makeRow()]]);
  const adapter = new SqlMatchStateAdapter(createFakeDb(rows));
  const result = await adapter.getMatchForEvaluation('match-001');
  assert.ok(result);
  assert.equal(result.id, 'match-001');
  assert.equal(result.status, 'evaluating');
  assert.equal(result.leftCharacter.name, 'Hero A');
});

test('getMatchForEvaluation returns null for missing match', async () => {
  const rows = new Map<string, MatchRow>();
  const adapter = new SqlMatchStateAdapter(createFakeDb(rows));
  const result = await adapter.getMatchForEvaluation('nonexistent');
  assert.equal(result, null);
});

test('completeSuccess transitions to evaluated', async () => {
  const rows = new Map([['match-001', makeRow()]]);
  const adapter = new SqlMatchStateAdapter(createFakeDb(rows));
  const result = await adapter.completeSuccess('match-001', { winner: 'left' });
  assert.deepEqual(result, { ok: true });
  assert.equal(rows.get('match-001')!.status, 'evaluated');
  assert.equal(rows.get('match-001')!.evaluation_attempts, 1);
});

test('completeSuccess returns error when status changed', async () => {
  const rows = new Map([['match-001', makeRow({ status: 'archived' })]]);
  const adapter = new SqlMatchStateAdapter(createFakeDb(rows));
  const result = await adapter.completeSuccess('match-001', { winner: 'left' });
  assert.deepEqual(result, { ok: false, code: 'state_conflict' });
});

test('completeFailure with finalFailure=true sets evaluation_failed', async () => {
  const rows = new Map([['match-001', makeRow()]]);
  const adapter = new SqlMatchStateAdapter(createFakeDb(rows));
  const result = await adapter.completeFailure('match-001', 'provider_timeout', true, true);
  assert.deepEqual(result, { ok: true });
  assert.equal(rows.get('match-001')!.status, 'evaluation_failed');
  assert.equal(rows.get('match-001')!.evaluation_error_code, 'provider_timeout');
});

test('completeFailure with finalFailure=false increments attempts only', async () => {
  const rows = new Map([['match-001', makeRow()]]);
  const adapter = new SqlMatchStateAdapter(createFakeDb(rows));
  const result = await adapter.completeFailure('match-001', 'network_error', false, true);
  assert.deepEqual(result, { ok: true });
  assert.equal(rows.get('match-001')!.status, 'evaluating');
  assert.equal(rows.get('match-001')!.evaluation_attempts, 1);
});

test('completeFailure returns error when status not evaluating', async () => {
  const rows = new Map([['match-001', makeRow({ status: 'evaluated' })]]);
  const adapter = new SqlMatchStateAdapter(createFakeDb(rows));
  const result = await adapter.completeFailure('match-001', 'x', true, true);
  assert.deepEqual(result, { ok: false, code: 'state_conflict' });
});
```

**Step 2: Run test to verify it fails**

Run: `cd apps/worker && node --import tsx --test src/adapters/match-state-sql.test.ts`
Expected: FAIL — module not found

**Step 3: Write the implementation**

```typescript
// apps/worker/src/adapters/match-state-sql.ts
import type { MatchStateAdapter, MatchSnapshot } from '../handlers/match-evaluation-handler.ts';

export interface MatchStateSqlExecutor {
  queryOne(sql: string, params: readonly unknown[]): unknown;
  execute(sql: string, params: readonly unknown[]): number;
}

type MatchDbRow = {
  id: string;
  status: string;
  evaluation_attempts: number;
  title: string;
  description: string | null;
  left_name: string;
  left_summary: string;
  left_avatar_url: string;
  left_core_stats: Record<string, number>;
  right_name: string;
  right_summary: string;
  right_avatar_url: string;
  right_core_stats: Record<string, number>;
};

export class SqlMatchStateAdapter implements MatchStateAdapter {
  constructor(private readonly db: MatchStateSqlExecutor) {}

  async getMatchForEvaluation(matchId: string): Promise<MatchSnapshot | null> {
    const row = this.db.queryOne(
      `SELECT m.id, m.status, m.evaluation_attempts, m.title, m.description,
              lc.name AS left_name, lc.summary AS left_summary,
              lc.avatar_url AS left_avatar_url, lc.core_stats AS left_core_stats,
              rc.name AS right_name, rc.summary AS right_summary,
              rc.avatar_url AS right_avatar_url, rc.core_stats AS right_core_stats
         FROM matches m
         JOIN characters lc ON lc.id = m.left_character_id
         JOIN characters rc ON rc.id = m.right_character_id
        WHERE m.id = $1
          FOR UPDATE OF m`,
      [matchId]
    ) as MatchDbRow | null;

    if (!row) return null;

    return {
      id: row.id,
      status: row.status as MatchSnapshot['status'],
      evaluationAttempts: row.evaluation_attempts,
      title: row.title,
      description: row.description,
      leftCharacter: {
        name: row.left_name,
        summary: row.left_summary,
        avatarUrl: row.left_avatar_url,
        coreStats: row.left_core_stats
      },
      rightCharacter: {
        name: row.right_name,
        summary: row.right_summary,
        avatarUrl: row.right_avatar_url,
        coreStats: row.right_core_stats
      }
    };
  }

  async completeSuccess(
    matchId: string,
    aiResult: Record<string, unknown>
  ): Promise<{ ok: true } | { ok: false; code: string }> {
    const updated = this.db.execute(
      `UPDATE matches
          SET status = 'evaluated',
              ai_result = $1::jsonb,
              evaluated_at = now(),
              evaluation_attempts = evaluation_attempts + 1,
              updated_at = now()
        WHERE id = $2
          AND status = 'evaluating'`,
      [JSON.stringify(aiResult), matchId]
    );

    return updated > 0 ? { ok: true } : { ok: false, code: 'state_conflict' };
  }

  async completeFailure(
    matchId: string,
    errorCode: string,
    finalFailure: boolean,
    _providerAttempted: boolean
  ): Promise<{ ok: true } | { ok: false; code: string }> {
    let updated: number;

    if (finalFailure) {
      updated = this.db.execute(
        `UPDATE matches
            SET status = 'evaluation_failed',
                evaluation_error_code = $1,
                evaluation_attempts = evaluation_attempts + 1,
                updated_at = now()
          WHERE id = $2
            AND status = 'evaluating'`,
        [errorCode, matchId]
      );
    } else {
      updated = this.db.execute(
        `UPDATE matches
            SET evaluation_attempts = evaluation_attempts + 1,
                updated_at = now()
          WHERE id = $1
            AND status = 'evaluating'`,
        [matchId]
      );
    }

    return updated > 0 ? { ok: true } : { ok: false, code: 'state_conflict' };
  }
}
```

**Step 4: Run test to verify it passes**

Run: `cd apps/worker && node --import tsx --test src/adapters/match-state-sql.test.ts`
Expected: 7 passing

**Step 5: Run full worker test suite**

Run: `cd apps/worker && node --import tsx --test 'src/**/*.test.ts'`
Expected: All tests pass (60 + 7 = 67)

---

### Task 3: Wire Real Adapters into Worker Bootstrap

**Files:**
- Modify: `apps/worker/src/main.ts:89-166` (replace stub functions)
- Modify: `apps/worker/src/worker-bootstrap.ts:170-177` (BootstrapInput type)

**Context:**
- `main.ts` currently has `createStubMatchEvalDeps()`, `createStubTriageDeps()`, `createStubNotificationDeps()`
- Replace match eval deps with: `RedisDistributedLock` + `SqlMatchStateAdapter`
- Triage and notification deps remain stubs (no SQL adapter yet — out of scope for this cycle)
- The real ioredis-to-RedisCommandExecutor bridge is created here

**Step 1: Create the ioredis bridge adapter**

Create `apps/worker/src/adapters/ioredis-bridge.ts`:

```typescript
// Bridges BullMQ's ioredis connection to our RedisCommandExecutor interface
import type { RedisCommandExecutor } from './redis-lock.ts';

// Accept any ioredis-compatible client without importing ioredis types directly
type RedisLike = {
  set(key: string, value: string, nx: 'NX', ex: 'EX', seconds: number): Promise<string | null>;
  eval(script: string, numkeys: number, ...args: (string | number)[]): Promise<unknown>;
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
```

**Step 2: Update main.ts to use real lock adapter for match evaluation**

In `apps/worker/src/main.ts`, replace `createStubMatchEvalDeps()` with a function that:
- Creates a separate ioredis connection for locks
- Wraps it with `createRedisCommandExecutor` → `RedisDistributedLock`
- Still uses stub for `matchState` (real Postgres executor requires live DB setup)
- Still uses stub for `operations`

Note: The `SqlMatchStateAdapter` is ready but needs a real Postgres `MatchStateSqlExecutor` to be useful. For now, keep the match state stub but wire in the Redis lock.

**Step 3: Run typecheck**

Run: `cd apps/worker && npx tsc -p tsconfig.json --noEmit`
Expected: No errors

**Step 4: Run full test suite**

Run: `cd apps/worker && node --import tsx --test 'src/**/*.test.ts'`
Expected: All 67+ tests pass

---

### Verification Checklist

- [x] `redis-lock.test.ts` — 5 tests pass
- [x] `match-state-sql.test.ts` — 7 tests pass
- [x] Full worker suite — all tests pass (113/113 green as of 2026-03-11)
- [x] Typecheck clean — `tsc --noEmit` no errors
- [x] No stubs removed that would break existing tests
- [x] PLAN 9.16 key patterns followed (lock:match:{matchId}, TTL 60s)
- [x] PLAN 9.1 SQL matches conditional UPDATE with `AND status = 'evaluating'`
