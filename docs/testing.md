# 테스팅 가이드

## 프레임워크
- **node:test** (Node.js 내장 테스트 러너)
- **node:assert/strict** (엄격 비교 단언)
- Jest, Vitest 등 외부 프레임워크 사용 금지

## 실행 명령

```bash
# 단위 테스트
cd apps/api && node --import tsx --test 'src/**/*.test.ts'
cd apps/worker && node --import tsx --test 'src/**/*.test.ts'
cd packages/types && node --import tsx --test 'src/**/*.test.ts'
cd packages/config && node --import tsx --test 'src/**/*.test.ts'

# 통합 테스트 (DB/Redis 필요)
cd apps/api && node --import tsx --test 'src/**/*.integration.test.ts'

# RBAC E2E 테스트
cd apps/api && node --import tsx --test 'src/rbac-e2e.integration.test.ts'
```

## 파일 네이밍

| 접미사 | 유형 | 인프라 필요 |
|--------|------|------------|
| `*.test.ts` | 단위 테스트 | 없음 |
| `*.integration.test.ts` | 통합 테스트 | PostgreSQL + Redis |

- 테스트 파일은 소스 파일과 **같은 디렉토리**에 위치
- 예: `match-store.ts` → `match-store.test.ts`

## 테스트 구조

```typescript
import test from 'node:test';
import assert from 'node:assert/strict';

// 환경 설정 (모듈 최상위)
process.env.DUEL_FEED_DISABLE_LISTEN = '1';

test('createMatch: 유효한 입력으로 매치 생성', async () => {
  const store = new MatchStore();
  const result = store.create({ /* ... */ });

  assert.equal(result.ok, true);
  assert.equal(result.data.status, 'draft');
});

test('createMatch: 중복 캐릭터이면 실패', async () => {
  const store = new MatchStore();
  const result = store.create({ leftCharacterId: 'a', rightCharacterId: 'a' });

  assert.equal(result.ok, false);
  assert.equal(result.code, 'DUPLICATE_CHARACTER');
});
```

### 정리 (Cleanup)
```typescript
import { after } from 'node:test';

after(() => {
  server?.close();
  // globalThis 정리 등
});
```

## 모킹 패턴

### Fake 클래스 (Port 구현)
인터페이스를 구현하는 가짜 클래스를 만든다:

```typescript
class FakeMatchState implements MatchStateAdapter {
  private matches = new Map<string, MatchRecord>();

  async getMatch(id: string) {
    return this.matches.get(id) ?? null;
  }

  async updateStatus(id: string, status: MatchStatus) {
    const m = this.matches.get(id);
    if (m) m.status = status;
  }

  // 테스트 헬퍼: 초기 데이터 주입
  seed(match: MatchRecord) {
    this.matches.set(match.id, match);
  }
}
```

### Recording 패턴 (호출 추적)
어댑터 호출을 기록하여 검증한다:

```typescript
function createMockOperationReporter() {
  const calls: Array<{ method: string; args: unknown[] }> = [];
  return {
    reportProgress(id: string, pct: number) {
      calls.push({ method: 'reportProgress', args: [id, pct] });
    },
    calls, // 테스트에서 검증용
  };
}

// 검증
assert.equal(mock.calls.length, 2);
assert.equal(mock.calls[0].method, 'reportProgress');
```

### 헬퍼 팩토리 함수
테스트 데이터 생성을 위한 팩토리:

```typescript
function makeJob(overrides?: Partial<MatchEvaluationJob>): MatchEvaluationJob {
  return {
    jobVersion: 1,
    matchId: 'test-match-1',
    requestedBy: 'user-1',
    requestedAt: new Date().toISOString(),
    idempotencyKey: 'idem-1',
    traceId: 'trace-1',
    operationId: 'op-1',
    ...overrides,
  };
}
```

## 환경 설정

### 서버 시작 방지
단위 테스트에서 HTTP 서버가 시작되지 않도록:
```typescript
process.env.DUEL_FEED_DISABLE_LISTEN = '1';
```

### 통합 테스트 환경변수
```typescript
process.env.DATABASE_URL = process.env.DATABASE_URL ?? 'postgresql://...';
process.env.REDIS_URL = process.env.REDIS_URL ?? 'redis://localhost:6379';
```

## 단언 (Assertions)

| 메서드 | 용도 |
|--------|------|
| `assert.equal(a, b)` | 값 비교 (===) |
| `assert.deepEqual(a, b)` | 객체/배열 깊은 비교 |
| `assert.ok(value)` | truthy 확인 |
| `assert.rejects(fn)` | Promise 거부 확인 |
| `assert.throws(fn)` | 동기 예외 확인 |

## 알려진 이슈
- `change-approval-store.test.ts`: 1건 실패 (expired token reason 불일치) — 알려진 이슈
