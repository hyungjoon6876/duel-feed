# DB Migration Runbook

## Scope
- 대상: Duel Feed PostgreSQL 스키마 마이그레이션
- 기준: `packages/db/prisma/schema.prisma`, `packages/db/prisma/migrations/*`
- 관련 PLAN 섹션: 7.8, 7.11

## 사전 점검
1. 백업 최신본 확인(24시간 이내)
2. 대상 환경 `DATABASE_URL` 확인
3. 앱 write 트래픽 차단 여부 확인(운영 시 maintenance window)
4. 변경 SQL 리뷰
   - enum/check/index/trigger 영향
   - 롤백 가능 여부

## 기본 절차 (초기 스키마)
1. 초기 SQL 확인
   - `packages/db/prisma/migrations/20260305_000001_init/migration.sql`
2. 스키마 유효성 검증
   - `packages/db/node_modules/.bin/prisma validate --schema packages/db/prisma/schema.prisma`
3. SQL 실행
   - `psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f packages/db/prisma/migrations/20260305_000001_init/migration.sql`
4. 가드레일 검증
   - `psql "$DATABASE_URL" -f packages/db/prisma/verify-guardrails.sql`

## 실패 대응
- 실행 실패 시 즉시 중단, 오류 SQL line 기록
- 이미 일부 적용된 경우:
  1. 신규 객체(인덱스/트리거/함수) 우선 DROP
  2. 필요 시 백업 복구(`scripts/ops/restore-verify.sh` 참고)
  3. 원인 수정 후 재실행

## 롤백 원칙
- 초기 배포 전: DB 재생성 + 마이그레이션 재적용
- 운영 배포 후: 부분 다운마이그레이션보다 백업 복구 우선
- 인덱스/트리거만 문제일 경우 객체 단위 롤백 허용

## 배포 후 확인
1. 핵심 API smoke (`/healthz`, `/readyz`, match list)
2. 필수 인덱스/트리거 존재 확인
3. 에러 로그에서 `INVALID_STATE_TRANSITION:*` 과다 증가 여부 점검
4. `docs/ops/deploy-log.md`에 실행 결과 기록
