# 아키텍처 패턴 규칙

> 에이전트가 코드를 작성할 때 따라야 하는 설계 패턴.
> 자동 검증이 어려운 규칙을 마크다운으로 정의한다.

## Port/Adapter 패턴
- 외부 시스템(DB, Redis, AI, HTTP) 접근은 반드시 인터페이스(Port)를 통한다
- 핸들러/서비스는 구체 구현이 아닌 인터페이스에 의존한다
- 테스트는 Fake 구현을 주입하여 외부 의존성 없이 실행한다
- 구현 파일(`*-sql.ts`, `*-adapter.ts`)을 핸들러에서 직접 import하지 않는다

### 적용 범위
| 영역 | Port (인터페이스) | Adapter (구현) |
|------|------------------|----------------|
| DB 접근 | `SqlExecutor` | `PgSqlExecutor` |
| 상태 관리 | `MatchStateAdapter` | `SqlMatchStateAdapter` |
| AI 호출 | `AiProviderAdapter` | `HttpAiProvider` |
| 분산 락 | `DistributedLock` | `RedisDistributedLock` |
| 알림 발송 | `ChannelProvider` | `RoutingChannelProvider` |

## Result 타입 우선
- 비즈니스 에러는 throw가 아닌 Result 타입으로 반환한다
- throw는 프로그래밍 에러(invariant violation)에만 사용한다
- Worker 핸들러는 outcome 타입(success/retry/final_failure) 반환 필수
- Result의 error code는 UPPERCASE_SNAKE_CASE 문자열

### Result 타입 구조
```typescript
// Store/Service 레벨
type Result<T> =
  | { ok: true; data: T }
  | { ok: false; code: string; reason?: string };

// Worker Handler 레벨
type HandlerResult =
  | { outcome: 'success'; matchId: string }
  | { outcome: 'retry'; failureCode: string; backoffMs: number }
  | { outcome: 'final_failure'; failureCode: string };
```

### throw를 사용하는 경우
- 부트스트랩 실패 (환경변수 누락, DB 연결 불가)
- 타입 시스템으로 잡을 수 없는 불변 조건 위반
- 위 경우 외에는 Result 타입 반환
