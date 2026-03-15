# Duel Feed ERD (MVP v1)

이 문서는 `PLAN.md` 7장 DB 스키마를 기준으로 작성된 ERD 요약본이다.

## 1) 핵심 도메인 관계

```mermaid
erDiagram
  users ||--o{ auth_sessions : has
  users ||--o{ characters : creates
  users ||--o{ matches : creates
  users ||--o{ votes : casts
  users ||--o{ comments : writes
  users ||--o{ reports : files
  users ||--o{ moderation_actions : performs
  users ||--o{ legal_requests : handles

  characters ||--o{ matches : appears_as_left
  characters ||--o{ matches : appears_as_right

  matches ||--o{ votes : receives
  matches ||--o{ comments : has

  reports ||--o{ report_reviews : reviewed_by
  reports ||--o{ report_appeals : appealed_by
  reports ||--o{ report_assignments : assigned_to

  users ||--o{ report_reviews : reviews
  users ||--o{ report_appeals : appeals
  users ||--o{ report_assignments : assigned

  reports ||--|| report_targets : aggregated_into

  users ||--o{ daily_permissions : rate_guard
  users ||--o{ background_operations : requested
  users ||--o{ admin_change_approvals : requested_or_approved

  users ||--o{ notification_events : recipient
```

## 2) 관계별 무결성 포인트

1. `votes(match_id, user_id)` unique: 1인 1표 보장
2. `reports(reporter_user_id, target_type, target_id, type)` unique: 중복 신고 차단
3. `daily_permissions(user_id, action_type, action_date)` unique: 일일 생성 제한 보장
4. `report_assignments`는 append-only + `where unassigned_at is null` partial unique로 active 담당자 1명 보장
5. `reports.target_id` polymorphic FK는 DB trigger(`validate_report_target_exists`)로 강제
6. `moderation_actions`, `report_reviews`, `report_appeals`는 append-only 보호 필요

## 3) 상태 기반 테이블

- 사용자: `users.status (active|suspended|deleted)`
- 매치: `matches.status (draft|evaluating|evaluated|evaluation_failed|limited|archived)`
- 댓글: `comments.status (visible|hidden_by_report|deleted)`
- 신고: `reports.status (open|in_review|dismissed|action_taken|escalated)`
- 이의제기: `report_appeals.status (submitted|accepted|rejected)`
- 아웃박스: `notification_events.status (pending|sent|failed)`
- 비동기 작업: `background_operations.status (queued|running|succeeded|failed|canceled)`

## 4) 운영/감사 추적 엔터티

- `moderation_actions`: 운영자 조치 감사 로그 (append-only)
- `report_reviews`: 신고 판정 이력 (append-only)
- `report_assignments`: 담당자 할당 이력 (append-only)
- `admin_change_approvals`: 2인 승인 토큰/상태
- `legal_requests`: 법적 요청 수명주기
- `notification_events`: outbox 패턴

## 5) 구현 체크 포인트

릴리스 전 아래 SQL 확인을 최소 수행한다.

```sql
-- 필수 인덱스
select indexname
from pg_indexes
where tablename in ('matches','comments','report_assignments','idempotency_keys');

-- polymorphic target 무결성 트리거
select tgname
from pg_trigger
where tgrelid='reports'::regclass;

-- append-only 대상 테이블 write 통계
select relname, n_tup_ins, n_tup_upd, n_tup_del
from pg_stat_user_tables
where relname in ('moderation_actions','report_reviews','report_appeals');
```
