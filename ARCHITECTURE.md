# 아키텍처

## 시스템 개요

```
┌─────────┐     ┌─────────┐     ┌─────────┐
│  Web    │────▶│  API    │────▶│  DB     │
│ Next.js │     │  HTTP   │     │ Postgres│
└─────────┘     └────┬────┘     └─────────┘
                     │               ▲
                     │ enqueue       │ SQL
                     ▼               │
                ┌─────────┐     ┌────┴────┐
                │  Redis  │◀───▶│ Worker  │
                │ BullMQ  │     │ BullMQ  │
                └─────────┘     └─────────┘
```

- **Web → API**: REST (JSON). Web은 API를 통해서만 데이터에 접근한다.
- **API → Redis**: 작업 enqueue (match-evaluation, report-triage, notification-delivery)
- **Worker → Redis**: 작업 dequeue + 분산 락
- **Worker → DB**: 상태 업데이트 (SQL via pg)
- **API → DB**: 읽기/쓰기 (SQL via pg)

## 패키지 의존성

```
apps/web ──▶ (standalone, Next.js)
apps/api ──▶ packages/types, packages/config
apps/worker ──▶ packages/types, packages/config
packages/types ──▶ zod
packages/config ──▶ zod
packages/db ──▶ prisma (스키마 전용, 런타임 의존성 없음)
```

## 서브프로젝트 상세

### apps/api — HTTP API 서버
- **진입점**: `src/main.ts` (~3200줄, native `node:http`)
- **구조**: 단일 파일에 라우팅 + 핸들러 + 미들웨어. 도메인별 store 파일로 분리
- **인증**: Google OAuth2 → JWT (access 15m + refresh 30d)
- **인가**: RBAC 4단계 (USER, CREATOR, MODERATOR, ADMIN)
- **DB 접근**: `SqlExecutor` 인터페이스 → `PgExecutor` 구현 (pg 라이브러리)
- **개발 모드**: 인메모리 Store (Map 기반) 사용

### apps/worker — BullMQ 작업 처리기
- **진입점**: `src/main.ts`
- **큐 3개**:
  - `match-evaluation` — AI 캐릭터 대결 평가 (OpenAI/Anthropic)
  - `report-triage` — 신고 자동 분류
  - `notification-delivery` — 알림 발송 (in-app, webhook, email)
- **DI**: 생성자 주입. 각 핸들러는 `(job, deps) => Promise<HandlerResult>` 순수 함수
- **어댑터**: `src/adapters/` (redis-lock, ioredis-bridge, match-state-sql, pg-executor)
- **재시도**: 지수 백오프, 큐별 최대 시도 횟수 설정

### apps/web — Next.js 프론트엔드
- **App Router** (Next.js 15)
- **스타일**: Tailwind CSS 4
- **포트**: 3210
- **경로 별칭**: `@/*` → `./src/*`

### packages/types — 공유 타입
- Zod 스키마로 요청/응답/큐 작업 정의
- `z.infer<typeof schema>`로 타입 추론 (DRY)
- API 타입: `src/api/`, Queue 타입: `src/queue/`

### packages/config — 환경 파서
- `parseEnv('dev' | 'prod')` → 타입된 설정 객체
- dev/prod별 Zod 검증 규칙
- `API_CONTRACT` 상수 (요청 크기 제한, 기본 페이지 크기 등)

### packages/db — Prisma 스키마
- 21 모델, PostgreSQL 전용 타입 (Uuid, Citext, Timestamptz)
- 스키마 전용 패키지 (런타임 코드 없음)
- 마이그레이션: `prisma migrate` → [docs/db/migration-runbook.md](docs/db/migration-runbook.md)

## 인프라

### Docker 구성
- `infra/docker/Dockerfile.{api,worker,web}` — 서비스별 빌드
- `infra/docker/docker-compose.yml` — 개발 환경 (postgres, redis, api, worker, web)
- `infra/docker/docker-compose.prod.yml` — 프로덕션 오버레이 (read_only, 리소스 제한, Cloudflare Tunnel)

### CI/CD
- `.github/workflows/release-gate.yml` — 5단계 게이트: typecheck → unit-test → integration-test → security-headers → compliance-gate
- `.github/workflows/security-secrets.yml` — gitleaks 시크릿 스캐닝

## 상세 참조
- ERD + 무결성 제약: [docs/architecture/erd.md](docs/architecture/erd.md)
- 상태 전이 다이어그램: [docs/architecture/state-machine.md](docs/architecture/state-machine.md)
- DB 마이그레이션: [docs/db/migration-runbook.md](docs/db/migration-runbook.md)
- FR 구현 현황: [docs/project/fr-status.md](docs/project/fr-status.md)
