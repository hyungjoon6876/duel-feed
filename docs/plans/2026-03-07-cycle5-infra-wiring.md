# Cycle 5: Infrastructure Wiring (ioredis + pg) Implementation Plan

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Wire real Redis distributed lock and Postgres match state adapter into the worker, replacing all remaining stubs for the match-evaluation queue.

**Architecture:** Add ioredis and pg as direct worker dependencies. Create a PgSqlExecutor that wraps node-postgres Pool.query() into the MatchStateSqlExecutor interface. Wire both adapters into main.ts startup with graceful shutdown for both connections.

**Tech Stack:** ioredis, pg (node-postgres), @types/pg

---

### Task 1: Add ioredis dependency + wire Redis lock

**Files:**
- Modify: `apps/worker/package.json` (add ioredis)
- Modify: `apps/worker/src/main.ts` (wire RedisDistributedLock)

**Steps:**
1. `cd apps/worker && pnpm add ioredis`
2. Update main.ts imports: add RedisDistributedLock, createRedisCommandExecutor
3. In startWorker(): create ioredis client from connection opts, wrap with bridge, create lock
4. Replace stub lock with real RedisDistributedLock
5. Add lockRedis.quit() to graceful shutdown
6. Run typecheck + tests

---

### Task 2: Add pg dependency + create PgSqlExecutor

**Files:**
- Modify: `apps/worker/package.json` (add pg, @types/pg)
- Create: `apps/worker/src/adapters/pg-executor.ts`
- Create: `apps/worker/src/adapters/pg-executor.test.ts`

**Steps:**
1. `cd apps/worker && pnpm add pg && pnpm add -D @types/pg`
2. Create PgSqlExecutor class wrapping pg.Pool:
   - queryOne(sql, params) → pool.query() → rows[0] or null
   - execute(sql, params) → pool.query() → rowCount
3. Test with fake Pool
4. Run typecheck + tests

---

### Task 3: Wire SqlMatchStateAdapter into main.ts

**Files:**
- Modify: `apps/worker/src/main.ts`

**Steps:**
1. Import SqlMatchStateAdapter and PgSqlExecutor
2. In startWorker(): create pg.Pool from DATABASE_URL, wrap with PgSqlExecutor
3. Replace stub matchState with new SqlMatchStateAdapter(executor)
4. Add pool.end() to graceful shutdown
5. Run typecheck + full tests

---

### Verification:
- [x] typecheck clean (`pnpm --filter @duel-feed/worker typecheck`, pass @ 2026-03-10 05:4x KST)
- [x] all existing tests pass (97) (`pnpm --filter @duel-feed/worker test`)
- [x] new pg-executor tests pass (`queryOne/execute` adapter tests included in worker suite)
- [x] main.ts uses real Redis lock + real SQL match state adapter (`apps/worker/src/main.ts`)
- [x] graceful shutdown closes both Redis lock client and pg Pool (`apps/worker/src/main.ts`)
