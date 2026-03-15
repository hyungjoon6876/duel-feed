# Cycle 7: Operation Progress SQL Adapter

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Replace the stub `OperationProgressReporter` in the match-evaluation handler with a SQL-backed adapter that updates the `background_operations` table directly.

**Architecture:** Create `SqlOperationProgressAdapter` that implements `OperationProgressReporter` using the shared `SqlExecutor` interface. The adapter maps `report()` calls to conditional UPDATE statements on the `background_operations` table, enforcing PLAN 9.13 state transition rules (`queued -> running -> succeeded|failed`). Wire into `main.ts` using the existing `PgSqlExecutor`.

**Tech Stack:** TypeScript, node:test, pg (already installed)

---

## Context for Implementer

### Key Files to Read First
- `apps/worker/src/handlers/match-evaluation-handler.ts` — defines `OperationProgressReporter` interface (lines 31-39) and shows all 7 call sites
- `apps/worker/src/adapters/sql-executor.ts` — shared `SqlExecutor` interface (`queryOne` + `execute`)
- `apps/worker/src/adapters/match-state-sql.ts` — reference implementation of an SQL adapter
- `apps/worker/src/adapters/match-state-sql.test.ts` — reference test pattern with fake executor
- `apps/worker/src/main.ts` — where to wire the adapter (currently stub at line 106-110)
- `PLAN.md` lines 642-657 — `background_operations` table schema
- `PLAN.md` lines 2048-2055 — Queue-Operation sync rules (9.13)

### Interface Contract

```typescript
// From match-evaluation-handler.ts lines 31-39
export interface OperationProgressReporter {
  report(operationId: string, update: {
    status: 'running' | 'succeeded' | 'failed';
    progress: number;
    result?: Record<string, unknown>;
    errorCode?: string;
    errorMessage?: string;
  }): Promise<void>;
}
```

### DB Schema (`background_operations`)

```
id uuid pk
status text ('queued'|'running'|'succeeded'|'failed'|'canceled') default 'queued'
progress smallint 0-100
result jsonb null
error_code text null
error_message text null
created_at/updated_at timestamptz default now()
completed_at timestamptz null
CHECK: (status in ('succeeded','failed','canceled')) = (completed_at is not null)
```

### State Transition Rules (PLAN 9.13)

1. `queued -> running` (worker starts, progress >= 10)
2. `running -> succeeded` (progress = 100, result stored)
3. `running -> failed` (progress = 100, error_code required)
4. No other transitions allowed from worker side

### How Handler Calls It (7 call sites in match-evaluation-handler.ts)

1. Line 73: `{ status: 'running', progress: 10 }` — job starts
2. Line 78-83: `{ status: 'failed', progress: 100, errorCode, errorMessage }` — match not found
3. Line 89-93: `{ status: 'succeeded', progress: 100, result: { skipped: true, reason } }` — archived/limited
4. Line 99-103: `{ status: 'succeeded', progress: 100, result: { skipped: true, reason } }` — not evaluating
5. Line 131: `{ status: 'running', progress: 40 }` — AI call starting
6. Line 156-160: `{ status: 'succeeded', progress: 100, result }` — evaluation success
7. Line 180-185: `{ status: 'failed', progress: 100, errorCode, errorMessage }` — final failure

### Test Pattern

Use the same fake executor pattern from `match-state-sql.test.ts`:
- Create a `FakeExecutor` that tracks SQL calls and simulates row state
- Test each status transition: `queued -> running`, `running -> succeeded`, `running -> failed`
- Test that `completed_at` is set only for terminal states
- Test that invalid transitions are handled gracefully (return without throwing)

### Test Command

```bash
cd apps/worker && node --import tsx --test src/**/*.test.ts
```

### Typecheck Command

```bash
cd /path/to/monorepo && npx tsc --noEmit -p apps/worker/tsconfig.json
```

---

### Task 1: Create SqlOperationProgressAdapter + tests

**Files:**
- Create: `apps/worker/src/adapters/operation-progress-sql.ts`
- Create: `apps/worker/src/adapters/operation-progress-sql.test.ts`

**Implementation:**

The adapter needs a single `report()` method that maps to different SQL statements based on `update.status`:

1. **`status = 'running'`** (non-terminal):
   ```sql
   UPDATE background_operations
      SET status = 'running',
          progress = $1,
          updated_at = now()
    WHERE id = $2
      AND status IN ('queued', 'running')
   ```
   - Allows `queued -> running` and `running -> running` (progress updates)
   - Does NOT set `completed_at` (non-terminal)

2. **`status = 'succeeded'`** (terminal):
   ```sql
   UPDATE background_operations
      SET status = 'succeeded',
          progress = 100,
          result = $1::jsonb,
          completed_at = now(),
          updated_at = now()
    WHERE id = $2
      AND status = 'running'
   ```
   - Only from `running`
   - Forces `progress = 100`, sets `completed_at`

3. **`status = 'failed'`** (terminal):
   ```sql
   UPDATE background_operations
      SET status = 'failed',
          progress = 100,
          error_code = $1,
          error_message = $2,
          completed_at = now(),
          updated_at = now()
    WHERE id = $3
      AND status IN ('queued', 'running')
   ```
   - From `queued` or `running` (handler can report failure before running, e.g., match not found at line 78)
   - Forces `progress = 100`, sets `completed_at`

**Tests to write (6 tests):**

1. `report running transitions from queued` — execute returns 1
2. `report running updates progress when already running` — execute returns 1
3. `report succeeded from running stores result and sets completed_at` — execute returns 1
4. `report failed from running stores error_code and error_message` — execute returns 1
5. `report failed from queued works (early failure)` — execute returns 1
6. `report on terminal state is silent no-op` — execute returns 0, no throw

**Important:** The `report()` method returns `Promise<void>` — it should never throw on state conflicts. If `execute()` returns 0 (no rows updated), silently return. This matches the handler's fire-and-forget usage pattern.

---

### Task 2: Wire SqlOperationProgressAdapter into main.ts

**Files:**
- Modify: `apps/worker/src/main.ts`

**Changes:**

1. Add import:
   ```typescript
   import { SqlOperationProgressAdapter } from './adapters/operation-progress-sql.ts';
   ```

2. In `createMatchEvalDeps`, replace the stub `operations` with the real adapter:
   ```typescript
   function createMatchEvalDeps(
     lock: MatchEvalDeps['lock'],
     matchState: MatchEvalDeps['matchState'],
     operations: MatchEvalDeps['operations']
   ): MatchEvalDeps {
     const ai = new MockAiProvider();
     return { ai, matchState, lock, operations };
   }
   ```

3. In `startWorker()`, create the adapter and pass it:
   ```typescript
   const operations = new SqlOperationProgressAdapter(sqlExecutor);
   // ...
   matchEvalDeps: createMatchEvalDeps(lock, matchState, operations),
   ```

4. Remove the inline stub `operations` object from `createMatchEvalDeps`.

5. Update the comment at line 95 to reflect only AI provider remains as stub.

---

### Verification:
- [x] All existing worker tests pass (113/113 green as of 2026-03-11)
- [x] New operation progress adapter tests pass (6 tests)
- [x] Typecheck clean
- [x] main.ts uses real `SqlOperationProgressAdapter` for operation progress
- [x] Worker bootstrap now uses real notification channel provider wiring; `main.ts` no longer keeps a `channel.dispatch()` stub
- [x] `MockAiProvider` still exists only as an explicit AI test/dummy provider option (not as a worker bootstrap stub)
