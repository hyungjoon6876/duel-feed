# Cycle 6: Report Triage + Notification Event SQL Adapters

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Replace all remaining worker stub adapters with SQL-backed implementations, making report-triage and notification-delivery queues production-ready for database connectivity.

**Architecture:** Extract a shared `SqlExecutor` interface from `MatchStateSqlExecutor`, then build `SqlReportTriageAdapters` and `SqlNotificationEventAdapter` on top. PgSqlExecutor implements the shared interface. All SQL adapters are testable with fake executors.

**Tech Stack:** TypeScript, node:test, pg (already installed)

---

### Task 1: Extract shared SqlExecutor + Report Triage SQL adapters

**Files:**
- Create: `apps/worker/src/adapters/sql-executor.ts`
- Modify: `apps/worker/src/adapters/match-state-sql.ts` (import from shared)
- Modify: `apps/worker/src/adapters/pg-executor.ts` (implement shared)
- Create: `apps/worker/src/adapters/report-triage-sql.ts`
- Create: `apps/worker/src/adapters/report-triage-sql.test.ts`

**Adapters needed (per report-triage-handler.ts):**

1. `ReportStateAdapter.getReportStatus(reportId)`:
   - SQL: `SELECT status FROM reports WHERE id = $1`
   - Returns status string or null

2. `ModeratorPoolAdapter.getAvailableModerators()`:
   - SQL: Query users WHERE role IN ('MODERATOR','ADMIN') AND status = 'active'
   - LEFT JOIN report_assignments to count active cases (unassigned_at IS NULL)
   - With reports WHERE status IN ('open','in_review')
   - Returns array of `{ userId, role, activeCaseCount }`

3. `ReportAssignmentAdapter.createAssignment(input)`:
   - SQL: `INSERT INTO report_assignments (id, report_id, assignee_user_id, assigned_by_user_id, queue_priority, reason) VALUES (gen_random_uuid(), $1, $2, $3, $4, $5) RETURNING id, created_at`
   - Returns ok/error result

---

### Task 2: Notification Event SQL adapter

**Files:**
- Create: `apps/worker/src/adapters/notification-event-sql.ts`
- Create: `apps/worker/src/adapters/notification-event-sql.test.ts`

**Adapters needed (per notification-delivery-handler.ts):**

1. `NotificationEventAdapter.getEvent(eventId)`:
   - SQL: `SELECT id, status, attempt_count, channel, payload FROM notification_events WHERE id = $1 FOR UPDATE`

2. `NotificationEventAdapter.markSent(eventId)`:
   - SQL: `UPDATE notification_events SET status='sent', last_error=NULL, next_attempt_at=NULL, updated_at=now() WHERE id=$1 AND status != 'sent'`

3. `NotificationEventAdapter.markFailed(eventId, input)`:
   - SQL: `UPDATE notification_events SET status='failed', attempt_count=$1, last_error=$2, next_attempt_at=$3::timestamptz, updated_at=now() WHERE id=$4`

---

### Task 3: Wire all into main.ts

**Files:**
- Modify: `apps/worker/src/main.ts`

Replace stub triage + notification deps with real SQL adapters using existing pgPool.

---

### Verification:
- [x] All existing worker tests pass (113/113 green as of 2026-03-11)
- [x] New triage adapter tests pass
- [x] New notification adapter tests pass
- [x] Typecheck clean
- [x] main.ts uses real adapters for all 3 queues; only explicit `createAiProvider('mock', { allowMock: true })` test mode remains
