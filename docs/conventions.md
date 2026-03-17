# 코딩 컨벤션

## 네이밍

| 대상 | 스타일 | 예시 |
|------|--------|------|
| 변수, 함수, 메서드 | camelCase | `matchId`, `createMatch()` |
| 타입, 인터페이스, 클래스 | PascalCase | `MatchRecord`, `SqlExecutor` |
| 상수 | SCREAMING_SNAKE_CASE | `LOCK_TTL_MS`, `RATE_LIMIT_BUCKETS` |
| 에러 코드 | UPPERCASE_SNAKE_CASE | `RESOURCE_NOT_FOUND`, `DAILY_LIMIT_EXCEEDED` |
| SQL 컬럼 | snake_case | `created_at`, `left_character_id` |
| 파일명 | kebab-case | `match-store.ts`, `retry-policy.ts` |

### 접미사 규칙
| 접미사 | 용도 | 예시 |
|--------|------|------|
| `*Store` | 인메모리 구현 (dev/test) | `UserStore`, `MatchStore` |
| `*Port` | DI 인터페이스 정의 | `UserStorePort`, `OAuthStateStorePort` |
| `*Adapter` | 외부 시스템 구현 (SQL, HTTP) | `SqlMatchStateAdapter`, `DbUserStoreAdapter` |
| `*Handler` | 큐 작업 처리 함수 | `matchEvaluationHandler` |
| `*Record` | DB/저장소 데이터 형태 | `MatchRecord`, `OperationRecord` |
| `Sql*` | SQL 기반 어댑터 (접두사) | `SqlVoteStore`, `SqlCharacterStore` |

## 임포트

```typescript
// 1. node: 내장 모듈 (접두사 필수)
import { createServer } from 'node:http';
import test from 'node:test';

// 2. 외부 패키지
import { z } from 'zod';
import { Redis } from 'ioredis';

// 3. 워크스페이스 패키지
import { MatchEvaluationJob } from '@duel-feed/types';
import { parseEnv } from '@duel-feed/config';

// 4. 상대 경로 (.ts 확장자 필수)
import { UserStore } from './user-store.ts';
import { createMockMatchState } from './test-helpers.ts';
```

- **`.ts` 확장자** 필수 (상대 경로 import 시)
- **Named export only** — default export 사용 금지
- **`node:` 접두사** 필수 (내장 모듈)
- pg: `import pg from 'pg'` → `new pg.Pool(...)` (CJS default import)
- ioredis: `import { Redis } from 'ioredis'` (named export)

## Result 타입 패턴

모든 주요 연산은 예외 대신 Result 타입을 반환한다:

```typescript
// 기본 패턴
type Result<T> =
  | { ok: true; data: T }
  | { ok: false; code: string; reason?: string };

// 사용
function createMatch(input: CreateMatchInput): Result<MatchRecord> {
  if (invalid) return { ok: false, code: 'INVALID_INPUT' };
  return { ok: true, data: match };
}

// 소비
const result = createMatch(input);
if (!result.ok) {
  // result.code로 에러 분기
  return sendError(res, 400, result.code);
}
// result.data 사용
```

### 핸들러 Outcome 패턴 (Worker)

```typescript
type HandlerResult =
  | { outcome: 'success'; matchId: string }
  | { outcome: 'retry'; failureCode: string; backoffMs: number }
  | { outcome: 'final_failure'; failureCode: string };
```

## Port/Adapter 패턴

```typescript
// Port (인터페이스 정의)
interface MatchStateAdapter {
  getMatch(id: string): Promise<MatchRecord | null>;
  updateStatus(id: string, status: MatchStatus): Promise<void>;
}

// In-memory Adapter (dev/test)
class InMemoryMatchState implements MatchStateAdapter { ... }

// SQL Adapter (prod)
class SqlMatchStateAdapter implements MatchStateAdapter {
  constructor(private readonly db: SqlExecutor) {}
  ...
}

// 핸들러는 Port만 의존
async function handleJob(job: Job, deps: { matchState: MatchStateAdapter }) { ... }
```

## SqlExecutor 인터페이스

```typescript
interface SqlExecutor {
  query<T>(sql: string, params?: unknown[]): Promise<T[]>;
  queryOne<T>(sql: string, params?: unknown[]): Promise<T | null>;
  execute(sql: string, params?: unknown[]): Promise<number>;
}
```

- 파라미터: `$1`, `$2` (pg 스타일)
- SQL 컬럼 snake_case → TypeScript camelCase 매핑은 어댑터 책임

## API 응답 포맷

```json
// 성공
{ "data": { ... }, "error": null }

// 실패
{ "data": null, "error": { "code": "ERROR_CODE", "message": "..." } }
```

### HTTP 상태 코드
| 코드 | 용도 |
|------|------|
| 200 | 성공 |
| 202 | 비동기 작업 큐잉됨 |
| 400 | 잘못된 요청 |
| 401 | 인증 필요 |
| 403 | 권한 없음 |
| 404 | 리소스 없음 |
| 409 | 충돌 (멱등성 키, 상태 충돌) |
| 422 | 유효성 검증 실패 |

## 모듈 구성

```
apps/api/src/
├── main.ts              # 서버 + 라우팅 + 핸들러
├── auth/                # 인증/인가
├── db/                  # DB 어댑터 (pg-executor)
├── matches/             # 매치 도메인
│   ├── match-store.ts       # 인메모리 구현
│   ├── match-store-sql.ts   # SQL 구현
│   └── match-store.test.ts  # 테스트
├── characters/          # 캐릭터 도메인
├── votes/               # 투표 도메인
├── reports/             # 신고 도메인
└── operations/          # 백그라운드 작업 추적

apps/worker/src/
├── main.ts              # 큐 설정 + 부트스트랩
├── handlers/            # 큐별 핸들러
├── adapters/            # 외부 시스템 어댑터
└── retry-policy.ts      # 재시도 정책
```
