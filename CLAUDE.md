# Duel Feed
AI 캐릭터 대결 플랫폼 — 사용자가 만든 캐릭터들이 텍스트 배틀을 벌이고, 투표로 승패가 결정된다.

## 기술 스택
- Runtime: Node.js 25.6, TypeScript (strict), tsx
- DB: PostgreSQL 16 (Prisma ORM), Redis 7 (BullMQ)
- Frontend: Next.js 15, React 19, Tailwind CSS 4
- Testing: node:test + node:assert/strict (no Jest/Vitest)
- Monorepo: pnpm 10.6 + Turborepo

## 프로젝트 구조
| 경로 | 역할 |
|------|------|
| apps/api/ | Native HTTP API 서버 (Hono-less) |
| apps/worker/ | BullMQ 작업 처리기 (match-evaluation, report-triage, notification-delivery) |
| apps/web/ | Next.js 프론트엔드 |
| packages/types/ | Zod 스키마 + TS 타입 (API + Queue 공용) |
| packages/config/ | 환경 파서 (dev/prod 프로파일) |
| packages/db/ | Prisma 스키마 (21 모델) |
| env/ | 환경변수 예제 (.env.dev.example, .env.prod.example, .env.runtime.example) |
| scripts/ops/ | 운영 스크립트 (배포, 백업, 컴플라이언스 게이트) |
| infra/docker/ | Dockerfile + docker-compose |

## 빌드 & 실행
```
pnpm install                    # 의존성 설치
pnpm dev                        # 전체 dev 서버 (turbo)
pnpm typecheck                  # 전체 타입 체크
```

### 패키지별 명령
```
cd apps/api && pnpm dev                                          # API 서버
cd apps/worker && pnpm dev                                       # Worker
cd apps/web && pnpm dev                                          # Web (port 3210)
cd apps/api && node --import tsx --test 'src/**/*.test.ts'        # API 단위 테스트
cd apps/worker && node --import tsx --test 'src/**/*.test.ts'     # Worker 단위 테스트
cd apps/api && node --import tsx --test 'src/**/*.integration.test.ts'  # 통합 테스트
```

## 핵심 규칙
1. **Result 타입 필수** — 에러는 throw가 아닌 `{ ok: false; code }` 반환. → [docs/conventions.md](docs/conventions.md)
2. **Port/Adapter 패턴** — 외부 의존성은 인터페이스(Port)로 추상화, 테스트는 Fake 구현 사용
3. **`.ts` 확장자 import** — 상대 경로 import 시 `.ts` 확장자 포함 (`import { x } from './foo.ts'`)
4. **node:test 전용** — Jest/Vitest 사용 금지. → [docs/testing.md](docs/testing.md)
5. **상태 전이 검증** — Match/Report/User 등 상태 변경 시 docs/architecture/state-machine.md 참조

## 코딩 컨벤션
전체 스타일 가이드: [docs/conventions.md](docs/conventions.md)
- camelCase 변수/함수, PascalCase 타입, SCREAMING_SNAKE_CASE 상수
- `*Store` (인메모리), `*Adapter` (SQL/외부), `*Port` (인터페이스), `*Handler` (큐 작업)
- Named export only (default export 금지)

## 테스트
전체 테스팅 가이드: [docs/testing.md](docs/testing.md)
- 단위: `*.test.ts` (소스와 같은 디렉토리)
- 통합: `*.integration.test.ts` (DB/Redis 필요)
- Fake 클래스로 DI 모킹, Recording 패턴으로 호출 추적

## 아키텍처 참조
- [ARCHITECTURE.md](ARCHITECTURE.md) — 시스템 구조, 패키지 경계
- [docs/architecture/erd.md](docs/architecture/erd.md) — ERD + 무결성 제약
- [docs/architecture/state-machine.md](docs/architecture/state-machine.md) — 상태 전이 다이어그램
- [docs/project/fr-status.md](docs/project/fr-status.md) — FR 구현 현황 (단일 진실 원천)

## 아키텍처 규칙
- 구조 규칙: [docs/architecture-rules.yaml](docs/architecture-rules.yaml) — 자동 검증 가능한 import/구조 규칙
- 패턴 규칙: [docs/architecture-patterns.md](docs/architecture-patterns.md) — Port/Adapter, Result 타입 설계 패턴

## 문서 수명 규칙
| 디렉토리 | 역할 | 수명 |
|----------|------|------|
| docs/designs/ | 왜 만들었는가 (설계/의사결정) | 영구 |
| docs/plans/ | 어떻게 만들 것인가 (구현 계획) | 완료 후 삭제 |

## 판단이 어려울 때
- 지시가 충돌하면: 사용자에게 물어본다
- 문서의 파일 경로가 깨져있으면: 알리고, 추측하지 않는다
- 범위가 불확실하면: 적게 하고, 확인하고, 확장한다
- 상태 전이가 불확실하면: state-machine.md를 먼저 확인한다
- 환경변수가 필요하면: env/*.example 파일을 참조한다

## 검증 루프

코드 수정 후 자동 검증이 실행된다. 에이전트는 이 규칙을 따른다.

### 검증 계층
| Tier | 시점 | 도구 | 타임아웃 |
|------|------|------|----------|
| 1 | 매 파일 수정 후 | eslint --fix, prettier --write | 10초 |
| 2 | git commit 전 | pnpm typecheck | 60초 |
| 3 | git commit 전 | node:test (api + worker) | 120초 |

### 실패 시 행동
- Tier 1 실패: 자동수정이 적용된다. 자동수정 후에도 실패하면 직접 수정한다
- Tier 2/3 실패: 커밋이 차단된다. 실패 내용을 보고하고 수정한다

### 금지 행동
- 테스트를 삭제, 비활성화, skip 처리하지 않는다
- 린트 규칙을 eslint-disable 주석으로 우회하지 않는다
- 타입 에러를 any, @ts-ignore, as unknown으로 무시하지 않는다
- 검증 설정 파일(eslint.config.js, tsconfig)의 규칙을 느슨하게 변경하지 않는다
- 테스트 기댓값을 현재 (잘못된) 동작에 맞추지 않는다

## 에이전트 경계

이 레포에서 에이전트가 지켜야 할 접근 경계이다.

### 수정 가능
아래 목록에 없는 모든 파일은 자유롭게 수정할 수 있다.
- `apps/`, `packages/` 소스 코드
- `docs/plans/` 구현 계획
- `env/*.example` 환경변수 템플릿

### HITL (사용자 확인 필수)
다음 영역은 수정 전 반드시 사용자에게 확인을 받는다:
- `packages/db/prisma/schema.prisma` — DB 스키마 변경은 마이그레이션 필요
- `scripts/ops/` — 운영 스크립트 (배포, 백업, 컴플라이언스 게이트)

### 수정 금지
다음 영역은 사용자가 명시적으로 요청하지 않는 한 수정하지 않는다:
- `.github/workflows/` — CI/CD 파이프라인
- `infra/docker/` — Dockerfile, docker-compose, cloudflared
- `pnpm-lock.yaml` — 의존성 lock 파일
- `.claude/` — 에이전트 설정 (hooks, settings.json)
- `docs/` (plans/ 제외) — 하네스 문서, 아키텍처, 컨벤션

사용자가 명시적으로 요청한 경우:
1. 해당 파일이 수정 금지 영역임을 알린다
2. 사용자가 확인하면 수정을 진행한다

### 접근 금지
다음 영역은 읽기/수정 모두 금지한다:
- `env/.env.dev` — 활성 시크릿 (DB 비밀번호, JWT 키)
- `env/.secret.*` — Docker secrets 파일
- `*.pem`, `*.key`, `*.cert` — 인증서/키 파일

이 파일들은 어떤 경우에도 접근하지 않는다.
대신 `env/*.example` 템플릿을 수정하고, 사용자에게 실제 파일 수정을 안내한다.
