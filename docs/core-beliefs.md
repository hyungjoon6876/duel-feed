# 핵심 원칙 (Core Beliefs)

> 코드베이스 패턴에서 추출한 원칙. 사용자 확인 필요 — 팀 가치관이므로 수정/보완 환영.

## 타입 안전성
- TypeScript strict 모드 필수. any 사용 금지
- Zod 스키마로 외부 입력(API 요청, 큐 작업) 검증. 타입 추론은 `z.infer<>`로 DRY 유지
- 에러는 예외가 아닌 **Result 타입**으로 표현. 호출자가 에러를 무시할 수 없게 한다

## 테스트 가능한 설계
- 외부 의존성은 **Port(인터페이스)로 추상화**. 테스트는 Fake/Mock 구현 주입
- 핸들러는 순수 함수: `(input, deps) => output`. 부작용은 주입된 어댑터를 통해서만
- 테스트 없는 기능은 완성이 아니다

## 명시적 상태 관리
- 상태 전이는 **허용된 경로만 가능**. state-machine.md가 단일 진실 원천
- 터미널 상태(`succeeded`, `failed`, `deleted`)에 도달하면 되돌릴 수 없다
- 상태 변경 시 유효성 검증 필수. 잘못된 전이는 에러 코드 반환

## 보안 기본값
- 시크릿은 환경변수로만 관리. 프로덕션은 Docker secrets (`_FILE` 컨벤션)
- 인증/인가는 모든 엔드포인트에 적용. 기본은 거부(deny by default)
- RBAC 4단계: USER < CREATOR < MODERATOR < ADMIN

## 운영 투명성
- 모든 비동기 작업은 `operationId`로 추적 가능
- 멱등성 키로 중복 요청 방지
- `traceId`로 로그 상관관계 유지
