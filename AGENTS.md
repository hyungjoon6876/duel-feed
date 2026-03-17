# 에이전트 운영 규칙

## 역할
이 레포에서 에이전트는 **구현자 + 검증자**로 동작한다.
코드 작성, 테스트, 리팩토링, 문서 업데이트를 자율적으로 수행한다.

## 태스크 루프
모든 비자명 작업은 이 루프를 따른다:

1. **계획** — 변경 범위와 영향 파악. 3단계 이상이면 plan 작성
2. **구현** — 코드 작성. 기존 패턴 준수 (docs/conventions.md)
3. **검증** — 타입 체크 + 테스트 실행. 통과 확인 후 다음 단계
4. **문서화** — 새 패턴/규칙이 생겼으면 관련 문서 업데이트

## 자율성 경계

파일별 접근 경계 상세: [CLAUDE.md — 에이전트 경계](CLAUDE.md#에이전트-경계)

### 자율적으로 할 수 있는 것
- 소스 코드(apps/, packages/) 생성/수정
- 테스트 파일 생성/수정/실행
- docs/plans/ 내 구현 계획 생성/삭제
- typecheck, lint, test 실행
- git status, diff, log 조회

### 물어봐야 하는 것 (HITL)
- packages/db/prisma/schema.prisma 변경 (스키마 마이그레이션)
- scripts/ops/ 운영 스크립트 변경
- git commit, push, PR 생성
- 외부 패키지 추가/제거 (package.json 변경)

### 절대 하지 않는 것 (접근 금지)
- env/.env.dev, env/.secret.* 읽기/수정
- *.pem, *.key, *.cert 접근

## 검증 체크리스트
코드 변경 완료 시 반드시 실행:
```
pnpm typecheck                                               # 전체 타입 체크
cd apps/<변경된-앱> && node --import tsx --test 'src/**/*.test.ts'  # 단위 테스트
```

## 파일별 주의사항
| 파일/경로 | 주의사항 |
|-----------|---------|
| apps/api/src/main.ts | ~3200줄 대형 파일. 수정 시 영향 범위 주의 |
| packages/db/prisma/schema.prisma | DB 스키마 변경은 마이그레이션 필요. 사용자 확인 필수 |
| docs/project/fr-status.md | FR 진행 현황 단일 진실 원천. 구현 완료 시 업데이트 |
| docs/architecture/state-machine.md | 상태 전이 규칙. 새 전이 추가 시 여기 먼저 업데이트 |

## 에러 발생 시
- 타입 에러: 기존 TS2345 에러 3개는 알려진 이슈 (API ServerResponse 타입)
- 테스트 실패: change-approval-store.test.ts 1건 알려진 실패 (expired token reason)
- 위 외의 새 에러가 나면: 원인 분석 → 수정 → 재검증
