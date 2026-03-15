# Duel Feed MVP Full Implementation Plan

> **For agentic workers:** REQUIRED: Use superpowers:subagent-driven-development (if subagents available) or superpowers:executing-plans to implement this plan. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** In-memory API stores를 PostgreSQL로 전환하고, Docker Compose 인프라를 구성하고, Next.js 프론트엔드를 구현하여 MVP 서비스를 출시 가능 상태로 만든다.

**Architecture:** API 서버는 native `node:http` + DI 패턴으로 모든 store를 SQL adapter로 교체한다. Worker는 이미 실 adapter가 완성되어 있다. 프론트엔드는 Next.js App Router + Tailwind CSS로 구축하며, API 서버와 통신한다. 인프라는 Docker Compose로 API/Worker/Postgres/Redis/Cloudflared를 하나의 스택으로 관리한다.

**Tech Stack:** Node.js 25, TypeScript, PostgreSQL 16, Redis 7, Prisma, BullMQ, Next.js 15, Tailwind CSS 4, Docker Compose

**Revision:** v3 (2026-03-15) — v2 리뷰에서 발견된 6개 잔여 이슈 추가 반영

---

## 전체 구조도

```
Phase 1: Infrastructure Foundation           (Task 1-3)
Phase 2: DB Migration & Stored Procedures    (Task 4-5)
Phase 3: SQL Adapter Layer                   (Task 6-20)
Phase 4: Cursor Signing & Rate Limit Wiring  (Task 21-22)
Phase 5: API DI Wiring & Integration        (Task 23-24)
Phase 6: Frontend Foundation                 (Task 25-28)
Phase 7: Frontend Core Features              (Task 29-34)
Phase 8: Frontend Admin/Moderation           (Task 35-39)
Phase 9: Missing FR Implementation           (Task 40-44)
Phase 10: Test Suite (E2E/Contract/Load)     (Task 45-49)
Phase 11: Production Infra & Release Gate    (Task 50-53)
```

### 기존 plan v1 대비 변경 사항 (v2)

| 이슈 | 수정 내용 |
|---|---|
| API 포트 3200→18080 | PLAN.md §11.1 기준 `18080`으로 통일 |
| UserStore/OAuthStateStore SQL | 이미 존재 확인 (`user-store-db-adapter.ts`, `oauth-state-db-adapter.ts`), DI wiring Task에서 연결 |
| ReportAssignment/Review/Appeal SQL | 별도 Task 추가 (Task 17-19) |
| 상태 전이 저장 프로시저 | Phase 2에 `assert_*` + `sp_transition_*` 마이그레이션 Task 추가 |
| 커서 HMAC 서명 | Phase 4에 별도 Task 추가 |
| FR-16 레이트 리밋 엔드포인트 연결 | Phase 4에 별도 Task 추가 |
| Cloudflare Access 정책 | Phase 11에서 admin 경로 보호 규칙 포함 |
| docker-compose.prod.yml | Phase 11에 프로덕션 compose 추가 |
| Node.js 25 Dockerfile | `FROM node:22-alpine` → `FROM node:lts-alpine` (LTS) + `NODE_VERSION` ARG |
| 프론트엔드 누락 페이지 | 캐릭터 편집, 매치 게시, 로그아웃, 법적요청 상세, 2인 승인 UI 추가 |
| E2E 테스트 | PLAN.md §14.3의 11개 필수 시나리오 별도 Phase로 추가 |
| Contract 테스트 | Schemathesis 기반 OpenAPI 검증 Task 추가 |
| 부하/Soak 테스트 | k6 smoke/peak/soak 3종 Task 추가 |
| Prometheus 메트릭 | FR-09 `/metrics` 구현 Task 추가 |
| report_targets drift repair | FR-18 Task에 포함 |
| FR-14 PII 익명화 | 다중 테이블 트랜잭션 + tombstone user Task 추가 |
| FR-23 OAuth PKCE DB 연결 | 기존 SQL adapter를 실 콜백 플로우에 연결 + PKCE/state 검증 테스트 Task 추가 (v3) |
| FR-05 댓글 상태 게이트 | 댓글 작성 시 match.status 검증 로직 명시 (v3) |
| sp_transition 오류 수정 | `evaluation_failed→evaluating` 직접 전이 제거 (v3) |
| FR-02 TOCTOU 소유권 검증 | CharacterStore.patch에 requestingUserId 추가 (v3) |
| FR-16 댓글 이중 윈도우 | comment_write 버킷 1s+60s 이중 키 (v3) |
| FR-18 cron 스케줄 | BullMQ repeatable jobs로 정리잡/drift repair 스케줄링 (v3) |

---

## Phase 1: Infrastructure Foundation

### Task 1: Docker Compose 기본 구성

PostgreSQL, Redis, API, Worker를 하나의 docker-compose로 기동하는 설정.

**Files:**
- Create: `infra/docker/docker-compose.yml`
- Create: `infra/docker/Dockerfile.api`
- Create: `infra/docker/Dockerfile.worker`
- Create: `infra/docker/.dockerignore`

- [ ] **Step 1: docker-compose.yml 작성**

```yaml
# infra/docker/docker-compose.yml
version: "3.9"

services:
  postgres:
    image: postgres:16-alpine
    environment:
      POSTGRES_DB: duel_feed
      POSTGRES_USER: duel_feed
      POSTGRES_PASSWORD_FILE: /run/secrets/db_password
    ports:
      - "5432:5432"
    volumes:
      - pg_data:/var/lib/postgresql/data
    secrets:
      - db_password
    healthcheck:
      test: ["CMD-SHELL", "pg_isready -U duel_feed"]
      interval: 5s
      timeout: 3s
      retries: 5

  redis:
    image: redis:7-alpine
    command: redis-server --appendonly yes --maxmemory 256mb --maxmemory-policy allkeys-lru
    ports:
      - "6379:6379"
    volumes:
      - redis_data:/data
    healthcheck:
      test: ["CMD", "redis-cli", "ping"]
      interval: 5s
      timeout: 3s
      retries: 5

  api:
    build:
      context: ../..
      dockerfile: infra/docker/Dockerfile.api
    ports:
      - "18080:18080"
    env_file:
      - ../../env/.env.dev
    environment:
      DATABASE_URL: postgresql://duel_feed:${DB_PASSWORD:-devpassword}@postgres:5432/duel_feed
      REDIS_URL: redis://redis:6379
      NODE_ENV: development
      API_PORT: 18080
    depends_on:
      postgres:
        condition: service_healthy
      redis:
        condition: service_healthy

  worker:
    build:
      context: ../..
      dockerfile: infra/docker/Dockerfile.worker
    env_file:
      - ../../env/.env.dev
    environment:
      DATABASE_URL: postgresql://duel_feed:${DB_PASSWORD:-devpassword}@postgres:5432/duel_feed
      REDIS_URL: redis://redis:6379
      NODE_ENV: development
      AI_PROVIDER: mock
    depends_on:
      postgres:
        condition: service_healthy
      redis:
        condition: service_healthy

volumes:
  pg_data:
  redis_data:

secrets:
  db_password:
    file: ../../env/.secret.db_password
```

- [ ] **Step 2: Dockerfile.api 작성**

```dockerfile
# infra/docker/Dockerfile.api
FROM node:lts-alpine AS base
RUN corepack enable && corepack prepare pnpm@10.6.0 --activate
WORKDIR /app

COPY pnpm-lock.yaml pnpm-workspace.yaml package.json ./
COPY packages/types/package.json packages/types/
COPY packages/config/package.json packages/config/
COPY packages/db/package.json packages/db/
COPY apps/api/package.json apps/api/

RUN pnpm install --frozen-lockfile --prod=false

COPY packages/ packages/
COPY apps/api/ apps/api/

ENV API_PORT=18080
EXPOSE 18080
CMD ["node", "--import", "tsx", "apps/api/src/main.ts"]
```

- [ ] **Step 3: Dockerfile.worker 작성**

```dockerfile
# infra/docker/Dockerfile.worker
FROM node:lts-alpine AS base
RUN corepack enable && corepack prepare pnpm@10.6.0 --activate
WORKDIR /app

COPY pnpm-lock.yaml pnpm-workspace.yaml package.json ./
COPY packages/types/package.json packages/types/
COPY packages/config/package.json packages/config/
COPY packages/db/package.json packages/db/
COPY apps/worker/package.json apps/worker/

RUN pnpm install --frozen-lockfile --prod=false

COPY packages/ packages/
COPY apps/worker/ apps/worker/

CMD ["node", "--import", "tsx", "apps/worker/src/main.ts"]
```

- [ ] **Step 4: .dockerignore 작성**

```
node_modules
dist
.turbo
*.log
.env
.env.*
!.env.*.example
```

- [ ] **Step 5: DB 비밀번호 시크릿 파일 생성**

```bash
echo "devpassword" > env/.secret.db_password
echo ".secret.*" >> .gitignore
```

- [ ] **Step 6: docker compose up으로 기동 검증**

Run: `cd infra/docker && docker compose up -d postgres redis`
Expected: postgres와 redis가 healthy 상태

- [ ] **Step 7: Commit**

```bash
git add infra/docker/ .gitignore env/.secret.db_password
git commit -m "infra: add Docker Compose for Postgres, Redis, API, Worker"
```

---

### Task 2: Prisma 마이그레이션 실행 환경 구성

Docker PostgreSQL에 Prisma 마이그레이션을 적용하는 워크플로우 설정.

**Files:**
- Modify: `packages/db/package.json`
- Create: `scripts/ops/db-migrate.sh`

- [ ] **Step 1: db 패키지에 migrate 스크립트 추가**

```json
// packages/db/package.json - scripts에 추가
"migrate:deploy": "prisma migrate deploy",
"migrate:status": "prisma migrate status",
"db:push": "prisma db push",
"generate": "prisma generate"
```

- [ ] **Step 2: 마이그레이션 실행 스크립트 작성**

```bash
#!/usr/bin/env bash
# scripts/ops/db-migrate.sh
set -euo pipefail
cd "$(dirname "$0")/../../packages/db"
echo "[migrate] Checking migration status..."
npx prisma migrate status
echo "[migrate] Deploying migrations..."
npx prisma migrate deploy
echo "[migrate] Done."
```

- [ ] **Step 3: Docker PostgreSQL에 마이그레이션 적용 테스트**

Run: `DATABASE_URL=postgresql://duel_feed:devpassword@localhost:5432/duel_feed bash scripts/ops/db-migrate.sh`
Expected: 4개 마이그레이션 적용 성공

- [ ] **Step 4: Commit**

```bash
git add packages/db/package.json scripts/ops/db-migrate.sh
git commit -m "infra: add Prisma migration deploy script"
```

---

### Task 3: env 파일 정비

개발 환경에서 API와 Worker가 모두 기동할 수 있는 `.env.dev` 파일 작성.

**Files:**
- Create: `env/.env.dev`
- Modify: `env/.env.dev.example`

- [ ] **Step 1: .env.dev 실제 파일 작성 (gitignore 대상)**

```env
NODE_ENV=development
DATABASE_URL=postgresql://duel_feed:devpassword@localhost:5432/duel_feed
REDIS_URL=redis://localhost:6379

# Auth
GOOGLE_CLIENT_ID=placeholder-dev-client-id
GOOGLE_CLIENT_SECRET=placeholder-dev-secret
GOOGLE_CALLBACK_URL=http://localhost:3200/api/v1/auth/google/callback
JWT_ACCESS_SECRET=dev-jwt-access-secret-minimum-32-chars!!
JWT_REFRESH_SECRET=dev-jwt-refresh-secret-minimum-32-chars!!
CURSOR_SIGNING_SECRET=dev-cursor-signing-secret-min-32-chars!!
INTERNAL_API_TOKEN=dev-internal-api-token-placeholder

# OAuth fallback for dev
OAUTH_STATE_STORE_BACKEND=memory
OAUTH_STATE_ALLOW_IN_MEMORY_FALLBACK=1
USER_STORE_BACKEND=memory
USER_STORE_ALLOW_IN_MEMORY_FALLBACK=1

# Worker
QUEUE_PREFIX=duel-feed
QUEUE_ENV_SUFFIX=dev
AI_PROVIDER=mock

# Web
NEXT_PUBLIC_API_URL=http://localhost:3200/api/v1
```

- [ ] **Step 2: .gitignore에 .env.dev 추가**

`.gitignore`에 이미 `env/.env`와 `env/.env.*`가 있으므로 `.env.dev`는 자동 제외됨. `!env/.env.*.example`로 예제 파일만 추적.

- [ ] **Step 3: .env.dev.example 업데이트**

기존 example 파일에 누락된 키가 있으면 추가.

- [ ] **Step 4: Commit**

```bash
git add env/.env.dev.example
git commit -m "config: update env example with all required keys"
```

---

## Phase 3: SQL Adapter Layer

모든 in-memory store를 PostgreSQL SQL adapter로 교체. 각 adapter는 독립 파일이며 `SqlExecutor` 인터페이스에 의존한다.

### 공통 의존성: API SQL Executor

API 서버에서 사용할 SQL 실행기. Worker의 `sql-executor.ts` 패턴을 재사용.

**Files:**
- Create: `apps/api/src/db/sql-executor.ts`
- Create: `apps/api/src/db/pg-executor.ts`
- Create: `apps/api/src/db/pg-executor.test.ts`

---

### Task 6: API SQL Executor 생성

**Files:**
- Create: `apps/api/src/db/sql-executor.ts`
- Create: `apps/api/src/db/pg-executor.ts`
- Create: `apps/api/src/db/pg-executor.test.ts`

- [ ] **Step 1: SqlExecutor 인터페이스 작성**

```typescript
// apps/api/src/db/sql-executor.ts
export interface SqlExecutor {
  query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T[]>;
  queryOne<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T | null>;
  execute(sql: string, params?: unknown[]): Promise<number>;
}
```

- [ ] **Step 2: PgExecutor 구현 작성**

```typescript
// apps/api/src/db/pg-executor.ts
import pg from 'pg';
import type { SqlExecutor } from './sql-executor.ts';

export function createPgPool(databaseUrl: string): pg.Pool {
  return new pg.Pool({ connectionString: databaseUrl, max: 20 });
}

export class PgSqlExecutor implements SqlExecutor {
  constructor(private pool: pg.Pool) {}

  async query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T[]> {
    const result = await this.pool.query(sql, params);
    return result.rows as T[];
  }

  async queryOne<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T | null> {
    const rows = await this.query<T>(sql, params);
    return rows[0] ?? null;
  }

  async execute(sql: string, params?: unknown[]): Promise<number> {
    const result = await this.pool.query(sql, params);
    return result.rowCount ?? 0;
  }
}
```

- [ ] **Step 3: 단위 테스트 작성 (mock pool)**

```typescript
// apps/api/src/db/pg-executor.test.ts
import { describe, it, mock } from 'node:test';
import assert from 'node:assert/strict';
import { PgSqlExecutor } from './pg-executor.ts';

describe('PgSqlExecutor', () => {
  it('query returns rows', async () => {
    const mockPool = { query: mock.fn(async () => ({ rows: [{ id: '1' }], rowCount: 1 })) };
    const executor = new PgSqlExecutor(mockPool as any);
    const rows = await executor.query('SELECT 1');
    assert.deepEqual(rows, [{ id: '1' }]);
  });

  it('queryOne returns first row or null', async () => {
    const mockPool = { query: mock.fn(async () => ({ rows: [], rowCount: 0 })) };
    const executor = new PgSqlExecutor(mockPool as any);
    const row = await executor.queryOne('SELECT 1');
    assert.equal(row, null);
  });

  it('execute returns rowCount', async () => {
    const mockPool = { query: mock.fn(async () => ({ rows: [], rowCount: 3 })) };
    const executor = new PgSqlExecutor(mockPool as any);
    const count = await executor.execute('UPDATE x SET y=1');
    assert.equal(count, 3);
  });
});
```

- [ ] **Step 4: 테스트 실행**

Run: `cd apps/api && pnpm test`
Expected: 새 테스트 3개 포함 전체 PASS

- [ ] **Step 5: Commit**

```bash
git add apps/api/src/db/
git commit -m "feat(api): add SqlExecutor interface and PgSqlExecutor"
```

---

### Task 7: AuthSessionStore SQL Adapter

세션 저장을 `auth_sessions` 테이블로 전환.

**Files:**
- Create: `apps/api/src/auth/session-store-sql.ts`
- Create: `apps/api/src/auth/session-store-sql.test.ts`

- [ ] **Step 1: 테스트 작성**

```typescript
// apps/api/src/auth/session-store-sql.test.ts
import { describe, it, beforeEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import { SqlAuthSessionStore } from './session-store-sql.ts';
import type { SqlExecutor } from '../db/sql-executor.ts';

function createMockExecutor(overrides: Partial<SqlExecutor> = {}): SqlExecutor {
  return {
    query: mock.fn(async () => []),
    queryOne: mock.fn(async () => null),
    execute: mock.fn(async () => 0),
    ...overrides,
  };
}

describe('SqlAuthSessionStore', () => {
  it('issue inserts session and returns tokens', async () => {
    const db = createMockExecutor({
      queryOne: mock.fn(async () => ({ id: 'sess-1' })),
      query: mock.fn(async () => []), // count active sessions
    });
    const store = new SqlAuthSessionStore(db);
    const result = await store.issue('user-1');
    assert.ok(result.sessionId);
    assert.ok(result.refreshToken);
    assert.ok(result.accessToken === undefined); // access token은 JWT로 별도 생성
  });

  it('rotate with valid token returns new session', async () => {
    const db = createMockExecutor({
      queryOne: mock.fn(async (sql: string) => {
        if (sql.includes('SELECT')) return {
          id: 'sess-1', user_id: 'user-1',
          revoked_at: null, expires_at: new Date(Date.now() + 60000),
        };
        return { id: 'sess-2' };
      }),
    });
    const store = new SqlAuthSessionStore(db);
    const result = await store.rotate('old-refresh-token');
    assert.ok(result.ok);
  });

  it('rotate with revoked token returns reuse error', async () => {
    const db = createMockExecutor({
      queryOne: mock.fn(async () => ({
        id: 'sess-1', user_id: 'user-1',
        revoked_at: new Date(), revoked_reason: 'rotation',
        expires_at: new Date(Date.now() + 60000),
      })),
    });
    const store = new SqlAuthSessionStore(db);
    const result = await store.rotate('revoked-token');
    assert.ok(!result.ok);
  });

  it('revokeByRefreshToken marks session as revoked', async () => {
    const db = createMockExecutor({
      execute: mock.fn(async () => 1),
    });
    const store = new SqlAuthSessionStore(db);
    await store.revokeByRefreshToken('some-token', 'logout');
    assert.equal((db.execute as any).mock.callCount(), 1);
  });
});
```

- [ ] **Step 2: 테스트 실행 → 실패 확인**

Run: `cd apps/api && node --import tsx --test src/auth/session-store-sql.test.ts`
Expected: FAIL (SqlAuthSessionStore 미존재)

- [ ] **Step 3: SqlAuthSessionStore 구현**

```typescript
// apps/api/src/auth/session-store-sql.ts
import { randomBytes, createHash } from 'node:crypto';
import type { SqlExecutor } from '../db/sql-executor.ts';

export interface SessionIssueResult {
  sessionId: string;
  refreshToken: string;
}

export interface SessionRotateResult {
  ok: true; sessionId: string; refreshToken: string; userId: string;
} | {
  ok: false; code: 'INVALID_TOKEN' | 'EXPIRED' | 'REFRESH_TOKEN_REUSED'; userId?: string;
}

function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

export class SqlAuthSessionStore {
  constructor(private db: SqlExecutor, private maxSessionsPerUser = 5) {}

  async issue(userId: string, userAgent?: string, ipHash?: string): Promise<SessionIssueResult> {
    const refreshToken = randomBytes(32).toString('hex');
    const tokenHash = hashToken(refreshToken);
    const expiresAt = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000); // 30일

    // 최대 세션 초과 시 가장 오래된 세션 revoke
    const activeSessions = await this.db.query<{ id: string; created_at: Date }>(
      `SELECT id, created_at FROM auth_sessions
       WHERE user_id = $1 AND revoked_at IS NULL AND expires_at > NOW()
       ORDER BY created_at ASC`,
      [userId]
    );

    if (activeSessions.length >= this.maxSessionsPerUser) {
      const toRevoke = activeSessions.slice(0, activeSessions.length - this.maxSessionsPerUser + 1);
      for (const s of toRevoke) {
        await this.db.execute(
          `UPDATE auth_sessions SET revoked_at = NOW(), updated_at = NOW() WHERE id = $1`,
          [s.id]
        );
      }
    }

    const row = await this.db.queryOne<{ id: string }>(
      `INSERT INTO auth_sessions (user_id, refresh_token_hash, user_agent, ip_hash, expires_at)
       VALUES ($1, $2, $3, $4, $5)
       RETURNING id`,
      [userId, tokenHash, userAgent ?? null, ipHash ?? null, expiresAt]
    );

    return { sessionId: row!.id, refreshToken };
  }

  async rotate(oldRefreshToken: string): Promise<SessionRotateResult> {
    const oldHash = hashToken(oldRefreshToken);

    const session = await this.db.queryOne<{
      id: string; user_id: string; revoked_at: Date | null;
      revoked_reason: string | null; expires_at: Date;
    }>(
      `SELECT id, user_id, revoked_at, expires_at
       FROM auth_sessions WHERE refresh_token_hash = $1`,
      [oldHash]
    );

    if (!session) return { ok: false, code: 'INVALID_TOKEN' };
    if (session.expires_at < new Date()) return { ok: false, code: 'EXPIRED', userId: session.user_id };

    if (session.revoked_at) {
      // Rotation replay → revoke ALL sessions for this user
      await this.db.execute(
        `UPDATE auth_sessions SET revoked_at = NOW(), updated_at = NOW()
         WHERE user_id = $1 AND revoked_at IS NULL`,
        [session.user_id]
      );
      return { ok: false, code: 'REFRESH_TOKEN_REUSED', userId: session.user_id };
    }

    // Revoke old session
    await this.db.execute(
      `UPDATE auth_sessions SET revoked_at = NOW(), updated_at = NOW()
       WHERE id = $1`,
      [session.id]
    );

    // Issue new
    const result = await this.issue(session.user_id);
    return { ok: true, ...result, userId: session.user_id };
  }

  async revokeByRefreshToken(refreshToken: string, reason: string): Promise<void> {
    const hash = hashToken(refreshToken);
    await this.db.execute(
      `UPDATE auth_sessions SET revoked_at = NOW(), updated_at = NOW()
       WHERE refresh_token_hash = $1 AND revoked_at IS NULL`,
      [hash]
    );
  }

  async revokeAllForUser(userId: string): Promise<number> {
    return this.db.execute(
      `UPDATE auth_sessions SET revoked_at = NOW(), updated_at = NOW()
       WHERE user_id = $1 AND revoked_at IS NULL`,
      [userId]
    );
  }
}
```

- [ ] **Step 4: 테스트 실행 → PASS 확인**

Run: `cd apps/api && node --import tsx --test src/auth/session-store-sql.test.ts`
Expected: PASS (4 tests)

- [ ] **Step 5: Commit**

```bash
git add apps/api/src/auth/session-store-sql.*
git commit -m "feat(api): add SqlAuthSessionStore for auth_sessions table"
```

---

### Task 8: CharacterStore SQL Adapter

`characters` 테이블 CRUD.

**Files:**
- Create: `apps/api/src/characters/character-store-sql.ts`
- Create: `apps/api/src/characters/character-store-sql.test.ts`

- [ ] **Step 1: 테스트 작성**

CharacterStore 인터페이스의 모든 메서드를 커버: `get`, `create`, `listPublic`, `patch`.

```typescript
// apps/api/src/characters/character-store-sql.test.ts
import { describe, it, mock } from 'node:test';
import assert from 'node:assert/strict';
import { SqlCharacterStore } from './character-store-sql.ts';

const mockDb = (rows: unknown[] = []) => ({
  query: mock.fn(async () => rows),
  queryOne: mock.fn(async () => rows[0] ?? null),
  execute: mock.fn(async () => 1),
});

describe('SqlCharacterStore', () => {
  it('get returns character by id', async () => {
    const row = { id: 'c1', name: 'Test', creator_user_id: 'u1', visibility: 'public', created_at: new Date() };
    const store = new SqlCharacterStore(mockDb([row]) as any);
    const c = await store.get('c1');
    assert.equal(c?.id, 'c1');
  });

  it('get returns null if not found', async () => {
    const store = new SqlCharacterStore(mockDb() as any);
    const c = await store.get('missing');
    assert.equal(c, null);
  });

  it('create inserts and returns character', async () => {
    const row = { id: 'c2', name: 'New' };
    const store = new SqlCharacterStore(mockDb([row]) as any);
    const c = await store.create({
      creatorUserId: 'u1', name: 'New', summary: 'A new char',
      avatarUrl: 'https://example.com/img.png',
      coreStats: { power: 50, speed: 50, range: 50, durability: 50 },
      traits: {}, isOriginalConfirmed: true,
    });
    assert.ok(c.id);
  });

  it('listPublic returns visible characters', async () => {
    const rows = [
      { id: 'c1', visibility: 'public', created_at: new Date() },
      { id: 'c2', visibility: 'public', created_at: new Date() },
    ];
    const store = new SqlCharacterStore(mockDb(rows) as any);
    const result = await store.listPublic({ limit: 20 });
    assert.equal(result.items.length, 2);
  });

  it('patch updates fields with ownership guard', async () => {
    const updated = { id: 'c1', name: 'Updated', updated_at: new Date() };
    const store = new SqlCharacterStore(mockDb([updated]) as any);
    const c = await store.patch('c1', { name: 'Updated' }, { userId: 'u1', role: 'USER' });
    assert.equal(c?.name, 'Updated');
  });

  it('patch rejects non-owner USER', async () => {
    const store = new SqlCharacterStore(mockDb() as any); // returns null = no match
    const c = await store.patch('c1', { name: 'Hack' }, { userId: 'other', role: 'USER' });
    assert.equal(c, null); // ownership WHERE clause filters out
  });
});
```

- [ ] **Step 2: 테스트 실행 → 실패 확인**

Run: `cd apps/api && node --import tsx --test src/characters/character-store-sql.test.ts`
Expected: FAIL

- [ ] **Step 3: SqlCharacterStore 구현**

```typescript
// apps/api/src/characters/character-store-sql.ts
import type { SqlExecutor } from '../db/sql-executor.ts';

interface CharacterRow {
  id: string; creator_user_id: string; name: string; summary: string;
  avatar_url: string; core_stats: Record<string, number>;
  traits: Record<string, unknown>; meta: Record<string, unknown>;
  is_original_confirmed: boolean; visibility: string;
  created_at: Date; updated_at: Date;
}

interface CreateInput {
  creatorUserId: string; name: string; summary: string;
  avatarUrl: string; coreStats: Record<string, number>;
  traits: Record<string, unknown>; isOriginalConfirmed: boolean;
}

interface ListOptions {
  limit: number; cursor?: string; visibility?: string;
}

function rowToCharacter(row: CharacterRow) {
  return {
    id: row.id, creatorUserId: row.creator_user_id,
    name: row.name, summary: row.summary, avatarUrl: row.avatar_url,
    coreStats: row.core_stats, traits: row.traits, meta: row.meta,
    isOriginalConfirmed: row.is_original_confirmed,
    visibility: row.visibility,
    createdAt: row.created_at, updatedAt: row.updated_at,
  };
}

export class SqlCharacterStore {
  constructor(private db: SqlExecutor) {}

  async get(id: string) {
    const row = await this.db.queryOne<CharacterRow>(
      `SELECT * FROM characters WHERE id = $1`, [id]
    );
    return row ? rowToCharacter(row) : null;
  }

  async create(input: CreateInput) {
    const row = await this.db.queryOne<CharacterRow>(
      `INSERT INTO characters (creator_user_id, name, summary, avatar_url, core_stats, traits, is_original_confirmed, visibility)
       VALUES ($1, $2, $3, $4, $5, $6, $7, 'public')
       RETURNING *`,
      [input.creatorUserId, input.name, input.summary, input.avatarUrl,
       JSON.stringify(input.coreStats), JSON.stringify(input.traits),
       input.isOriginalConfirmed]
    );
    return rowToCharacter(row!);
  }

  async listPublic(opts: ListOptions) {
    const params: unknown[] = [opts.limit + 1];
    let sql = `SELECT * FROM characters
               WHERE visibility = 'public' AND is_original_confirmed = true`;
    if (opts.cursor) {
      sql += ` AND (created_at, id) < ($2, $3)`;
      const [ts, id] = opts.cursor.split(':');
      params.push(new Date(ts), id);
    }
    sql += ` ORDER BY created_at DESC, id DESC LIMIT $1`;

    const rows = await this.db.query<CharacterRow>(sql, params);
    const hasMore = rows.length > opts.limit;
    const items = (hasMore ? rows.slice(0, opts.limit) : rows).map(rowToCharacter);
    const nextCursor = hasMore && items.length > 0
      ? `${items[items.length - 1].createdAt.toISOString()}:${items[items.length - 1].id}`
      : undefined;

    return { items, nextCursor };
  }

  async patch(id: string, fields: Partial<{ name: string; summary: string; avatarUrl: string; coreStats: Record<string, number>; traits: Record<string, unknown>; visibility: string }>, actor: { userId: string; role: string }) {
    const sets: string[] = [];
    const params: unknown[] = [];
    let idx = 1;

    for (const [key, value] of Object.entries(fields)) {
      const col = key === 'avatarUrl' ? 'avatar_url'
        : key === 'coreStats' ? 'core_stats'
        : key === 'isOriginalConfirmed' ? 'is_original_confirmed'
        : key;
      sets.push(`${col} = $${idx}`);
      params.push(key === 'coreStats' || key === 'traits' ? JSON.stringify(value) : value);
      idx++;
    }
    sets.push(`updated_at = NOW()`);
    params.push(id);

    // TOCTOU 방지: 소유권을 UPDATE WHERE 절에서 직접 검증 (PLAN.md §3.7 rule 2)
    const ownerGuard = actor.role === 'MODERATOR' || actor.role === 'ADMIN'
      ? '' // MODERATOR+ 는 타인 캐릭터 수정 가능
      : ` AND creator_user_id = $${++idx}`;
    if (ownerGuard) params.push(actor.userId);

    const row = await this.db.queryOne<CharacterRow>(
      `UPDATE characters SET ${sets.join(', ')} WHERE id = $${idx - (ownerGuard ? 1 : 0)}${ownerGuard} RETURNING *`,
      params
    );
    return row ? rowToCharacter(row) : null;
  }
}
```

- [ ] **Step 4: 테스트 실행 → PASS 확인**

Run: `cd apps/api && node --import tsx --test src/characters/character-store-sql.test.ts`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add apps/api/src/characters/character-store-sql.*
git commit -m "feat(api): add SqlCharacterStore for characters table"
```

---

### Task 9: MatchStore SQL Adapter

`matches` + `daily_permissions` 테이블 연동. 상태전이 가드 포함.

**Files:**
- Create: `apps/api/src/matches/match-store-sql.ts`
- Create: `apps/api/src/matches/match-store-sql.test.ts`

- [ ] **Step 1: 테스트 작성**

핵심 시나리오: create (일일 제한 포함), get, list, publish, completeEvaluation (성공/실패), 상태전이 가드.

- [ ] **Step 2: 테스트 실행 → 실패 확인**
- [ ] **Step 3: SqlMatchStore 구현**

핵심 SQL:
- `create`: `INSERT INTO matches` + `INSERT INTO daily_permissions` (unique constraint로 일일 제한)
- `get`: `SELECT * FROM matches WHERE id = $1`
- `list`: cursor 기반 `SELECT` with `(published_at, id)` 정렬
- `publish`: `UPDATE matches SET published_at = NOW(), status = ... WHERE id = $1 AND status IN ('evaluated', 'evaluation_failed')`
- `completeEvaluationSuccess`: `UPDATE matches SET status = 'evaluated', ai_result = $2 WHERE id = $1 AND status = 'evaluating'`
- `completeEvaluationFailure`: `UPDATE matches SET status = 'evaluation_failed' WHERE id = $1 AND status = 'evaluating'`

- [ ] **Step 4: 테스트 실행 → PASS 확인**
- [ ] **Step 5: Commit**

---

### Task 10: VoteStore SQL Adapter

`votes` 테이블 연동. unique(match_id, user_id) 제약.

**Files:**
- Create: `apps/api/src/votes/vote-store-sql.ts`
- Create: `apps/api/src/votes/vote-store-sql.test.ts`

- [ ] **Step 1: 테스트 작성**

시나리오: create (성공), create (중복 → 409), summarize (집계).

- [ ] **Step 2: 테스트 실행 → 실패 확인**
- [ ] **Step 3: SqlVoteStore 구현**

핵심 SQL:
- `create`: `INSERT INTO votes (match_id, user_id, side) VALUES ($1, $2, $3) ON CONFLICT (match_id, user_id) DO NOTHING RETURNING *` → rowCount 0이면 duplicate
- `summarize`: `SELECT side, COUNT(*) FROM votes WHERE match_id = $1 GROUP BY side`

- [ ] **Step 4: 테스트 실행 → PASS 확인**
- [ ] **Step 5: Commit**

---

### Task 11: CommentStore SQL Adapter

`comments` 테이블 CRUD + soft delete.

**Files:**
- Create: `apps/api/src/comments/comment-store.ts` (인터페이스 + 클래스)
- Create: `apps/api/src/comments/comment-store-sql.ts`
- Create: `apps/api/src/comments/comment-store-sql.test.ts`

- [ ] **Step 1: CommentStore 인터페이스 정의**
- [ ] **Step 2: 테스트 작성**

시나리오: create, list (cursor + soft-delete 제외), softDelete, listWithDeleted (MODERATOR).

- [ ] **Step 3: 테스트 실행 → 실패 확인**
- [ ] **Step 4: SqlCommentStore 구현**

핵심 SQL:
- `create`: `INSERT INTO comments (match_id, user_id, content, status) VALUES (...) RETURNING *`
- `list`: `SELECT * FROM comments WHERE match_id = $1 AND deleted_at IS NULL ORDER BY created_at ASC`
- `softDelete`: `UPDATE comments SET deleted_at = NOW(), status = 'deleted', updated_at = NOW() WHERE id = $1`
- `listWithDeleted`: `SELECT * FROM comments WHERE match_id = $1 ORDER BY created_at ASC` (MODERATOR+)

- [ ] **Step 5: 테스트 실행 → PASS 확인**
- [ ] **Step 6: Commit**

---

### Task 12: ReportStore SQL Adapter

`reports` + `report_targets` + 자동 제한 로직.

**Files:**
- Create: `apps/api/src/reports/report-store.ts`
- Create: `apps/api/src/reports/report-store-sql.ts`
- Create: `apps/api/src/reports/report-store-sql.test.ts`

- [ ] **Step 1: 테스트 작성**

시나리오: create (정상), create (중복 → 409), 3인 distinct reporter 자동 제한, list (cursor + 필터), get.

- [ ] **Step 2: 테스트 실행 → 실패 확인**
- [ ] **Step 3: SqlReportStore 구현**

핵심 SQL:
- `create`: `INSERT INTO reports (...) RETURNING *` + `SELECT refresh_report_target_counts($1, $2)` (DB function 호출로 자동 집계)
- unique constraint `(reporter_user_id, target_type, target_id, type)`로 중복 방지
- 3인 자동 제한: `SELECT distinct_reporter_count FROM report_targets WHERE target_type = $1 AND target_id = $2` → 3 이상이면 대상 콘텐츠 `limited` 전이

- [ ] **Step 4: 테스트 실행 → PASS 확인**
- [ ] **Step 5: Commit**

---

### Task 13: AuditLogStore SQL Adapter

`moderation_actions` 테이블 append-only.

**Files:**
- Create: `apps/api/src/audit/audit-log-store-sql.ts`
- Create: `apps/api/src/audit/audit-log-store-sql.test.ts`

- [ ] **Step 1: 테스트 작성**

시나리오: append (정상), list (필터), append-only 특성 확인.

- [ ] **Step 2: 테스트 실행 → 실패 확인**
- [ ] **Step 3: SqlAuditLogStore 구현**

핵심 SQL:
- `append`: `INSERT INTO moderation_actions (moderator_user_id, target_type, target_id, action, reason, metadata) VALUES (...) RETURNING *`
- `list`: `SELECT * FROM moderation_actions WHERE ... ORDER BY created_at DESC LIMIT $1`

- [ ] **Step 4: 테스트 실행 → PASS 확인**
- [ ] **Step 5: Commit**

---

### Task 14: IdempotencyStore SQL Adapter

`idempotency_keys` 테이블. 24시간 TTL.

**Files:**
- Create: `apps/api/src/idempotency/idempotency-store-sql.ts`
- Create: `apps/api/src/idempotency/idempotency-store-sql.test.ts`

- [ ] **Step 1: 테스트 작성**

시나리오: check (미존재 → null), save (저장), check (존재 → 반환), hash 불일치 → conflict.

- [ ] **Step 2: 테스트 실행 → 실패 확인**
- [ ] **Step 3: SqlIdempotencyStore 구현**

핵심 SQL:
- `check`: `SELECT * FROM idempotency_keys WHERE scope = $1 AND idempotency_key = $2 AND expires_at > NOW()`
- `save`: `INSERT INTO idempotency_keys (scope, idempotency_key, request_hash, response_status, response_body, resource_id, expires_at) VALUES (...) ON CONFLICT (scope, idempotency_key) DO NOTHING RETURNING *`

- [ ] **Step 4: 테스트 실행 → PASS 확인**
- [ ] **Step 5: Commit**

---

### Task 15: OperationStore SQL Adapter

`background_operations` 테이블.

**Files:**
- Create: `apps/api/src/operations/operation-store-sql.ts`
- Create: `apps/api/src/operations/operation-store-sql.test.ts`

- [ ] **Step 1: 테스트 작성**

시나리오: create, get, updateProgress (상태전이 가드), delete.

- [ ] **Step 2: 테스트 실행 → 실패 확인**
- [ ] **Step 3: SqlOperationStore 구현**
- [ ] **Step 4: 테스트 실행 → PASS 확인**
- [ ] **Step 5: Commit**

---

### Task 16: LegalRequestStore / NotificationEventStore / ChangeApprovalStore SQL Adapters

남은 3개 store를 한 번에 구현.

**Files:**
- Create: `apps/api/src/legal/legal-request-store-sql.ts`
- Create: `apps/api/src/legal/legal-request-store-sql.test.ts`
- Create: `apps/api/src/notifications/notification-event-store-sql.ts`
- Create: `apps/api/src/notifications/notification-event-store-sql.test.ts`
- Create: `apps/api/src/admin/change-approval-store-sql.ts`
- Create: `apps/api/src/admin/change-approval-store-sql.test.ts`

- [ ] **Step 1: LegalRequestStore SQL 테스트 + 구현**
- [ ] **Step 2: NotificationEventStore SQL 테스트 + 구현**
- [ ] **Step 3: ChangeApprovalStore SQL 테스트 + 구현**
- [ ] **Step 4: 전체 테스트 PASS 확인**
- [ ] **Step 5: Commit**

---

### Task 15a: RateLimiter Redis Adapter

다중 인스턴스 환경 대응을 위한 Redis 기반 rate limiter.

**Files:**
- Create: `apps/api/src/rate-limit/rate-limiter-redis.ts`
- Create: `apps/api/src/rate-limit/rate-limiter-redis.test.ts`

- [ ] **Step 1: 테스트 작성**

시나리오: hit (정상), hit (초과 → blocked), 윈도우 만료 후 리셋.

- [ ] **Step 2: 테스트 실행 → 실패 확인**
- [ ] **Step 3: RedisRateLimiter 구현**

Redis INCR + EXPIRE 패턴 사용. key: `rl:{bucket}:{userId}`, TTL: 윈도우 크기.

```typescript
// Lua script for atomic increment-and-check
const RATE_LIMIT_SCRIPT = `
  local key = KEYS[1]
  local limit = tonumber(ARGV[1])
  local window = tonumber(ARGV[2])
  local current = redis.call('INCR', key)
  if current == 1 then
    redis.call('EXPIRE', key, window)
  end
  return current
`;
```

- [ ] **Step 4: 테스트 실행 → PASS 확인**
- [ ] **Step 5: Commit**

---

## Phase 5: API DI Wiring & Integration

### Task 23: ApiServerDependencies 확장 및 SQL Adapter 연결

모든 store를 DI로 주입하고 환경변수에 따라 in-memory/SQL 전환.

**Files:**
- Modify: `apps/api/src/main.ts`

- [ ] **Step 1: ApiServerDependencies 인터페이스 확장**

기존 7개에서 전체 store 포함으로 확장:

```typescript
type ApiServerDependencies = {
  // 기존
  oauthStateStore?: OAuthStateStorePort;
  authSessionStore?: AuthSessionStore;
  googleOAuthClient?: GoogleOAuthClientPort;
  userStore?: UserStorePort;
  auditLogStore?: AuditLogStore;
  operationStore?: OperationStore;
  matchEvaluationQueue?: MatchEvaluationQueuePort;
  // 신규
  characterStore?: CharacterStorePort;
  matchStore?: MatchStorePort;
  voteStore?: VoteStorePort;
  commentStore?: CommentStorePort;
  reportStore?: ReportStorePort;
  idempotencyStore?: IdempotencyStorePort;
  legalRequestStore?: LegalRequestStorePort;
  notificationEventStore?: NotificationEventStorePort;
  changeApprovalStore?: ChangeApprovalStorePort;
  rateLimiter?: RateLimiterPort;
};
```

- [ ] **Step 2: main.ts 엔트리포인트에서 DB 연결 + SQL adapter 생성**

```typescript
// main.ts 하단 - 서버 시작 부분
const pool = createPgPool(process.env.DATABASE_URL!);
const db = new PgSqlExecutor(pool);

const server = createApiServer({
  authSessionStore: new SqlAuthSessionStore(db),
  characterStore: new SqlCharacterStore(db),
  matchStore: new SqlMatchStore(db),
  voteStore: new SqlVoteStore(db),
  // ... 나머지 SQL stores
});
```

- [ ] **Step 3: 기존 in-memory store 참조를 DI deps로 전환**

main.ts 내부에서 글로벌 변수로 사용하던 `characterStore`, `matchStore` 등을 `deps.characterStore ?? new InMemoryCharacterStore()` 패턴으로 교체.

- [ ] **Step 4: 전체 테스트 PASS 확인**

Run: `cd apps/api && pnpm test`
Expected: 88+ tests PASS (기존 테스트는 DI default로 in-memory 사용)

- [ ] **Step 5: Commit**

```bash
git add apps/api/src/main.ts
git commit -m "feat(api): wire SQL adapters via DI, fallback to in-memory"
```

---

### Task 24: API-DB Integration Test

실 PostgreSQL에서 API 엔드투엔드 테스트.

**Files:**
- Create: `apps/api/src/db-integration.test.ts`

- [ ] **Step 1: DB 통합 테스트 작성**

PostgreSQL이 있을 때만 실행. 기본적으로 skip.

```typescript
// apps/api/src/db-integration.test.ts
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';

const DB_URL = process.env.DATABASE_URL;
const skip = !DB_URL;

describe('API DB Integration', { skip }, () => {
  // 실 DB 연결로 createApiServer 생성 후 HTTP 요청으로 검증
  it('POST /characters creates in real DB', async () => { /* ... */ });
  it('POST /matches respects daily limit via DB unique', async () => { /* ... */ });
  it('POST /matches/:id/votes enforces unique(match_id, user_id)', async () => { /* ... */ });
});
```

- [ ] **Step 2: Docker PostgreSQL에서 통합 테스트 실행**

Run: `DATABASE_URL=postgresql://duel_feed:devpassword@localhost:5432/duel_feed cd apps/api && node --import tsx --test src/db-integration.test.ts`
Expected: PASS

- [ ] **Step 3: Commit**

---

> **Note:** Phase 4의 마이그레이션 수정은 Phase 2 (Task 4)로 이동됨. 이 섹션은 삭제.

---

## Phase 6: Frontend Foundation

### Task 25: Next.js 프로젝트 초기화

기존 stub을 Next.js App Router + Tailwind CSS로 교체.

**Files:**
- Rewrite: `apps/web/package.json`
- Create: `apps/web/next.config.ts`
- Create: `apps/web/tailwind.config.ts`
- Create: `apps/web/tsconfig.json`
- Create: `apps/web/postcss.config.mjs`
- Create: `apps/web/src/app/layout.tsx`
- Create: `apps/web/src/app/page.tsx`
- Create: `apps/web/src/app/globals.css`
- Delete: `apps/web/src/main.js`, `apps/web/src/main.test.js`, `apps/web/scripts/build.mjs`

- [ ] **Step 1: package.json 교체**

```json
{
  "name": "@duel-feed/web",
  "version": "0.1.0",
  "private": true,
  "type": "module",
  "scripts": {
    "dev": "next dev --port 3210",
    "build": "next build",
    "start": "next start --port 3210",
    "typecheck": "tsc --noEmit",
    "lint": "next lint"
  },
  "dependencies": {
    "next": "^15.0.0",
    "react": "^19.0.0",
    "react-dom": "^19.0.0"
  },
  "devDependencies": {
    "@types/node": "^22.13.10",
    "@types/react": "^19.0.0",
    "@types/react-dom": "^19.0.0",
    "tailwindcss": "^4.0.0",
    "@tailwindcss/postcss": "^4.0.0",
    "typescript": "^5.7.3"
  }
}
```

- [ ] **Step 2: next.config.ts 작성**

```typescript
// apps/web/next.config.ts
import type { NextConfig } from 'next';

const config: NextConfig = {
  output: 'standalone',
  async rewrites() {
    return [
      { source: '/api/:path*', destination: `${process.env.API_URL ?? 'http://localhost:3200'}/api/:path*` },
    ];
  },
};

export default config;
```

- [ ] **Step 3: Tailwind + PostCSS 설정**
- [ ] **Step 4: Root layout + 메인 페이지 작성**

```tsx
// apps/web/src/app/layout.tsx
import './globals.css';

export const metadata = { title: 'Duel Feed', description: 'VS Match Community' };

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="ko">
      <body className="bg-zinc-950 text-zinc-100 antialiased">
        {children}
      </body>
    </html>
  );
}
```

- [ ] **Step 5: pnpm install && dev 서버 기동 확인**

Run: `cd apps/web && pnpm install && pnpm dev`
Expected: localhost:3210에 페이지 렌더링

- [ ] **Step 6: Commit**

---

### Task 26: API 클라이언트 & 인증 컨텍스트

프론트엔드에서 API를 호출하는 공통 클라이언트 + 인증 상태 관리.

**Files:**
- Create: `apps/web/src/lib/api-client.ts`
- Create: `apps/web/src/lib/auth-context.tsx`
- Create: `apps/web/src/lib/types.ts`

- [ ] **Step 1: API 클라이언트 작성**

```typescript
// apps/web/src/lib/api-client.ts
const API_BASE = '/api/v1';

type ApiResponse<T> = { ok: true; data: T; meta?: { nextCursor?: string } }
  | { ok: false; error: { code: string; message: string; retryable: boolean } };

export async function apiFetch<T>(path: string, init?: RequestInit): Promise<ApiResponse<T>> {
  const res = await fetch(`${API_BASE}${path}`, {
    ...init,
    headers: { 'Content-Type': 'application/json', ...init?.headers },
    credentials: 'include',
  });
  return res.json();
}
```

- [ ] **Step 2: 인증 컨텍스트 작성**

React Context로 현재 사용자 정보/역할 관리. `/me` 호출로 초기화.

- [ ] **Step 3: Commit**

---

### Task 27: 공통 UI 컴포넌트

**Files:**
- Create: `apps/web/src/components/nav.tsx` (네비게이션 바)
- Create: `apps/web/src/components/button.tsx`
- Create: `apps/web/src/components/card.tsx`
- Create: `apps/web/src/components/pagination.tsx` (커서 기반)

- [ ] **Step 1: 네비게이션 바 (로고, 로그인, 역할별 메뉴)**
- [ ] **Step 2: 공통 Button / Card 컴포넌트**
- [ ] **Step 3: 커서 기반 Pagination 컴포넌트**
- [ ] **Step 4: Commit**

---

### Task 28: Google OAuth 로그인 플로우

**Files:**
- Create: `apps/web/src/app/login/page.tsx`
- Create: `apps/web/src/app/auth/callback/page.tsx`

- [ ] **Step 1: 로그인 페이지 (Google 로그인 버튼)**
- [ ] **Step 2: OAuth 콜백 처리 페이지**
- [ ] **Step 3: 로그인 후 리디렉트 로직**
- [ ] **Step 4: Commit**

---

## Phase 7: Frontend Core Features

### Task 29: 매치 목록 페이지 (피드)

**Files:**
- Create: `apps/web/src/app/matches/page.tsx`
- Create: `apps/web/src/components/match-card.tsx`

- [ ] **Step 1: MatchCard 컴포넌트 (캐릭터 VS 레이아웃, 투표 버튼, 투표 수)**
- [ ] **Step 2: 매치 목록 페이지 (커서 페이지네이션, 무한 스크롤 or 더보기)**
- [ ] **Step 3: Commit**

---

### Task 30: 매치 상세 페이지

**Files:**
- Create: `apps/web/src/app/matches/[id]/page.tsx`
- Create: `apps/web/src/components/vote-panel.tsx`
- Create: `apps/web/src/components/comment-section.tsx`

- [ ] **Step 1: 매치 상세 (캐릭터 비교, AI 판정 결과, 투표 현황)**
- [ ] **Step 2: 투표 패널 (left/right 선택, 중복 방지)**
- [ ] **Step 3: 댓글 섹션 (목록, 작성, 삭제)**
- [ ] **Step 4: Commit**

---

### Task 31: 캐릭터 갤러리 & 상세

**Files:**
- Create: `apps/web/src/app/characters/page.tsx`
- Create: `apps/web/src/app/characters/[id]/page.tsx`
- Create: `apps/web/src/components/character-card.tsx`
- Create: `apps/web/src/components/stat-radar.tsx` (능력치 차트)

- [ ] **Step 1: 캐릭터 갤러리 (그리드, 커서 페이지네이션)**
- [ ] **Step 2: 캐릭터 상세 (프로필, 능력치, 참여 매치 목록)**
- [ ] **Step 3: 능력치 레이더 차트 (SVG 기반)**
- [ ] **Step 4: Commit**

---

### Task 32: 캐릭터 생성 / 매치 생성 (CREATOR)

**Files:**
- Create: `apps/web/src/app/characters/new/page.tsx`
- Create: `apps/web/src/app/matches/new/page.tsx`
- Create: `apps/web/src/components/stat-slider.tsx`

- [ ] **Step 1: 캐릭터 생성 폼 (이름, 설명, 아바타 URL, 능력치 슬라이더, 원작 확인)**
- [ ] **Step 2: 매치 생성 폼 (캐릭터 2개 선택, 제목, 설명)**
- [ ] **Step 3: 역할 가드 (CREATOR+ 아니면 접근 차단)**
- [ ] **Step 4: Commit**

---

### Task 33: 신고 & 이의제기

**Files:**
- Create: `apps/web/src/components/report-dialog.tsx`
- Create: `apps/web/src/app/appeals/[reportId]/page.tsx`

- [ ] **Step 1: 신고 다이얼로그 (대상 타입, 유형 선택, 사유 입력)**
- [ ] **Step 2: 이의제기 페이지 (사유, 증거 URL)**
- [ ] **Step 3: Commit**

---

### Task 34: 내 프로필 / 내 캐릭터 / 내 매치

**Files:**
- Create: `apps/web/src/app/me/page.tsx`
- Create: `apps/web/src/app/me/characters/page.tsx`
- Create: `apps/web/src/app/me/matches/page.tsx`

- [ ] **Step 1: 프로필 페이지 (내 정보, 역할, 가입일)**
- [ ] **Step 2: 내 캐릭터 목록 (수정 링크)**
- [ ] **Step 3: 내 매치 목록 (상태, 투표 현황)**
- [ ] **Step 4: Commit**

---

## Phase 8: Frontend Admin / Moderation

### Task 35: 관리자 레이아웃 & 라우트 가드

**Files:**
- Create: `apps/web/src/app/admin/layout.tsx`
- Create: `apps/web/src/lib/role-guard.tsx`

- [ ] **Step 1: 관리자 레이아웃 (사이드바, MODERATOR+ 가드)**
- [ ] **Step 2: 역할 가드 HOC/훅**
- [ ] **Step 3: Commit**

---

### Task 36: 신고 대시보드 (MODERATOR)

**Files:**
- Create: `apps/web/src/app/admin/reports/page.tsx`
- Create: `apps/web/src/app/admin/reports/[id]/page.tsx`

- [ ] **Step 1: 신고 목록 (상태 필터, 타입 필터, 커서 페이지네이션)**
- [ ] **Step 2: 신고 상세 (대상 콘텐츠, 신고 이력, 리뷰 폼)**
- [ ] **Step 3: 리뷰 액션 (dismissed/action_taken/escalated + 조치 선택)**
- [ ] **Step 4: Commit**

---

### Task 37: 이의제기 대시보드 (ADMIN)

**Files:**
- Create: `apps/web/src/app/admin/appeals/page.tsx`
- Create: `apps/web/src/app/admin/appeals/[id]/page.tsx`

- [ ] **Step 1: 이의제기 목록 (상태 필터)**
- [ ] **Step 2: 이의제기 상세 (원본 신고, 판정 이력, 리뷰 폼)**
- [ ] **Step 3: Commit**

---

### Task 38: 법적 요청 관리 (ADMIN)

**Files:**
- Create: `apps/web/src/app/admin/legal/page.tsx`
- Create: `apps/web/src/app/admin/legal/new/page.tsx`

- [ ] **Step 1: 법적 요청 목록**
- [ ] **Step 2: 신규 생성 폼**
- [ ] **Step 3: 해결 처리 (reason + X-Confirm-Action)**
- [ ] **Step 4: Commit**

---

### Task 39: 사용자 관리 (ADMIN)

**Files:**
- Create: `apps/web/src/app/admin/users/page.tsx`

- [ ] **Step 1: 사용자 검색/목록**
- [ ] **Step 2: 역할 변경 / 정지 / 삭제 (2인 승인 워크플로우)**
- [ ] **Step 3: Commit**

---

## Phase 9: Missing FR Implementation

### Task 40: FR-18 데이터 보존 만료 잡

`idempotency_keys`, 만료 세션, 만료 로그 파티션 일 1회 정리.

**Files:**
- Create: `apps/worker/src/handlers/retention-cleanup-handler.ts`
- Create: `apps/worker/src/handlers/retention-cleanup-handler.test.ts`
- Modify: `scripts/ops/retention-cleanup.sh`

- [ ] **Step 1: 테스트 작성**

시나리오: 만료된 idempotency_keys 삭제, 만료된 auth_sessions 삭제, 실행 결과 로깅.

- [ ] **Step 2: 테스트 실행 → 실패 확인**
- [ ] **Step 3: RetentionCleanupHandler 구현**

```sql
-- 만료된 멱등성 키 삭제
DELETE FROM idempotency_keys WHERE expires_at < NOW();
-- 만료 + revoked된 세션 삭제 (30일 이상 경과)
DELETE FROM auth_sessions WHERE revoked_at IS NOT NULL AND revoked_at < NOW() - INTERVAL '30 days';
-- 만료된 OAuth state 삭제
DELETE FROM oauth_states WHERE expires_at < NOW() - INTERVAL '1 day';
-- 만료된 change approval 삭제
DELETE FROM admin_change_approvals WHERE expires_at < NOW() - INTERVAL '7 days';
```

- [ ] **Step 4: cron 실행 스크립트 업데이트**
- [ ] **Step 5: 테스트 실행 → PASS 확인**
- [ ] **Step 6: Commit**

---

### Task 41: FR-10 관리자 검색 API

신고/제한/삭제 내역 필터 조회.

**Files:**
- Modify: `apps/api/src/main.ts` (기존 `/admin/reports` 엔드포인트 강화)

- [ ] **Step 1: 기존 admin/reports 필터 파라미터 추가**

`?status=open&targetType=character&dateFrom=2026-01-01&dateTo=2026-12-31`

- [ ] **Step 2: moderation_actions 검색 API 추가**

`GET /api/v1/admin/moderation-actions?targetType=...&action=...`

- [ ] **Step 3: 테스트 추가**
- [ ] **Step 4: Commit**

---

### Task 42: FR-13/17 감사 추적 전수 적용

모든 ADMIN/MODERATOR write API에 before/after 스냅샷 + actor_role/trace_id/reason 저장.

**Files:**
- Modify: `apps/api/src/main.ts` (감사 로그 append 호출 추가)

- [ ] **Step 1: 감사로그 미적용 엔드포인트 식별**

report review, appeal review, user status change, character patch(moderator), match re-evaluate 등.

- [ ] **Step 2: 각 엔드포인트에 auditLogStore.append() 호출 추가**

before/after 스냅샷, request_id, trace_id, actor_role, reason 포함.

- [ ] **Step 3: 통합 테스트 추가**
- [ ] **Step 4: Commit**

---

### Task 43: FR-19 사유 의무화 전수 적용

모든 MODERATOR/ADMIN write API에 reason 필드 강제.

**Files:**
- Modify: `apps/api/src/main.ts`

- [ ] **Step 1: reason 미강제 엔드포인트 식별**
- [ ] **Step 2: Zod 스키마에 reason(10..1000) 추가**
- [ ] **Step 3: 테스트 추가 (reason 누락 → 400)**
- [ ] **Step 4: Commit**

---

## Phase 9 (계속): Dockerfile.web

### Task 44: Dockerfile.web 추가

**Files:**
- Create: `infra/docker/Dockerfile.web`
- Modify: `infra/docker/docker-compose.yml`

- [ ] **Step 1: Next.js standalone 빌드 Dockerfile**
- [ ] **Step 2: docker-compose에 web 서비스 추가**
- [ ] **Step 3: 전체 스택 기동 확인 (docker compose up)**
- [ ] **Step 4: Commit**

---

> **Note:** Cloudflare Tunnel 설정은 Phase 11 Task 51로 이동됨.

### (삭제됨: Task 39 → Phase 11 Task 51)

**Files:**
- Create: `infra/docker/cloudflared.yml`
- Modify: `infra/docker/docker-compose.yml`

- [ ] **Step 1: cloudflared 설정 파일 작성**

```yaml
tunnel: duel-feed
credentials-file: /etc/cloudflared/credentials.json
ingress:
  - hostname: duel-feed.example.com
    service: http://web:3210
  - hostname: api.duel-feed.example.com
    service: http://api:3200
  - service: http_status:404
```

- [ ] **Step 2: docker-compose에 cloudflared 서비스 추가**
- [ ] **Step 3: Commit**

---

> **Note:** k6 부하 테스트는 Phase 10 Task 47로 이동됨.

### (삭제됨: Task 40 → Phase 10 Task 47)

**Files:**
- Create: `tests/load/k6-smoke.js`
- Create: `tests/load/k6-peak.js`

- [ ] **Step 1: Smoke 테스트 (기본 시나리오)**

```javascript
// tests/load/k6-smoke.js
import http from 'k6/http';
import { check } from 'k6';

export const options = {
  vus: 10,
  duration: '30s',
  thresholds: {
    http_req_duration: ['p(95)<300', 'p(99)<900'],
    http_req_failed: ['rate<0.01'],
  },
};

export default function () {
  const res = http.get('http://localhost:3200/api/v1/matches');
  check(res, { 'status is 200': (r) => r.status === 200 });
}
```

- [ ] **Step 2: Peak 테스트 (100 RPS)**
- [ ] **Step 3: Commit**

---

> **Note:** Release Gate 업데이트는 Phase 11 Task 52로 이동됨.

### (삭제됨: Task 41 → Phase 11 Task 52)

**Files:**
- Modify: `.github/workflows/release-gate.yml`
- Modify: `scripts/ops/release-gate.sh`

- [ ] **Step 1: CI에서 Docker Compose로 통합 테스트 실행**
- [ ] **Step 2: API/Worker 테스트 → k6 smoke → 보안 헤더 체크 순서**
- [ ] **Step 3: 산출물 artifact 업로드**
- [ ] **Step 4: Commit**

---

## 테스트 전략 요약

| 레이어 | 도구 | 파일 위치 | 실행 방법 |
|---|---|---|---|
| **Unit (Store/Adapter)** | `node:test` + mock | `*-sql.test.ts`, `*.test.ts` | `pnpm --filter @duel-feed/api test` |
| **Integration (API)** | `node:test` + real HTTP | `*.integration.test.ts` | `pnpm --filter @duel-feed/api test:integration` (DATABASE_URL 필요) |
| **Integration (Worker)** | `node:test` + real Redis | `*.integration.test.ts` | `REDIS_URL=... pnpm --filter @duel-feed/worker test` |
| **E2E (Full Stack)** | Docker Compose + API 호출 | `tests/e2e/` | `docker compose up -d && node --test tests/e2e/` |
| **Load** | k6 | `tests/load/` | `k6 run tests/load/k6-smoke.js` |
| **Security** | OWASP ZAP baseline | CI | `zap-baseline.py -t http://api:3200` |

---

## 파일 구조 전체 맵

```
apps/api/src/
├── db/
│   ├── sql-executor.ts          (NEW - Task 4)
│   └── pg-executor.ts           (NEW - Task 4)
├── auth/
│   ├── session-store-sql.ts     (NEW - Task 5)
│   └── (기존 파일 유지)
├── characters/
│   ├── character-store-sql.ts   (NEW - Task 6)
│   └── (기존 파일 유지)
├── matches/
│   ├── match-store-sql.ts       (NEW - Task 7)
│   └── (기존 파일 유지)
├── votes/
│   ├── vote-store-sql.ts        (NEW - Task 8)
│   └── (기존 파일 유지)
├── comments/
│   ├── comment-store.ts         (NEW - Task 9)
│   └── comment-store-sql.ts     (NEW - Task 9)
├── reports/
│   ├── report-store.ts          (NEW - Task 10)
│   └── report-store-sql.ts      (NEW - Task 10)
├── audit/
│   └── audit-log-store-sql.ts   (NEW - Task 11)
├── idempotency/
│   └── idempotency-store-sql.ts (NEW - Task 12)
├── operations/
│   └── operation-store-sql.ts   (NEW - Task 13)
├── legal/
│   └── legal-request-store-sql.ts (NEW - Task 14)
├── notifications/
│   └── notification-event-store-sql.ts (NEW - Task 14)
├── admin/
│   └── change-approval-store-sql.ts (NEW - Task 14)
├── rate-limit/
│   └── rate-limiter-redis.ts    (NEW - Task 15)
├── main.ts                      (MODIFY - Task 16)
└── db-integration.test.ts       (NEW - Task 17)

apps/web/src/
├── app/
│   ├── layout.tsx               (NEW - Task 19)
│   ├── page.tsx                 (NEW - Task 19)
│   ├── globals.css              (NEW - Task 19)
│   ├── login/page.tsx           (NEW - Task 22)
│   ├── auth/callback/page.tsx   (NEW - Task 22)
│   ├── matches/
│   │   ├── page.tsx             (NEW - Task 23)
│   │   ├── [id]/page.tsx        (NEW - Task 24)
│   │   └── new/page.tsx         (NEW - Task 26)
│   ├── characters/
│   │   ├── page.tsx             (NEW - Task 25)
│   │   ├── [id]/page.tsx        (NEW - Task 25)
│   │   └── new/page.tsx         (NEW - Task 26)
│   ├── me/
│   │   ├── page.tsx             (NEW - Task 28)
│   │   ├── characters/page.tsx  (NEW - Task 28)
│   │   └── matches/page.tsx     (NEW - Task 28)
│   ├── appeals/
│   │   └── [reportId]/page.tsx  (NEW - Task 27)
│   └── admin/
│       ├── layout.tsx           (NEW - Task 29)
│       ├── reports/
│       │   ├── page.tsx         (NEW - Task 30)
│       │   └── [id]/page.tsx    (NEW - Task 30)
│       ├── appeals/
│       │   ├── page.tsx         (NEW - Task 31)
│       │   └── [id]/page.tsx    (NEW - Task 31)
│       ├── legal/
│       │   ├── page.tsx         (NEW - Task 32)
│       │   └── new/page.tsx     (NEW - Task 32)
│       └── users/page.tsx       (NEW - Task 33)
├── components/
│   ├── nav.tsx                  (NEW - Task 21)
│   ├── button.tsx               (NEW - Task 21)
│   ├── card.tsx                 (NEW - Task 21)
│   ├── pagination.tsx           (NEW - Task 21)
│   ├── match-card.tsx           (NEW - Task 23)
│   ├── vote-panel.tsx           (NEW - Task 24)
│   ├── comment-section.tsx      (NEW - Task 24)
│   ├── character-card.tsx       (NEW - Task 25)
│   ├── stat-radar.tsx           (NEW - Task 25)
│   ├── stat-slider.tsx          (NEW - Task 26)
│   ├── report-dialog.tsx        (NEW - Task 27)
│   └── role-guard.tsx           (NEW - Task 29)
├── lib/
│   ├── api-client.ts            (NEW - Task 20)
│   ├── auth-context.tsx         (NEW - Task 20)
│   └── types.ts                 (NEW - Task 20)
└── (config files)               (NEW - Task 19)

infra/docker/
├── docker-compose.yml           (NEW - Task 1)
├── Dockerfile.api               (NEW - Task 1)
├── Dockerfile.worker            (NEW - Task 1)
├── Dockerfile.web               (NEW - Task 38)
├── cloudflared.yml              (NEW - Task 39)
└── .dockerignore                (NEW - Task 1)

tests/
├── load/
│   ├── k6-smoke.js              (NEW - Task 40)
│   └── k6-peak.js               (NEW - Task 40)
└── e2e/                         (향후 추가)
```

---

## 의존성 그래프 (Task 실행 순서)

```
Task 1 (Docker Compose) ──┬── Task 2 (Prisma Migrate) ── Task 18 (Migration Fix)
                          │
Task 3 (env 정비) ────────┘
                          │
Task 4 (SQL Executor) ────┬── Task 5 (Session SQL)
                          ├── Task 6 (Character SQL)
                          ├── Task 7 (Match SQL)
                          ├── Task 8 (Vote SQL)
                          ├── Task 9 (Comment SQL)
                          ├── Task 10 (Report SQL)
                          ├── Task 11 (Audit SQL)
                          ├── Task 12 (Idempotency SQL)
                          ├── Task 13 (Operation SQL)
                          └── Task 14 (Legal/Notif/Approval SQL)

Task 15 (Redis Rate Limit) ─ 독립

Task 5-14 ──── Task 16 (DI Wiring) ──── Task 17 (DB Integration Test)

Task 19 (Next.js Init) ──── Task 20 (API Client) ──┬── Task 21 (UI Components)
                                                     ├── Task 22 (OAuth Flow)
                                                     ├── Task 23-28 (Core Pages)
                                                     └── Task 29-33 (Admin Pages)

Task 34-37 (Missing FRs) ─ 독립 (Phase 2 이후 아무 때나)

Task 38 (Dockerfile.web) ── Task 19 이후
Task 39 (Cloudflare) ── Task 38 이후
Task 40-41 (Load Test/CI) ── 모든 Task 이후
```

---

---

## Phase 2: DB Migration & Stored Procedures (v2 추가)

### Task 4: report_appeal_reviews 마이그레이션 함수명 수정

탐색에서 발견된 critical bug: `prevent_append_only_change()` 함수가 존재하지 않음.

**Files:**
- Modify: `packages/db/prisma/migrations/20260311_021000_report_appeal_reviews/migration.sql`

- [ ] **Step 1: 실제 함수명 확인**

baseline_guardrails에서 정의된 함수명이 `raise_append_only_violation()`인지 `prevent_append_only_mutation()`인지 확인.

- [ ] **Step 2: migration.sql에서 함수명 수정**

`prevent_append_only_change` → 실제 존재하는 함수명으로 교체.

- [ ] **Step 3: 마이그레이션 적용 테스트**

Run: `DATABASE_URL=... npx prisma migrate deploy`
Expected: 4개 마이그레이션 모두 성공

- [ ] **Step 4: Commit**

```bash
git add packages/db/prisma/migrations/
git commit -m "fix(db): correct append-only trigger function name in report_appeal_reviews migration"
```

---

### Task 5: 상태 전이 DB 가드 함수 & 저장 프로시저 마이그레이션

PLAN.md §7.9 필수 구현. `assert_*` 가드 + `sp_transition_*` 저장 프로시저.

**Files:**
- Create: `packages/db/prisma/migrations/20260315_000001_state_transition_guards/migration.sql`

- [ ] **Step 1: assert 함수 5개 작성**

```sql
-- assert_match_transition
CREATE OR REPLACE FUNCTION assert_match_transition(
  p_from match_status, p_to match_status,
  p_has_ai_result boolean, p_has_error_code boolean, p_open_report_count integer
) RETURNS void AS $$
BEGIN
  -- 허용 전이 매트릭스
  IF NOT (
    (p_from = 'evaluating' AND p_to = 'evaluated' AND p_has_ai_result) OR
    (p_from = 'evaluating' AND p_to = 'evaluation_failed' AND p_has_error_code) OR
    (p_from IN ('evaluated', 'evaluation_failed') AND p_to = 'limited' AND p_open_report_count >= 3) OR
    (p_from = 'limited' AND p_to IN ('evaluated', 'evaluation_failed')) OR
    (p_from IN ('evaluated', 'evaluation_failed', 'limited') AND p_to = 'archived')
    -- NOTE: evaluation_failed → evaluating 직접 전이 금지 (PLAN.md §7.3)
    -- 재평가는 반드시 POST /admin/matches/:id/re-evaluate → queue enqueue 경유
  ) THEN
    RAISE EXCEPTION 'INVALID_STATE_TRANSITION:match' USING ERRCODE = '23514';
  END IF;
END;
$$ LANGUAGE plpgsql IMMUTABLE;

-- assert_comment_transition
CREATE OR REPLACE FUNCTION assert_comment_transition(
  p_from comment_status, p_to comment_status,
  p_open_report_count integer, p_actor_role text
) RETURNS void AS $$
BEGIN
  IF NOT (
    (p_from = 'visible' AND p_to = 'hidden_by_report' AND p_open_report_count >= 3) OR
    (p_from = 'visible' AND p_to = 'deleted') OR
    (p_from = 'hidden_by_report' AND p_to = 'visible' AND p_actor_role IN ('MODERATOR', 'ADMIN')) OR
    (p_from = 'hidden_by_report' AND p_to = 'deleted')
  ) THEN
    RAISE EXCEPTION 'INVALID_STATE_TRANSITION:comment' USING ERRCODE = '23514';
  END IF;
END;
$$ LANGUAGE plpgsql IMMUTABLE;

-- assert_report_transition, assert_user_transition, assert_legal_request_transition
-- (동일 패턴으로 PLAN.md §8.3 상태전이 매트릭스 기반)
```

- [ ] **Step 2: sp_transition 저장 프로시저 3개 작성**

```sql
CREATE OR REPLACE FUNCTION sp_transition_match_status(
  p_match_id uuid, p_to_status match_status,
  p_ai_result jsonb DEFAULT NULL, p_error_code text DEFAULT NULL
) RETURNS TABLE(before_status match_status, after_status match_status) AS $$
DECLARE
  v_current match_status;
  v_open_reports integer;
BEGIN
  SELECT status INTO v_current FROM matches WHERE id = p_match_id FOR UPDATE;
  IF v_current IS NULL THEN RAISE EXCEPTION 'NOT_FOUND:match' USING ERRCODE = '02000'; END IF;

  SELECT COALESCE(open_count, 0) INTO v_open_reports
  FROM report_targets WHERE target_type = 'match' AND target_id = p_match_id;

  PERFORM assert_match_transition(
    v_current, p_to_status,
    p_ai_result IS NOT NULL, p_error_code IS NOT NULL,
    COALESCE(v_open_reports, 0)
  );

  UPDATE matches SET
    status = p_to_status,
    ai_result = COALESCE(p_ai_result, ai_result),
    evaluation_error_code = COALESCE(p_error_code, evaluation_error_code),
    evaluated_at = CASE WHEN p_to_status = 'evaluated' THEN NOW() ELSE evaluated_at END,
    limited_at = CASE WHEN p_to_status = 'limited' THEN NOW() ELSE limited_at END,
    archived_at = CASE WHEN p_to_status = 'archived' THEN NOW() ELSE archived_at END,
    evaluation_attempts = evaluation_attempts + CASE WHEN p_to_status IN ('evaluated', 'evaluation_failed') THEN 1 ELSE 0 END,
    updated_at = NOW()
  WHERE id = p_match_id;

  before_status := v_current;
  after_status := p_to_status;
  RETURN NEXT;
END;
$$ LANGUAGE plpgsql;
```

- [ ] **Step 3: 마이그레이션 적용 + 테스트**

Run: `DATABASE_URL=... npx prisma migrate deploy`

- [ ] **Step 4: 저장 프로시저 단위 테스트**

```sql
-- 유효 전이: evaluating → evaluated
SELECT * FROM sp_transition_match_status('...', 'evaluated', '{"winner":"left"}'::jsonb);
-- 무효 전이: draft → evaluated → EXCEPTION
SELECT * FROM sp_transition_match_status('...', 'evaluated', NULL); -- expect SQLSTATE 23514
```

- [ ] **Step 5: Commit**

```bash
git add packages/db/prisma/migrations/20260315_000001_state_transition_guards/
git commit -m "feat(db): add state transition guard functions and stored procedures"
```

---

## Phase 3 추가 Tasks (v2): 누락된 SQL Adapters

> Note: `UserStore`와 `OAuthStateStore`는 이미 SQL adapter가 존재 (`user-store-db-adapter.ts`, `oauth-state-db-adapter.ts`). Phase 5의 DI Wiring에서 연결만 하면 됨.

### Task 17: ReportAssignmentStore SQL Adapter

`report_assignments` 테이블 CRUD. append-only 이력.

**Files:**
- Create: `apps/api/src/reports/report-assignment-store-sql.ts`
- Create: `apps/api/src/reports/report-assignment-store-sql.test.ts`

- [ ] **Step 1: 인터페이스 정의**

```typescript
export interface ReportAssignmentStorePort {
  assign(input: { reportId: string; assigneeUserId: string; assignedByUserId: string | null; priority: string; reason: string }): Promise<{ ok: true; assignment: AssignmentRecord } | { ok: false; code: string }>;
  getActiveByReport(reportId: string): Promise<AssignmentRecord | null>;
  listByAssignee(userId: string, opts: { activeOnly: boolean }): Promise<AssignmentRecord[]>;
  unassign(reportId: string): Promise<void>;
  countActiveByAssignee(userId: string): Promise<number>;
}
```

- [ ] **Step 2: 테스트 작성**

시나리오: assign (정상), assign (용량 50건 초과 → 409), unassign, partial unique index 검증.

- [ ] **Step 3: 테스트 실행 → 실패 확인**
- [ ] **Step 4: SqlReportAssignmentStore 구현**

핵심 SQL:
- `assign`: `INSERT INTO report_assignments (...) RETURNING *` + partial unique `uq_report_assignments_active`로 중복 방지
- `countActiveByAssignee`: `SELECT COUNT(*) FROM report_assignments WHERE assignee_user_id = $1 AND unassigned_at IS NULL`
- `unassign`: `UPDATE report_assignments SET unassigned_at = NOW() WHERE report_id = $1 AND unassigned_at IS NULL`

- [ ] **Step 5: 테스트 실행 → PASS 확인**
- [ ] **Step 6: Commit**

---

### Task 18: ReportReviewStore SQL Adapter

`report_reviews` 테이블. append-only.

**Files:**
- Create: `apps/api/src/reports/report-review-store-sql.ts`
- Create: `apps/api/src/reports/report-review-store-sql.test.ts`

- [ ] **Step 1: 인터페이스 정의**

```typescript
export interface ReportReviewStorePort {
  append(review: { reportId: string; reviewerUserId: string; fromStatus: string; toStatus: string; decision: string; action: string | null; note: string; evidenceUrls: string[] }): Promise<ReviewRecord>;
  listByReport(reportId: string): Promise<ReviewRecord[]>;
}
```

- [ ] **Step 2: 테스트 + 구현** (TDD)
- [ ] **Step 3: Commit**

---

### Task 19: ReportAppealStore SQL Adapter (완전체)

기존 partial helper를 정식 Store 클래스로 승격.

**Files:**
- Create: `apps/api/src/appeals/report-appeal-store-sql.ts`
- Create: `apps/api/src/appeals/report-appeal-store-sql.test.ts`

- [ ] **Step 1: 인터페이스 정의**

```typescript
export interface ReportAppealStorePort {
  submit(input: { reportId: string; appellantUserId: string; reason: string; evidenceUrls: string[] }): Promise<AppealRecord>;
  getByReportAndUser(reportId: string, userId: string): Promise<AppealRecord | null>;
  getById(appealId: string): Promise<AppealRecord | null>;
  list(opts: { status?: string; limit: number; cursor?: string }): Promise<{ items: AppealRecord[]; nextCursor?: string }>;
  updateReview(appealId: string, review: { reviewerUserId: string; decision: string; action: string | null; note: string }): Promise<AppealRecord>;
}
```

- [ ] **Step 2: 테스트 + 구현** (기존 `report-appeal-db.ts` helper 재사용)
- [ ] **Step 3: Commit**

---

### Task 20: ModerationActionStore SQL Adapter

`moderation_actions` 테이블. append-only 감사 로그.

**Files:**
- Create: `apps/api/src/audit/moderation-action-store-sql.ts`
- Create: `apps/api/src/audit/moderation-action-store-sql.test.ts`

- [ ] **Step 1: 테스트 + 구현**

핵심 SQL:
- `append`: `INSERT INTO moderation_actions (moderator_user_id, target_type, target_id, action, reason, metadata) VALUES (...) RETURNING *`
- `list`: `SELECT * FROM moderation_actions WHERE target_type = $1 ORDER BY created_at DESC`

- [ ] **Step 2: Commit**

---

## Phase 4: Cursor Signing & Rate Limit Wiring (v2 추가)

### Task 21: HMAC-SHA256 커서 서명 유틸리티

PLAN.md §8.11 필수. 모든 목록 API에서 사용.

**Files:**
- Create: `apps/api/src/cursor/signed-cursor.ts`
- Create: `apps/api/src/cursor/signed-cursor.test.ts`

- [ ] **Step 1: 테스트 작성**

```typescript
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { signCursor, verifyCursor } from './signed-cursor.ts';

describe('SignedCursor', () => {
  const secret = 'test-secret-minimum-32-characters!!';

  it('sign and verify round-trip', () => {
    const payload = { ts: '2026-01-01T00:00:00Z', id: 'abc', endpoint: '/characters' };
    const signed = signCursor(payload, secret);
    const result = verifyCursor(signed, secret);
    assert.ok(result.ok);
    assert.deepEqual(result.data, payload);
  });

  it('tampered cursor fails verification', () => {
    const signed = signCursor({ ts: '2026-01-01', id: 'x', endpoint: '/characters' }, secret);
    const tampered = signed.slice(0, -4) + 'xxxx';
    const result = verifyCursor(tampered, secret);
    assert.ok(!result.ok);
  });

  it('cursor for wrong endpoint fails', () => {
    const signed = signCursor({ ts: '2026-01-01', id: 'x', endpoint: '/characters' }, secret);
    const result = verifyCursor(signed, secret, '/matches');
    assert.ok(!result.ok);
  });
});
```

- [ ] **Step 2: 구현**

```typescript
// apps/api/src/cursor/signed-cursor.ts
import { createHmac } from 'node:crypto';

export function signCursor(payload: Record<string, string>, secret: string): string {
  const json = JSON.stringify(payload);
  const payloadB64 = Buffer.from(json).toString('base64url');
  const hmac = createHmac('sha256', secret).update(payloadB64).digest('base64url');
  return `${payloadB64}.${hmac}`;
}

export function verifyCursor(cursor: string, secret: string, expectedEndpoint?: string):
  { ok: true; data: Record<string, string> } | { ok: false; code: string } {
  const dotIdx = cursor.indexOf('.');
  if (dotIdx < 0) return { ok: false, code: 'INVALID_CURSOR' };

  const payloadB64 = cursor.slice(0, dotIdx);
  const signature = cursor.slice(dotIdx + 1);
  const expected = createHmac('sha256', secret).update(payloadB64).digest('base64url');

  if (signature !== expected) return { ok: false, code: 'CURSOR_TAMPERED' };

  const data = JSON.parse(Buffer.from(payloadB64, 'base64url').toString());

  if (expectedEndpoint && data.endpoint !== expectedEndpoint) {
    return { ok: false, code: 'CURSOR_ENDPOINT_MISMATCH' };
  }

  return { ok: true, data };
}
```

- [ ] **Step 3: 모든 SQL adapter의 list 메서드에서 서명 커서 사용하도록 수정**

Task 6 (CharacterStore), Task 7 (MatchStore), Task 9 (CommentStore), Task 10 (ReportStore) 등의 `listPublic`/`list` 반환값에서 raw cursor → `signCursor()` 적용.

- [ ] **Step 4: 테스트 PASS 확인 + Commit**

---

### Task 22: FR-16 레이트 리밋 엔드포인트별 연결

Task 15에서 만든 Redis Rate Limiter를 실제 엔드포인트에 연결. PLAN.md §FR-16 6개 버킷.

**Files:**
- Create: `apps/api/src/rate-limit/rate-limit-middleware.ts`
- Create: `apps/api/src/rate-limit/rate-limit-middleware.test.ts`
- Modify: `apps/api/src/main.ts`

- [ ] **Step 1: 미들웨어 함수 작성**

```typescript
// apps/api/src/rate-limit/rate-limit-middleware.ts
export async function checkRateLimit(
  limiter: RateLimiterPort,
  userId: string,
  bucket: string,
): Promise<{ allowed: boolean; retryAfterSec?: number; headers: Record<string, string> }> {
  const result = await limiter.hit(bucket, userId);
  const headers: Record<string, string> = {
    'X-RateLimit-Limit': String(result.limit),
    'X-RateLimit-Remaining': String(result.remaining),
    'X-RateLimit-Reset': String(result.resetAtSec),
  };
  if (!result.allowed) {
    headers['Retry-After'] = String(result.retryAfterSec);
  }
  return { allowed: result.allowed, retryAfterSec: result.retryAfterSec, headers };
}
```

- [ ] **Step 2: main.ts의 각 엔드포인트 그룹에 연결**

| 엔드포인트 그룹 | 버킷 | 제한 |
|---|---|---|
| `/auth/*` | `auth` | 30/60s |
| `POST /matches` | `match_create` | 6/60s |
| `POST /matches/:id/votes` | `vote_write` | 30/60s |
| `POST /matches/:id/comments` | `comment_write` | 3/1s, 30/60s |
| `POST /reports` | `report_write` | 10/60s |
| `/admin/*` write | `admin_write` | 30/60s |

- [ ] **Step 3: 429 응답 + Retry-After 헤더 테스트**
- [ ] **Step 4: Commit**

---

## Phase 6 추가 (v2): 프론트엔드 누락 페이지

### Task 29a: 캐릭터 편집 페이지

**Files:**
- Create: `apps/web/src/app/characters/[id]/edit/page.tsx`

- [ ] **Step 1: PATCH /characters/:id 호출 폼 (이름, 설명, 능력치, visibility)**
- [ ] **Step 2: 소유자 또는 MODERATOR+ 가드**
- [ ] **Step 3: Commit**

### Task 29b: 매치 게시(publish) UI

**Files:**
- Modify: `apps/web/src/app/me/matches/page.tsx`

- [ ] **Step 1: 매치 카드에 "게시" 버튼 추가 (status=evaluated|evaluation_failed)**
- [ ] **Step 2: POST /matches/:id/publish 호출 + X-Confirm-Action 헤더**
- [ ] **Step 3: Commit**

### Task 29c: 로그아웃 버튼

**Files:**
- Modify: `apps/web/src/components/nav.tsx`

- [ ] **Step 1: Nav에 로그아웃 버튼 추가**
- [ ] **Step 2: POST /auth/logout 호출 + 쿠키 클리어 + 리디렉트**
- [ ] **Step 3: Commit**

### Task 29d: 법적 요청 상세/해결 페이지

**Files:**
- Create: `apps/web/src/app/admin/legal/[id]/page.tsx`

- [ ] **Step 1: 법적 요청 상세 (타입, 상태, 메모, 법적 보존)**
- [ ] **Step 2: 해결 폼 (POST /admin/legal-requests/:id/resolve + reason + X-Confirm-Action)**
- [ ] **Step 3: Commit**

### Task 29e: 2인 승인 워크플로우 UI

**Files:**
- Create: `apps/web/src/app/admin/approvals/page.tsx`
- Create: `apps/web/src/components/approval-dialog.tsx`

- [ ] **Step 1: 대기 중 승인 요청 목록 (GET /admin/changes?status=pending)**
- [ ] **Step 2: 승인 다이얼로그 (다른 ADMIN이 승인 토큰 제출)**
- [ ] **Step 3: 고위험 액션 시 자동으로 승인 요청 생성**
- [ ] **Step 4: Commit**

### Task 29f: 비동기 작업 상태 폴링 UI

**Files:**
- Create: `apps/web/src/components/operation-status.tsx`

- [ ] **Step 1: GET /operations/:id 폴링 컴포넌트 (2초 간격)**
- [ ] **Step 2: appeal 제출 / user delete 후 자동 표시**
- [ ] **Step 3: Commit**

---

## Phase 9 추가 (v2): Missing FR 보강

### Task 40a: FR-09 Prometheus 메트릭 엔드포인트

**Files:**
- Create: `apps/api/src/metrics/prometheus.ts`
- Create: `apps/api/src/metrics/prometheus.test.ts`
- Modify: `apps/api/src/main.ts` (`/metrics` 핸들러)

- [ ] **Step 1: 메트릭 수집기 작성**

PLAN.md §13.2의 25+ 필수 메트릭 중 핵심:
```
http_requests_total{method, route, status}
http_request_duration_ms{method, route, quantile}
auth_refresh_total / auth_refresh_fail_total
ai_eval_total / ai_eval_fail_total{reason}
queue_waiting_jobs{queue}
report_open_total{type}
notification_delivery_failed_total
report_assignment_latency_ms{quantile}
report_assignment_sla_breach_total
```

- [ ] **Step 2: `/metrics` 응답을 Prometheus text format으로**
- [ ] **Step 3: 내부망 제한 (PLAN.md: `/metrics` 미노출)**
- [ ] **Step 4: Commit**

### Task 40b: FR-14 PII 익명화 다중 테이블 트랜잭션

**Files:**
- Create: `apps/api/src/admin/user-delete-handler.ts`
- Create: `apps/api/src/admin/user-delete-handler.test.ts`

- [ ] **Step 1: tombstone user 생성 로직**

```sql
-- 가명화: users 테이블
UPDATE users SET
  email = 'deleted_' || id || '@tombstone.local',
  display_name = 'Deleted User',
  oauth_subject = encode(sha256(oauth_subject::bytea), 'hex'),
  status = 'deleted',
  updated_at = NOW()
WHERE id = $1;

-- 관련 테이블 user_id 보존 (통계용) - PII만 제거
-- votes, comments, reports의 user_id는 유지 (이미 FK로 연결)
```

- [ ] **Step 2: legal_hold 체크 (보존 대상이면 차단)**
- [ ] **Step 3: 모든 세션 revoke**
- [ ] **Step 4: 테스트 + Commit**

### Task 40c: FR-18 report_targets drift repair 추가

**Files:**
- Modify: `scripts/ops/retention-cleanup.sh`

- [ ] **Step 1: retention-cleanup에 report_targets 정합성 체크 추가**

```sql
-- report_targets vs 실제 reports 집계 비교
SELECT rt.target_type, rt.target_id, rt.open_count, actual.cnt
FROM report_targets rt
LEFT JOIN (
  SELECT target_type, target_id, COUNT(*) FILTER (WHERE status = 'open') AS cnt
  FROM reports GROUP BY target_type, target_id
) actual ON rt.target_type = actual.target_type AND rt.target_id = actual.target_id
WHERE rt.open_count <> COALESCE(actual.cnt, 0);
```

불일치 발견 시 `refresh_report_target_counts()` 호출로 수정.

- [ ] **Step 2: Commit**

---

## Phase 10: Test Suite — E2E / Contract / Load (v2 추가)

### Task 45: E2E 테스트 (PLAN.md §14.3 필수 11개 시나리오)

**Files:**
- Create: `tests/e2e/e2e-scenarios.test.ts`

- [ ] **Step 1: Docker Compose 기반 테스트 환경 구성**

```bash
# tests/e2e/setup.sh
docker compose -f infra/docker/docker-compose.yml up -d postgres redis api worker
DATABASE_URL=... bash scripts/ops/db-migrate.sh
```

- [ ] **Step 2: 11개 시나리오 구현**

```typescript
// tests/e2e/e2e-scenarios.test.ts
import { describe, it, before, after } from 'node:test';

describe('E2E Scenarios (PLAN.md §14.3)', () => {
  // 1. OAuth 로그인 후 /me 200
  it('1. OAuth login → GET /me returns 200', async () => { /* ... */ });

  // 2. CREATOR 당일 2회 생성 시 409
  it('2. CREATOR daily limit: 2nd match creation → 409', async () => { /* ... */ });

  // 3. 동일 사용자 중복 투표 409
  it('3. Duplicate vote → 409', async () => { /* ... */ });

  // 4. AI 일시 장애 후 재시도 성공 → evaluated
  it('4. AI transient failure → retry → evaluated', async () => { /* ... */ });

  // 5. AI 최종 실패 → evaluation_failed + error code
  it('5. AI final failure → evaluation_failed', async () => { /* ... */ });

  // 6. 신고 3건 → 자동 limited/hidden_by_report
  it('6. 3 reports → auto limited/hidden_by_report', async () => { /* ... */ });

  // 7. MODERATOR 판정 시 moderation_actions append
  it('7. MODERATOR review → moderation_actions appended', async () => { /* ... */ });

  // 8. refresh rotation 후 이전 refresh 토큰 재사용 401
  it('8. Refresh token reuse after rotation → 401', async () => { /* ... */ });

  // 9. 동일 Idempotency-Key 재호출 시 201 재응답
  it('9. Idempotency-Key replay → same 201 response', async () => { /* ... */ });

  // 10. deleted comment 재삭제 시 일관성
  it('10. Deleted comment re-delete → 409 or noop', async () => { /* ... */ });

  // 11. 2인 통제 self-approval 차단 + 토큰 만료
  it('11. Dual control: self-approval blocked, token expiry', async () => { /* ... */ });
});
```

- [ ] **Step 3: CI에서 실행 가능하도록 스크립트 작성**
- [ ] **Step 4: Commit**

---

### Task 46: Contract 테스트 (OpenAPI + Schemathesis)

**Files:**
- Create: `tests/contract/run-contract.sh`
- Modify: `docs/openapi/v1.yaml` (누락 엔드포인트 추가)

- [ ] **Step 1: Schemathesis 설치 및 설정**

```bash
pip install schemathesis
schemathesis run docs/openapi/v1.yaml --base-url http://localhost:18080/api/v1 \
  --hypothesis-max-examples=50 \
  --report artifacts/contract-report.json
```

- [ ] **Step 2: v1.yaml에 누락된 엔드포인트 추가**

현재 draft에서 누락된 엔드포인트 식별 후 추가.

- [ ] **Step 3: Contract negative test 작성**

필수 필드 누락, enum 오입력, 잘못된 cursor → VALIDATION_ERROR 고정 검증.

- [ ] **Step 4: Commit**

---

### Task 47: k6 부하 테스트 3종 (smoke / peak / soak)

**Files:**
- Create: `tests/load/k6-smoke.js`
- Create: `tests/load/k6-peak.js`
- Create: `tests/load/k6-soak.js`

- [ ] **Step 1: Smoke (10분 50 RPS, 5xx < 1%)**
- [ ] **Step 2: Peak (5분 100 RPS, p95 읽기≤300ms 쓰기≤700ms)**
- [ ] **Step 3: Soak (2시간 30 RPS, RSS 증가율 시간당 < 10%)**
- [ ] **Step 4: Commit**

---

### Task 48: RBAC 회귀 매트릭스 테스트

**Files:**
- Create: `tests/rbac/rbac-matrix.test.ts`

- [ ] **Step 1: 24개 역할-엔드포인트 조합 테스트**

| 역할 | 엔드포인트 | 예상 결과 |
|---|---|---|
| USER | POST /matches | 403 |
| CREATOR | POST /matches | 201 |
| USER | POST /admin/reports/:id/review | 403 |
| MODERATOR | POST /admin/reports/:id/review | 200 |
| MODERATOR | PATCH /admin/users/:id/status | 403 |
| ADMIN | PATCH /admin/users/:id/status | 200 |
| ... | ... | ... |

- [ ] **Step 2: CI에서 자동 실행**
- [ ] **Step 3: Commit**

---

### Task 49: 보안 헤더 / 쿠키 자동 검증

**Files:**
- Create: `tests/security/http-headers.test.ts`

- [ ] **Step 1: 필수 응답 헤더 검증**

PLAN.md §5.4.1 기준:
- `X-Content-Type-Options: nosniff`
- `X-Frame-Options: DENY`
- `Referrer-Policy: strict-origin-when-cross-origin`
- `Permissions-Policy: camera=(), microphone=(), geolocation=()`
- `Content-Security-Policy`

- [ ] **Step 2: refresh 쿠키 속성 검증**

`HttpOnly; Secure; SameSite=Lax; Path=/api/v1/auth`

- [ ] **Step 3: 산출물 → `artifacts/security-http-report.json`**
- [ ] **Step 4: Commit**

---

## Phase 11: Production Infra & Release Gate (v2 추가)

### Task 50: docker-compose.prod.yml

**Files:**
- Create: `infra/docker/docker-compose.prod.yml`

- [ ] **Step 1: 프로덕션 오버라이드 작성**

PLAN.md §11.6 기준:
- `read_only: true`, `user: "10001:10001"`, `cap_drop: ["ALL"]`
- 이미지 digest 고정
- 네트워크 분리 (`edge`, `core`)
- 리소스 제한 (memory, cpu)
- 시크릿 파일 마운트

- [ ] **Step 2: Commit**

---

### Task 51: Cloudflare Tunnel + Access 정책

**Files:**
- Create: `infra/docker/cloudflared/config.yml`
- Modify: `infra/docker/docker-compose.yml` (cloudflared 서비스 추가)

- [ ] **Step 1: cloudflared config 작성 (올바른 경로)**

```yaml
# infra/docker/cloudflared/config.yml
tunnel: duel-feed
credentials-file: /etc/cloudflared/credentials.json
ingress:
  - hostname: duel-feed.example.com
    service: http://web:3210
  - hostname: duel-api.example.com
    path: /api/v1/admin/*
    service: http://api:18080
    originRequest:
      access:
        required: true
        teamName: duel-feed-team
  - hostname: duel-api.example.com
    service: http://api:18080
  - service: http_status:404
```

- [ ] **Step 2: `/metrics` 경로 외부 차단 (ingress에서 제외)**
- [ ] **Step 3: Commit**

---

### Task 52: Release Gate CI 업데이트

**Files:**
- Modify: `.github/workflows/release-gate.yml`
- Modify: `scripts/ops/release-gate.sh`

- [ ] **Step 1: CI 단계 구성**

```
1. typecheck (api + worker + types + config)
2. unit test (api 88+ / worker 113+)
3. integration test (DB 연동)
4. contract test (Schemathesis)
5. E2E test (11 시나리오)
6. k6 smoke
7. security headers test
8. compliance gate
9. artifact 수집
```

- [ ] **Step 2: 산출물 artifact 업로드**

```
artifacts/test-report.xml
artifacts/k6-summary.json
artifacts/contract-report.json
artifacts/security-http-report.json
artifacts/slo-report.md (placeholder)
artifacts/backup-restore-report.md (placeholder)
```

- [ ] **Step 3: Commit**

---

### Task 53: Backup/Restore 리허설

**Files:**
- Modify: `scripts/ops/backup.sh`
- Modify: `scripts/ops/restore-verify.sh`

- [ ] **Step 1: pg_dump 기반 백업 스크립트 완성**
- [ ] **Step 2: 복구 리허설 (테스트 DB에 복원 + 무결성 확인)**
- [ ] **Step 3: `artifacts/backup-restore-report.md` 생성**
- [ ] **Step 4: Commit**

---

## 수정된 의존성 그래프 (v2)

```
Task 1 (Docker Compose) ──┬── Task 2 (Prisma Migrate)
                           │
Task 3 (env 정비) ─────────┘
                           │
Task 4 (Migration Fix) ────┤
Task 5 (Stored Procedures) ┤
                            │
Task 6 (API SQL Executor) ──┬── Task 7 (Session SQL)
                            ├── Task 8 (Character SQL)
                            ├── Task 9 (Match SQL) ─── uses sp_transition_match_status
                            ├── Task 10 (Vote SQL)
                            ├── Task 11 (Comment SQL)
                            ├── Task 12 (Report SQL)
                            ├── Task 13 (Audit SQL)
                            ├── Task 14 (Idempotency SQL)
                            ├── Task 15 (Operation SQL)
                            ├── Task 16 (Legal/Notif/Approval SQL)
                            ├── Task 17 (ReportAssignment SQL) ← v2 추가
                            ├── Task 18 (ReportReview SQL) ← v2 추가
                            ├── Task 19 (ReportAppeal SQL) ← v2 추가
                            └── Task 20 (ModerationAction SQL) ← v2 추가

Task 21 (Cursor Signing) ← v2 추가, 독립
Task 22 (Rate Limit Wiring) ← v2 추가, Task 15 이후

Task 6-22 모두 완료 ── Task 23 (DI Wiring) ── Task 24 (DB Integration Test)
  └── Task 4,5 완료 필수 (마이그레이션 + SP 적용 후 테스트)

Task 25 (Next.js Init) ── Task 26 (API Client) ──┬── Task 27 (UI Components)
                                                   ├── Task 28 (OAuth Flow)
                                                   ├── Task 29-34 (Core Pages + v2 추가 29a-f)
                                                   └── Task 35-39 (Admin Pages)

Task 40-44 (Missing FRs) ── Task 23 이후

Task 45-49 (Test Suite) ← v2 추가, Task 24 이후
Task 50-53 (Prod Infra) ← v2 추가, 모든 Task 이후
```

---

## 예상 작업량 (v2 수정)

| Phase | Task 수 | 예상 파일 수 | 복잡도 |
|---|---|---|---|
| Phase 1: Infrastructure | 3 | 8 | 낮음 |
| Phase 2: DB Migration & SP | 2 | 2 | 중간 |
| Phase 3: SQL Adapters | 16 | 32 | 중간 |
| Phase 4: Cursor & Rate Limit | 2 | 4 | 중간 |
| Phase 5: DI Wiring | 2 | 2 | 높음 |
| Phase 6: Frontend Foundation | 4 | 12 | 중간 |
| Phase 7: Frontend Core + 누락 | 12 | 24 | 중간 |
| Phase 8: Frontend Admin | 5 | 10 | 중간 |
| Phase 9: Missing FRs + 보강 | 7 | 12 | 중간 |
| Phase 10: Test Suite | 5 | 8 | 중간 |
| Phase 11: Prod Infra & Gate | 4 | 6 | 중간 |
| **합계** | **57 Tasks** | **~128 files** | |

---

## v3 추가 Tasks (리뷰 2차 반영)

### Task 23a: FR-23 OAuth PKCE DB 연결 & 검증 테스트

기존 `SqlOAuthStateAdapter`를 실 콜백 플로우에 연결하고 FR-23 전체 요구사항 검증.

**Files:**
- Modify: `apps/api/src/main.ts` (OAuth flow에 DB adapter 강제 연결)
- Create: `apps/api/src/auth/oauth-pkce-e2e.test.ts`

- [ ] **Step 1: main.ts에서 OAuthStateStore DB 연결 강제**

`OAUTH_STATE_STORE_BACKEND=db`일 때 `SqlOAuthStateAdapter` 사용을 기본으로 설정. in-memory fallback은 dev 전용.

- [ ] **Step 2: FR-23 검증 테스트 작성**

```typescript
describe('FR-23 OAuth PKCE', () => {
  it('GET /auth/google/start creates state with ≥128-bit randomness + 10min TTL', async () => {
    // state 파라미터 길이 ≥ 32 hex chars (128 bits)
    // DB에 저장된 state의 expires_at이 ~10분 후
  });

  it('callback with invalid state → 401 UNAUTHORIZED', async () => { /* ... */ });

  it('callback with expired state → 401 UNAUTHORIZED', async () => { /* ... */ });

  it('callback reusing consumed state → 401 UNAUTHORIZED (single-use)', async () => { /* ... */ });

  it('callback with PKCE verifier mismatch → 401 UNAUTHORIZED', async () => { /* ... */ });

  it('callback success consumes state atomically', async () => {
    // consumed_at이 설정되고 재사용 시 실패
  });
});
```

- [ ] **Step 3: 테스트 PASS 확인**
- [ ] **Step 4: Commit**

---

### Task 11a: FR-05 댓글 작성 시 매치 상태 게이트

댓글 작성 전 `matches.status` + `published_at` 검증.

**Files:**
- Modify: `apps/api/src/comments/comment-store-sql.ts` (또는 main.ts 핸들러)

- [ ] **Step 1: create 메서드에 match 상태 검증 추가**

```typescript
// comment-store-sql.ts의 create() 내부
async create(matchId: string, userId: string, content: string): Promise<...> {
  // 매치 상태 확인: published_at이 있고 status가 허용 범위인지
  const match = await this.db.queryOne<{ status: string; published_at: Date | null }>(
    `SELECT status, published_at FROM matches WHERE id = $1`, [matchId]
  );
  if (!match) return { ok: false, code: 'NOT_FOUND' };
  if (!match.published_at) return { ok: false, code: 'INVALID_STATE_TRANSITION' };
  if (['limited', 'archived', 'draft', 'evaluating'].includes(match.status)) {
    return { ok: false, code: 'INVALID_STATE_TRANSITION' };
  }
  // INSERT comment
}
```

- [ ] **Step 2: 테스트 추가**

```typescript
it('댓글 작성: evaluating 매치 → 409 INVALID_STATE_TRANSITION', ...);
it('댓글 작성: limited 매치 → 409 INVALID_STATE_TRANSITION', ...);
it('댓글 작성: published evaluated 매치 → 201', ...);
```

- [ ] **Step 3: Commit**

---

### Task 15b: FR-16 댓글 이중 윈도우 Rate Limit

`comment_write` 버킷이 1초 + 60초 두 윈도우를 동시에 검사.

**Files:**
- Modify: `apps/api/src/rate-limit/rate-limiter-redis.ts`

- [ ] **Step 1: 이중 키 Lua 스크립트**

```lua
-- DUAL_WINDOW_SCRIPT
local key_sec = KEYS[1]   -- rl:comment_write:{userId}:1s
local key_min = KEYS[2]   -- rl:comment_write:{userId}:60s
local limit_sec = tonumber(ARGV[1])  -- 3
local limit_min = tonumber(ARGV[2])  -- 30

local cur_sec = redis.call('INCR', key_sec)
if cur_sec == 1 then redis.call('EXPIRE', key_sec, 1) end

local cur_min = redis.call('INCR', key_min)
if cur_min == 1 then redis.call('EXPIRE', key_min, 60) end

if cur_sec > limit_sec then return {0, 1}  end   -- blocked, retry in 1s
if cur_min > limit_min then return {0, 60} end   -- blocked, retry in 60s
return {1, 0}                                      -- allowed
```

- [ ] **Step 2: RateLimiter에 dualWindow 메서드 추가**
- [ ] **Step 3: Task 22의 comment_write 연결 부분에서 dualWindow 호출**
- [ ] **Step 4: 테스트: 3회/1초 초과 차단 + 30회/60초 초과 차단**
- [ ] **Step 5: Commit**

---

### Task 40d: FR-18 BullMQ Repeatable Jobs로 Cron 스케줄 등록

retention cleanup(일 1회)과 report_targets drift repair(10분 주기)를 Worker에서 자동 실행.

**Files:**
- Modify: `apps/worker/src/main.ts`
- Create: `apps/worker/src/cron/repeatable-jobs.ts`
- Create: `apps/worker/src/cron/repeatable-jobs.test.ts`

- [ ] **Step 1: repeatable job 등록 함수 작성**

```typescript
// apps/worker/src/cron/repeatable-jobs.ts
import { Queue } from 'bullmq';

export async function registerRepeatableJobs(connection: object, prefix: string, envSuffix: string) {
  const maintenanceQueue = new Queue(`${prefix}:maintenance:${envSuffix}`, { connection });

  // 매일 KST 03:00 (UTC 18:00) 실행
  await maintenanceQueue.upsertJobScheduler(
    'retention-cleanup',
    { pattern: '0 18 * * *' },  // UTC cron
    { name: 'retention-cleanup', data: { type: 'retention_cleanup' } }
  );

  // 10분 주기 실행
  await maintenanceQueue.upsertJobScheduler(
    'report-targets-drift-repair',
    { every: 10 * 60 * 1000 },  // 10분
    { name: 'report-targets-drift', data: { type: 'report_targets_drift_repair' } }
  );

  return maintenanceQueue;
}
```

- [ ] **Step 2: main.ts에서 startWorker() 내에 호출**

```typescript
const maintenanceQueue = await registerRepeatableJobs(redisConnection, queuePrefix, envSuffix);
// graceful shutdown에 maintenanceQueue.close() 추가
```

- [ ] **Step 3: maintenance 큐 핸들러 작성**

Task 40 (retention cleanup)의 SQL을 실행하는 핸들러 + Task 40c (drift repair)의 SQL.

- [ ] **Step 4: 테스트: 스케줄 등록 확인**
- [ ] **Step 5: Commit**
