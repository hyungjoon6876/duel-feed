# Duel Feed – Product & Technical Implementation Plan (v1.6)

> 목적: 이 문서만으로 개발자가 즉시 구현하고, 운영자가 배포/장애 대응까지 수행 가능한 MVP 단일 스펙(SSOT)을 제공한다.  
> 기준 환경: Hybrid 개발(앱=로컬, DB=JYM NAS Docker) + 운영(NAS Docker + Cloudflare Tunnel) + Monorepo(pnpm + turbo)  
> 기준 시간대: `Asia/Seoul (KST)`

---

## 0) 문서 운영 규칙 (SSOT)

1. 본 문서는 MVP 단일 진실원(SSOT)이다.
2. 모호어(`적당히`, `추후`, `필요시`) 사용 금지. 수치/조건/예외를 명시한다.
3. 변경 시 아래 10개를 반드시 동시 갱신한다.
   - FR/NFR
   - API 계약(OpenAPI)
   - DB 스키마 + 상태 전이
   - Worker Queue 규약
   - 인증/권한 정책
   - 신고/모더레이션 플로우
   - 배포/환경변수
   - 관측성/백업/복구/런북
   - 테스트/AC
   - 보안/법적 체크리스트
4. 상태/코드/enum 문자열은 문서-코드-DB에서 동일하게 유지한다.
5. 릴리스 전 17장 Release Gate 미완료 항목이 1개라도 있으면 배포 금지.
6. 모든 시간 저장은 UTC(`timestamptz`), 비즈니스 규칙(일일 제한/리포트 SLA)은 KST 기준 계산.

---

## 1) 제품 요약

유사 콘셉트의 오리지널 캐릭터 간 VS 매치를 생성하고, 투표/댓글/신고/AI 판정 카드를 제공하는 커뮤니티 서비스.

### 1.1 MVP 목표

- KST 기준 매일 최소 1개 신규 VS 게시
- 핵심 루프(생성 → 투표 → 댓글 → 신고/조치) 완성
- AI 판정 실패가 읽기/투표 가용성에 영향 없음

### 1.2 비목표 (Out of Scope)

- 실시간 채팅
- 시즌/리그 랭킹
- 결제/광고/정산
- 모바일 네이티브 앱
- 외부 IP 파트너십/라이선스 계약 자동화

### 1.3 KPI (운영 4주)

- DAU 200+
- 투표 전환율(`vote_submit / match_detail_view`) >= 25%
- 신고 SLA 준수율 >= 95%
- AI 평가 성공률(`evaluated / (evaluated+evaluation_failed)`) >= 90%
- 7일 리텐션 >= 20%

---

## 2) 법적/IP 원칙

> 법률 자문 대체 아님. 출시 전 IP 전문 변호사 검토 필수.

1. 공식 IP 명칭/로고/대사/이미지 직접 사용 금지
2. 원작 스크린샷/무단 2차창작 업로드 금지
3. 캐릭터 생성 시 `is_original_confirmed=true` 동의 필수
4. 권리침해 신고 접수 즉시 임시 제한(`limited`) 가능
5. 법적 요청 로그(`legal_requests`) 1년(UTC 365일) 보관
6. 삭제요청(privacy_request) 접수 시 30일 내 처리, 처리 결과를 `legal_requests.status`로 기록

---

## 3) 인증/권한 정책 (Auth + RBAC)

### 3.1 역할

- `USER`: 기본 읽기/쓰기(투표/댓글/신고/캐릭터)
- `CREATOR`: USER + 매치 생성/게시
- `MODERATOR`: 신고 검토/콘텐츠 제한/복구
- `ADMIN`: 전체 권한 + 사용자 role/status 변경 + 법무 처리

내부 서비스 주체(사용자 role과 분리):
- `SYSTEM_WORKER`: worker/ops 자동화 전용 service principal. `users.role` enum에 포함하지 않고 서비스 JWT claim(`actor_type=system`, `actor_role=SYSTEM_WORKER`)으로만 표현한다.
- `SYSTEM_WORKER` 토큰은 `aud`를 내부 API(`duel-feed-internal`)로 고정하고, 만료 5분/재발급 전용 키(`INTERNAL_JWT_SECRET_FILE`)를 사용한다.

### 3.2 권한 매트릭스

| 기능 | USER | CREATOR | MODERATOR | ADMIN |
|---|---:|---:|---:|---:|
| 로그인/내 정보 조회 | ✅ | ✅ | ✅ | ✅ |
| 캐릭터 생성/본인 수정 | ✅ | ✅ | ✅ | ✅ |
| 타인 캐릭터 수정 | ❌ | ❌ | ✅ | ✅ |
| 매치 생성 | ❌ | ✅ | ✅ | ✅ |
| 매치 게시/게시해제 | ❌ | 본인만 | ✅ | ✅ |
| 투표/댓글/신고 | ✅ | ✅ | ✅ | ✅ |
| 신고 리뷰 | ❌ | ❌ | ✅ | ✅ |
| 사용자 role/status 변경 | ❌ | ❌ | ❌ | ✅ |
| 법적요청 처리 | ❌ | ❌ | ❌ | ✅ |

### 3.3 계정 상태 정책

- `active`: 정상 사용
- `suspended`: 읽기 전용(모든 쓰기 API 403)
- `deleted`: 로그인/쓰기 금지 + PII 최소화(이메일 해시/닉네임 가명화)

### 3.3.1 개인정보 접근 권한 정책

- `users.is_privacy_officer=true`인 `ADMIN`만 개인정보 처리 로그(`legal_requests`, 계정 삭제 요청 상세, IP 해시 조회 API)에 접근 가능.
- 일반 `ADMIN`은 집계값/마스킹 데이터만 조회 가능하고 원문 접근 시 `403 FORBIDDEN`.
- 개인정보 조회 API는 모두 `X-Confirm-Action: true` + `reason` 필수, 감사로그에 `privacy_access=true` 저장.

### 3.4 JWT/세션 정책

- Access Token: JWT HS256, 만료 15분
- Refresh Token: 랜덤 256-bit, 만료 30일, HttpOnly + Secure + SameSite=Lax 쿠키
- refresh rotation 필수: 성공 시 기존 refresh 세션 즉시 revoke
- 동시 세션: 사용자당 최대 5개(초과 시 가장 오래된 세션 revoke)
- JWT Claims(필수):
  - `sub`(user id)
  - `role`
  - `status`
  - `sid`(session id)
  - `iat`, `exp`, `iss`, `aud`
- 클럭 스큐 허용: ±60초

### 3.5 인증 실패 처리

- 만료/위조 토큰: `401 UNAUTHORIZED`
- role 미충족: `403 FORBIDDEN`
- `status=suspended|deleted`: 쓰기 API `403 ACCOUNT_RESTRICTED`
- refresh 재사용(회전된 토큰 재사용): `401 REFRESH_TOKEN_REUSED` + 해당 사용자 모든 세션 revoke

### 3.6 일일 생성 제한

- `CREATOR` 1인당 KST 날짜 기준 `create_match` 1회
- DB unique: `(user_id, action_type, action_date)`
- 초과 시 `409 DAILY_LIMIT_EXCEEDED`
- 경계시각(00:00 KST) 레이스는 DB unique로 최종 보장

### 3.7 권한 평가 규칙(구현 강제)

1. 모든 write endpoint는 순서대로 검사: `인증 유효성 -> 계정상태(active 여부) -> RBAC -> 리소스 소유권 -> 비즈니스 상태머신`.
2. 소유권이 필요한 엔드포인트(`PATCH /characters/:id`, `POST /matches/:id/publish`, `DELETE /comments/:id`)는 SQL 조회 시점에 `owner_id`를 함께 가져와 단일 요청 내에서 판정한다(TOCTOU 방지).
3. `MODERATOR`는 콘텐츠 조치 가능하나 사용자 role 변경 불가, `ADMIN`만 role/status 변경 가능.
4. `deleted` 사용자는 read API도 `/me` 외 전부 401 처리(세션 즉시 revoke 후 재로그인 불가).
5. 관리자 고위험 액션은 `X-Confirm-Action: true`와 함께 `reason(10..1000)` 입력 필수. reason 누락 시 `400 VALIDATION_ERROR`.

---

### 3.8 권한 정책 예외/경계 조건 (고정)

1. `MODERATOR`는 콘텐츠 조치 권한만 가진다. 아래 액션은 `ADMIN` 전용으로 고정한다.
   - 사용자 `role` 변경
   - 사용자 `status` 변경
   - `legal_requests` 생성/해결
   - `privacy_officer` 플래그 변경
2. `ADMIN`이라도 `is_privacy_officer=false`면 개인정보 원문 조회 API 접근 금지(`403 FORBIDDEN`).
3. 권한 오류 우선순위는 다음 순서를 강제한다.
   - (a) 인증 실패 `401`
   - (b) 계정 상태 제한 `403 ACCOUNT_RESTRICTED`
   - (c) role 미충족 `403 FORBIDDEN`
   - (d) 소유권 실패 `403 FORBIDDEN`
4. 고위험 관리자 write API는 모두 `X-Confirm-Action: true` + `reason` 필수이며, 감사로그 `metadata.confirmed=true` 저장이 없으면 트랜잭션 롤백.
5. `service` 간 내부 호출(예: worker→api admin endpoint)은 사용자 토큰을 대체할 수 없고, 반드시 서비스 계정 JWT(`role=SYSTEM_WORKER`, audience 제한) 사용.

### 3.9 관리자/모더레이터 고위험 액션 승인 규칙 (2인 통제)

운영 사고/권한 오남용 방지를 위해 아래 액션은 2인 승인(요청자+승인자 분리)을 강제한다.

대상 액션:
- `POST /admin/users/:id/delete`
- `POST /admin/legal-requests/:id/resolve` (`status=resolved|rejected`)
- DLQ 대량 replay(`limit > 50`) 및 queue pause/resume

강제 규칙:
1. 요청자는 `X-Change-Id`(필수)와 `reason`(10..1000)을 제공한다.
2. 승인자는 요청자와 다른 `ADMIN` 계정이어야 하며, 승인 기록(`approved_by`, `approved_at`)을 `moderation_actions.metadata`에 저장한다.
3. 승인 TTL은 30분이며 만료 후 재승인 필수.
4. 2인 승인 누락 시 `412 PRECONDITION_REQUIRED(details.reason=dual_control_required)`.
5. 긴급 예외(`break_glass=true`)는 허용하되 Sev1 incident id 필수, 24시간 내 사후 감사 문서화.

## 4) 기능 요구사항 (FR)

- **FR-01 인증**: Google OAuth2(`openid email profile`) 로그인, 최초 로그인 users upsert, OAuth access/refresh token DB 저장 금지.
- **FR-02 캐릭터**: 생성/조회/수정, 공개 조건=`is_original_confirmed=true AND visibility='public'`, 수정 권한=본인 또는 MODERATOR+.
- **FR-03 매치 생성/게시**: CREATOR+만 생성, 동일 캐릭터 대결 금지, 생성 시 `evaluating`, enqueue 실패 시 트랜잭션 롤백.
- **FR-04 투표**: `evaluated|evaluation_failed` 상태에서만 1인 1표, 중복 409, `limited|archived|draft|evaluating` 투표 금지.
- **FR-05 댓글**: 공개 매치에 작성, soft delete(`deleted_at`), 신고 누적 임계치 도달 시 `hidden_by_report`.
- **FR-06 AI 판정**: Worker 평가 성공 시 `evaluated`, 실패 시 `evaluation_failed`, MODERATOR+ 재평가 API 제공.
- **FR-07 신고/모더레이션**: 신고 대상=`character|comment|match`, 유형=`copyright|harassment|spam|other`, 서로 다른 신고자 3명 도달 시 자동 제한.
- **FR-08 감사로그**: MODERATOR/ADMIN 조치 append-only 저장.
- **FR-09 운영 API**: `/healthz`, `/readyz`, `/metrics` 제공 (`/metrics` 내부망 한정).
- **FR-10 관리자 검색성**: 신고/제한/삭제 내역 필터 조회 지원(status/date/targetType).
- **FR-11 멱등성**: 매치 생성/재평가 API는 `Idempotency-Key` 지원(24시간 보관).
- **FR-12 페이지네이션 일관성**: 목록 API는 cursor 기반만 허용(`nextCursor`), offset 금지.
- **FR-13 감사 추적성**: ADMIN/MODERATOR의 모든 쓰기 액션은 `request_id`, `actor_user_id`, `before`, `after`를 포함해 감사로그에 기록.
- **FR-14 데이터 삭제 정책**: 사용자 탈퇴 시 댓글/투표/신고는 `user_id`를 가명화된 tombstone id로 치환하며 통계 보존.
- **FR-15 운영자 안전장치**: ADMIN 고위험 액션(`archive`, `suspend_user`, `legal resolve`)은 `X-Confirm-Action: true` 헤더 없으면 `412 PRECONDITION_REQUIRED` 반환.
- **FR-16 레이트리밋 정책**: 사용자/엔드포인트별 버킷을 분리한다(`auth`, `comment_write`, `report_write`, `admin_write`). 초과 시 `429 RATE_LIMITED` + `Retry-After`(초) 응답 필수.
- **FR-17 감사 무결성**: `moderation_actions`/`legal_requests` 변경 이벤트마다 `actor_role`, `request_id`, `trace_id`, `reason` 저장 필수.
- **FR-18 데이터 보존 만료 작업**: `idempotency_keys`/만료 세션/만료 로그 파티션은 일 1회 정리 잡으로 삭제하고 실행 결과를 운영 로그에 남긴다.
- **FR-19 관리자 감사 사유 의무화**: `MODERATOR|ADMIN` 쓰기 API는 `reason` 필드(10..1000) 또는 시스템 생성 reason을 반드시 저장한다.
- **FR-20 소프트 삭제 일관성**: soft delete 대상(`comments`)은 조회 기본값에서 제외되며 `includeDeleted=true`는 MODERATOR+만 허용한다.
- **FR-21 알림 이벤트 발행**: 신고 판정/계정 정지/복구 시 `notification_events`(outbox) 레코드를 생성하고 비동기 전달 실패는 재시도한다.
- **FR-22 이의제기(appeal)**: 조치 대상 사용자는 판정 후 7일 내 1회 이의제기 가능, 접수 즉시 `escalated`로 전이하고 ADMIN 검토 큐에 적재한다.
- **FR-23 OAuth 보안 상태값 검증**: `/auth/google/start`는 `state`(128-bit 이상 난수, 10분 TTL, 1회성)와 PKCE(`S256`)를 강제하고 callback에서 불일치/만료 시 `401 UNAUTHORIZED` 처리한다.
- **FR-24 커서 일관성/재현성**: cursor 목록 API는 동일 cursor 재요청 시 동일 정렬/동일 boundary를 보장하고, soft-delete/상태변경으로 인한 skip/dup을 막기 위해 `(sort_key,id)` 조건을 강제한다.
- **FR-25 신고 케이스 할당 추적성**: 신고 케이스는 자동/수동 할당 모두 `report_assignments` append-only 이력으로 남기고, 담당자 용량 초과 시 할당을 차단한다.
- **FR-26 신고 할당 SLA 준수**: 신고 생성 후 최초 할당까지 p95 10분 이내를 목표로 하며, 30분 초과 건은 `report_assignment_sla_breach_total` 집계 및 P2 알람을 발생시킨다.

### 4.1 FR 구현 완료 정의(DoD)

각 FR은 아래 4가지 증적이 모두 충족되어야 완료로 인정한다.

1. API 계약 반영: `docs/openapi/v1.yaml`에 request/response/error 예시 포함
2. DB 제약 반영: 관련 unique/check/index 또는 트랜잭션 가드 구현
3. 테스트 반영: Unit/Integration/E2E 중 최소 1개 이상 + 실패 케이스 포함
4. 운영 반영: 로그/메트릭/알람 또는 runbook 항목 연결

FR별 최소 구현 증적:

| FR | 필수 API | 필수 DB/Queue 제약 | 필수 테스트 |
|---|---|---|---|
| FR-03 매치 생성/게시 | `POST /matches`, `POST /matches/:id/publish` | `left<>right`, daily unique, enqueue-transaction atomicity | 일일 제한 + enqueue 실패 롤백 integration |
| FR-04 투표 | `POST /matches/:id/votes` | `unique(match_id,user_id)` + status gate | 중복 투표/금지 상태 e2e |
| FR-06 AI 판정 | worker consume + `POST /admin/matches/:id/re-evaluate` | `match_status` 전이 가드 + DLQ 규칙 | 성공/최종실패/재평가 integration |
| FR-07 신고/모더레이션 | `POST /reports`, `POST /admin/reports/:id/review` | report unique + auto-limit 트랜잭션 | 3인 신고 자동 제한 + dismiss 복구 e2e |
| FR-11 멱등성 | `POST /matches`, `POST /admin/matches/:id/re-evaluate` | `idempotency_keys unique(scope,key)` + hash 비교 | 재요청 replay / payload conflict test |
| FR-21 알림 이벤트 | moderation/legal/account 조치 API 전부 | outbox insert same tx + retry | 이벤트 생성/재시도 integration |

### 4.2 FR 추적 매트릭스 (Release Gate 연동)

| FR | 핵심 구현 모듈 | 필수 테이블/큐 | 필수 관측 지표 | AC |
|---|---|---|---|---|
| FR-01 인증 | `auth` 모듈, OAuth callback, session rotation | `users`, `auth_sessions`, `oauth_states` | `auth_refresh_total`, `auth_refresh_fail_total` | AC-01 |
| FR-03 매치 생성 | `matches` 모듈 + enqueue | `matches`, `daily_permissions`, `idempotency_keys`, `match-evaluation` | `queue_waiting_jobs{queue="match-evaluation"}` | AC-03 |
| FR-04 투표 | `votes` 모듈 | `votes(unique(match_id,user_id))` | `http_requests_total{route="/matches/:id/votes"}` | AC-04 |
| FR-06 AI 판정 | `worker` + provider adapter | `matches`, `background_operations`, `match-evaluation-dlq` | `ai_eval_total`, `ai_eval_fail_total{reason}` | AC-06 |
| FR-07 신고/모더레이션 | `reports`/`admin reports` 모듈 | `reports`, `report_reviews`, `moderation_actions`, `report_targets`, `report-triage` | `report_open_total{type}`, `appeal_open_total` | AC-07 |
| FR-21 알림 이벤트 | outbox producer + notification worker | `notification_events`, `notification-delivery` | `notification_delivery_failed_total` | AC-11 |
| FR-22 이의제기 | `appeals` 모듈 | `report_appeals`, `background_operations` | `appeal_sla_breach_risk_total` | AC-13 |
| FR-25 신고 할당 | triage worker + assign API | `report_assignments`, `report-triage` | `queue_waiting_jobs{queue="report-triage"}` | AC-15 |
| FR-26 신고 할당 SLA | triage worker + alert rules | `report_assignments`, `report-triage` | `report_assignment_latency_ms`, `report_assignment_sla_breach_total` | AC-18 |

강제 규칙:
1. 표의 `핵심 구현 모듈`, `필수 테이블/큐`, `필수 관측 지표` 중 하나라도 누락되면 해당 FR은 미완료로 처리한다.
2. FR 상태는 `docs/project/fr-status.md`에서 `Not Started|In Progress|Done|Blocked`로 관리하고, `Done` 전환 시 AC 증적 링크를 필수로 첨부한다.
3. Release Gate에서 FR-01,03,04,06,07,21,22,25,26은 부분 통과를 허용하지 않는다(전부 pass 또는 fail).

---

## 5) 비기능 요구사항 (NFR)

### 5.1 성능/확장

- API p95: 읽기 <= 300ms, 쓰기 <= 700ms
- API p99: 읽기 <= 900ms, 쓰기 <= 1500ms
- 피크 100 RPS에서 5xx 비율 < 1%
- DB connection pool 상한: API 20, Worker 10
- 큐 처리량: 분당 60 jobs 이상(steady-state)

### 5.2 가용성

- 월 가용성 목표 99.5%
- 월 error budget: 216분(30일 기준), 소진율 50% 초과 시 기능 출시 동결
- 앱 컨테이너 장애 시 30초 이내 자동 재기동
- queue backlog 10분 이상 누적 시 알람 발생
- 단일 의존성 장애(AI/Redis) 시 읽기 API 영향 0, 쓰기 API 일부 degraded 허용
- planned maintenance는 월 120분 이내, 사전 공지 24시간

### 5.3 데이터 무결성

- 일일 제한/중복투표/중복신고 DB unique로 최종 보장
- 상태 전이는 상태머신 함수로 검증(불가 전이 `409 INVALID_STATE_TRANSITION`)
- 댓글/신고/모더레이션 조치는 단일 트랜잭션으로 기록
- 모든 타임스탬프 저장은 UTC, 표시/집계 기준은 KST

### 5.4 보안

- JWT secret 최소 32자, 90일 회전
- 관리자 경로는 Cloudflare Access 강제
- PII 로그 마스킹(email local-part 일부, oauth_sub sha256)
- CORS allowlist 고정(`CORS_ORIGIN`)
- 업로드 URL은 HTTPS + allowlist 도메인만 허용
- 의심 행위(토큰 재사용/대량 신고) 보안 이벤트 로그 필수
- 전 구간 TLS 강제(외부: TLS1.2+, 내부: compose network + DB SSLmode=require)
- 백업/스냅샷 암호화 키는 KMS 또는 age 키로 분리 보관(애플리케이션 런타임 시크릿과 분리)
- 관리자/법적 API는 step-up 인증(Cloudflare Access + 최근 15분 이내 재인증) 실패 시 `403 FORBIDDEN`

### 5.4.1 애플리케이션 보안 헤더/쿠키 강제값

- API 응답 헤더 기본값(모든 2xx/4xx/5xx):
  - `X-Content-Type-Options: nosniff`
  - `X-Frame-Options: DENY`
  - `Referrer-Policy: strict-origin-when-cross-origin`
  - `Permissions-Policy: camera=(), microphone=(), geolocation=()`
  - `Content-Security-Policy`: `default-src 'self'; frame-ancestors 'none'; base-uri 'self'`
- refresh 쿠키 속성: `HttpOnly; Secure; SameSite=Lax; Path=/api/v1/auth`
- CORS preflight 캐시: `Access-Control-Max-Age=600` (10분), 허용 메서드/헤더는 명시 allowlist만
- TLS 정책: Cloudflare edge 구간 TLS 1.2+ 강제, origin 인증서 만료 30일 전 경고 알람

### 5.5 운영성

- 구조화 JSON 로그 + `trace_id`,`request_id` 전파
- Prometheus 메트릭 + Alertmanager 룰 필수
- 장애 알림 채널(텔레그램/슬랙) 1개 이상 필수
- 운영 Runbook 항목별 담당자(on-call role) 지정 필수

### 5.6 재해복구/규정준수

- 백업 무결성 검증(restore + checksum) 주 1회 필수
- 운영자 권한 변경/정책 변경 감사로그 보관 1년
- 장애 등급: Sev1(전체불능), Sev2(핵심기능불능), Sev3(부분성능저하)로 분류
- Sev1 탐지 후 10분 내 1차 공지, 60분 내 RCA 초안 생성
- 개인정보 처리 로그 접근은 ADMIN 중 지정된 `privacy_officer` role만 허용

### 5.7 SLI/SLO 측정 규칙

| SLI | 정의 | 목표(SLO) | 측정 윈도우 |
|---|---|---|---|
| API Availability | `1 - (5xx + timeout) / total` | 월 99.5% 이상 | 30일 rolling |
| Vote Write Success | `vote 2xx / vote total` | 일 99.0% 이상 | 24시간 |
| Report SLA | 기한 내 1차 처리된 신고 / 전체 신고 | 주 95% 이상 | 7일 |
| Queue Freshness | 생성 후 5분 내 평가 시작한 job 비율 | 99% 이상 | 24시간 |

측정 원칙:
1. 분모 100 미만 구간은 정보성 지표로 표시하고 알람 기준에서 제외한다.
2. 배포 15분 내 발생한 오류는 `deployment_window=true` 레이블로 분리 기록한다(장애 은닉 금지).
3. SLO 위반 2회 연속 시 다음 배포를 차단하고 원인/개선 항목을 RCA에 등록한다.

### 5.8 용량/성장 한계(초기 6개월)

- 단일 리전 단일 스택 기준 목표 한계:
  - 등록 사용자 50,000
  - 총 매치 500,000
  - 총 투표 10,000,000
  - 총 댓글 5,000,000
- 한계치 80% 도달 시(테이블 row/디스크/큐 지연 중 하나라도) 확장 계획 이행 티켓을 자동 생성한다.
- PostgreSQL 볼륨 사용량 70% 도달 시 파티셔닝/아카이브 선행 작업 착수, 85% 도달 시 기능 배포 동결.
- Redis 메모리 사용량 75% 초과 10분 지속 시 `P2`, 90% 초과 시 `P1` 알람으로 상향한다.
- capacity review는 2주 주기로 실시하고 결과를 `docs/ops/capacity-review.md`에 누적 기록한다.

### 5.9 NFR 검증 게이트(출시 차단 규칙)

NFR은 선언으로 끝내지 않고, 아래 측정/검증 증적이 없으면 릴리스 게이트 실패로 처리한다.

| NFR 항목 | 측정 방법 | 합격 기준 | 증적 산출물 |
|---|---|---|---|
| 성능(p95/p99) | k6 peak + Prometheus histogram 확인 | 5.1 기준 전부 충족 | `artifacts/k6-summary.json`, 대시보드 스냅샷 |
| 가용성/SLO | 7일 rolling SLI 리포트 | Availability 99.5% 이상, Queue Freshness 99% 이상 | `artifacts/slo-report.md` |
| 보안 헤더/쿠키 | 자동 보안 테스트(OWASP ZAP baseline + curl) | 필수 헤더 100% 존재, refresh 쿠키 속성 일치 | `artifacts/security-http-report.json` |
| 데이터 무결성 | 상태전이/unique/트랜잭션 integration test | drift/전이 위반 0건 | `artifacts/integration-report.xml` |
| 운영성 | 알람/런북 드릴 | P1/P2 drill 각 1회 성공 | `docs/ops/drill-log/YYYY-MM.md` |
| 백업/복구 | 복구 리허설 | 13.9 BR-01~BR-05 전부 pass | `artifacts/backup-restore-report.md` |

강제 규칙:
1. 위 표의 증적 파일이 CI artifact로 첨부되지 않으면 `release-gate` job은 자동 실패한다.
2. 성능 기준은 단발성 pass가 아닌 최근 3회 평균으로 판단한다(일시적 우연 pass 방지).
3. 보안 항목 실패 시 severity와 무관하게 배포 보류 후 재검증이 필요하다.

---

## 6) 아키텍처 / 모노레포

```txt
apps/
  web/         # Next.js
  api/         # NestJS REST
  worker/      # BullMQ consumer
packages/
  db/          # Prisma schema + migration
  types/       # DTO + zod
  ai/          # provider adapter
  config/      # env schema / eslint / tsconfig
infra/
  docker/      # compose + cloudflared
docs/
```

기술 스택:
- Node.js 22 LTS
- pnpm + turbo
- PostgreSQL 16
- Redis 7 (AOF on)
- Prisma, Zod, BullMQ

서비스 의존:
- `web -> api`
- `api -> postgres, redis`
- `worker -> postgres, redis, ai provider`
- `cloudflared -> web, api`

---

## 7) DB 스키마 상세

### 7.1 Enum

- `user_role`: `USER | CREATOR | MODERATOR | ADMIN`
- `user_status`: `active | suspended | deleted`
- `match_status`: `draft | evaluating | evaluated | evaluation_failed | limited | archived`
- `comment_status`: `visible | hidden_by_report | deleted`
- `report_status`: `open | in_review | dismissed | action_taken | escalated`
- `report_type`: `copyright | harassment | spam | other`
- `vote_side`: `left | right`
- `mod_action`: `limit | hide | restore | suspend_user | warn_user | archive | appeal_review`

### 7.2 테이블

#### users
- `id uuid pk`
- `oauth_provider text not null check in ('google')`
- `oauth_subject text not null`
- `email citext not null unique`
- `display_name varchar(40) not null check (char_length(display_name) between 2 and 40)`
- `role user_role not null default 'USER'`
- `status user_status not null default 'active'`
- `is_privacy_officer boolean not null default false` (개인정보 처리 로그 접근 권한)
- `legal_hold_until timestamptz null` (법적 보존 대상 계정의 자동 파기 제외 기준 시각)
- `last_login_at timestamptz null`
- `created_at/updated_at timestamptz not null default now()`
- unique: `(oauth_provider, oauth_subject)`
- index: `(role)`, `(status)`, `(is_privacy_officer)`, `(legal_hold_until)`, `(created_at desc)`

#### service_principals
- `id uuid pk`
- `name varchar(80) not null unique`
- `role text not null check (role in ('SYSTEM_WORKER'))`
- `status text not null check (status in ('active','revoked')) default 'active'`
- `last_rotated_at timestamptz not null default now()`
- `created_at/updated_at timestamptz not null default now()`
- index: `(status)`, `(last_rotated_at desc)`

#### auth_sessions
- `id uuid pk`
- `user_id uuid not null fk users(id) on delete cascade`
- `refresh_token_hash text not null`
- `user_agent text null`
- `ip_hash text null`
- `expires_at timestamptz not null`
- `revoked_at timestamptz null`
- `created_at/updated_at timestamptz not null default now()`
- unique: `(refresh_token_hash)`
- index: `(user_id, revoked_at)`, `(expires_at)`

#### oauth_states
- `id uuid pk`
- `state_hash char(64) not null unique`
- `pkce_verifier_hash char(64) not null`
- `redirect_uri text not null`
- `expires_at timestamptz not null` (생성 후 10분)
- `consumed_at timestamptz null`
- `created_at timestamptz not null default now()`
- index: `(expires_at)`, `(consumed_at)`
- check: `(consumed_at is null) or (consumed_at <= expires_at + interval '1 day')`

#### characters
- `id uuid pk`
- `creator_user_id uuid not null fk users(id)`
- `name varchar(60) not null check (char_length(name) between 2 and 60)`
- `summary varchar(300) not null check (char_length(summary) between 10 and 300)`
- `avatar_url text not null`
- `core_stats jsonb not null` (power/speed/range/durability: int 0..100)
- `traits jsonb not null default '{}'::jsonb`
- `meta jsonb not null default '{}'::jsonb`
- `is_original_confirmed boolean not null`
- `visibility text not null check (visibility in ('public','limited','hidden'))`
- `created_at/updated_at timestamptz not null default now()`
- index: `(creator_user_id)`, `(visibility, created_at desc)`, `gin(core_stats)`, `gin(traits)`

#### matches
- `id uuid pk`
- `created_by_user_id uuid not null fk users(id)`
- `left_character_id uuid not null fk characters(id)`
- `right_character_id uuid not null fk characters(id)`
- `status match_status not null default 'evaluating'`
- `title varchar(120) not null check (char_length(title) between 4 and 120)`
- `description text null`
- `ai_result jsonb null`
- `evaluation_error_code text null`
- `evaluation_attempts int not null default 0 check (evaluation_attempts >= 0)`
- `evaluated_at/published_at/limited_at/archived_at timestamptz null`
- `created_at/updated_at timestamptz not null default now()`
- check: `left_character_id <> right_character_id`
- index: `(status, created_at desc)`, `(published_at desc)`, `(created_by_user_id, created_at desc)`

#### votes
- `id uuid pk`
- `match_id uuid not null fk matches(id) on delete cascade`
- `user_id uuid not null fk users(id)`
- `side vote_side not null`
- `created_at timestamptz not null default now()`
- unique: `(match_id, user_id)`
- index: `(match_id, side)`, `(user_id, created_at desc)`

#### comments
- `id uuid pk`
- `match_id uuid not null fk matches(id) on delete cascade`
- `user_id uuid not null fk users(id)`
- `content varchar(1000) not null check (char_length(content) between 1 and 1000)`
- `status comment_status not null default 'visible'`
- `report_count int not null default 0 check (report_count >= 0)`
- `deleted_at timestamptz null`
- `created_at/updated_at timestamptz not null default now()`
- check: `(status='deleted' and deleted_at is not null) or (status in ('visible','hidden_by_report') and deleted_at is null)`
- index: `(match_id, created_at asc)`, `(status, match_id)`, `(user_id, created_at desc)`

#### reports
- `id uuid pk`
- `reporter_user_id uuid not null fk users(id)`
- `target_type text not null check (target_type in ('character','comment','match'))`
- `target_id uuid not null`
- `type report_type not null`
- `reason varchar(1000) not null check (char_length(reason) between 10 and 1000)`
- `status report_status not null default 'open'`
- `resolution_note varchar(1000) null`
- `resolved_by_user_id uuid null fk users(id)`
- `resolved_at timestamptz null`
- `created_at timestamptz not null default now()`
- check: `(status in ('dismissed','action_taken','escalated') and resolved_at is not null and resolved_by_user_id is not null) or (status in ('open','in_review') and resolved_at is null and resolved_by_user_id is null)`
- unique: `(reporter_user_id, target_type, target_id, type)`
- index: `(status, created_at asc)`, `(target_type, target_id)`, `(target_type, target_id, status)`

#### report_assignments (신고 케이스 담당/재할당 이력, append-only)
- `id uuid pk`
- `report_id uuid not null fk reports(id) on delete cascade`
- `assignee_user_id uuid not null fk users(id)`
- `assigned_by_user_id uuid null fk users(id)` (자동 할당은 null, 수동 재할당은 ADMIN/MODERATOR id)
- `queue_priority text not null check (queue_priority in ('high','normal','low')) default 'normal'`
- `reason varchar(500) not null check (char_length(reason) between 3 and 500)`
- `unassigned_at timestamptz null`
- `created_at timestamptz not null default now()`
- index: `(assignee_user_id, unassigned_at, created_at asc)`, `(report_id, created_at desc)`, `(queue_priority, created_at asc)`
- check: `(unassigned_at is null) or (unassigned_at >= created_at)`

#### report_reviews (신고 검토 이력, append-only)
- `id uuid pk`
- `report_id uuid not null fk reports(id) on delete cascade`
- `reviewer_user_id uuid not null fk users(id)`
- `from_status report_status not null`
- `to_status report_status not null`
- `decision text not null check (decision in ('dismissed','action_taken','escalated'))`
- `action mod_action null`
- `note varchar(1000) not null check (char_length(note) between 10 and 1000)`
- `evidence_urls jsonb not null default '[]'::jsonb`
- `created_at timestamptz not null default now()`
- check: `(decision='action_taken' and action is not null) or (decision!='action_taken' and action is null)`
- check: `jsonb_typeof(evidence_urls)='array'`
- index: `(report_id, created_at desc)`, `(reviewer_user_id, created_at desc)`

#### report_appeals (이의제기 이력, append-only)
- `id uuid pk`
- `report_id uuid not null fk reports(id) on delete cascade`
- `appellant_user_id uuid not null fk users(id)`
- `reason varchar(1000) not null check (char_length(reason) between 10 and 1000)`
- `evidence_urls jsonb not null default '[]'::jsonb`
- `status text not null check (status in ('submitted','accepted','rejected')) default 'submitted'`
- `reviewed_by_user_id uuid null fk users(id)`
- `review_note varchar(1000) null`
- `reviewed_at timestamptz null`
- `created_at timestamptz not null default now()`
- unique: `(report_id, appellant_user_id)`
- check: `jsonb_typeof(evidence_urls)='array'`
- check: `(status='submitted' and reviewed_by_user_id is null and reviewed_at is null) or (status in ('accepted','rejected') and reviewed_by_user_id is not null and reviewed_at is not null)`
- index: `(status, created_at asc)`, `(appellant_user_id, created_at desc)`

#### report_targets (신고 집계 캐시)
- `target_type text not null check (target_type in ('character','comment','match'))`
- `target_id uuid not null`
- `open_count int not null default 0 check (open_count >= 0)`
- `in_review_count int not null default 0 check (in_review_count >= 0)`
- `total_count int not null default 0 check (total_count >= 0)`
- `distinct_reporter_count int not null default 0 check (distinct_reporter_count >= 0)`
- `last_reported_at timestamptz not null default now()`
- primary key: `(target_type, target_id)`
- index: `(target_type, distinct_reporter_count desc, last_reported_at desc)`

#### daily_permissions
- `id uuid pk`
- `user_id uuid not null fk users(id)`
- `action_type text not null check (action_type in ('create_match'))`
- `action_date date not null` (KST 기준 날짜)
- `created_at timestamptz not null default now()`
- unique: `(user_id, action_type, action_date)`

#### moderation_actions (append-only)
- `id uuid pk`
- `moderator_user_id uuid not null fk users(id)`
- `target_type text not null check (target_type in ('user','character','comment','match','report'))`
- `target_id uuid not null`
- `action mod_action not null`
- `reason varchar(1000) not null`
- `metadata jsonb not null default '{}'::jsonb`
- `created_at timestamptz not null default now()`
- index: `(target_type, target_id)`, `(created_at desc)`

#### legal_requests
- `id uuid pk`
- `request_type text not null check (request_type in ('dmca','court_order','privacy_request','other'))`
- `requester text not null`
- `target_type text not null`
- `target_id uuid null`
- `status text not null check (status in ('received','limited','resolved','rejected'))`
- `note text null`
- `legal_hold boolean not null default false`
- `legal_hold_expires_at timestamptz null`
- `handled_by_user_id uuid null fk users(id)`
- `due_at timestamptz null` (privacy_request=+30일, copyright=+72시간)
- `created_at/updated_at timestamptz not null default now()`
- check: `(status in ('resolved','rejected') and handled_by_user_id is not null) or (status in ('received','limited'))`
- check: `(legal_hold=false and legal_hold_expires_at is null) or (legal_hold=true and legal_hold_expires_at is not null)`
- index: `(request_type, status)`, `(created_at desc)`, `(due_at)`, `(status, due_at)`, `(legal_hold, legal_hold_expires_at)`
- partial index: `(due_at)` where `status in ('received','limited')` (SLA 임박 조회 최적화)

#### notification_events (outbox)
- `id uuid pk`
- `event_type text not null check (event_type in ('report_decision','account_suspended','account_restored','legal_request_updated'))`
- `recipient_user_id uuid null fk users(id)`
- `channel text not null check (channel in ('in_app','email','webhook'))`
- `payload jsonb not null`
- `payload_hash char(64) not null` (sha256(RFC8785 canonical json))
- `dedupe_key varchar(160) not null` (`{event_type}:{recipient_user_id|anon}:{channel}:{date_bucket}`)
- `status text not null check (status in ('pending','sent','failed')) default 'pending'`
- `attempt_count int not null default 0 check (attempt_count >= 0)`
- `next_attempt_at timestamptz null`
- `last_error text null`
- `created_at/updated_at timestamptz not null default now()`
- unique: `(dedupe_key)`
- index: `(status, next_attempt_at)`, `(recipient_user_id, created_at desc)`, `(event_type, created_at desc)`, `(payload_hash)`

#### idempotency_keys
- `id uuid pk`
- `scope text not null check (scope in ('create_match','re_evaluate'))`
- `idempotency_key varchar(128) not null`
- `request_hash char(64) not null` (sha256 canonical json)
- `response_status int not null`
- `response_body jsonb not null`
- `resource_id uuid null`
- `expires_at timestamptz not null` (기본 now()+24h)
- `created_at timestamptz not null default now()`
- unique: `(scope, idempotency_key)`
- index: `(expires_at)`

#### background_operations (202 응답 상태 조회)
- `id uuid pk`
- `operation_type text not null check (operation_type in ('re_evaluate_match','appeal_review','user_delete'))`
- `status text not null check (status in ('queued','running','succeeded','failed','canceled')) default 'queued'`
- `resource_type text not null check (resource_type in ('match','report_appeal','user'))`
- `resource_id uuid not null`
- `requested_by_user_id uuid not null fk users(id)`
- `reason varchar(1000) not null`
- `progress smallint not null default 0 check (progress between 0 and 100)`
- `result jsonb null`
- `error_code text null`
- `error_message text null`
- `created_at/updated_at timestamptz not null default now()`
- `completed_at timestamptz null`
- index: `(requested_by_user_id, created_at desc)`, `(resource_type, resource_id, created_at desc)`, `(status, created_at asc)`
- check: `(status in ('succeeded','failed','canceled')) = (completed_at is not null)`

#### admin_change_approvals (고위험 액션 2인 승인 토큰/이력)
- `id uuid pk`
- `change_id varchar(64) not null` (요청자가 제공한 `X-Change-Id`)
- `target_type text not null check (target_type in ('user_delete','legal_resolve','queue_replay','queue_pause_resume'))`
- `target_id uuid null`
- `requested_by_user_id uuid not null fk users(id)`
- `approved_by_user_id uuid null fk users(id)`
- `approval_token_hash char(64) not null unique`
- `status text not null check (status in ('pending','approved','consumed','expired','revoked')) default 'pending'`
- `reason varchar(1000) not null check (char_length(reason) between 10 and 1000)`
- `expires_at timestamptz not null` (기본 now()+30m)
- `approved_at timestamptz null`
- `consumed_at timestamptz null`
- `created_at/updated_at timestamptz not null default now()`
- unique: `(change_id)`
- index: `(status, expires_at asc)`, `(requested_by_user_id, created_at desc)`, `(approved_by_user_id, created_at desc)`
- check: `(status='approved') = (approved_by_user_id is not null and approved_at is not null)`
- check: `(status='consumed') = (consumed_at is not null)`


### 7.2.1 무결성 보강 규칙

- `reports.target_id`는 polymorphic 관계이므로 DB FK 강제가 불가하다. 대신 트리거 `validate_report_target_exists()`로 insert/update 시 실재 대상 존재를 검증한다.
- `characters.visibility`는 enum 대체 전까지 check constraint 유지, 코드 상수와 동일 문자열(`public|limited|hidden`)만 허용.
- `characters.core_stats`는 DB check로 키/범위를 강제한다: `power/speed/range/durability` 키 필수, 각 값 정수 0..100, 추가 키 금지.
- `moderation_actions`와 `report_reviews`는 append-only 보장을 위해 UPDATE/DELETE를 차단하는 DB rule 적용.
- `idempotency_keys` 조회는 `expires_at > now()` 조건 필수, 만료 row 재사용 금지.
- `notification_events`는 outbox 패턴으로만 생성/갱신하며 비즈니스 트랜잭션과 동일 DB 트랜잭션에서 insert한다.

### 7.2.2 report_assignments 상태/수명주기 규약

`report_assignments`는 append-only 이력 테이블이며, 현재 담당자는 `unassigned_at is null`인 최신 row로 계산한다.

상태 이벤트:
- `assigned`: 신규 row insert (`unassigned_at=null`)
- `reassigned`: 기존 active row의 `unassigned_at=now()` + 신규 row insert(동일 트랜잭션)
- `unassigned`: active row의 `unassigned_at=now()`

강제 규칙:
1. 동일 `report_id`에 대해 `unassigned_at is null` row는 최대 1개여야 한다(partial unique index 권장: `unique(report_id) where unassigned_at is null`).
2. `assignee_user_id`는 `users.role in ('MODERATOR','ADMIN')` + `status='active'`를 만족해야 하며, 위반 시 `409 ASSIGNEE_CAPACITY_EXCEEDED` 또는 `403 FORBIDDEN`으로 명시 반환한다.
3. 재할당은 반드시 `reason(3..500)`을 남기고, 자동 재할당은 `assigned_by_user_id=null` + `reason='auto_rebalance'`를 사용한다.
4. report가 terminal(`dismissed|action_taken|escalated`) 상태로 전이되면 active assignment를 동일 트랜잭션에서 종료(`unassigned_at=now()`)해야 한다.

### 7.3 상태 전이

#### match_status
- `draft -> evaluating` (게시 요청)
- `evaluating -> evaluated` (AI 성공)
- `evaluating -> evaluation_failed` (재시도 소진)
- `evaluated|evaluation_failed -> limited` (신고 임계/모더 조치)
- `limited -> evaluated|evaluation_failed` (복구)
- `* -> archived` (ADMIN 종료)

불가 전이:
- `archived -> *` 금지
- `evaluation_failed -> evaluating` 직접 전이 금지(재평가 API enqueue 경유)

#### comment_status
- `visible -> hidden_by_report` (자동 임계 도달)
- `hidden_by_report -> visible` (dismissed + active report 0)
- `visible|hidden_by_report -> deleted` (작성자/모더 삭제)
- `deleted -> *` 금지

#### report_status
- `open -> in_review -> dismissed|action_taken|escalated`
- terminal: `dismissed|action_taken|escalated`
- 리뷰 API는 내부적으로 `open -> in_review` 자동 전이 후 최종 상태로 전이(단일 트랜잭션) 가능

#### report_appeals.status
- `submitted -> accepted|rejected` (ADMIN 판정)
- `accepted|rejected -> *` 금지

가드:
- `submitted -> accepted` 시 `action in ('restore','warn_user','suspend_user','archive')` 필수
- `submitted -> rejected` 시 `action` null 강제
- 전이 시 `reviewed_by_user_id`, `reviewed_at`, `review_note` 동시 기록

#### legal_requests.status
- `received -> limited|resolved|rejected`
- `limited -> resolved|rejected`
- `resolved|rejected -> *` 금지

가드:
- terminal(`resolved|rejected`) 진입 시 `handled_by_user_id` 필수
- `privacy_request`는 `due_at <= created_at + interval '30 days'` 초과 금지
- `dmca`는 `due_at <= created_at + interval '72 hours'` 초과 금지(명시 override 없으면 자동값)

#### user_status
- `active -> suspended` (운영자 제재)
- `suspended -> active` (제재 해제)
- `active|suspended -> deleted` (계정 삭제 완료)
- `deleted -> *` 금지

전이 가드(필수):
- `evaluating -> evaluated`는 `ai_result` non-null + `evaluated_at` non-null 동시 만족
- `evaluating -> evaluation_failed`는 `evaluation_error_code` non-null 필수
- `limited -> evaluated|evaluation_failed`는 활성 신고(`open|in_review`) 0건 필수
- `comment hidden_by_report -> visible`는 동일 대상 미해결 신고 0건 + MODERATOR 액션 필요
- `active|suspended -> deleted` 전이 시 같은 트랜잭션에서 `auth_sessions.revoked_at=now()`, `users.email` 해시 치환, `display_name` 가명화 적용

### 7.3.1 상태 전이 에러코드 매핑(구현 고정)

| 엔터티 | 위반 조건 | API 에러코드 | DB 에러 매핑 |
|---|---|---|---|
| `matches` | 허용되지 않은 전이, terminal 복원 시도 | `INVALID_STATE_TRANSITION` | `23514 INVALID_STATE_TRANSITION:match` |
| `comments` | `deleted -> *`, 미해결 신고가 있는 복원 시도 | `INVALID_STATE_TRANSITION` | `23514 INVALID_STATE_TRANSITION:comment` |
| `reports` | terminal 상태 재전이, decision/action 조합 불일치 | `INVALID_STATE_TRANSITION` | `23514 INVALID_STATE_TRANSITION:report` |
| `report_appeals` | `submitted` 외 상태 처리 시도 | `INVALID_STATE_TRANSITION` | `23514 INVALID_STATE_TRANSITION:appeal` |
| `legal_requests` | terminal 이후 변경, due_at 정책 위반 | `INVALID_STATE_TRANSITION` | `23514 INVALID_STATE_TRANSITION:legal_request` |
| `users` | `deleted -> *` 또는 삭제 시 익명화 누락 | `INVALID_STATE_TRANSITION` | `23514 INVALID_STATE_TRANSITION:user` |

강제 규칙:
1. 상태 전이 실패는 409만 반환한다(400/422로 치환 금지).
2. DB 예외 메시지 원문은 응답에 노출하지 않고 `error.details.reason`에 표준화된 값만 노출한다.
3. 상태 전이 로직 변경 시 API/DB/테스트 3종을 같은 PR에서 갱신한다.

### 7.4 트랜잭션 규칙

- 신고 생성 트랜잭션:
  1) `reports` insert
  2) 대상 `report_count`(comment) 증가 또는 target aggregate 갱신
  3) 자동 제한 조건 충족 시 대상 상태 변경
  4) `moderation_actions` 기록(자동 제한 시 `action=limit|hide`)
  5) 사용자 알림용 `notification_events`(report 접수) insert
- 신고 리뷰 트랜잭션:
  1) 대상 `reports` row `for update`
  2) 상태 전이 검증 후 `status/resolution_note/resolved_by/resolved_at` 갱신
  3) `report_reviews` insert
  4) 조치 대상 변경(`matches|comments|characters|users`) + `moderation_actions` insert
  5) 신고자/대상자 `notification_events` insert
- 이의제기 생성 트랜잭션:
  1) `reports` row `for update` 후 appeal window(7일) 검증
  2) `report_appeals` insert (`status='submitted'`)
  3) `reports.status='escalated'` 전이 + `report_reviews` 시스템 리뷰 row insert(`decision='escalated'`)
  4) `notification_events(event_type='report_decision')` insert(운영자/대상자)
- 실패 시 전부 rollback


### 7.5 인덱스/쿼리 플랜 기준선

운영 배포 전 아래 쿼리는 `EXPLAIN (ANALYZE, BUFFERS)` 기준으로 p95 50ms 이내여야 한다(100만 row 기준 샘플 데이터).

1. 공개 매치 목록
   - 조건: `status in ('evaluated','evaluation_failed') and published_at is not null`
   - 정렬: `published_at desc, id desc`
   - 필수 인덱스: `idx_matches_public_feed(status, published_at desc, id desc)` partial where published_at is not null
2. 댓글 목록
   - 조건: `match_id=:id and deleted_at is null`
   - 정렬: `created_at asc`
   - 필수 인덱스: `idx_comments_match_visible(match_id, created_at asc) where deleted_at is null`
3. 신고 운영 큐
   - 조건: `status in ('open','in_review')` + `target_type filter`
   - 정렬: `created_at asc`
   - 필수 인덱스: `idx_reports_open_queue(status, target_type, created_at asc)`

인덱스 추가/변경 규칙:
- 신규 인덱스는 migration에 `CONCURRENTLY` 적용 전략을 포함한다(대용량 테이블).
- 미사용 인덱스(`idx_scan=0` 14일) 삭제는 별도 마이그레이션으로 분리한다.

### 7.6 데이터 보존/파기 매트릭스 (운영 강제)

| 데이터 | 보존기간 | 파기 방식 | 예외(법적 보존) | 소유 책임 |
|---|---|---|---|---|
| `auth_sessions`(revoked/expired) | 만료 후 30일 | 배치 hard delete | legal_hold 사용자 세션은 365일까지 보존 가능 | Backend |
| `idempotency_keys` | 생성 후 24시간 | 배치 hard delete(500건 단위) | 없음 | Backend |
| `moderation_actions` | 365일 | 파티션 drop(월 단위) | 법적 분쟁 건은 730일까지 연장 가능 | Trust&Safety |
| `report_reviews` | 365일 | 파티션 drop(월 단위) | escalated/legal 연계 건은 730일까지 연장 | Trust&Safety |
| `legal_requests` | 365일(기본) | 상태 `resolved/rejected` 후 만료 배치 | `legal_hold=true`면 hold 종료 시점까지 보존 | Privacy Officer |
| `notification_events` | 90일 | 상태 `sent/failed` 대상 배치 삭제 | 보안사건 연계 건은 365일 | Backend |

파기 배치 규칙:
1. 파기 대상 조회는 `limit 500` 배치 단위로 반복하고 배치 사이 `sleep 100ms`를 강제한다.
2. 단일 실행 최대 삭제량은 50,000행으로 제한한다(장시간 락 방지).
3. 파기 배치 결과는 `deleted_rows`, `duration_ms`, `oldest_deleted_at`를 구조화 로그로 남긴다.
4. 법적 보존 대상(`legal_requests.legal_hold=true` 또는 `users.legal_hold_until > now()`)은 어떤 자동 파기 배치에서도 제외한다.

### 7.6.1 계정 삭제/가명화 필드 매핑(고정)

`user_status -> deleted` 전이 시 동일 트랜잭션에서 아래 필드 치환을 강제한다.

| 테이블.필드 | 치환 규칙 | 보존 목적 |
|---|---|---|
| `users.email` | `sha256(lower(email) || :pepper) || "@deleted.local"` | 계정 중복가입 탐지(원문 비보존) |
| `users.display_name` | `deleted-user-{short_id}` | 커뮤니티 표시 일관성 |
| `users.oauth_subject` | `sha256(oauth_subject || :pepper)` | 계정 연계 감사 추적 |
| `votes.user_id` | tombstone user id로 치환 | 통계 보존 |
| `comments.user_id` | tombstone user id로 치환 | 스레드 맥락 보존 |
| `reports.reporter_user_id` | tombstone user id로 치환 | 신고 히스토리 보존 |

강제 규칙:
1. tombstone 계정은 `users.role='USER'`, `status='deleted'`, `is_privacy_officer=false`로 고정한다.
2. 가명화 배치는 재실행 가능(idempotent)해야 하며, 동일 사용자 재실행 시 결과가 변하지 않아야 한다.
3. `legal_hold=true` 사용자는 삭제 요청 수락 후에도 hard delete 금지, 가명화만 수행한다.

### 7.7 DB 구현 강제 규약 (DDL 수준)

1. 모든 PK는 `gen_random_uuid()` 기본값 사용, 앱에서 UUID 미지정 시 DB가 생성한다.
2. `updated_at` 컬럼은 공통 트리거(`set_updated_at()`)로만 갱신한다(애플리케이션 수동 갱신 금지).
3. `comments` 조회 기본 인덱스는 `where deleted_at is null` partial index를 추가한다.
   - 예: `create index idx_comments_match_visible on comments(match_id, created_at asc) where deleted_at is null;`
4. `reports` polymorphic target 무결성 트리거 실패 코드는 `RAISE EXCEPTION USING ERRCODE='23514'`로 통일해 API에서 `VALIDATION_ERROR`로 매핑한다.
5. `report_targets`는 trigger가 아닌 DB function `refresh_report_target_counts(target_type,target_id)`를 통해 동기 업데이트하고, 모든 report write 트랜잭션에서 함수 호출을 강제한다.
6. `idempotency_keys` 만료 정리 시 배치 단위는 500행, 각 배치 사이 sleep 100ms, 단일 실행 최대 50,000행으로 제한한다(락 장기 점유 방지).
7. `moderation_actions.metadata`는 JSON schema(v1) 준수:
   - required: `requestId`, `traceId`, `actorRole`
   - optional: `before`, `after`, `jobReplaySummary`
8. enum/text check 문자열은 소문자 스네이크케이스로 고정하며, 신규 값 추가 시 OpenAPI + Zod + Prisma migration 1개 PR에서 동시 변경.


### 7.8 스키마 드리프트/마이그레이션 규칙

1. DB 마이그레이션은 expand/contract 2단계 원칙을 따른다.
   - expand: nullable 컬럼/신규 인덱스/신규 enum 값 추가
   - contract: 코드 반영 완료 후 not null/구 컬럼 삭제
2. `reports`, `comments`, `matches`의 상태 컬럼 변경은 항상 배치 검증 SQL을 동반한다.
   - 예: `select status, count(*) from matches group by 1;`
3. `comments.report_count`와 실제 open/in_review 신고 수가 1 이상 차이 나면 drift로 간주하고 `repair_report_counts` 운영 작업을 실행한다.
4. 모든 migration PR에는 롤백 절차(다운 마이그레이션 또는 복구 방법)를 `docs/db/migration-runbook.md`에 기록한다.
5. 대용량 인덱스 생성은 `CONCURRENTLY` + `statement_timeout=0` 세션에서 수행하고, 앱 배포와 분리한다.

### 7.9 상태 전이 DB 가드 함수(필수 구현)

상태 전이는 서비스 코드 검증 + DB 함수 검증을 이중 적용한다.

- `assert_match_transition(from_status, to_status, has_ai_result, has_error_code, open_report_count)`
- `assert_comment_transition(from_status, to_status, open_report_count, actor_role)`
- `assert_report_transition(from_status, to_status, decision, action)`
- `assert_user_transition(from_status, to_status)`
- `assert_legal_request_transition(from_status, to_status, request_type, due_at, handled_by)`

강제 규칙:
1. 위 함수는 전이 불가 시 SQLSTATE `23514` + 메시지 `INVALID_STATE_TRANSITION:<entity>`를 반환한다.
2. 앱은 해당 예외를 `409 INVALID_STATE_TRANSITION`으로 매핑한다.
3. 상태 변경 쿼리는 직접 `update ... status=...` 금지, 반드시 저장 프로시저 경유:
   - `sp_transition_match_status(...)`
   - `sp_transition_comment_status(...)`
   - `sp_transition_report_status(...)`
4. 프로시저는 변경 전/후 상태를 `moderation_actions.metadata.before/after`에 기록 가능한 형태로 반환한다.
5. 상태 변경과 감사로그 insert는 동일 트랜잭션에서만 허용한다.

---

### 7.10 Outbox 전달 상태머신/인덱스 규칙

`notification_events`는 아래 상태 전이를 따른다.
- `pending -> sent`
- `pending -> failed`
- `failed -> pending` (재시도 스케줄러)
- `sent -> *` 금지

강제 규칙:
1. `attempt_count`는 실제 전송 시도 때만 증가한다.
2. `status='failed'`일 때 `last_error` non-null, `next_attempt_at` non-null이어야 한다.
3. `status='sent'`일 때 `next_attempt_at`는 null이어야 한다.
4. 중복 발송 방지를 위해 unique 키 `dedupe_key`(event_type+recipient_user_id+payload_hash+date_bucket) 생성.
5. 전송 워커 조회 성능 보장을 위해 인덱스 추가:
   - `idx_notification_dispatch(status, next_attempt_at asc, id asc)`
   - partial index: `status in ('pending','failed')`

### 7.11 DB 제약 구현 체크리스트 (DDL 완료 기준)

아래 항목은 migration SQL로 실제 생성되어야 하며, 누락 시 DB 스키마 미완료로 간주한다.

1. partial unique index
   - `report_assignments(report_id) where unassigned_at is null`
   - 목적: active assignee 1명 보장
2. partial feed index
   - `matches(status, published_at desc, id desc) where published_at is not null`
   - 목적: 공개 피드 조회 p95 50ms 목표
3. soft-delete 조회 index
   - `comments(match_id, created_at asc) where deleted_at is null`
4. idempotency unique
   - `idempotency_keys(scope, idempotency_key)`
   - conflict 시 `409 IDEMPOTENCY_CONFLICT` 매핑
5. report polymorphic 무결성 트리거
   - `validate_report_target_exists()` on insert/update
   - SQLSTATE `23514`로 통일
6. append-only 보호
   - `moderation_actions`, `report_reviews`, `report_appeals`에 UPDATE/DELETE 차단 rule/trigger

검증 SQL(배포 직후 필수):
- `select indexname from pg_indexes where tablename in ('matches','comments','report_assignments','idempotency_keys');`
- `select tgname from pg_trigger where tgrelid='reports'::regclass;`
- `select relname, n_tup_ins, n_tup_upd, n_tup_del from pg_stat_user_tables where relname in ('moderation_actions','report_reviews','report_appeals');`

### 7.11.1 신고 집계 정합성(Drift Repair) 규약

`report_targets`는 조회 최적화 캐시이므로 원본(`reports`)과의 정합성을 주기적으로 검증/복구한다.

검증 주기:
- 운영 10분 주기 (`cron: */10 * * * *`)

검증 SQL(핵심):
```sql
with agg as (
  select
    target_type,
    target_id,
    count(*) filter (where status='open') as open_count,
    count(*) filter (where status='in_review') as in_review_count,
    count(*) as total_count,
    count(distinct reporter_user_id) filter (where status in ('open','in_review')) as distinct_reporter_count,
    max(created_at) as last_reported_at
  from reports
  group by 1,2
)
select a.target_type, a.target_id
from agg a
left join report_targets t using (target_type, target_id)
where t.target_id is null
   or t.open_count <> a.open_count
   or t.in_review_count <> a.in_review_count
   or t.total_count <> a.total_count
   or t.distinct_reporter_count <> a.distinct_reporter_count;
```

복구 규칙:
1. drift row가 1건 이상이면 `refresh_report_target_counts(target_type,target_id)`를 대상별 재실행한다.
2. 단일 실행 최대 10,000 target까지만 복구하고 초과분은 다음 주기로 이월한다(락 확산 방지).
3. 복구 결과(`checked_count`, `drift_count`, `repaired_count`, `duration_ms`)를 구조화 로그 + 메트릭(`report_target_drift_total`)으로 남긴다.
4. 연속 3회 drift 비율(`drift_count/checked_count`)이 5% 초과면 P2 알람 발화.

### 7.12 파티셔닝/아카이브 기준 (대용량 대비)

초기 MVP는 단일 테이블로 시작하되, 아래 임계치 도달 시 즉시 파티셔닝 전환 작업을 수행한다.

전환 임계치(하나라도 충족 시 실행):
1. `votes` row count >= 5,000,000
2. `comments` row count >= 2,000,000
3. `moderation_actions` row count >= 1,000,000
4. 단일 테이블 vacuum 시간이 20분 초과(1일 2회 이상)

전환 방식(고정):
- 대상: `votes`, `comments`, `moderation_actions`, `report_reviews`
- 키: `created_at` 월 단위 range partition
- 사전 작업: parent table 생성 + 신규 write dual-write 금지(트리거 라우팅 또는 native partition insert만 허용)
- 전환 기간 중 read 쿼리 성능 저하 허용 한도: p95 +20% 이내

운영 규칙:
1. 월초 +1일 이내 다음 달 파티션을 사전 생성한다.
2. retention 만료 파티션은 row delete가 아닌 `detach + drop` 방식으로 제거한다.
3. 파티션 누락(현재 월 파티션 없음) 감지 시 즉시 P1 알람을 발화한다.

### 7.13 DB 타입/기본값 표준 매핑 (Prisma/SQL 동기화 기준)

Prisma 모델과 실제 SQL 타입 드리프트 방지를 위해 아래 매핑을 고정한다.

| 도메인 필드 | SQL 타입 | Prisma 타입 | 기본값/제약 |
|---|---|---|---|
| 모든 `id` | `uuid` | `String @db.Uuid` | `gen_random_uuid()` |
| 시간값 | `timestamptz` | `DateTime @db.Timestamptz(6)` | 서버 UTC 저장 |
| 이메일 | `citext` | `String @db.Citext` | 소문자 정규화 + unique |
| 자유 텍스트(짧음) | `varchar(n)` | `String @db.VarChar(n)` | 길이 check 동시 적용 |
| 긴 본문 | `text` | `String` | XSS sanitize는 앱 계층 |
| JSON 계약 필드 | `jsonb` | `Json` | JSON schema 또는 check 필수 |
| enum 상태값 | `enum` 또는 `text+check` | `enum` | OpenAPI/Zod/DB 동시 변경 |

동기화 규칙:
1. `prisma migrate diff` 결과에 SQL 타입 변경이 있으면 OpenAPI/DTO 영향 검토를 PR 본문에 포함한다.
2. `varchar -> text`, `nullable` 변경, enum 값 추가/삭제는 **breaking 여부**를 반드시 표기한다.
3. `jsonb` 필드(`ai_result`, `core_stats`, `payload`)는 최소 1개 이상의 DB check 또는 앱 레벨 Zod schema를 강제한다.
4. `citext` 확장(`CREATE EXTENSION IF NOT EXISTS citext`)이 누락된 환경은 부팅 실패로 간주한다.

---

## 8) API 계약 (v1)

- Base URL: `/api/v1`
- 인증: Bearer JWT
- 응답 타입: `application/json; charset=utf-8`
- 시간 필드: ISO8601 UTC (`2026-03-01T03:00:00.000Z`)
- 모든 목록 응답: `meta.nextCursor` nullable

### 8.1 공통 응답 스키마

성공:
```json
{ "data": {}, "meta": { "requestId": "uuid", "nextCursor": null } }
```

실패:
```json
{
  "error": {
    "code": "DAILY_LIMIT_EXCEEDED",
    "message": "You can create only one match per day.",
    "details": {"actionDate": "2026-03-01"}
  },
  "meta": {"requestId": "uuid"}
}
```

### 8.1.1 공통 헤더/요청 규약

- 클라이언트는 모든 요청에 `X-Request-Id`(uuid v4 권장)를 넣을 수 있으며, 서버는 없을 경우 생성 후 응답 `meta.requestId`에 반영한다.
- `Content-Type: application/json`이 아닌 write 요청은 `415 UNSUPPORTED_MEDIA_TYPE`.
- write 요청 최대 body 크기: 256KB(초과 시 `413 PAYLOAD_TOO_LARGE`).
- 멱등 엔드포인트(`POST /matches`, `POST /admin/matches/:id/re-evaluate`)는 `Idempotency-Key` 사용 시 24시간 동안 결과 재사용.
- 동일 키 + 상이 payload hash는 `409 IDEMPOTENCY_CONFLICT`.
- rate limit 적용 응답은 `Retry-After`, `X-RateLimit-Limit`, `X-RateLimit-Remaining`, `X-RateLimit-Reset` 헤더를 반드시 포함한다.
- 모든 cursor list endpoint는 `limit` 기본 20, 최대 100; 범위 외 입력은 `400 VALIDATION_ERROR`.
- cursor payload는 발급 시각 기준 24시간 TTL을 가지며, 만료 cursor는 `400 VALIDATION_ERROR(details.reason=cursor_expired)`.
- 멱등 replay 응답(`Idempotency-Replayed: true`)은 최초 응답과 body 바이트 단위 동일해야 하며, `meta.requestId`도 최초 값 재사용.
- 내부 시스템 호출(`/api/v1/internal/*`)은 사용자 Bearer 금지, `Authorization: Bearer <service_jwt>` + `X-Internal-Actor` 필수.
- 내부 시스템 JWT 검증 실패는 `401 UNAUTHORIZED(details.reason=invalid_internal_token)`로 고정한다.
- 고위험 관리자 write 호출은 공통으로 `X-Confirm-Action: true` + `reason` 필수.
- 2인 승인 대상 액션(3.9)은 `X-Change-Id` + `X-Approval-Token`(서버 발급, 30분 TTL) 필수, 누락 시 `412 PRECONDITION_REQUIRED`.
- `X-Approval-Token`은 요청자 계정으로 발급/사용 불가하며(`details.reason=self_approval_not_allowed`), 재사용 시 `401 UNAUTHORIZED(details.reason=approval_token_reused)`.

### 8.2 엔드포인트 상세

#### 8.2.0 엔드포인트 정책 매트릭스

| Endpoint | Auth | Role | Rate Limit Bucket | Idempotency |
|---|---|---|---|---|
| `POST /matches` | 필수 | `CREATOR+` | `match_create`(분당 6, 일 1회 별도) | 선택(`Idempotency-Key`) |
| `POST /admin/matches/:id/re-evaluate` | 필수 | `MODERATOR+` | `admin_write`(분당 30) | 선택(권장) |
| `POST /matches/:id/votes` | 필수 | `USER+` | `vote_write`(분당 30) | 미적용 |
| `POST /matches/:id/comments` | 필수 | `USER+` | `comment_write`(초당 3, 분당 30) | 미적용 |
| `POST /reports` | 필수 | `USER+` | `report_write`(분당 10) | 미적용 |
| `POST /auth/refresh` | 선택(쿠키) | `USER+` | `auth`(분당 30/IP+세션) | 미적용 |
| `POST /admin/reports/:id/review` | 필수 | `MODERATOR+` | `admin_write`(분당 30) | 미적용 |
| `POST /admin/appeals/:id/review` | 필수 | `ADMIN` | `admin_write`(분당 30) | 미적용 |

규칙:
- write API는 `X-Request-Id` 미제공 시 서버 생성 UUID를 반환한다.
- `admin_write` bucket 초과는 항상 감사 로그에 남긴다(`reason=rate_limited_admin_action`).
- `Idempotency-Key` 허용 endpoint는 1..128자 ASCII, 공백 금지.

#### Auth
- `GET /auth/google/start` → `302` Google consent
  - 서버 동작: `oauth_state`(nonce, ttl=10m, one-time) + `pkce_verifier` 발급 후 HttpOnly 쿠키 저장
- `GET /auth/google/callback?code=...&state=...` → refresh cookie 설정 후 `302`
  - 검증: `state` 일치 + 미만료 + 미사용, PKCE verifier 일치
  - 실패: `401 UNAUTHORIZED` (`error.code=UNAUTHORIZED`, `details.reason=oauth_state_invalid|oauth_state_expired|pkce_verification_failed`)
- `POST /auth/refresh` → `200 { accessToken, expiresInSec }`
- `POST /auth/logout` → `204`
- `GET /me` → `200 { id,email,displayName,role,status }`

#### Characters
- `POST /characters` (USER+)
  - body:
    ```json
    {
      "name":"string(2..60)",
      "summary":"string(10..300)",
      "avatarUrl":"https://...",
      "coreStats":{"power":0,"speed":0,"range":0,"durability":0},
      "traits":{"weapon":"..."},
      "isOriginalConfirmed":true
    }
    ```
  - success: `201 { id, visibility, createdAt }`
- `GET /characters/:id`
- `GET /characters?cursor=<opaque>&limit=20&visibility=public`
- `PATCH /characters/:id` (owner or MODERATOR+)

검증:
- `name`: 2~60
- `summary`: 10~300
- `avatarUrl`: HTTPS only + allowlist
- `coreStats.*`: int 0..100

#### Matches
- `POST /matches` (CREATOR+)
  - header: `Idempotency-Key: <uuid>` 권장(없어도 처리)
  - body: `{leftCharacterId,rightCharacterId,title,description?}`
  - success: `201`, 생성 직후 status=`evaluating`
- `GET /matches/:id`
- `GET /matches?status=evaluated&cursor=<opaque>&limit=20`
- `POST /matches/:id/publish` (owner CREATOR+ or MODERATOR+)
  - 제약:
    - `published_at is null`인 경우만 허용(중복 게시 금지, 중복 요청은 `409 INVALID_STATE_TRANSITION`)
    - `status in ('evaluated','evaluation_failed')`에서만 허용
    - `status in ('draft','evaluating','limited','archived')`이면 `409 INVALID_STATE_TRANSITION`
  - success: `200 { id, status, publishedAt }`
- `POST /admin/matches/:id/re-evaluate` (MODERATOR+)

#### Votes
- `POST /matches/:id/votes` (USER+)
  - body: `{side:"left"|"right"}`
  - success: `201`
  - errors: `409 ALREADY_VOTED | MATCH_NOT_OPEN_FOR_VOTE`

#### Comments
- `POST /matches/:id/comments` (USER+)
  - body: `{content}`
- `GET /matches/:id/comments?cursor=<opaque>&limit=50`
- `DELETE /comments/:id` (owner or MODERATOR+)
- 제한: 사용자 기준 초당 3회 초과 `429 RATE_LIMITED`

#### Reports / Moderation
- `POST /reports` (USER+)
  - body: `{targetType,targetId,type,reason}`
  - 검증: `reason 10..1000`, 동일 사용자 중복 신고 시 `409 REPORT_DUPLICATED`
  - 성공: `201 { id,status:'open',createdAt }`
- `POST /reports/:id/appeal` (신고 조치 대상 USER+, 본인 대상 조치만)
  - body: `{reason:"10..1000", evidenceUrls?: string[]}`
  - 제약:
    - 원 신고 상태가 `action_taken|escalated`일 때만 허용
    - 최종 판정 시각 기준 7일 초과 시 `409 APPEAL_WINDOW_EXPIRED`
    - 동일 report에 appeal 1회만 허용(`409 APPEAL_ALREADY_SUBMITTED`)
  - 성공: `202 { appealId,status:'escalated',operationId }`
- `GET /admin/reports?status=open&targetType=comment&cursor=<opaque>&limit=50` (MODERATOR+)
- `POST /admin/reports/:id/assign` (MODERATOR+)
  - body: `{assigneeUserId, priority?:high|normal|low, reason:"3..500"}`
  - 제약:
    - assignee는 `role in (MODERATOR,ADMIN)` + `status='active'`
    - assignee의 활성 케이스(`open|in_review`)가 50건 이상이면 `409 ASSIGNEE_CAPACITY_EXCEEDED`
  - 성공: `200 { reportId, assigneeUserId, priority, assignedAt, assignmentId }`
- `POST /admin/reports/:id/review` (MODERATOR+)
  - body: `{decision: dismissed|action_taken|escalated, action?, note, evidenceUrls?}`
  - 제약:
    - `decision=action_taken`이면 `action` 필수
    - `decision!=dismissed`이면 `evidenceUrls` 1개 이상(HTTPS only)
    - `note` 10..1000
  - 성공: `200 { reportId,status,resolvedAt,actionApplied }`
- `POST /admin/appeals/:id/review` (ADMIN + privacy_officer 선택 아님)
  - body: `{decision: accepted|rejected, note:"10..1000", action?:"restore|warn_user|suspend_user|archive"}`
  - 제약:
    - 대상 `report_appeals.status='submitted'`만 처리 가능
    - `decision=accepted`이면 `action` 필수(`restore|warn_user|suspend_user|archive`)
    - `decision=rejected`이면 `action` null
    - 처리 시 `report_appeals.reviewed_by_user_id/reviewed_at` 기록, 원 `reports.status`는 `action_taken`(accepted) 또는 유지(rejected)
  - 성공: `200 { appealId,status,reviewedAt,actionApplied }`

#### Internal (service-to-service)
- `POST /internal/operations/:id/progress` (`SYSTEM_WORKER` only)
  - body:
    ```json
    {
      "status": "running|succeeded|failed",
      "progress": 0,
      "result": {},
      "errorCode": "provider_timeout",
      "errorMessage": "optional, <=500"
    }
    ```
  - rules:
    - `queued -> running -> succeeded|failed` 외 전이 금지
    - `status=running`이면 `progress` 1..99
    - `status=succeeded|failed`이면 `progress`는 100으로 강제
    - `status=failed`면 `errorCode` 필수
  - success: `200 { id,status,progress,updatedAt }`
  - errors: `400 VALIDATION_ERROR`, `401 UNAUTHORIZED`, `403 FORBIDDEN`, `404 RESOURCE_NOT_FOUND`, `409 INVALID_STATE_TRANSITION`
- `POST /internal/notifications/:eventId/dispatch-result` (`SYSTEM_WORKER` only)
  - body:
    ```json
    {
      "status": "sent|failed",
      "attempt": 1,
      "lastError": "optional, <=1000",
      "nextAttemptAt": "2026-03-01T03:00:00.000Z"
    }
    ```
  - rules:
    - `status=failed`면 `lastError` + `nextAttemptAt` 필수
    - `status=sent`면 `nextAttemptAt` must be null
  - success: `200 { eventId,status,attemptCount,updatedAt }`
  - errors: `400 VALIDATION_ERROR`, `401 UNAUTHORIZED`, `403 FORBIDDEN`, `404 RESOURCE_NOT_FOUND`, `409 INVALID_STATE_TRANSITION`

#### Ops
- `GET /healthz` (liveness, 200/500)
- `GET /readyz` (readiness, 200/503)
- `GET /metrics` (Prometheus; internal only)
- `GET /operations/:id` (요청자 본인 또는 MODERATOR+, 202 작업 상태 조회)
  - success: `200 { id, operationType, status, progress, result?, errorCode?, createdAt, completedAt? }`
  - errors: `401 UNAUTHORIZED`, `403 FORBIDDEN`, `404 RESOURCE_NOT_FOUND`

#### Admin / Legal
- `PATCH /admin/users/:id/status` (ADMIN)
  - body: `{status:"active|suspended", reason:"10..1000"}`
  - header: `X-Confirm-Action: true` 필수
  - success: `200 { id,status,updatedAt }`
- `POST /admin/users/:id/delete` (ADMIN + privacy_officer)
  - body: `{reason:"10..1000", hardDelete:false}` (`hardDelete`는 항상 false, true 입력 시 400)
  - success: `202 { id,status:"deleted", piiAnonymized:true }`
- `GET /admin/legal-requests?status=received&requestType=privacy_request&cursor=<opaque>&limit=50` (ADMIN + privacy_officer)
- `POST /admin/legal-requests` (ADMIN + privacy_officer)
  - body: `{requestType, requester, targetType, targetId?, note?, dueAt?}`
- `POST /admin/legal-requests/:id/resolve` (ADMIN + privacy_officer)
  - body: `{status:"limited|resolved|rejected", note:"10..5000", reason:"10..1000"}`
- `POST /admin/changes/:changeId/approval-request` (ADMIN)
  - 목적: 2인 통제 대상 액션 실행 전 승인 토큰 발급 요청
  - body: `{targetType:"user_delete|legal_resolve|queue_replay|queue_pause_resume", targetId?:"uuid", reason:"10..1000"}`
  - 제약: `changeId`는 1..64, 영숫자/`-`/`_`만 허용
  - success: `201 { changeId,status:"pending", expiresAt }`
- `POST /admin/changes/:changeId/approve` (ADMIN, 요청자 본인 금지)
  - body: `{reason:"10..1000"}`
  - success: `200 { changeId,status:"approved", approvalToken, expiresAt, approvedBy }`
  - 실패: 본인 승인 시 `403 FORBIDDEN(details.reason=self_approval_not_allowed)`

### 8.2.1 엔드포인트별 요청/응답 DTO 소스 오브 트루스

- DTO 정의 위치: `packages/types/src/api/*.ts` (Zod schema + TS type 동시 생성)
- 서버 바인딩 위치: `apps/api/src/modules/*/dto/*.ts`
- OpenAPI 생성: `pnpm openapi:generate`에서 Zod -> OpenAPI 변환 후 `docs/openapi/v1.yaml` overwrite
- 계약 변경 규칙:
  1. DTO 변경 PR은 반드시 OpenAPI diff 첨부
  2. response 예시는 성공 1개 + 대표 실패 2개(검증 실패/권한 실패) 포함
  3. enum 추가/삭제 시 DB enum/check + FE 타입 + worker payload enum 동시 갱신
- `operationId`와 구현 핸들러 이름을 1:1 매핑한다. 예: `reports.review` -> `ReportsAdminController.review()`

### 8.2.2 API 계약 고정값(구현 상수)

서버/클라이언트/문서 간 drift 방지를 위해 아래 상수는 코드 상수로 고정한다.

- `MAX_REQUEST_BODY_BYTES=262144` (256KB)
- `DEFAULT_LIST_LIMIT=20`, `MAX_LIST_LIMIT=100`
- `CURSOR_TTL_HOURS=24`
- `IDEMPOTENCY_TTL_HOURS=24`
- `REASON_MIN_LEN=10`, `REASON_MAX_LEN=1000`
- `ADMIN_NOTE_MAX_LEN=5000`
- `EVIDENCE_URL_MAX_COUNT=10` (초과 시 `400 VALIDATION_ERROR`)

강제 규칙:
1. 위 상수는 `packages/config`에서 단일 export하고, API/worker/테스트에서 동일 값을 참조한다.
2. OpenAPI 예시/제약(`maximum`, `maxLength`)이 상수와 불일치하면 CI `contract` 단계 실패 처리.
3. 운영 중 상수 변경은 migration/클라이언트 영향 검토를 포함한 change request(`change_id`) 없이 금지한다.

### 8.3 에러 코드 카탈로그

에러 응답 추가 규칙:
- `error.details.fieldErrors[]`: 입력 검증 오류일 때만 제공 (`field`, `reason`, `value`)
- `error.retryable`: 클라이언트 재시도 가능 여부(boolean)
- `meta.requestId`는 실패 응답에서도 항상 필수

에러 응답 고정 스키마(모든 4xx/5xx 공통):
```json
{
  "error": {
    "code": "VALIDATION_ERROR",
    "message": "Invalid input",
    "retryable": false,
    "details": {
      "fieldErrors": [
        {"field": "title", "reason": "minLength", "value": "a"}
      ],
      "reason": "invalid_cursor_signature"
    }
  },
  "meta": {
    "requestId": "uuid",
    "timestamp": "2026-03-01T03:00:00.000Z"
  }
}
```

강제 규칙:
1. `error.code`는 표준 코드 카탈로그 값만 허용(임의 문자열 금지).
2. `error.message`는 사용자 표시용 요약(최대 200자), 내부 스택/SQL 문자열 포함 금지.
3. `retryable=true`는 `429`, `503`, 일부 `409(ALREADY_EVALUATING)`에서만 허용.
4. `details.reason`은 기계 판독용 스네이크케이스 문자열만 허용.
5. 실패 응답도 `Content-Type: application/json; charset=utf-8` 강제.

| HTTP | code | 설명 |
|---:|---|---|
| 400 | `VALIDATION_ERROR` | 입력 검증 실패 |
| 401 | `UNAUTHORIZED` | 인증 없음/만료 |
| 401 | `REFRESH_TOKEN_REUSED` | 회전된 refresh 재사용 |
| 403 | `FORBIDDEN` | 권한 부족 |
| 403 | `ACCOUNT_RESTRICTED` | 정지/삭제 계정 |
| 404 | `RESOURCE_NOT_FOUND` | 대상 없음 |
| 409 | `DAILY_LIMIT_EXCEEDED` | 일일 생성 제한 초과 |
| 409 | `ALREADY_VOTED` | 중복 투표 |
| 409 | `MATCH_NOT_OPEN_FOR_VOTE` | 투표 불가 상태 |
| 409 | `REPORT_DUPLICATED` | 중복 신고 |
| 409 | `INVALID_STATE_TRANSITION` | 상태 전이 위반 |
| 409 | `IDEMPOTENCY_CONFLICT` | 동일 키 다른 payload |
| 409 | `ALREADY_EVALUATING` | 재평가 대기/진행 중 job 이미 존재 |
| 409 | `APPEAL_WINDOW_EXPIRED` | 이의제기 가능 기간(7일) 만료 |
| 409 | `APPEAL_ALREADY_SUBMITTED` | 동일 신고에 대한 이의제기 중복 |
| 409 | `ASSIGNEE_CAPACITY_EXCEEDED` | 담당자 활성 케이스 한도 초과 |
| 409 | `APPROVAL_ALREADY_EXISTS` | 동일 `change_id` 승인요청 이미 존재 |
| 401 | `APPROVAL_TOKEN_REUSED` | 이미 사용된 승인 토큰 재사용 |
| 401 | `APPROVAL_TOKEN_EXPIRED` | 승인 토큰 만료 |
| 412 | `PRECONDITION_REQUIRED` | 고위험 액션 확인 헤더 누락 |
| 413 | `PAYLOAD_TOO_LARGE` | 요청 바디 크기 초과 |
| 415 | `UNSUPPORTED_MEDIA_TYPE` | JSON 이외 콘텐츠 타입 |
| 422 | `AI_OUTPUT_INVALID` | AI 출력 파싱 실패 |
| 429 | `RATE_LIMITED` | 요청 빈도 제한 |
| 500 | `INTERNAL_ERROR` | 내부 오류 |
| 503 | `DEPENDENCY_UNAVAILABLE` | AI/Redis/DB 장애 |

#### 8.3.1 에러코드별 `retryable` 고정값

| error.code | retryable | client 권장 동작 |
|---|---:|---|
| `RATE_LIMITED` | true | `Retry-After` 이후 동일 요청 재시도 |
| `DEPENDENCY_UNAVAILABLE` | true | 지수 백오프(최대 3회) 후 재시도 |
| `ALREADY_EVALUATING` | true | `/operations/:id` 또는 대상 매치 상태 재조회 |
| `UNAUTHORIZED` | false | refresh 또는 재로그인 |
| `REFRESH_TOKEN_REUSED` | false | 즉시 재로그인 + 보안 알림 표시 |
| `VALIDATION_ERROR` | false | 입력 수정 후 재요청 |
| `INVALID_STATE_TRANSITION` | false | 최신 상태 재조회 후 사용자 액션 변경 |
| `IDEMPOTENCY_CONFLICT` | false | 새 `Idempotency-Key`로 재시도 |

규칙:
1. 표에 없는 에러코드는 기본 `retryable=false`로 처리한다.
2. `retryable=true` 응답은 반드시 `details.reason` 또는 `Retry-After` 중 최소 1개를 포함한다.
3. FE는 `retryable=true`라도 무한 재시도를 금지하고 최대 3회까지만 자동 재시도한다.

### 8.4 OpenAPI 규칙

- OpenAPI 3.1 파일 경로: `docs/openapi/v1.yaml`
- DTO/Zod와 스키마 drift 금지(CI에서 diff 검증)
- `operationId` 네이밍: `<resource>.<action>` (`matches.create`)
- 에러 응답은 RFC7807 형태를 따르되 `error.code`를 canonical code로 유지
- 모든 write endpoint는 `x-request-id` 헤더를 응답에 반영

### 8.5 주요 DTO/스키마 계약 (요약)

- `CreateMatchRequest`
  - `leftCharacterId/rightCharacterId`: uuid, 서로 달라야 함
  - `title`: 4..120, 금칙어 필터 통과
  - `description`: optional, max 5000
- `MatchResponse`
  - `id,status,title,description,leftCharacter,rightCharacter,voteSummary,aiResult,evaluatedAt,publishedAt,createdAt`
  - `voteSummary`: `{left:number,right:number,total:number}`
- `ReviewReportRequest`
  - `decision`: `dismissed|action_taken|escalated`
  - `action`: `limit|hide|restore|suspend_user|warn_user|archive` (`decision=action_taken`일 때 필수)
  - `note`: 10..1000
- `ListResponse<T>`
  - `data: T[]`
  - `meta: {requestId:string,nextCursor:string|null,limit:number}`

커서 규약:
- base64url 인코딩된 JSON (`{"createdAt":"...","id":"..."}`)
- 기본 정렬: `created_at desc, id desc`
- 잘못된 cursor는 `400 VALIDATION_ERROR`

### 8.6 핵심 API 계약(요청/응답 스키마)

#### `POST /matches`
- Request
```json
{
  "leftCharacterId": "uuid",
  "rightCharacterId": "uuid",
  "title": "4..120 chars",
  "description": "<=5000 chars"
}
```
- Response `201`
```json
{
  "data": {
    "id": "uuid",
    "status": "evaluating",
    "evaluationAttempts": 0,
    "createdAt": "2026-03-01T00:00:00.000Z"
  },
  "meta": {"requestId": "uuid", "nextCursor": null}
}
```

#### `POST /matches/:id/votes`
- Request: `{ "side": "left|right" }`
- Response `201`: `{ "data": { "matchId": "uuid", "side": "left", "createdAt": "..." }, "meta": {...} }`

#### `POST /reports`
- Request
```json
{
  "targetType": "character|comment|match",
  "targetId": "uuid",
  "type": "copyright|harassment|spam|other",
  "reason": "10..1000 chars"
}
```
- Response `201`: `{ "data": { "id": "uuid", "status": "open", "createdAt": "..." }, "meta": {...} }`

#### `POST /admin/reports/:id/review`
- Request
```json
{
  "decision": "dismissed|action_taken|escalated",
  "action": "limit|hide|restore|suspend_user|warn_user|archive",
  "note": "10..1000 chars",
  "evidenceUrls": ["https://..."]
}
```
- Validation rules
  - `decision=action_taken` => `action` required
  - `decision!=dismissed` => `evidenceUrls.length >= 1`
  - `decision=dismissed` => `action` must be null
- Response `200`: `{ "data": { "reportId": "uuid", "status": "action_taken", "resolvedAt": "...", "actionApplied": "hide" }, "meta": {...} }`

#### `POST /reports/:id/appeal`
- Request
```json
{
  "reason": "10..1000 chars",
  "evidenceUrls": ["https://..."]
}
```
- Validation rules
  - 대상자는 본인에게 적용된 moderation action이 존재해야 함
  - 판정 완료(`action_taken|escalated`) 후 7일 이내만 허용
  - report 당 appeal 1회 제한
- Response `202`
```json
{
  "data": {
    "appealId": "uuid",
    "reportId": "uuid",
    "status": "escalated",
    "operationId": "uuid"
  },
  "meta": {
    "requestId": "uuid",
    "nextCursor": null,
    "links": {"status": "/api/v1/operations/uuid"}
  }
}
```

#### `POST /admin/users/:id/delete`
- Request
```json
{
  "reason": "10..1000 chars",
  "hardDelete": false
}
```
- Response `202`
```json
{
  "data": {
    "id": "uuid",
    "status": "deleted",
    "operationId": "uuid",
    "piiAnonymized": true,
    "piiAnonymizedFields": ["email", "displayName", "oauthSubject"]
  },
  "meta": {
    "requestId": "uuid",
    "nextCursor": null,
    "links": {"status": "/api/v1/operations/uuid"}
  }
}
```

#### 에러 세부 스키마
```json
{
  "error": {
    "code": "VALIDATION_ERROR",
    "message": "Invalid input",
    "retryable": false,
    "details": {
      "fieldErrors": [
        {"field": "title", "reason": "minLength", "value": "a"}
      ]
    }
  },
  "meta": {"requestId": "uuid"}
}
```


### 8.7 엔드포인트별 상태코드 계약(고정)

아래 표 외 상태코드 반환은 금지한다(예외: 500/503).

| Endpoint | Success | Client Error(고정) |
|---|---|---|
| `POST /matches` | `201` | `400 VALIDATION_ERROR`, `401 UNAUTHORIZED`, `403 FORBIDDEN`, `409 DAILY_LIMIT_EXCEEDED`, `409 IDEMPOTENCY_CONFLICT`, `429 RATE_LIMITED` |
| `POST /matches/:id/publish` | `200` | `400 VALIDATION_ERROR`, `401`, `403`, `404 RESOURCE_NOT_FOUND`, `409 INVALID_STATE_TRANSITION`, `412 PRECONDITION_REQUIRED` |
| `POST /admin/matches/:id/re-evaluate` | `202` | `400`, `401`, `403`, `404`, `409 INVALID_STATE_TRANSITION`, `409 ALREADY_EVALUATING`, `409 IDEMPOTENCY_CONFLICT`, `412 PRECONDITION_REQUIRED`, `429` |
| `POST /matches/:id/votes` | `201` | `400`, `401`, `403 ACCOUNT_RESTRICTED`, `404`, `409 ALREADY_VOTED`, `409 MATCH_NOT_OPEN_FOR_VOTE`, `429` |
| `POST /matches/:id/comments` | `201` | `400`, `401`, `403`, `404`, `409 INVALID_STATE_TRANSITION`, `429 RATE_LIMITED` |
| `DELETE /comments/:id` | `204` | `401`, `403`, `404`, `409 INVALID_STATE_TRANSITION` |
| `POST /reports` | `201` | `400`, `401`, `403`, `404`, `409 REPORT_DUPLICATED`, `429` |
| `POST /reports/:id/appeal` | `202` | `400`, `401`, `403`, `404`, `409 APPEAL_WINDOW_EXPIRED`, `409 APPEAL_ALREADY_SUBMITTED`, `409 INVALID_STATE_TRANSITION`, `429` |
| `POST /admin/reports/:id/assign` | `200` | `400`, `401`, `403`, `404`, `409 ASSIGNEE_CAPACITY_EXCEEDED`, `412 PRECONDITION_REQUIRED`, `429` |
| `POST /admin/reports/:id/review` | `200` | `400`, `401`, `403`, `404`, `409 INVALID_STATE_TRANSITION`, `412 PRECONDITION_REQUIRED`, `429` |
| `POST /admin/appeals/:id/review` | `200` | `400`, `401`, `403`, `404`, `409 INVALID_STATE_TRANSITION`, `412 PRECONDITION_REQUIRED`, `429` |
| `PATCH /admin/users/:id/status` | `200` | `400`, `401`, `403`, `404`, `412 PRECONDITION_REQUIRED`, `429` |
| `POST /admin/users/:id/delete` | `202` | `400`, `401`, `403`, `404`, `409 INVALID_STATE_TRANSITION`, `412 PRECONDITION_REQUIRED` |
| `POST /admin/changes/:changeId/approval-request` | `201` | `400 VALIDATION_ERROR`, `401`, `403`, `409 INVALID_STATE_TRANSITION`, `412 PRECONDITION_REQUIRED`, `429` |
| `POST /admin/changes/:changeId/approve` | `200` | `400`, `401`, `403 FORBIDDEN`, `404 RESOURCE_NOT_FOUND`, `409 INVALID_STATE_TRANSITION`, `412 PRECONDITION_REQUIRED`, `429` |
| `POST /auth/refresh` | `200` | `401 UNAUTHORIZED`, `401 REFRESH_TOKEN_REUSED`, `429 RATE_LIMITED` |
| `GET /operations/:id` | `200` | `401`, `403`, `404 RESOURCE_NOT_FOUND` |

응답 규칙:
1. `204` 응답은 body를 포함하지 않는다.
2. `202` 응답은 `data.operationId`를 포함하고 후속 상태 조회 endpoint를 `meta.links.status`로 반환한다.
3. `412 PRECONDITION_REQUIRED`는 관리자 고위험 액션에서만 사용한다.

### 8.8 Admin/Legal API 상세 계약 (추가 고정)

#### `POST /admin/legal-requests`
- Request
```json
{
  "requestType": "dmca|court_order|privacy_request|other",
  "requester": "string(2..200)",
  "targetType": "user|character|comment|match|other",
  "targetId": "uuid|null",
  "note": "string(0..5000)",
  "dueAt": "ISO8601|null",
  "legalHold": "boolean(default:false)",
  "legalHoldExpiresAt": "ISO8601|null"
}
```
- Validation
  - `requestType=privacy_request` 이고 `dueAt` 미입력이면 서버가 `created_at + 30d` 자동 설정
  - `requestType=dmca` 이고 `dueAt` 미입력이면 서버가 `created_at + 72h` 자동 설정
  - `targetType in ('character','comment','match','user')`이면 `targetId` 필수
  - `legalHold=true`이면 `legalHoldExpiresAt` 필수(기본 `created_at + LEGAL_HOLD_DEFAULT_DAYS` 허용)
  - `legalHold=false`이면 `legalHoldExpiresAt`는 null이어야 함
- Response `201`
```json
{
  "data": {
    "id": "uuid",
    "status": "received",
    "dueAt": "2026-03-31T00:00:00.000Z",
    "createdAt": "2026-03-01T00:00:00.000Z"
  },
  "meta": {"requestId": "uuid", "nextCursor": null}
}
```

#### `POST /admin/legal-requests/:id/resolve`
- Request
```json
{
  "status": "limited|resolved|rejected",
  "note": "10..5000 chars",
  "reason": "10..1000 chars"
}
```
- Validation
  - terminal(`resolved|rejected`) 전이 시 `handledByUserId` 자동 기록
  - `status=limited`는 비terminal 상태이며 후속 `resolved|rejected` 전이 가능
- Response `200`
```json
{
  "data": {
    "id": "uuid",
    "status": "resolved",
    "handledByUserId": "uuid",
    "resolvedAt": "2026-03-01T02:00:00.000Z"
  },
  "meta": {"requestId": "uuid", "nextCursor": null}
}
```

상태코드 고정:
- `POST /admin/legal-requests`: `201`, `400`, `401`, `403`, `412`, `429`
- `POST /admin/legal-requests/:id/resolve`: `200`, `400`, `401`, `403`, `404`, `409 INVALID_STATE_TRANSITION`, `412`, `429`

### 8.9 API 계약 강제 규칙 (구현 체크리스트)

1. 모든 write endpoint는 성공/실패와 무관하게 `x-request-id` 응답 헤더를 반환한다.
2. `Idempotency-Key`가 있는 POST 응답은 `Idempotency-Replayed: true|false` 헤더를 포함한다.
3. `POST /matches`, `POST /admin/matches/:id/re-evaluate`는 최초 요청 `201|202`, 재생 응답은 동일 status/body를 반환한다(200으로 다운그레이드 금지).
4. 표준 에러코드 매핑은 엔드포인트마다 고정한다(임의 치환 금지):
   - `/matches/:id/votes`: `ALREADY_VOTED`, `MATCH_NOT_OPEN_FOR_VOTE`
   - `/reports`: `REPORT_DUPLICATED`, `RESOURCE_NOT_FOUND`
   - `/admin/*`: `PRECONDITION_REQUIRED`, `FORBIDDEN`
5. cursor API는 항상 stable order(`created_at desc, id desc`)를 보장하고, 동일 cursor 재요청 시 결과가 누락/중복되지 않아야 한다.
6. OpenAPI 문서에는 모든 4xx/5xx 예시 payload를 최소 1개 이상 포함하고, CI에서 `spectral` 규칙(`operation-success-response`, `operation-operationId-unique`)을 통과해야 한다.
7. 관리자 고위험 API는 `reason` 미입력 시 `400 VALIDATION_ERROR`, `X-Confirm-Action` 미입력 시 `412 PRECONDITION_REQUIRED`를 구분해서 반환한다.


### 8.10 API 버저닝/호환성 정책

1. base path 버전은 `/api/v1` 고정, breaking change는 `/api/v2`로만 도입한다.
2. non-breaking change(필드 추가)는 optional 필드로만 허용하며 기존 필드 의미 변경 금지.
3. deprecated endpoint는 최소 30일 사전 고지 후 제거 가능하며, 제거 전 응답 헤더 `Sunset`과 `Deprecation`을 포함한다.
4. SDK/FE 타입은 OpenAPI 생성물 기준으로만 업데이트한다(수동 타입 정의 금지).
5. Contract CI 실패(OpenAPI diff 미반영/operationId 충돌)는 merge 차단 사유다.

### 8.11 API 계약 구현 강제사항 (서버/클라이언트 공통)

1. `cursor`는 위변조 방지를 위해 `base64url(payload).base64url(hmac_sha256(secret,payload))` 형식으로 서명한다.
   - payload 필수 필드: `sortKey`, `id`, `issuedAt`, `endpoint`
   - 검증 실패 시 `400 VALIDATION_ERROR(details.reason=invalid_cursor_signature)`
2. `meta.requestId`와 응답 헤더 `x-request-id`는 항상 동일해야 하며 불일치 시 서버 내부 오류로 간주해 경고 로그를 남긴다.
3. `202 Accepted` 응답은 `operationId`와 함께 `meta.links.status`(poll endpoint) 필수.
   - poll endpoint는 2초 미만 간격 반복 호출을 허용하지 않으며 초과 시 `429 RATE_LIMITED`.
4. 관리자 write endpoint는 모두 `reason` 필수 + `X-Confirm-Action: true` 필수.
   - 누락 구분: `reason` 누락은 `400 VALIDATION_ERROR`, confirm 누락은 `412 PRECONDITION_REQUIRED`.
5. canonical JSON 해시 규칙은 RFC8785(JCS) 준수로 통일한다.
   - 적용 대상: `Idempotency-Key` request hash, queue payload hash.
6. `PATCH` 계열 endpoint는 부분 갱신에서 `null`의 의미를 명시해야 한다.
   - 기본 규칙: 미전달=변경 없음, 전달된 `null`=필드 clear 시도, clear 불가 필드는 `400 VALIDATION_ERROR`.
7. 에러코드는 `error.code` 1차 키, HTTP status 2차 키로 취급한다.
   - 클라이언트는 status 기반 분기만 사용 금지(코드 기반 분기 강제).

---

### 8.12 운영/관리 API 최소 응답 필드 고정

운영 자동화 및 감사추적 일관성을 위해 아래 응답 필드를 강제한다.

1. 관리자 write 성공 응답 공통 필드:
   - `data.id` (대상 리소스 id)
   - `data.status` (변경 후 상태)
   - `data.updatedAt` (UTC)
   - `data.auditId` (`moderation_actions.id` 또는 `legal_requests.id` 연결값)
2. `POST /admin/reports/:id/review` 응답은 `data.actionApplied`가 없을 수 없으며(`dismissed`이면 `restore|none` 중 하나), null 금지.
3. `POST /admin/appeals/:id/review` 응답은 `data.reportStatusAfter`를 포함한다.
4. `POST /admin/users/:id/delete` 202 응답은 아래 필드 필수:
   - `data.operationId`
   - `data.piiAnonymizedFields[]` (`email`,`displayName`,`oauthSubject`)
5. `/operations/:id` 응답은 `status in ('queued','running','succeeded','failed','canceled')` 외 값 금지, `failed`일 때 `errorCode` 필수.

### 8.13 API 스키마 고정 규약(JSON Schema 매핑)

OpenAPI와 서버 DTO 불일치를 막기 위해 핵심 엔드포인트는 아래 필드 타입/nullable/길이 제약을 고정한다.

#### MatchSummary (read model)
- `id`: string(uuid)
- `status`: enum(`draft|evaluating|evaluated|evaluation_failed|limited|archived`)
- `title`: string(4..120)
- `description`: string(0..5000) nullable
- `leftCharacter.id/rightCharacter.id`: string(uuid)
- `voteSummary.left/right/total`: integer(int32, minimum 0)
- `aiResult`: object nullable (`evaluated`에서만 non-null)
- `evaluationErrorCode`: string nullable (`evaluation_failed`에서만 non-null)
- `createdAt/evaluatedAt/publishedAt`: string(date-time, UTC)

#### ReportReviewResponse
- `reportId`: string(uuid)
- `status`: enum(`dismissed|action_taken|escalated`)
- `actionApplied`: enum(`hide|limit|restore|suspend_user|warn_user|archive|none`)
- `resolvedAt`: string(date-time)
- `auditId`: string(uuid)
- `updatedAt`: string(date-time)

#### OperationStatusResponse
- `id`: string(uuid)
- `operationType`: enum(`re_evaluate_match|appeal_review|user_delete`)
- `status`: enum(`queued|running|succeeded|failed|canceled`)
- `progress`: integer(0..100)
- `result`: object nullable
- `errorCode`: string nullable (`failed`일 때 필수)
- `errorMessage`: string nullable
- `createdAt/updatedAt/completedAt`: string(date-time)

스키마 강제 규칙:
1. `additionalProperties=false`를 기본값으로 적용한다(명시 허용 필드만 통과).
2. enum 변경은 OpenAPI + Zod + DB enum/check를 같은 PR에서 동시 변경한다.
3. `nullable` 여부 변경은 breaking change로 간주하며 `/v2` 없이 수정 금지.
4. 운영/관리 응답(`admin/*`, `operations/*`)은 `auditId` 또는 `operationId` 중 최소 1개를 반드시 포함한다.

### 8.14 Idempotency 처리 시퀀스 (서버 고정 동작)

대상: `POST /matches`, `POST /admin/matches/:id/re-evaluate`

처리 순서:
1. 요청 수신 후 `Idempotency-Key` 유효성 검사(1..128 ASCII, 공백 금지).
2. `request_hash=sha256(RFC8785 canonical JSON)` 계산.
3. `idempotency_keys(scope,key)` 조회:
   - 없음: 비즈니스 처리 계속
   - 있음 + hash 동일: 저장된 `response_status/response_body` 즉시 반환 + `Idempotency-Replayed: true`
   - 있음 + hash 다름: `409 IDEMPOTENCY_CONFLICT`
4. 신규 처리 성공/실패(4xx 포함 비즈니스 확정 응답) 후 동일 트랜잭션에서 idempotency row 저장.
5. 저장 실패(unique 충돌) 시 재조회 후 3번 규칙 재적용.

강제 규칙:
1. `5xx`, `503 DEPENDENCY_UNAVAILABLE`는 idempotency 결과로 저장하지 않는다(재시도 가능성 보존).
2. idempotency 저장 응답은 body 전체를 저장하되 개인정보 원문 필드는 마스킹 후 저장한다.
3. replay 응답은 최초 응답과 status/body/header(`Idempotency-Replayed`)가 일치해야 하며, timestamp만 현재값으로 갱신하지 않는다.

### 8.15 API RateLimit 버킷 상세 계약 (구현 고정)

| bucket | key 기준 | 기본 윈도우 | 기본 한도 | 초과 응답 |
|---|---|---:|---:|---|
| `auth` | `ip + session_id` | 60초 | 30 | `429 RATE_LIMITED` + `Retry-After` |
| `match_create` | `user_id` | 60초 | 6 | `429 RATE_LIMITED` |
| `vote_write` | `user_id + match_id` | 60초 | 30 | `429 RATE_LIMITED` |
| `comment_write` | `user_id` | 1초/60초 | 3/30 | `429 RATE_LIMITED` |
| `report_write` | `user_id` | 60초 | 10 | `429 RATE_LIMITED` |
| `admin_write` | `user_id` | 60초 | 30 | `429 RATE_LIMITED` + 감사로그 |

고정 규칙:
1. 버킷 스토리지는 Redis를 사용하고 키 TTL은 윈도우+5초로 설정한다.
2. 분산 환경에서 원자성 보장을 위해 Lua 스크립트 또는 Redis INCR+EXPIRE 원자 패턴을 사용한다.
3. rate-limit 초과 응답의 `Retry-After`는 정수 초(min 1)로 반올림해 반환한다.
4. `admin_write` 초과는 `security_events_total{type="admin_rate_limited"}`를 증가시킨다.

### 8.16 API 감사로그 필수 필드 매핑

관리자/모더레이터 write endpoint는 아래 감사 필드를 반드시 남긴다.

| Endpoint group | audit target_type | action | metadata 필수 |
|---|---|---|---|
| `/admin/reports/*` | `report` | `limit|hide|restore|archive|appeal_review` | `requestId,traceId,before,after,reason` |
| `/admin/users/:id/status` | `user` | `suspend_user|restore` | `requestId,traceId,fromStatus,toStatus,reason` |
| `/admin/users/:id/delete` | `user` | `archive`(logical delete) | `requestId,traceId,anonymizedFields,reason` |
| `/admin/legal-requests*` | `report`(legal) | `limit|restore`(state dependent) | `requestId,traceId,legalRequestId,reason` |

강제 규칙:
1. 감사로그 insert 실패 시 본 write 트랜잭션은 rollback한다.
2. `reason`이 자동 생성된 경우 `metadata.reason_source='system'`을 남긴다.
3. `requestId` 미기록은 운영 결함으로 간주하고 `audit_write_fail_total` 증가 + P2 알람.

### 8.17 API 타임아웃/취소/재시도 클라이언트 계약 (신규)

클라이언트 구현 일관성을 위해 요청 타임아웃/취소 동작을 아래로 고정한다.

1. 기본 타임아웃:
   - read endpoint: 5초
   - write endpoint: 10초
   - admin/legal endpoint: 15초
2. 타임아웃으로 클라이언트가 응답을 받지 못했더라도, 아래 endpoint는 반드시 같은 `Idempotency-Key`로 1회 재조회/재요청한다.
   - `POST /matches`
   - `POST /admin/matches/:id/re-evaluate`
3. non-idempotent endpoint(`votes/comments/reports`)는 자동 재시도 금지, 사용자 명시 동작으로만 재시도한다.
4. `499 CLIENT_CLOSED_REQUEST`(reverse proxy 기준) 또는 클라이언트 취소 감지 시 서버는 가능한 경우 작업 중단을 시도하되, 이미 커밋된 트랜잭션은 롤백하지 않는다.
5. 503/429 재시도 정책:
   - 최대 3회
   - backoff: `1s -> 2s -> 4s` (+jitter 0~300ms)
   - 4번째 시도 금지, 사용자에게 실패 사유 표시
6. `/operations/:id` polling 최소 간격은 2초, 최대 30초; exponential poll (`2s,4s,8s,16s,30s`) 적용.
7. 클라이언트 SDK는 `error.code` 기준 분기 강제, HTTP status 단독 분기 금지(8.11-7 규칙 재확인).

### 8.18 Cursor/정렬 일관성 고정 테이블 (구현 필수)

cursor API마다 정렬키와 cursor payload 필드를 고정한다.

| Endpoint | 정렬 순서 | cursor payload 필드 | SQL 조건 |
|---|---|---|---|
| `GET /matches` | `published_at desc, id desc` | `publishedAt,id` | `(published_at,id) < (:publishedAt,:id)` |
| `GET /characters` | `created_at desc, id desc` | `createdAt,id` | `(created_at,id) < (:createdAt,:id)` |
| `GET /matches/:id/comments` | `created_at asc, id asc` | `createdAt,id` | `(created_at,id) > (:createdAt,:id)` |
| `GET /admin/reports` | `created_at asc, id asc` | `createdAt,id,status,targetType` | `(created_at,id) > (:createdAt,:id)` + filter 재적용 |
| `GET /admin/legal-requests` | `due_at asc nulls last, id asc` | `dueAt,id,status,requestType` | `(due_at,id) > (:dueAt,:id)` + filter 재적용 |

강제 규칙:
1. cursor에는 endpoint명을 포함하고, 다른 endpoint cursor 재사용 시 `400 VALIDATION_ERROR(details.reason=cursor_endpoint_mismatch)`.
2. 필터 파라미터(status/type/visibility)가 cursor 발급 시점과 다르면 `400 VALIDATION_ERROR(details.reason=cursor_filter_mismatch)`.
3. 오름차순 정렬 endpoint(`comments`, `admin reports`)는 최신 append 데이터가 뒤에 붙어도 중복/누락이 없도록 strict tuple 비교를 사용한다.
4. cursor decode 성공 후 필수 필드 누락 시 서명 유효해도 `400 VALIDATION_ERROR(details.reason=cursor_payload_invalid)`.

## 9) Worker Queue 스펙

Queue: `match-evaluation`

### 9.1 Job Payload

```json
{
  "jobVersion": 1,
  "matchId": "uuid",
  "requestedBy": "uuid",
  "requestedAt": "2026-03-01T00:00:00Z",
  "source": "create_match|re_evaluate",
  "idempotencyKey": "match:{matchId}:eval:v1",
  "traceId": "uuid",
  "operationId": "uuid",
  "priority": "normal|high"
}
```

payload 검증 규칙:
- `jobVersion` 불일치 시 즉시 DLQ(`non_retryable_provider_error` 아님, `invalid_payload_version`).
- `requestedAt`는 현재 시각 대비 -10분~+1분 범위여야 한다(시계 오차 완충).
- `source=re_evaluate`면 `requestedBy`는 MODERATOR+여야 하며 검증 실패 시 `403`에 해당하는 `non_retryable` 처리.

### 9.2 Queue 옵션

- `attempts: 5`
- `backoff: { type: "exponential", delay: 3000, jitter: 0.3 }`
- 실제 backoff: `delay * 2^(attempt-1)` 상한 60초
- `timeout: 45000`
- `removeOnComplete: 1000`
- `removeOnFail: 5000`
- `concurrency: 5`
- `maxStalledCount: 1`

### 9.3 재시도/오류 분류

- retry 대상: `provider_timeout`, `provider_rate_limited`, `network_error`, `stalled`
- 비재시도: `invalid_prompt`, `invalid_schema`, `non_retryable_provider_error`
- `invalid_output` 2회 연속 시 조기 실패
- 재시도 스케줄(`attempts=5` 기준, 최초 1회 + 재시도 4회): `3s -> 6s -> 12s -> 24s` (상한 60s)
- 최종 실패 시 `evaluation_failed` + `evaluation_error_code` 저장

Worker 상태 반영 트랜잭션(필수):
1. `matches` row `for update` lock
2. `status='evaluating'` 확인(아니면 no-op)
3. 성공 시 `status='evaluated'`, `ai_result`, `evaluated_at`, `evaluation_attempts += 1`
4. 실패 시 `evaluation_attempts += 1`, 최종 실패일 때만 `status='evaluation_failed'`, `evaluation_error_code`
5. `updated_at` 갱신 후 commit

### 9.3.1 재시도 매트릭스(시도 회차별 동작)

| attempt | 대기시간(기본) | timeout | 동작 |
|---:|---:|---:|---|
| 1 | 0s | 45s | 최초 호출 |
| 2 | 3s(+jitter) | 45s | retryable 오류만 재시도 |
| 3 | 6s(+jitter) | 45s | 동일 failure code 연속 시 circuit 상태 확인 |
| 4 | 12s(+jitter) | 45s | provider_rate_limited면 추가 +2s 랜덤 지터 |
| 5 | 24s(+jitter) | 45s | 실패 시 DLQ 이동 또는 `evaluation_failed` 최종 전이 |

규칙:
1. `invalid_output`은 attempt 2에서 실패하면 attempt 3~5를 건너뛰고 즉시 종료한다.
2. `lock_not_acquired`는 attempt 3까지 허용하고, attempt 4 진입 전 강제 종료한다.
3. 재시도 중 매치가 `archived|limited`로 변경되면 즉시 no-op 성공 종료하고 DLQ로 보내지 않는다.

### 9.4 Idempotency 규약

1. enqueue 시 `jobId=idempotencyKey`
2. worker 시작 시 `match.status='evaluating'` 아니면 no-op 성공
3. Redis 락: `SET lock:match:{id} NX EX 60`
4. 업데이트는 조건부 SQL (`where id=:id and status='evaluating'`)
5. 락 획득 실패는 retryable로 처리
6. 재평가 enqueue 시 기존 active/waiting job 있으면 새 job 생성 금지(`409 ALREADY_EVALUATING`)

### 9.5 DLQ/운영

- dead-letter queue: `match-evaluation-dlq`
- DLQ 라우팅 조건: `attempts` 소진 또는 non-retryable 오류 발생
- DLQ 10건 초과 시 경고, 30건 초과 시 긴급 알람
- 재평가 API: MODERATOR+만, 매치당 분당 1회
- DLQ 재처리는 `admin queue replay` 명령(배치 10건, 배치 간 60초 sleep)
- poison job(동일 `matchId` 24시간 내 3회 DLQ) 발생 시 자동 재처리 중단 + `requires_manual_review=true` 메타데이터 기록
- dedupe TTL: `idempotencyKey` 기준 24시간, TTL 만료 전 동일 payload는 기존 결과 재사용

DLQ replay 규칙(강제):
1. replay 시작 전 대상 match 현재 상태가 `archived|limited`면 skip하고 감사로그 남김.
2. replay 실행자는 `MODERATOR+`이며 실행 사유(`reason`) 10자 이상 필수.
3. replay 성공/실패 건수와 대상 `matchId` 목록을 `moderation_actions.metadata`에 기록.

### 9.5.1 Queue payload/버전 호환성 규칙 (전 큐 공통)

1. 모든 queue payload는 `jobVersion` 필수이며 지원 버전 목록은 `SUPPORTED_JOB_VERSIONS` 상수로 관리한다.
2. 지원하지 않는 `jobVersion` 수신 시 재시도 없이 DLQ로 이동하고 `failureCode=invalid_payload_version`을 기록한다.
3. `jobVersion` 상향 시 최소 7일 동안 하위 버전 소비 호환을 유지한다(9.10 규칙과 동일).
4. payload schema는 `packages/types/src/queue/*.schema.ts`에서 Zod로 정의하고 worker 시작 시 compile된 validator를 로드한다.
5. schema 로딩 실패 또는 해시 불일치 시 worker는 부팅 실패한다(fail-fast).

### 9.6 Worker 실패 코드 표준

| 내부 코드 | retryable | match.evaluation_error_code 매핑 | 설명 |
|---|---:|---|---|
| `provider_timeout` | true | `provider_timeout` | AI 응답 타임아웃 |
| `provider_rate_limited` | true | `provider_rate_limited` | 제공자 429 |
| `network_error` | true | `network_error` | DNS/TLS/연결 오류 |
| `invalid_output` | 조건부 | `ai_output_invalid` | JSON schema 불일치 |
| `invalid_prompt` | false | `invalid_prompt` | 서버 프롬프트 구성 오류 |
| `provider_4xx_non_retryable` | false | `provider_non_retryable` | 재시도 불가 제공자 오류 |
| `lock_not_acquired` | true | `lock_contention` | 분산락 획득 실패 |
| `invalid_payload_version` | false | `invalid_payload_version` | worker가 지원하지 않는 jobVersion |

재시도 정책 강제:
1. `invalid_output`는 최초 1회만 재시도, 2회 연속이면 즉시 최종 실패 처리.
2. `provider_rate_limited`는 다음 backoff 단계에 +2초 랜덤 지터를 추가한다.
3. `evaluation_attempts`는 실제 provider 호출 시에만 증가한다(락 실패/no-op 제외).
4. `lock_not_acquired`는 최대 3회까지만 재시도하고 이후 `lock_contention`으로 실패 처리한다.

### 9.7 Provider 보호 규칙(Circuit Breaker)

- 최근 5분 `provider_timeout + provider_rate_limited` 비율이 40% 초과 & 호출 50건 이상이면 circuit `open`.
- circuit open 동안 신규 평가는 즉시 `evaluation_failed(provider_degraded)`로 전환하지 않고, `next_attempt_at=+5m`으로 지연 재큐잉한다(최대 2회).
- circuit half-open은 10건 샘플로 판정, 실패율 20% 미만이면 close.
- circuit 상태 변화(open/half-open/close)는 운영 알림(P2) + 구조화 로그 필수.

### 9.8 Queue 데이터 계약(JSON Schema 수준)

- payload canonicalization: key 정렬 + 공백 제거 후 sha256(`request_hash`) 계산.
- `jobVersion=1` 스키마:
  - required: `jobVersion,matchId,requestedBy,requestedAt,source,idempotencyKey,traceId,operationId,priority`
  - `priority`: `normal|high` (`copyright` 관련 재평가 요청은 `high` 강제)
- DLQ payload 확장 필드(필수):
  - `failedAt`, `failureCode`, `attemptsMade`, `stackDigest`, `workerVersion`
- DLQ replay 시 원본 payload 변경 금지. 변경이 필요하면 새 job 생성(`source=re_evaluate`, 새 `traceId`) 후 원본은 `superseded_by` 메타데이터로 연결.
- 재처리/실패 이벤트는 `notification_events(event_type='report_decision' 제외 별도 internal channel)`로 남기지 않고 운영 로그+메트릭으로만 처리한다.

### 9.9 Queue SLO 및 운영 임계치

- `queue_freshness_5m`(생성 후 5분 내 active 진입 비율) 일간 99% 미만이면 P2 알람.
- `dlq_increase_rate` 15분 기준 +20건 초과 시 P2, +50건 초과 시 P1.
- `evaluation_failed(provider_timeout|provider_rate_limited)` 합산 비율 30분 25% 초과 시 circuit breaker 상태와 무관하게 수동 개입(runbook step) 실행.
- stuck job 정리 정책:
  1) `active` 10분 초과 job은 `stalled_candidate`로 라벨링
  2) 동일 job 2회 연속 `stalled_candidate`면 강제 fail 처리 후 DLQ 이동
  3) 강제 fail 건은 `queue_forced_fail_total{reason="stalled"}` 메트릭 증가 + 운영 알림
- worker graceful shutdown: SIGTERM 수신 후 최대 30초 drain, 미완료 job은 visibility timeout 이후 재수행 가능 상태를 유지한다.


### 9.10 Worker 배포/롤백 규칙

- worker 릴리스는 `workerVersion`을 job 처리 로그에 반드시 남긴다.
- 신규 `jobVersion` 도입 시 7일간 구버전 소비 호환 레이어를 유지한다.
- 롤백 시 처리 중 job은 graceful shutdown(최대 30초) 후 재기동 인스턴스가 재수신한다.
- 동일 `matchId`에 대해 서로 다른 workerVersion이 10분 내 2회 이상 충돌 실패하면 자동으로 queue consume을 일시 중지하고 on-call 확인 후 재개한다.

---

### 9.11 Moderation Triage Queue 스펙 (신고 자동할당)

Queue: `report-triage`

#### Job payload
```json
{
  "jobVersion": 1,
  "reportId": "uuid",
  "targetType": "character|comment|match",
  "reportType": "copyright|harassment|spam|other",
  "createdAt": "2026-03-01T00:00:00Z",
  "traceId": "uuid"
}
```

옵션:
- `attempts: 6`
- `backoff: exponential delay=2000 max=120000`
- `timeout: 15000`
- `concurrency: 4`
- `jobId=report:{reportId}:triage:v1` (중복 enqueue 차단)

retry/backoff 스케줄(기본): `2s -> 4s -> 8s -> 16s -> 32s` (상한 120s)

할당 규칙:
1. 활성 MODERATOR/ADMIN 중 현재 `open|in_review` 담당 건수가 가장 낮은 사용자에게 할당한다.
2. `reportType='copyright'`는 `priority='high'`로 고정하고 일반 큐보다 선처리한다.
3. 후보자가 없거나 모두 50건 이상인 경우 `failed(assign_no_capacity)`로 기록하고 5분 후 재시도한다.
4. 성공 시 `report_assignments` row insert + 운영 로그(`assignment_latency_ms`) 기록.

실패 코드:
- retryable: `assign_lock_timeout`, `db_conflict`, `assign_no_capacity`
- non-retryable: `invalid_report_state`, `assignee_inactive`, `payload_schema_error`

운영 임계치:
- 10분 내 `assign_no_capacity` 20건 초과 시 P2 알람
- triage queue backlog 5분 초과 시 P2 알람

### 9.12 Notification Delivery Queue 스펙 (outbox consumer)

Queue: `notification-delivery`

#### Job payload
```json
{
  "jobVersion": 1,
  "eventId": "uuid",
  "eventType": "report_decision|account_suspended|account_restored|legal_request_updated",
  "channel": "in_app|email|webhook",
  "recipientUserId": "uuid|null",
  "attempt": 1,
  "traceId": "uuid"
}
```

옵션:
- `attempts: 8`
- `backoff: exponential delay=5000 max=300000`
- `timeout: 20000`
- `concurrency: 10`

재시도 분류:
- retryable: `smtp_timeout`, `webhook_5xx`, `provider_429`, `network_error`
- non-retryable: `invalid_recipient`, `template_render_error`, `payload_schema_error`, `webhook_4xx`

상태 반영 규칙:
1. job 시작 시 `notification_events` row lock(`for update`).
2. 이미 `sent`면 no-op 성공 처리.
3. 성공 시 `status='sent'`, `updated_at=now()`, `last_error=null`, `next_attempt_at=null`.
4. 실패 시 `attempt_count += 1`; 재시도 가능하면 `status='failed'` + `next_attempt_at` 설정, 소진 시 최종 `failed` 유지.
5. 최종 실패(`attempt_count>=8`)는 `notification_delivery_failed_total` 메트릭 + P3 알람(15분 20건 초과 시 P2).

멱등성:
- `jobId=eventId` 고정
- channel provider 호출 전에 `dispatch_dedupe_key` 생성 후 10분 TTL 캐시 체크(중복 전송 방지)

### 9.12.1 Queue별 DLQ/재처리 정책 고정

| Queue | DLQ 이름 | 자동 이동 조건 | 수동 replay 단위 | replay 제한 |
|---|---|---|---:|---|
| `match-evaluation` | `match-evaluation-dlq` | attempts 소진, non-retryable, poison 판정 | 10건 | 60초 간격, 동시 1개 |
| `report-triage` | `report-triage-dlq` | attempts 소진, `payload_schema_error`, `invalid_report_state` 반복 | 20건 | 30초 간격, 동시 1개 |
| `notification-delivery` | `notification-delivery-dlq` | attempts 소진, `template_render_error`, provider 영구 실패 | 50건 | 30초 간격, 동시 1개 |

강제 규칙:
1. DLQ replay는 항상 `incident_id|change_id` + `reason(10..1000)`를 요구한다.
2. replay 대상은 실행 직전 최신 리소스 상태를 재검증하고 terminal이면 skip 처리한다.
3. replay 결과는 `processed/succeeded/failed/skipped` 집계와 실패코드 top3를 운영 로그에 기록한다.
4. `report-triage-dlq` backlog 100건 초과 10분 지속 시 `P1` 알람, `notification-delivery-dlq` backlog 500건 초과 15분 지속 시 `P2` 알람.

### 9.13 Queue-Operation 동기화 규약(비동기 API 일관성)

`202 Accepted`를 반환하는 API는 `background_operations`와 실제 큐 상태를 아래처럼 동기화한다.

1. API 트랜잭션에서 `background_operations(status=queued)` insert 후 queue enqueue 성공 시 commit한다. enqueue 실패 시 rollback(`503 DEPENDENCY_UNAVAILABLE`).
2. Worker 시작 시 `queued -> running`, 진행률 10 이상으로 갱신한다.
3. 성공 시 `running -> succeeded`, `completed_at`, `result` 저장.
4. 최종 실패 시 `running -> failed`, `error_code`, `error_message`, `completed_at` 저장.
5. 운영자 수동 중단 시 `queued|running -> canceled` 전이만 허용한다.

동기화 보정 잡(5분 주기):
- queue에 job이 없는데 operation이 15분 이상 `queued`면 `failed(error_code=orphan_operation)`로 마킹
- job 완료 이벤트가 누락되면 `result reconciliation` 작업으로 status 복원

### 9.14 Queue 공통 운영/장애 규약 (전 큐 공통)

적용 대상: `match-evaluation`, `match-evaluation-dlq`, `report-triage`, `notification-delivery`

1. 큐별 BullMQ `prefix`는 환경별로 분리한다.
   - dev: `duel:dev`
   - staging: `duel:stg`
   - prod: `duel:prod`
2. 큐별 지표 수집 주기: 15초. 수집 실패 3회 연속 시 `queue_metrics_stale_total{queue}` 증가 + P3 알람.
3. 큐 지연 계산식 고정:
   - `queue_lag_seconds = now_utc - job.timestamp`
   - P2: p95 `queue_lag_seconds > 300` 10분 지속
   - P1: p95 `queue_lag_seconds > 900` 5분 지속
4. DLQ replay는 동일 queue에서 동시 1개 실행만 허용한다(분산락 키: `lock:dlq-replay:{queue}`).
5. 운영자 수동 replay는 `change_id` 또는 `incident_id`가 없으면 실행 불가(`400 VALIDATION_ERROR`).
6. queue pause/resume 이벤트는 감사로그(`moderation_actions` 또는 운영 로그)로 남긴다.
   - 필수 필드: `queue`, `actor_user_id`, `reason`, `started_at`, `ended_at`
7. 큐 purge(대기열 삭제)는 운영 중 금지. 필요 시 Incident Commander + Admin Lead 2인 승인 후 `runbook` 절차로만 수행.
8. DLQ 보존기간은 14일로 고정하며, 14일 초과 DLQ job은 일 1회 배치로 삭제한다(배치 200건, 배치 간 sleep 100ms).
9. DLQ 배치 삭제는 queue별 `deleted_count`, `oldest_job_age_sec`, `incident_id(optional)`를 운영 로그에 남긴다.

### 9.15 Queue 장애 등급 분류(고정)

| 큐 | attempts | timeout | concurrency | retry backoff(초기/상한) | DLQ 라우팅 |
|---|---:|---:|---:|---|---|
| `match-evaluation` | 5 | 45s | 5 | 3s exponential / 60s | attempts 소진 또는 non-retryable |
| `report-triage` | 6 | 15s | 4 | 2s exponential / 120s | attempts 소진 또는 non-retryable |
| `notification-delivery` | 8 | 20s | 10 | 5s exponential / 300s | attempts 소진 또는 non-retryable |

고정 규칙:
1. 환경변수로 큐 옵션을 바꿀 수 있어도, 운영(`NODE_ENV=production`)에서 위 기준 대비 ±20% 초과 변경은 금지한다.
2. 운영 변경이 필요하면 `change_id` + 근거 메트릭 + 롤백 계획을 배포 로그에 남긴다.
3. 큐 옵션 변경 배포 시 30분간 `queue_lag_seconds`, `queue_failed_jobs_total`, `queue_active_jobs`를 강화 모니터링한다.

| 상태 | 조건 | 등급 | 즉시 조치 |
|---|---|---|---|
| 평가 큐 지연 | `match-evaluation` p95 lag > 5분(10분 지속) | P2 | worker scale up(최대 2배), provider 상태 점검 |
| 평가 큐 마비 | `active=0` + waiting 증가 5분 지속 | P1 | consumer 재기동, Redis 상태 점검, publish freeze 검토 |
| triage 용량 부족 | `assign_no_capacity` 10분 20건+ | P2 | 수동 재할당, on-call moderator 증원 |
| 알림 큐 실패 급증 | 최종 실패 15분 20건+ | P2 | provider 우회 채널 전환, 재시도 간격 확장 |
| Redis 장애 | queue 연결 실패 1분+ | P1 | failover/재시작, 비동기 API 503 전환 |

규칙:
1. P1 큐 장애는 10분 내 내부 공지 + 30분 내 임시 완화조치 완료를 목표로 한다.
2. 큐 장애 종료 기준은 `lag`, `failed rate`, `waiting` 3개 지표가 10분 연속 정상일 때다.

### 9.16 Queue 키 네이밍/TTL 규약 (Redis 구현 고정)

큐/락/중복방지 키는 아래 패턴을 강제한다.

| 목적 | 키 패턴 | TTL | 비고 |
|---|---|---:|---|
| BullMQ prefix | `{QUEUE_PREFIX}:{env}:{queue}` | queue lifecycle | env=`dev|stg|prod` |
| match 락 | `lock:match:{matchId}` | 60s | worker 처리 중 단일 실행 보장 |
| DLQ replay 락 | `lock:dlq-replay:{queue}` | 900s | 동시 replay 차단 |
| 알림 dedupe | `dedupe:notification:{eventId}` | 10m | provider 중복 호출 방지 |
| rate-limit 버킷 | `rl:{bucket}:{hashKey}:{window}` | window+5s | 8.15 버킷 규칙 적용 |
| operation orphan mark | `op:orphan:{operationId}` | 24h | 보정잡 중복 처리 방지 |

강제 규칙:
1. 모든 키에는 환경 prefix(`duel:dev|stg|prod`)를 포함한다.
2. 락 TTL 만료 전에 처리 완료가 어려운 job은 heartbeat로 TTL 연장하지 않고, timeout 후 재시도로 복구한다(락 무기한 점유 금지).
3. replay/수동운영 키는 `incident_id`를 값으로 저장해 사후 추적 가능해야 한다.
4. Redis 장애 시 키 기반 중복방지가 불능이면 write API는 `503 DEPENDENCY_UNAVAILABLE`로 fail-closed 처리한다(중복 실행 허용 금지).

### 9.17 Queue 설정값-환경변수 매핑 (운영 변경 통제)

큐 옵션이 코드 하드코딩/환경변수/문서 간 불일치하지 않도록 아래 매핑을 SSOT로 고정한다.

| Queue | 항목 | 기본값 | 환경변수 | 허용 범위 |
|---|---|---:|---|---|
| match-evaluation | attempts | 5 | `QUEUE_MATCH_EVAL_ATTEMPTS` | 3..8 |
| match-evaluation | concurrency | 5 | `QUEUE_CONCURRENCY` | 1..20 |
| match-evaluation | timeout_ms | 45000 | `QUEUE_JOB_TIMEOUT_MS` | 10000..120000 |
| report-triage | attempts | 6 | `QUEUE_TRIAGE_ATTEMPTS` | 3..10 |
| report-triage | concurrency | 4 | `QUEUE_TRIAGE_CONCURRENCY` | 1..10 |
| notification-delivery | attempts | 8 | `NOTIFICATION_MAX_ATTEMPTS` | 3..12 |
| notification-delivery | concurrency | 10 | `NOTIFICATION_QUEUE_CONCURRENCY` | 1..30 |

규칙:
1. 운영에서 허용 범위를 벗어나는 값은 부팅 실패로 처리한다.
2. 운영 변경 시 `change_id`와 함께 변경 전/후 값을 구조화 로그(`queue_config_changed`)에 남긴다.
3. 문서 기본값과 env 기본값이 다르면 CI `config-drift` 단계에서 실패 처리한다.
4. `QUEUE_PREFIX` 누락 시 부팅 실패(환경 간 키 충돌 방지).

### 9.18 큐 멱등성/중복실행 장애 시나리오 대응 (신규)

동일 리소스에 대한 중복 job 실행을 아래 정책으로 통제한다.

1. `match-evaluation`
   - 동일 `matchId` active job 감지 시 신규 enqueue를 거부하고 `409 ALREADY_EVALUATING`를 반환한다.
   - `stalled -> retried` 중복 실행이 감지되면 `lock_not_acquired`로만 실패 처리하고 상태전이는 금지한다.
2. `report-triage`
   - `jobId=report:{reportId}:triage:v1` 충돌 시 기존 job 상태를 조회해 `waiting|active`이면 no-op 성공 처리한다.
   - terminal report(`dismissed|action_taken|escalated`)는 triage job이 실행되어도 즉시 skip + `invalid_report_state` 기록.
3. `notification-delivery`
   - `eventId` 단위로 발송 성공 이력이 있으면 provider 호출 전 종료(no-op success).
   - provider timeout 후 결과 미확정 케이스는 `delivery_unknown` 상태로 기록하고 1회만 확인성 재시도한다.
4. 공통 보정 잡(10분 주기):
   - `waiting`인데 관련 리소스가 terminal 상태인 job을 정리하고 `queue_orphan_cleaned_total` 메트릭 증가.
   - 동일 resource key로 30분 내 5회 이상 retry 발생 시 `queue_hot_key_total` 메트릭 증가 + P2 알람.
5. 운영자 수동 재처리 시 필수 입력:
   - `reason(10..1000)`
   - `incident_id` 또는 `change_id`
   - 대상 resource id 목록(최대 100건)

### 9.19 Queue Poison Job 격리 규칙(전 큐 공통)

Poison job은 재시도해도 동일 실패를 반복하는 작업으로 정의한다.

판정 기준(하나라도 충족 시 poison):
1. 동일 `resource key`(matchId/reportId/eventId) 24시간 내 DLQ 3회 이상
2. 동일 `failureCode`로 연속 4회 실패
3. `payload_schema_error` 또는 `invalid_payload_version` 발생

처리 규칙:
1. poison 판정 job은 자동 replay 금지, `requires_manual_review=true` 메타를 강제한다.
2. 운영자가 수동 replay 승인 시 `incident_id`, `reason(>=10)`, `approved_by`를 남겨야 한다.
3. `payload_schema_error` 계열은 코드 수정 배포 전 replay 금지(무조건 skip).
4. poison 큐 적체 10건 초과 30분 지속 시 P2, 30건 초과 시 P1 알람.
5. 주 1회 poison 리포트(`queue_poison_report.md`)를 생성해 상위 실패 코드/리소스 분포를 기록한다.

## 10) 모더레이션/신고 처리 플로우

1. 사용자 신고 생성 → `reports.status='open'`
2. 동일 target + 서로 다른 신고자 3명 도달 시 자동 제한
   - `match|character` → `limited`
   - `comment` → `hidden_by_report`
3. MODERATOR가 `in_review` 전환 후 조사
4. 판정
   - `dismissed`: 제한 해제(동일 target open report 0건일 때)
   - `action_taken`: hide/restore/suspend/warn/archive
   - `escalated`: ADMIN/법무 큐 이관
5. 모든 조치 `moderation_actions`, `report_reviews` append-only 저장
6. 판정 완료 시 outbox(`notification_events`)에 신고자/대상자 알림 이벤트 생성

판정-조치 매핑(강제):

| decision | action 허용값 | 대상 상태 결과 | 추가 기록 |
|---|---|---|---|
| `dismissed` | 없음 | 제한 상태였다면 원복(미해결 신고 0건일 때만) | `report_reviews` + `moderation_actions(action=restore)` |
| `action_taken` | `hide|limit|suspend_user|warn_user|archive` | action별 상태 전이 수행 | 근거 `evidence_urls>=1` |
| `escalated` | 없음 | `reports.status=escalated` | ADMIN 큐 이벤트 + due_at 재계산 |

상태 원복 규칙:
1. `comment.hidden_by_report -> visible`는 `open|in_review` 0건 + moderator restore action 동시 필요.
2. `match.limited -> evaluated|evaluation_failed`는 마지막 안정 상태(`last_stable_status`)를 기준으로 복구한다.
3. `character.visibility='limited'` 복구 시 `public`으로 고정하지 않고 `previous_visibility`를 metadata에서 복원한다.

SLA:
- 일반 신고: 72시간 내 1차 처리
- 저작권 신고: 24시간 내 임시조치, 72시간 내 최종판정
- privacy_request: 접수 후 30일 내 완료 + 결과 통지 로그 필수

SLA breach 정책(고정):
- 일반 신고 72시간 초과: `P2` + 담당자 자동 재할당
- 저작권 24시간 임시조치 미달: 즉시 `P1` + 신규 매치 게시 임시 중단 플래그(`MATCH_PUBLISH_FREEZE=true`) 적용
- appeal 7일 초과: `P2` + Admin Lead 수동 승인 전까지 후속 조치 금지

자동화 규칙:
- 동일 사용자 반복 악성 신고(7일 20건 이상, 유효 판정율 10% 미만) 시 신고 rate-limit 적용
- 자동 제한 판단의 `서로 다른 신고자 3명`은 `reports.status in ('open','in_review')` 기준 `distinct reporter_user_id`로 계산한다(동일 사용자의 다중 타입 신고는 1명으로 계산).
- 제한 해제는 `open|in_review` 신고 0건일 때만 허용
- 신고 근거 자료(evidence_url, note)는 review 시 최소 1개 필수(`decision != dismissed`)

이의제기(appeal):
- 조치 대상 사용자는 7일 내 이의제기 가능
- 이의제기 접수 시 report 상태를 `escalated`로 전이하고 ADMIN만 처리
- 이의제기 처리 SLA: 7일
- 이의제기 판정:
  - `accepted` => 원 조치 재검토 후 `restore|warn_user|suspend_user|archive` 중 1개 적용, `report_appeals.status='accepted'`
  - `rejected` => 기존 조치 유지, `report_appeals.status='rejected'`
- appeal 처리 결과는 `report_reviews`에 시스템 리뷰 row로 append-only 기록한다.

타임라인 강제 규칙:
- `open` 생성 후 24시간 내 미할당이면 자동으로 `in_review` 대기열에 승격하고 on-call MODERATOR에게 알림 전송
- 저작권(`copyright`) 신고는 생성 즉시 우선순위 `high` 태그 부여
- `escalated` 72시간 초과 미해결 시 Sev2 운영 알람 발화
- 최종 판정 시 신고자/신고대상자에게 in-app 알림 이벤트 생성(알림 실패는 본 처리 실패 사유가 아님)

### 10.0.1 신고/조치 처리 결정 테이블 (운영 UI 동일 적용)

| 입력 상태 | 결정(decision/action) | 허용 여부 | 결과 상태 | 사용자 알림 | 감사로그 |
|---|---|---|---|---|---|
| `open|in_review` | `dismissed` | 허용 | `dismissed` | 신고자/대상자 모두 | 필수 |
| `open|in_review` | `action_taken + hide/limit` | 허용 | `action_taken` | 대상자 필수, 신고자 선택 | 필수 |
| `open|in_review` | `action_taken + suspend_user|warn_user|archive` | 허용 | `action_taken` | 대상자 필수 | 필수 |
| `open|in_review` | `escalated` | 허용 | `escalated` | 대상자 + admin 큐 | 필수 |
| `dismissed|action_taken|escalated` | 임의 결정 재처리 | 금지 | 변경 없음 | 없음 | 실패 로그 |

강제 규칙:
1. 위 테이블은 API/운영 UI/운영 스크립트 공통 정책이며 우회 로직을 두지 않는다.
2. 금지 케이스 요청은 `409 INVALID_STATE_TRANSITION`으로만 응답한다.
3. 성공 케이스는 반드시 `report_reviews` 1건 + `moderation_actions` 1건 이상이 같은 트랜잭션에서 생성되어야 한다.

### 10.1 신고 케이스 소유권/할당 규칙

1. 소유권/재할당 이력은 `report_assignments` append-only 테이블로 관리한다(최신 row가 현재 assignee).
2. 자동 할당 우선순위:
   - 1순위: `copyright`
   - 2순위: `harassment`
   - 3순위: `spam|other`
3. 동일 assignee의 `open+in_review` 건수가 50건을 넘으면 신규 할당 제외한다.
4. 12시간 이상 `in_review` 정체 건은 `stale_review` 라벨을 부여하고 팀 채널에 재할당 알림을 보낸다.
5. `escalated`는 ADMIN 큐로만 이동 가능하며 MODERATOR 큐에서 직접 종결 불가.
6. 신고 생성 후 최초 할당까지 p95 10분 이내를 운영 목표로 하며, 30분 초과 건은 `assignment_sla_breach` 이벤트로 집계한다.
7. 동일 대상 신고가 24시간 내 10건 이상 급증하면 `burst_target` 태그를 자동 부여하고 우선순위를 `high`로 승격한다.

### 10.2 신고/조치 이벤트 타임라인 스키마

`moderation_timeline`(조회 전용 materialized view 또는 API 응답 조합) 필드 고정:
- `eventType`: `report_created|auto_limited|assigned|review_started|decision|appeal_created|appeal_decision|restored`
- `actorType`: `user|moderator|admin|system`
- `actorId`: `uuid|null`
- `targetType`, `targetId`, `reportId`
- `occurredAt`(UTC), `summary`(<=200)

규칙:
1. 운영자 UI는 timeline 이벤트 순서를 `occurredAt asc, id asc`로 표시한다.
2. timeline 생성 실패는 본 처리 rollback 사유가 아니다(비핵심), 단 실패 로그와 재생성 작업 큐를 남긴다.
3. `appeal_decision` 이벤트는 `accepted|rejected`와 적용 `action`을 반드시 포함한다.

---

## 11) 환경/배포 구조 (Hybrid Dev + Docker Compose + Cloudflare Tunnel)

### 11.0 개발 환경 분리 원칙 (필수)

본 프로젝트는 개발 단계에서 **앱과 DB를 분리 운영**한다.

- 애플리케이션(`web`, `api`, `worker`)은 로컬 개발 머신에서 실행
- 데이터 계층(`postgres`, `redis`)은 **JYM NAS Docker 컨테이너**로 실행
- 운영/스테이징은 NAS에서 전체 컨테이너(`web/api/worker/postgres/redis/cloudflared`)로 구동

강제 규칙:
1. 로컬 개발 시 `postgres/redis`를 로컬에 중복 기동하지 않는다(충돌/드리프트 방지).
2. 로컬 앱은 NAS DB 접속 전용 `.env.dev`를 사용한다.
3. 운영 `.env.prod`는 NAS 내부 DNS(`postgres`,`redis`)를 사용하고, 개발 `.env.dev`는 NAS 호스트/IP를 사용한다.
4. 마이그레이션 실행 주체는 로컬 `api` 또는 전용 `api-migrate` 중 1개만 허용한다(동시 실행 금지).

### 11.1 서비스

- `web` (Next.js, internal `3210`)
- `api` (NestJS, internal `18080`)
- `worker` (BullMQ)
- `postgres` (16)
- `redis` (7, AOF)
- `cloudflared` (ingress)

### 11.2 네트워크/보안

- 외부 ingress는 `cloudflared`만 허용
- `postgres/redis` host port publish 금지
- `/metrics` internal network 전용
- 컨테이너 보안 옵션: `read_only: true`(web/api/worker), `no-new-privileges:true`
- `cap_drop: ["ALL"]` 기본 적용(예외 시 근거 문서화)
- 이미지 참조는 태그 + digest 동시 고정(`image: repo/app:1.2.3@sha256:...`), digest 없는 배포 금지
- `user: "10001:10001"` 비root 실행(공식 이미지 제약 예외는 명시)
- compose 네트워크 분리:
  - `edge` : `cloudflared <-> web/api`
  - `core` : `api/worker <-> postgres/redis`
  - `observability` : `api/worker <-> prometheus` (옵션)
- `api`는 `core`+`edge`, `web`는 `edge`만, `worker`는 `core`만 연결

### 11.3 Cloudflare Tunnel ingress 정책

- `duel.example.com` → `http://web:3210`
- `duel-api.example.com` → `http://api:18080`
- `duel-api.example.com/healthz` 공개 허용
- `duel-api.example.com/metrics` 미노출(내부 scrape만)
- 관리자 경로(`/api/v1/admin/*`)는 Cloudflare Access 정책 필수
- Access 정책: 이메일 도메인 allowlist + OTP
- ingress 마지막 규칙은 반드시 `http_status:404` catch-all로 종료(의도치 않은 라우팅 차단)
- `originRequest.connectTimeout=10s`, `originRequest.tlsTimeout=10s`, `originRequest.noTLSVerify=false` 고정
- HTTPS origin 사용 시 `originRequest.originServerName` 또는 `matchSNItoHost=true` 중 1개는 반드시 설정해 SNI/인증서 검증 불일치를 방지한다.
- 터널 자격증명(`creds.json`) 권한은 `0600`, 소유자 root(또는 전용 서비스 계정)

### 11.4 Compose 운영 규칙

- 이미지 태그: semver 또는 git sha (`latest` 금지)
- healthcheck 필수(`web/api/worker/postgres/redis`)
- restart 정책: `unless-stopped`
- 배포: `docker compose pull && docker compose up -d --remove-orphans`
- 롤백: 직전 태그로 재배포
- 배포 후 5분 내 smoke test 실패 시 즉시 롤백
- cloudflared 토큰 회전 직후 2분 내 `/healthz` 3회 성공 + `/api/v1/admin/*` Access 차단/허용 테스트 1회씩 필수
- compose 배포 시 `--wait` 사용을 기본으로 하고, 미지원 환경은 healthcheck poll 스크립트로 대체

### 11.5 최소 헬스체크 기준

- `web`: `GET /` 200
- `api`: `GET /readyz` 200
- `worker`: Redis ping + queue consumer alive
- `postgres`: `pg_isready`
- `redis`: `redis-cli ping`

### 11.6 파일/구성 고정 경로

- Compose: `infra/docker/docker-compose.yml`
- Compose override(prod): `infra/docker/docker-compose.prod.yml`
- Cloudflared config: `infra/docker/cloudflared/config.yml`
- Tunnel credentials: `infra/docker/cloudflared/creds.json` (gitignore 필수)

### 11.7 Compose 프로파일/기동 정책

- 기본 프로파일: `app`(web/api/worker), `data`(postgres/redis), `edge`(cloudflared)
- **개발(Hybrid)**:
  - NAS: `docker compose --profile data up -d`
  - 로컬: `pnpm dev`(web/api/worker)
- 운영: `docker compose --profile app --profile data --profile edge up -d`
- 마이그레이션 잡은 1회성 컨테이너(`api-migrate`) 또는 로컬 `pnpm db:migrate` 중 하나만 사용, 성공 후 종료 코드 0이 아니면 배포/개발 진행 중단
- `depends_on`은 healthcheck condition 기반으로만 사용(`service_healthy`)


개발 시작 전 검증 순서(필수):
1. NAS에서 `docker compose --profile data up -d`로 `postgres/redis` 기동
2. 로컬 `.env.dev`에 NAS DB/Redis 주소 반영
3. 로컬에서 마이그레이션 dry-run (`pnpm db:migrate:dev --create-only` 등)
4. 로컬 `web/api/worker` 순차 기동
5. smoke test 6개(로그인/목록/생성/투표/신고/관리자)

운영 배포 전 검증 순서(필수):
1. `docker compose config` 문법 검증
2. `docker compose up -d postgres redis` 후 API 마이그레이션 dry-run
3. `cloudflared tunnel ingress validate -f config.yml`
4. `web/api/worker` 순차 기동
5. smoke test 8개(로그인/목록/생성/투표/신고/관리자/metrics/readyz)

### 11.8 리소스/볼륨/시크릿 규칙

- 리소스 제한(운영 기본):
  - `web`: `cpus: 0.50`, `memory: 512M`
  - `api`: `cpus: 1.00`, `memory: 1024M`
  - `worker`: `cpus: 1.00`, `memory: 1024M`
  - `postgres`: `memory: 2048M`
  - `redis`: `memory: 512M`, `maxmemory-policy: noeviction`
- 영속 볼륨:
  - `pg_data:/var/lib/postgresql/data`
  - `redis_data:/data`
  - `backup_data:/backup`
- 시크릿 주입: `JWT_*`, `GOOGLE_CLIENT_SECRET`, `AI_API_KEY`, `CF_TUNNEL_TOKEN`는 docker secrets 파일 마운트 우선(`*_FILE` 패턴 지원).
- 로그 드라이버: `json-file` + `max-size=10m` + `max-file=5`.

### 11.9 배포 토폴로지/변경관리 강제사항

1. `cloudflared`는 단독 업데이트 가능하지만, `api` major/minor 업데이트와 동시 배포 금지(장애 원인 분리 목적).
2. 배포 단위는 `web/api/worker`를 하나의 release id로 묶고, 이미지 digest 3개가 모두 lockfile(`infra/docker/release-manifest.json`)에 기록되어야 한다.
3. 롤아웃 순서:
   - step1 `api-migrate` 실행
   - step2 `api` 1개 인스턴스 갱신 후 `/readyz` 3회 성공
   - step3 `worker` 갱신
   - step4 `web` 갱신
   - step5 smoke test 8개
4. 실패 롤백 기준:
   - step2~5 중 하나라도 실패하면 5분 내 직전 release id로 전량 롤백
   - 롤백 후 15분 내 incident 생성 및 원인 분류(P1~P3)
5. `cloudflared` ingress 변경 시 `cloudflared tunnel ingress validate` + 실제 `/healthz` 외 경로 404 검증을 CI에 포함한다.
6. Cloudflare origin 파라미터는 `noTLSVerify=false`를 기본으로 유지하고, 예외 허용 시 만료일/사유를 문서화한다(무기한 예외 금지).


### 11.10 docker-compose healthcheck 고정값

- `interval: 10s`, `timeout: 3s`, `retries: 5`, `start_period: 20s`를 기본값으로 사용한다.
- `api`는 `/readyz` 3회 연속 성공 전 `cloudflared` 라우팅 대상으로 간주하지 않는다.
- `worker` healthcheck 실패 3회 연속 시 컨테이너 재시작 + `queue_consumer_unhealthy_total` 메트릭 증가.
- `postgres` 재기동 후 60초 내 readiness 미복구 시 `Sev2` incident 자동 생성.

### 11.11 Docker secrets/권한 매트릭스 (구현 고정)

| Secret | 주입 대상 | 마운트 경로 | 파일 권한 | 회전 주기 |
|---|---|---|---|---|
| `jwt_access_secret` | api | `/run/secrets/jwt_access_secret` | `0400` | 90일 |
| `jwt_refresh_secret` | api | `/run/secrets/jwt_refresh_secret` | `0400` | 90일 |
| `google_client_secret` | api | `/run/secrets/google_client_secret` | `0400` | 180일 |
| `internal_jwt_secret` | api, worker | `/run/secrets/internal_jwt_secret` | `0400` | 90일 |
| `ai_api_key` | worker(api optional) | `/run/secrets/ai_api_key` | `0400` | 90일 |
| `cf_tunnel_token` | cloudflared | `/run/secrets/cf_tunnel_token` | `0400` | 180일 |

강제 규칙:
1. secrets 파일은 컨테이너 read-only rootfs에서 read-only 마운트한다.
2. `_FILE` 기반 secret 로딩 실패 시 평문 env fallback 금지(운영), 즉시 부팅 실패.
3. secret 회전 시 순서: 새 secret 배포 -> rolling restart -> 구 secret 폐기.
4. secret checksum(원문 아님)만 운영 로그에 남기고 원문 로그 출력 금지.

### 11.12 Compose/Cloudflared 참조 스켈레톤 (구현 기준선)

> 아래 스니펫은 `infra/docker/docker-compose.prod.yml` / `infra/docker/cloudflared/config.yml` 작성 시 반드시 충족해야 하는 최소 구조다.

```yaml
# infra/docker/docker-compose.prod.yml (요약)
services:
  web:
    image: ghcr.io/org/duel-web:${RELEASE_TAG}@${WEB_DIGEST}
    read_only: true
    user: "10001:10001"
    networks: [edge]
    healthcheck: { test: ["CMD", "wget", "-qO-", "http://localhost:3210/"], interval: 10s, timeout: 3s, retries: 5, start_period: 20s }
  api:
    image: ghcr.io/org/duel-api:${RELEASE_TAG}@${API_DIGEST}
    read_only: true
    user: "10001:10001"
    networks: [edge, core]
    healthcheck: { test: ["CMD", "wget", "-qO-", "http://localhost:18080/readyz"], interval: 10s, timeout: 3s, retries: 5, start_period: 20s }
  worker:
    image: ghcr.io/org/duel-worker:${RELEASE_TAG}@${WORKER_DIGEST}
    read_only: true
    user: "10001:10001"
    networks: [core]
  postgres:
    image: postgres:16.4@sha256:...
    networks: [core]
    volumes: [pg_data:/var/lib/postgresql/data]
  redis:
    image: redis:7.2@sha256:...
    command: ["redis-server", "--appendonly", "yes", "--maxmemory-policy", "noeviction"]
    networks: [core]
  cloudflared:
    image: cloudflare/cloudflared:2026.2.0@sha256:...
    command: ["tunnel", "--config", "/etc/cloudflared/config.yml", "run"]
    networks: [edge]
```

```yaml
# infra/docker/cloudflared/config.yml (요약)
ingress:
  - hostname: duel.example.com
    service: http://web:3210
    originRequest:
      connectTimeout: 10s
      tlsTimeout: 10s
      noTLSVerify: false
  - hostname: duel-api.example.com
    path: /healthz
    service: http://api:18080
  - hostname: duel-api.example.com
    path: /api/v1/admin/*
    service: http://api:18080
  - hostname: duel-api.example.com
    service: http://api:18080
  - service: http_status:404
```

검증 명령(배포 파이프라인 필수):
1. `docker compose -f infra/docker/docker-compose.yml -f infra/docker/docker-compose.prod.yml config`
2. `cloudflared tunnel ingress validate -f infra/docker/cloudflared/config.yml`
3. `curl -fsS https://duel-api.example.com/metrics`가 **실패**(미노출)해야 통과

---

### 11.13 Cloudflare Access 정책 상세(관리자 경로)

1. `/api/v1/admin/*`는 Access policy `duel-admin` 적용을 강제한다.
2. Access 조건:
   - 이메일 도메인 allowlist (`CF_ACCESS_REQUIRED_EMAIL_DOMAIN`)
   - MFA 완료
   - 최근 재인증 15분 이내
3. 서비스 토큰(자동화 봇) 사용 시 scope를 `/api/v1/admin/legal-*`로 제한하고 만료 30일.
4. Access 우회 방지를 위해 origin에서 `CF-Access-Jwt-Assertion` 검증 미통과 시 `403 FORBIDDEN`.
5. 정책 변경은 변경 요청서(`change_id`) 없이 수행 금지, 변경 후 24시간 내 감사로그 리뷰.

### 11.14 배포 승인/롤백 결정 매트릭스 (운영 고정)

| 체크 시점 | 실패 조건 | 즉시 조치 | 최대 허용 시간 |
|---|---|---|---|
| 마이그레이션 직후 | migration exit code != 0 | 배포 중단, 직전 이미지 유지 | 즉시 |
| api 갱신 직후 | `/readyz` 3회 연속 실패 | api 롤백, incident 생성 | 5분 |
| worker 갱신 직후 | `queue_active_jobs=0` + `waiting` 증가 지속 3분 | worker 롤백, consumer 상태 점검 | 5분 |
| smoke test | 8개 중 1개라도 실패 | 전체 릴리스 롤백 | 5분 |
| 배포 후 15분 | API 5xx > 3% 또는 auth refresh 실패율 > 10% | 전체 롤백 + P1/P2 분류 | 10분 |

결정 규칙:
1. 롤백 결정자는 Incident Commander(없으면 Tech Lead)로 단일화한다.
2. 롤백 실행 시 `release_id`, `rollback_to`, `reason`, `started_at`을 `docs/ops/deploy-log.md`에 즉시 기록한다.
3. 롤백 성공 후에도 동일 원인 재배포 금지(재발 방지 액션 등록 전까지).

### 11.15 네트워크 포트/노출 매트릭스 (운영 고정)

| 서비스 | 컨테이너 포트 | Host publish | 외부 접근 경로 | 비고 |
|---|---:|---|---|---|
| web | 3210 | 금지 | `duel.example.com` (cloudflared) | edge only |
| api | 18080 | 금지 | `duel-api.example.com` (cloudflared) | `/metrics` 미노출 |
| worker | n/a | 금지 | 없음 | 내부 queue consumer |
| postgres | 5432 | 금지 | 없음 | core only |
| redis | 6379 | 금지 | 없음 | core only |
| cloudflared | n/a | 선택(없음 권장) | 터널 outbound only | inbound listen 불필요 |

강제 규칙:
1. 운영 compose에서 `ports:` 사용은 `cloudflared`를 포함해 기본 금지한다.
2. 로컬 디버깅 목적 포트 publish가 필요하면 `docker-compose.override.local.yml`에서만 허용하고 git 추적 제외한다.
3. `api`는 `web`을 통한 간접 호출만 허용하지 않고, 공용 API 도메인(`duel-api`)을 별도로 유지한다(모바일/외부 클라이언트 대비).

### 11.16 Cloudflare Tunnel 운영 수용 기준

1. 터널 상태 확인: `cloudflared tunnel info`에서 `HEALTHY` 인스턴스 1개 이상.
2. 경로 검증:
   - `GET /healthz`는 200
   - `GET /metrics`는 외부에서 403 또는 404
   - 비정의 경로는 404(catch-all)
3. Access 검증:
   - 비인가 계정으로 `/api/v1/admin/*` 접근 시 403
   - 인가 계정 + MFA 완료 시 접근 허용
4. 인증서/토큰 수명:
   - tunnel token 만료 14일 전 경고 알람
   - Access service token 만료 7일 전 경고 알람

### 11.16.1 Cloudflare Tunnel 장애 우회 정책 (Break-glass)

원칙: 관리자 경로 보호(Access)는 유지한 채 가용성을 복구한다. 보안 완화를 통한 우회는 금지한다.

1. `cloudflared` 단절 10분 초과 시 우선 조치:
   - 동일 노드에서 `cloudflared` 재기동 1회
   - tunnel token 만료/권한 확인
   - Access 정책 변경 이력 확인(최근 1시간)
2. 20분 초과 시 `break_glass=true` 절차 허용(3.9 규칙 적용):
   - 임시 보조 tunnel 인스턴스 기동(동일 ingress, 동일 Access 정책)
   - 종료 목표 2시간 이내, 종료 후 즉시 보조 tunnel 제거
3. break-glass 실행/종료는 `incident_id`, `requested_by`, `approved_by`, `started_at`, `ended_at`를 운영 로그와 `docs/ops/deploy-log.md`에 기록한다.
4. break-glass 기간에도 `/api/v1/admin/*` Access 우회 금지(15.5 Do-Not-Ship 재확인).

### 11.17 배포 단계별 헬스 게이트/중단 조건 (신규)

운영 배포 자동화는 아래 단계를 순서대로 통과해야 하며, 한 단계라도 실패 시 즉시 중단/롤백한다.

1. Preflight
   - `docker compose config` 성공
   - `cloudflared tunnel ingress validate` 성공
   - `release-manifest` digest 검증 성공
2. Data gate
   - `api-migrate` exit code 0
   - migration 후 `select 1` + 핵심 인덱스 존재 검증 SQL 성공
3. API gate
   - `/readyz` 3회 연속 성공(간격 5초)
   - `/api/v1/healthz` latency p95 < 300ms(3분 윈도우)
4. Worker gate
   - queue consumer heartbeat 메트릭 2회 연속 수신
   - `queue_failed_jobs_total` 급증(분당 +10 초과) 없을 것
5. Web gate
   - synthetic 2개(홈, 매치 목록) 통과
6. Post gate(15분 관찰)
   - API 5xx <= 3%
   - refresh 실패율 <= 10%
   - queue lag p95 <= 300s

강제 규칙:
- 게이트 실패 시 자동 rollback + incident 생성(`severity=P1|P2` 규칙은 11.14 따름)
- 게이트 결과는 `docs/ops/deploy-log.md`에 `release_id`, `step`, `status`, `duration_ms`로 기록
- 수동 override 배포는 금지(응급 hotfix 포함)

### 11.18 Compose 실행 커맨드 매트릭스(환경별 고정)

| 환경 | 목적 | 표준 커맨드 | 금지 커맨드 |
|---|---|---|---|
| local-dev | NAS 데이터 계층만 기동 | `docker compose -f infra/docker/docker-compose.yml --profile data up -d` | `--profile app`(로컬 앱 중복 기동 금지) |
| local-dev teardown | 데이터 계층 종료 | `docker compose -f infra/docker/docker-compose.yml --profile data down` | `docker system prune` |
| staging/prod deploy | 전체 스택 배포 | `docker compose -f infra/docker/docker-compose.yml -f infra/docker/docker-compose.prod.yml --profile app --profile data --profile edge up -d --remove-orphans` | `up -d` 단독 실행(파일 누락) |
| migration | 단일 마이그레이션 실행 | `docker compose ... run --rm api-migrate` 또는 `pnpm db:migrate`(택1) | 두 경로 동시 실행 |
| rollback | 직전 release 복구 | `RELEASE_TAG=<prev> docker compose ... up -d --remove-orphans` | 컨테이너 개별 수동 교체 |

운영 규칙:
1. compose 실행 전 `docker compose ... config`를 항상 선행한다.
2. 운영 배포/롤백 커맨드는 `scripts/ops/deploy.sh`, `scripts/ops/rollback.sh` wrapper를 통해서만 실행한다.
3. 표준 커맨드 외 수동 실행이 필요한 경우 `incident_id` 또는 `change_id`를 배포 로그에 남겨야 한다.

### 11.19 Cloudflare Tunnel + Compose 장애 복구 토폴로지 (RTO 30분 목표)

장애 시나리오별 목표:
- `cloudflared` 단일 컨테이너 장애: 10분 내 자동 복구
- NAS 재부팅/노드 재시작: 30분 내 서비스 복구
- API 단일 컨테이너 장애: 5분 내 readiness 회복

복구 토폴로지 규칙:
1. `cloudflared`는 반드시 `restart: unless-stopped` + healthcheck를 설정하고, 3회 연속 실패 시 자동 재시작한다.
2. `api`/`worker`는 DB 준비 전 트래픽을 받지 않도록 `depends_on: condition: service_healthy`를 강제한다.
3. 장애 시 우선순위 복구 순서:
   - step1: `postgres` -> `redis`
   - step2: `api`
   - step3: `worker`
   - step4: `web`
   - step5: `cloudflared`
4. 복구 검증은 반드시 아래 6개를 통과해야 완료로 본다.
   - `api /readyz` 3회 연속 200
   - `web /` 3회 연속 200
   - queue active consumer >= 1
   - 외부 `/healthz` 접근 200
   - 외부 `/metrics` 접근 실패(403/404)
   - admin 경로 Access 정책 정상(비인가 403)
5. 복구 작업 로그는 `docs/ops/recovery-log.md`에 `incident_id`, `rto_minutes`, `failed_steps[]`, `rollback_used`를 남긴다.

운영 수용 기준:
- 월 1회 NAS 재기동 복구 드릴에서 RTO 30분 이내 달성
- 분기 1회 Tunnel 장애 주입 테스트에서 15분 이내 edge 경로 복구

## 12) 환경변수 목록 (.env.example)

### 12.0 환경파일 분리 규칙 (Hybrid 개발 필수)

- 로컬 개발: `.env.dev` (앱은 로컬, DB/Redis는 NAS 주소)
- NAS 운영: `.env.prod` (앱/DB/Redis 모두 compose 내부 서비스명)
- 공통 기본값: `env.runtime.example`

필수 강제:
1. `.env.dev`와 `.env.prod`를 혼용 금지
2. `.env.dev`에는 Cloudflare Tunnel 시크릿을 넣지 않음
3. `.env.prod`에는 개발용 host/IP(`192.168.*`, `localhost`) 사용 금지

```env
# Runtime
NODE_ENV=production
APP_TIMEZONE=Asia/Seoul
WEB_PORT=3210
API_PORT=18080
CORS_ORIGIN=https://duel.example.com
APP_BASE_URL=https://duel.example.com
API_BASE_URL=https://duel-api.example.com
REQUEST_TIMEOUT_MS=10000

# Database
# DEV(Hybrid): host를 NAS 주소로 설정 (예: 192.168.0.20)
# PROD(NAS full compose): host를 postgres/redis 서비스명 사용
DEV_NAS_DB_HOST=192.168.0.20
DEV_NAS_DB_PORT=5432
DEV_NAS_REDIS_HOST=192.168.0.20
DEV_NAS_REDIS_PORT=6379

DATABASE_URL=postgresql://duel_user:duel_pass@${DEV_NAS_DB_HOST}:${DEV_NAS_DB_PORT}/duel_feed
POSTGRES_DB=duel_feed
POSTGRES_USER=duel_user
POSTGRES_PASSWORD=change_me
DB_POOL_MAX_API=20
DB_POOL_MAX_WORKER=10

# Redis / Queue
REDIS_URL=redis://${DEV_NAS_REDIS_HOST}:${DEV_NAS_REDIS_PORT}
QUEUE_MATCH_EVAL=match-evaluation
QUEUE_MATCH_EVAL_DLQ=match-evaluation-dlq
QUEUE_REPORT_TRIAGE=report-triage
QUEUE_NOTIFICATION_DELIVERY=notification-delivery
QUEUE_PREFIX=duel
QUEUE_ENV_SUFFIX=dev
QUEUE_CONCURRENCY=5
QUEUE_MATCH_EVAL_ATTEMPTS=5
QUEUE_TRIAGE_ATTEMPTS=6
QUEUE_TRIAGE_CONCURRENCY=4
QUEUE_JOB_TIMEOUT_MS=45000
IDEMPOTENCY_TTL_HOURS=24
OPERATION_STATUS_TTL_DAYS=7
OAUTH_STATE_TTL_MINUTES=10
JWT_CLOCK_SKEW_SECONDS=60

# Auth
GOOGLE_CLIENT_ID=
GOOGLE_CLIENT_SECRET=
GOOGLE_CLIENT_SECRET_FILE=/run/secrets/google_client_secret
GOOGLE_CALLBACK_URL=https://duel-api.example.com/api/v1/auth/google/callback
JWT_ISSUER=duel-feed
JWT_AUDIENCE=duel-feed-web
JWT_ACCESS_SECRET=change_me_32_plus_chars
JWT_REFRESH_SECRET=change_me_32_plus_chars
JWT_ACCESS_SECRET_FILE=/run/secrets/jwt_access_secret
JWT_REFRESH_SECRET_FILE=/run/secrets/jwt_refresh_secret
INTERNAL_JWT_SECRET_FILE=/run/secrets/internal_jwt_secret
INTERNAL_JWT_AUDIENCE=duel-feed-internal
INTERNAL_JWT_EXPIRES=5m
JWT_ACCESS_EXPIRES=15m
JWT_REFRESH_EXPIRES=30d
REFRESH_COOKIE_NAME=duel_refresh
REFRESH_COOKIE_SECURE=true
REFRESH_COOKIE_SAMESITE=lax
MAX_ACTIVE_SESSIONS_PER_USER=5

# AI
AI_PROVIDER=openai
AI_MODEL=gpt-4o-mini
AI_API_KEY=
AI_API_KEY_FILE=/run/secrets/ai_api_key
AI_TIMEOUT_MS=30000
AI_MAX_RETRIES=2
AI_RESPONSE_SCHEMA_VERSION=1

# Moderation
REPORT_AUTO_LIMIT_THRESHOLD=3
REPORT_REVIEW_SLA_HOURS=72
COPYRIGHT_REVIEW_SLA_HOURS=24
REPORT_ABUSE_WINDOW_DAYS=7
REPORT_ABUSE_MAX_COUNT=20
REPORT_ABUSE_VALID_RATE_THRESHOLD=0.1
APPEAL_WINDOW_DAYS=7
APPEAL_REVIEW_SLA_HOURS=168
REPORT_ASSIGNMENT_CAPACITY_PER_MOD=50
REPORT_STALE_REVIEW_HOURS=12
MATCH_PUBLISH_FREEZE=false

# Rate Limit
RATE_LIMIT_WINDOW_SEC=60
RATE_LIMIT_MAX_REQUESTS=120
AUTH_RATE_LIMIT_PER_MIN=30
MATCH_CREATE_RATE_LIMIT_PER_MIN=6
VOTE_WRITE_RATE_LIMIT_PER_MIN=30
COMMENT_RATE_LIMIT_PER_SEC=3
COMMENT_RATE_LIMIT_PER_MIN=30
REPORT_WRITE_RATE_LIMIT_PER_MIN=10
ADMIN_WRITE_RATE_LIMIT_PER_MIN=30

# Observability
LOG_LEVEL=info
LOG_PRETTY=false
ENABLE_METRICS=true
METRICS_PORT=9464
OTEL_ENABLED=true
OTEL_EXPORTER_OTLP_ENDPOINT=
OTEL_TRACE_SAMPLING_RATIO=0.1
SENTRY_DSN=
ALERT_WEBHOOK_URL=
ALERT_ONCALL_SCHEDULE=ops-primary
NOTIFICATION_QUEUE_CONCURRENCY=10
NOTIFICATION_MAX_ATTEMPTS=8
NOTIFICATION_RETRY_BASE_MS=5000

# Backup
BACKUP_CRON=0 3 * * *
BACKUP_RETENTION_DAYS=14
BACKUP_S3_ENDPOINT=
BACKUP_S3_BUCKET=
BACKUP_S3_ACCESS_KEY=
BACKUP_S3_SECRET_KEY=
BACKUP_ENCRYPTION_KEY_FILE=/run/secrets/backup_encryption_key
POSTGRES_WAL_ARCHIVE_ENABLED=true
POSTGRES_WAL_ARCHIVE_PATH=/backup/wal

# Cloudflare Tunnel / Access
CF_TUNNEL_TOKEN=
CF_TUNNEL_TOKEN_FILE=/run/secrets/cf_tunnel_token
CF_TUNNEL_METRICS=0.0.0.0:9090
CF_ACCESS_AUD=duel-admin
CF_TEAM_DOMAIN=
CF_ACCESS_REQUIRED_EMAIL_DOMAIN=example.com

# Security / Compliance
PRIVACY_OFFICER_USER_IDS=
AUDIT_LOG_RETENTION_DAYS=365
LEGAL_REQUEST_RETENTION_DAYS=365
LEGAL_HOLD_DEFAULT_DAYS=365
IDEMPOTENCY_RETENTION_HOURS=24
DUAL_CONTROL_REQUIRED=true
APPROVAL_TOKEN_TTL_MINUTES=30
APPROVAL_TOKEN_HASH_ALGO=sha256

# API/Cursor Security
CURSOR_SIGNING_SECRET=change_me_32_plus_chars
CURSOR_SIGNING_SECRET_FILE=/run/secrets/cursor_signing_secret
IDEMPOTENCY_HASH_CANONICALIZATION=rfc8785

# Cloudflare Origin Hardening
CF_ORIGIN_SERVER_NAME=duel-api.example.com
CF_MATCH_SNI_TO_HOST=true
CF_NO_TLS_VERIFY=false
```

필수값 누락 시 앱 기동 실패(zod env schema 강제).

환경변수 검증 규칙(강제):
1. `JWT_ACCESS_SECRET`, `JWT_REFRESH_SECRET` 길이 32자 미만이면 부팅 실패.
2. URL 변수(`APP_BASE_URL`, `API_BASE_URL`, `GOOGLE_CALLBACK_URL`)는 `https://`만 허용(개발 모드 제외).
3. `CORS_ORIGIN` 다중값은 콤마 구분, 각 origin 정규화 후 allowlist에 저장.
4. `QUEUE_CONCURRENCY`는 1..20 범위, 범위 외 값은 부팅 실패.
5. `QUEUE_ENV_SUFFIX`는 `dev|stg|prod`만 허용하며 `NODE_ENV=production`이면 반드시 `prod`여야 한다.
6. `REPORT_AUTO_LIMIT_THRESHOLD`는 2..10 범위, 운영 기본값 3.

필수/선택 분류(프로파일별):
- `.env.dev` 필수(기동 차단): `DATABASE_URL`, `REDIS_URL`, `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `JWT_ACCESS_SECRET`, `JWT_REFRESH_SECRET`, `CURSOR_SIGNING_SECRET`, `AI_API_KEY`
- `.env.prod` 필수(기동 차단): 위 항목 + `JWT_*_SECRET_FILE`, `CURSOR_SIGNING_SECRET_FILE`, `CF_TUNNEL_TOKEN_FILE`(또는 동등한 secret manager 참조)
- 선택(기본값 허용): `SENTRY_DSN`, `ALERT_WEBHOOK_URL`, `BACKUP_S3_*`
- 민감정보는 `.env` 평문 커밋 금지, 배포 환경에서는 Docker secret 또는 외부 secret manager로 주입

환경변수 운영 정책:
1. `_FILE` 변수가 존재하면 원본 변수보다 우선한다(둘 다 있을 때 `_FILE` 우선, 원본은 무시).
2. 프로덕션에서 `NODE_ENV!=production`이면 부팅 실패.
3. `AI_PROVIDER`는 `openai|anthropic|mock`만 허용하고 `mock`은 `NODE_ENV=production`에서 금지.
4. `PRIVACY_OFFICER_USER_IDS`는 쉼표 구분 UUID 목록이어야 하며, ADMIN 승격과 별도로 검증한다.
5. `BACKUP_*` 설정 누락 시 로컬 백업만 허용하고 원격 백업 비활성 상태를 startup log에 `warn`으로 남긴다.

### 12.0.1 서비스별 필수 환경변수 매트릭스(기동 차단 기준)

| 서비스 | 필수 변수(요약) | 누락 시 동작 |
|---|---|---|
| `web` | `NODE_ENV`, `WEB_PORT`, `API_BASE_URL`, `APP_BASE_URL`, `CORS_ORIGIN` | 부팅 실패 |
| `api` | `DATABASE_URL`, `REDIS_URL`, `GOOGLE_CLIENT_ID`, `GOOGLE_CALLBACK_URL`, `JWT_*`, `CURSOR_SIGNING_SECRET(_FILE)` | 부팅 실패 |
| `worker` | `DATABASE_URL`, `REDIS_URL`, `AI_PROVIDER`, `AI_API_KEY(_FILE)`, `INTERNAL_JWT_SECRET_FILE`, `QUEUE_PREFIX` | 부팅 실패 |
| `cloudflared` | `CF_TUNNEL_TOKEN(_FILE)`, `CF_TEAM_DOMAIN`, ingress config | 컨테이너 exit |

강제 규칙:
1. `api`와 `worker`는 동일 `QUEUE_PREFIX`, `QUEUE_ENV_SUFFIX`를 사용해야 하며 불일치 시 둘 다 부팅 실패.
2. `_FILE`과 평문 변수가 모두 비어 있으면 즉시 실패하고, 어떤 경우에도 빈 문자열을 기본값으로 대체하지 않는다.
3. 서비스 시작 로그에 `validated_env_profile=dev|prod`, `missing_keys_count`, `secret_source=file|env`를 남긴다(원문 값 노출 금지).

### 12.1 환경 프로파일별 허용/금지 매트릭스 (구현 고정)

| 변수 | `.env.dev`(Hybrid) | `.env.prod`(NAS) | 검증 규칙 |
|---|---|---|---|
| `DATABASE_URL` | `@NAS_IP:5432` 필수 | `@postgres:5432` 필수 | `localhost`/`127.0.0.1` 금지(운영) |
| `REDIS_URL` | `@NAS_IP:6379` 필수 | `@redis:6379` 필수 | `redis://` 스킴만 허용 |
| `CF_TUNNEL_TOKEN(_FILE)` | 금지 | 필수 | dev에 존재하면 부팅 실패 |
| `AI_PROVIDER=mock` | 허용 | 금지 | prod에서 발견 시 부팅 실패 |
| `APP_BASE_URL/API_BASE_URL` | `https://*.dev` 권장 | `https://duel*.example.com` 필수 | 운영은 HTTPS 강제 |
| `JWT_*_SECRET_FILE` | 선택 | 필수 | prod에서 `_FILE` 누락 시 부팅 실패 |

추가 강제 규칙:
1. `.env.dev`에서 `POSTGRES_PASSWORD`, `JWT_*_SECRET` 같은 민감키가 기본값(`change_me`)인 상태로는 앱 실행 금지.
2. `.env.prod`에는 `DEV_NAS_*` 변수를 두지 않는다(존재 시 CI 실패).
3. `env.runtime.example`는 기본 키 목록만 유지하고 값은 비워둔다(실제 값 금지).

### 12.2 실제 파일 산출 규격 (.env.example 분리본)

문서 선언만으로 끝내지 않고, 아래 파일을 실제 저장소에 생성해야 환경 드리프트를 방지할 수 있다.

필수 파일:
1. `env/.env.dev.example`
2. `env/.env.prod.example`
3. `env/.env.runtime.example`

생성 규칙:
- `*.example`에는 실제 secret 값 금지(빈 값 또는 `__REQUIRED__`만 허용)
- 파일별 헤더에 용도/적용 환경/최종 수정일 포함
- `pnpm env:validate --profile dev|prod` 스크립트로 각각 검증 가능해야 함

CI 강제:
1. `env/*.example` 변경 PR은 `docs/PLAN.md` 12장 변경 여부를 검사한다(양방향 동기화).
2. `env drift` 검사에서 누락 키 또는 초과 키가 발견되면 merge 차단.
3. `NODE_ENV=production` 검증은 `.env.prod.example` 기준으로 수행한다.

---

## 13) 관측성 / 백업복구 / 운영 런북

### 13.1 로그

필수 필드: `ts, level, service, env, trace_id, request_id, user_id, route, method, status, latency_ms, error_code`

금지 로그: OAuth token, refresh cookie 원문, 이메일 전체 원문

### 13.1.1 분산 추적(Tracing) 최소 스펙

- 추적 규격: OpenTelemetry, trace context는 W3C `traceparent` 사용
- API는 inbound `traceparent`를 신뢰하되 길이/형식 검증 실패 시 새 trace 생성
- 서비스별 span 필수 속성:
  - `service.name`, `http.route`, `user.id`(있을 때), `db.statement.name`(raw query 금지), `queue.job.id`
- 샘플링 정책: 기본 10%, 오류(span status error) 100%
- `request_id`와 `trace_id`는 로그/메트릭/감사로그에 동일 값으로 상호 참조 가능해야 한다.

### 13.2 메트릭

- `http_requests_total{service,route,status}`
- `http_request_duration_ms_bucket{service,route}`
- `queue_waiting_jobs{queue}`
- `queue_active_jobs{queue}`
- `queue_failed_jobs_total{queue,reason}`
- `queue_dlq_jobs{queue}`
- `ai_eval_duration_ms`
- `ai_eval_total`
- `ai_eval_fail_total{reason}`
- `db_pool_in_use`
- `report_open_total{type}`
- `appeal_open_total`
- `appeal_sla_breach_risk_total`
- `report_assignment_latency_ms`
- `report_assignment_sla_breach_total`
- `security_events_total{type}` (`refresh_token_reused`, `admin_precondition_missing`, `oauth_state_invalid`, `approval_token_reused`, `self_approval_blocked`)
- `admin_dual_control_pending_total`
- `admin_dual_control_expired_total`

메트릭 라벨 강제:
1. 고카디널리티 값(user_id, raw path, request body)은 라벨 금지.
2. `route`는 템플릿(`/matches/:id`)만 허용, 원본 URL 금지.
3. 큐 메트릭은 `queue` 라벨 값을 `match-evaluation|match-evaluation-dlq`로 제한.

### 13.3 알람

- API 5xx 5분 평균 > 3%
- `queue_waiting_jobs > 100` 10분 지속
- `ai_eval_fail_total/ai_eval_total > 20%` (15분)
- Postgres volume > 80%
- Refresh 실패율 > 10%(10분)
- 저작권 신고 SLA 위반 예상(남은 시간 < 2시간)
- appeal SLA 위반 예상(남은 시간 < 12시간)
- 신고 자동할당 SLA 위반(`report_assignment_sla_breach_total` 15분 5건 이상)

알람 심각도/경로:
- P1: API 전체 장애, DB 접속 불가, 인증 전면 실패 → 즉시 전화 + 메신저
- P2: AI 실패율 급등, 신고 SLA 임박, queue 적체 → 메신저 + 15분 내 ack
- P3: 디스크 사용량 경고, 단일 endpoint 에러율 증가 → 티켓 자동 생성

PromQL 기준식(초안, 구현 시 그대로 사용):
- API 5xx 비율(5m):
  - `sum(rate(http_requests_total{status=~"5.."}[5m])) / sum(rate(http_requests_total[5m])) > 0.03`
- Queue 적체(10m):
  - `max_over_time(queue_waiting_jobs{queue="match-evaluation"}[10m]) > 100`
- AI 실패율(15m):
  - `sum(increase(ai_eval_fail_total[15m])) / clamp_min(sum(increase(ai_eval_total[15m])), 1) > 0.2`
- Refresh 실패율(10m):
  - `sum(rate(auth_refresh_fail_total[10m])) / clamp_min(sum(rate(auth_refresh_total[10m])),1) > 0.1`

알람 운영 규칙:
1. 동일 rule 재발화 억제를 위해 `for` 조건 최소 5분 적용(P1 제외).
2. P1 알람은 auto-resolve 금지(사람이 종료).
3. 모든 알람 이벤트에 `runbook_url`, `service`, `severity`, `owner` 라벨 필수.
4. SLO burn-rate 다중 윈도우 알람을 사용한다(권장: 5m/1h, 30m/6h).
   - page 조건(예: 가용성 SLO): `burn_rate_5m > 14 and burn_rate_1h > 14`
   - ticket 조건: `burn_rate_30m > 3 and burn_rate_6h > 3`
5. 알람 억제(silence)는 최대 2시간, 사유와 요청자 기록 필수.
6. 알람 해제 전 체크리스트: (a) 원인 제거 확인 (b) 지표 정상화 10분 지속 (c) 재발 방지 액션 등록.

### 13.3.1 합성 모니터링(Synthetic) 기준

외부 사용자 관점 장애를 조기 탐지하기 위해 1분 주기 synthetic check를 운영한다.

필수 시나리오:
1. `GET https://duel.example.com/` 200 + TTFB < 1.5s
2. `GET https://duel-api.example.com/healthz` 200
3. 비인가 상태에서 `GET https://duel-api.example.com/api/v1/admin/reports`는 401/403
4. `GET https://duel-api.example.com/metrics`는 외부에서 403/404

알람 규칙:
- 동일 시나리오 3회 연속 실패 시 P2
- 10분 내 6회 이상 실패 시 P1
- synthetic 실패는 API 내부 메트릭 정상이어도 알람 억제 금지(엣지/터널 장애 탐지 목적)

### 13.3.2 알람 대응 SLA/에스컬레이션 체계 (고정)

| severity | Ack 목표 | 완화 시작 목표 | 에스컬레이션 |
|---|---:|---:|---|
| P1 | 5분 | 10분 | 5분 미ack 시 2차 호출(전화), 10분 미ack 시 Incident Commander 자동 지정 |
| P2 | 15분 | 30분 | 15분 미ack 시 on-call 백업 인원 호출 |
| P3 | 4시간 | 영업일 내 | 미처리 24시간 경과 시 티켓 우선순위 자동 상향 |

규칙:
1. 모든 알람은 `ack_by`, `ack_at`, `mitigation_started_at`, `resolved_at`를 남긴다.
2. Ack 후 30분 동안 완화 진행 로그가 없으면 자동 재알람한다.
3. P1/P2는 종료 시 runbook 단계 체크리스트(완화/원인/재발방지) 누락이 있으면 `resolved` 처리 금지.

### 13.4 백업/복구

- Postgres: 03:00 KST `pg_dump -Fc` 일 1회 + SHA256 체크섬 파일 동시 생성
- Redis: AOF + 일 1회 snapshot
- 보관: 14일
- 주 1회 staging 복구 리허설(덤프+체크섬 검증 포함)
- 백업 파일 암호화: 저장 전 AES-256(server-side 또는 age/gpg), 키 로테이션 180일

복구 절차:
1. maintenance mode on(쓰기 차단)
2. 백업 restore
3. migration version 검증
4. unique/state 무결성 점검
5. smoke test
6. maintenance mode off

RTO/RPO:
- RTO <= 60분
- RPO <= 24시간

PITR(Point-in-Time Recovery) 규칙:
1. `POSTGRES_WAL_ARCHIVE_ENABLED=true`일 때 WAL archive 업로드 지연 p95는 60초 이내를 유지한다.
2. PITR 리허설은 월 1회 수행하고, 임의 시점(T-6h, T-1h) 복구를 모두 검증한다.
3. PITR 복구 시점은 incident 시작 5분 전을 기본값으로 하고, 최종 시점 선택 근거를 `incident_id`와 함께 기록한다.
4. WAL 누락 구간이 감지되면 즉시 P1로 상향하고, 최근 정합 백업 시점으로 강등 복구 절차를 수행한다.

### 13.5 운영 런북 (핵심)

사건별 즉시 조치(First 15 minutes):
- **AI 장애**: provider 상태 확인 → worker concurrency 1로 축소 → `evaluation_failed` 급증 여부 확인 → backlog 공지
- **DB pool 고갈**: slow query 상위 5개 확인 → 인덱스/풀 설정 점검 → 읽기 API rate-limit 임시 강화
- **신고 폭주**: 모더레이터 on-call 호출 + 임시 신고 rate-limit 적용 + 우선순위 큐(저작권) 선처리
- **refresh token 재사용 탐지**: 사용자 전체 세션 revoke + 보안 이벤트 발행 + 계정 소유자 알림
- **Cloudflare Tunnel 다운**: `cloudflared` 재시작 -> 터널 상태 API 확인 -> DNS/Access 정책 확인 -> 10분 내 복구 실패 시 임시 점검 공지
- **법적 요청 SLA 임박**: `legal_requests.due_at < now()+2h` 항목 우선 처리, privacy_officer 호출, 처리 타임라인 기록

Sev 공통 절차:
1. Incident 선언 + `incident_id` 발급
2. 영향 범위/시작시각 기록(UTC)
3. 10분 내 1차 브로드캐스트(내부 채널)
4. 완화조치 우선, 근본원인 분석은 서비스 안정화 후
5. 종료 후 24시간 내 RCA 문서화(재발방지 액션/담당/기한 포함)

### 13.6 운영 체크리스트(배포 당일)

1. 배포 시작 전
   - [ ] DB 백업 최신본 생성 시각이 24시간 이내인지 확인
   - [ ] Open incidents(Sev1~2) 0건 확인
   - [ ] 롤백 이미지 태그 확보
2. 배포 직후 15분
   - [ ] `/readyz` 200 확인(3회 연속)
   - [ ] 로그인/생성/투표/신고 스모크 4개 성공
   - [ ] 5xx 비율 1% 미만 확인
3. 배포 후 24시간
   - [ ] AI 실패율, 신고 SLA, refresh 실패율 추세 비교
   - [ ] 이상치 발생 시 hotfix 또는 롤백 결정 로그 남김


### 13.7 운영 드릴(훈련) 주기/합격 기준

- 월 1회: `AI provider 장애` 모의훈련(큐 backlog 완화 + 사용자 공지 드릴 포함)
- 월 1회: `DB 복구` 모의훈련(RTO 측정 필수)
- 분기 1회: `Cloudflare Tunnel 단절` 모의훈련(우회 공지/복구)

합격 기준:
1. 탐지 -> 1차 공지까지 10분 이내
2. runbook 단계 누락 0건
3. 훈련 로그(`docs/ops/drill-log/YYYY-MM.md`)에 `incident_id`, `start_at`, `end_at`, `lessons_learned` 기록

### 13.8 운영 런북 책임 분리 (RACI)

| 시나리오 | Responsible | Accountable | Consulted | Informed |
|---|---|---|---|---|
| AI provider 장애 | Backend on-call | Tech Lead | Product | Moderator/Admin |
| DB 장애/복구 | Infra on-call | Tech Lead | Backend | Product/Admin |
| 신고 폭주 | Moderator on-call | Trust&Safety Lead | Backend | Product |
| 개인정보/법적 요청 | Privacy Officer(Admin) | Admin Lead | Legal | Tech Lead/Product |

공통 규칙:
1. Sev1은 10분 내 Incident Commander 지정 필수.
2. 조치 로그는 `incident_id`를 포함해 `moderation_actions.metadata` 또는 운영 로그에 남긴다.
3. 종료 후 RCA 액션 아이템은 반드시 `owner + due_date + verification` 3요소를 가진다.

### 13.9 백업/복구 수용 기준 (운영 AC)

- BR-01: 최근 7일 내 복구 리허설 1회 이상 성공(증적: 로그 + 체크섬 검증 리포트)
- BR-02: 임의 시점 복구에서 `users/matches/moderation_actions` row count 오차 0%
- BR-03: 복구 완료 후 15분 내 smoke test 8개 전부 통과
- BR-04: 복구 작업 전체 소요시간 60분 이하(RTO)
- BR-05: 백업 시점 대비 데이터 손실 24시간 이하(RPO)

실패 처리:
1. BR-01~BR-05 중 1개라도 실패하면 release gate 즉시 fail.
2. 실패 원인은 24시간 내 RCA에 등록하고, 다음 배포 전 재리허설 성공 증적이 있어야 한다.

### 13.10 백업 복구 실행 커맨드(예시)

- 백업: `pg_dump -Fc -f /backup/duel_$(date +%F).dump $DATABASE_URL`
- 복구: `pg_restore --clean --if-exists -d $DATABASE_URL /backup/duel_YYYY-MM-DD.dump`
- 복구 검증 SQL:
  - `select count(*) from users;`
  - `select count(*) from matches where status='evaluated';`
  - `select count(*) from moderation_actions;`

커맨드는 운영 환경에 맞게 wrapper script(`scripts/ops/*.sh`)로 고정하고 수동 실행 금지.


### 13.11 대시보드 최소 구성(필수)

운영 대시보드는 아래 5개 패널을 기본 포함해야 하며, 누락 시 Release Gate 실패로 간주한다.

1. API 성공률/지연(p50/p95/p99)
2. Queue 상태(waiting/active/failed/DLQ)
3. AI 평가 성공률 및 실패 코드 분포
4. 신고 처리 SLA(일반/저작권) 잔여 시간
5. 인증 보안 이벤트(refresh 재사용, 계정 정지/복구)

대시보드 정의 파일은 `docs/observability/dashboard-minimum.json`에 버전 관리한다.

### 13.12 운영 커맨드 북(표준화)

- 아래 커맨드는 `scripts/ops/*` wrapper로만 실행하며, 직접 ad-hoc 명령 실행을 금지한다.
- 모든 실행은 `incident_id` 또는 `change_id`를 인자로 남긴다.

| 작업 | 표준 커맨드 | 성공 기준 |
|---|---|---|
| 배포 스모크 | `scripts/ops/deploy-smoke.sh --release <id>` | 8개 스모크 전부 통과 |
| DLQ 리플레이 | `scripts/ops/queue-replay.sh --queue match-evaluation-dlq --limit 10 --reason "..."` | 실패율 < 20%, skip 사유 로깅 |
| 백업 검증 | `scripts/ops/backup-verify.sh --date YYYY-MM-DD` | checksum 일치 + 복구 SQL 통과 |
| 법적요청 SLA 점검 | `scripts/ops/legal-sla-check.sh` | `due_at < now()+2h` 항목 0 또는 알림 발송 |

### 13.13 백업 복구 검증 SQL/판정 기준 고정 (신규)

복구 리허설/실복구 시 아래 검증을 모두 통과해야 `restore_success=true`로 판정한다.

1. 데이터 건수 검증(허용 오차 0%):
   - `users`, `matches`, `votes`, `comments`, `reports`, `moderation_actions`
2. 상태 무결성 검증:
   - `matches.status='evaluated'`이면 `ai_result is not null`
   - `reports.status in ('dismissed','action_taken','escalated')`이면 `resolved_at is not null`
   - `users.status='deleted'`이면 `display_name like 'deleted-user-%'`
3. 인덱스/트리거 검증:
   - 7.11 필수 인덱스/트리거 존재 여부 확인
4. 애플리케이션 정합성 검증:
   - smoke 8종 통과
   - `/operations/:id` 조회 정상
5. 성능 기준(복구 직후 10분 관찰):
   - API 5xx < 1%
   - DB pool saturation < 90%

실패 규칙:
- 항목 1~4 중 1개라도 실패하면 복구 실패(`restore_success=false`)로 기록
- 실패 시 `maintenance mode off` 금지, 원인 분석 후 재복구 수행
- 결과 리포트는 `artifacts/backup-restore-report.md`에 표준 포맷으로 저장

---

### 13.14 로그 마스킹/개인정보 누출 방지 검증 게이트 (신규)

목표: P0/P1 데이터가 로그/에러 응답으로 유출되지 않음을 배포 전에 자동 검증한다.

검증 대상:
- 애플리케이션 로그(stdout/json-file)
- 에러 응답 payload(`4xx/5xx`)
- 감사로그 metadata

차단 규칙:
1. 아래 패턴이 로그/응답에서 1건이라도 탐지되면 release-gate 즉시 실패.
   - OAuth code/verifier 원문
   - refresh token/JWT 원문 (`eyJ` prefix + 3-segment)
   - 이메일 원문(local-part 전체)
   - `Authorization: Bearer` 원문 헤더값
2. 탐지 도구:
   - `scripts/security/log-redaction-check.sh`
   - `gitleaks` 결과와 별도 집계
3. 증적 파일:
   - `artifacts/log-redaction-report.json` (`checked_lines`, `violations`, `top_patterns`)
4. 예외 승인 금지(blocker).

운영 규칙:
- 주 1회 운영 로그 샘플 10만 라인 재검사
- 위반 발생 시 24시간 내 핫픽스 + incident 등록(P1)

## 14) 테스트 전략 + 수용 기준(AC)

### 14.1 테스트 레벨

- Unit: validator/service/state machine
- Integration: API + Postgres + Redis + Queue
- Contract: OpenAPI 기반 요청/응답 스키마 검증(Dredd/Schemathesis 등)
- E2E: 로그인~신고판정 주요 플로우

### 14.2 커버리지 목표

- line >= 70%
- critical branch >= 90% (`daily limit`, `vote unique`, `state transitions`, `auth rotation`)

### 14.3 필수 E2E

1. OAuth 로그인 후 `/me` 200
2. CREATOR 당일 2회 생성 시 409
3. 동일 사용자 중복 투표 409
4. AI 일시 장애 후 재시도 성공 → `evaluated`
5. AI 최종 실패 → `evaluation_failed` + error code
6. 신고 3건 → 자동 `limited`/`hidden_by_report`
7. MODERATOR 판정 시 `moderation_actions` append 검증
8. refresh rotation 후 이전 refresh 토큰 재사용 401
9. 동일 `Idempotency-Key` 동일 payload 재호출 시 201 재응답(중복 생성 없음)
10. `deleted` comment 재삭제 시 409/무시 정책 일관성 검증
11. 2인 통제 액션(`user_delete`, `legal resolve`)에서 self-approval 차단 + 승인 토큰 만료/재사용 401 검증

### 14.4 성능/회귀 테스트

- k6 smoke: 10분 50 RPS, 5xx < 1%
- k6 peak: 5분 100 RPS, p95 읽기/쓰기 기준 충족
- soak: 2시간 30 RPS에서 메모리 누수(프로세스 RSS 증가율 시간당 < 10%) 확인
- 마이그레이션 회귀: 이전 버전 백업에서 최신 스키마까지 업그레이드 성공
- Contract negative test: 필수 필드 누락/enum 오입력/잘못된 cursor에 대해 정의된 에러코드(`VALIDATION_ERROR`) 고정 검증
- Internal API auth test: 사용자 JWT로 `/internal/*` 접근 시 `401`, 서비스 JWT(aud 불일치) 시 `401`, 정상 서비스 JWT만 `200`
- Idempotency replay test: 최초 `201|202`와 replay 응답 status/body/header가 byte-level 동등함을 검증
- Cursor stability test: 동일 cursor 3회 재호출 시 결과 id 집합 동일 + 누락/중복 0

### 14.5 테스트 데이터/격리 규칙

- Integration/E2E는 매 테스트 케이스마다 트랜잭션 롤백 또는 테스트 DB 재생성 중 하나를 반드시 사용한다.
- Redis 큐 테스트는 고정 `QUEUE_PREFIX=test-${CI_RUN_ID}`를 사용해 병렬 실행 간 충돌을 방지한다.
- 시간 의존 테스트(일일 제한/SLA)는 fake clock(UTC/KST 변환 포함)으로 재현한다.

### 14.6 수용 기준(AC) 매핑

| AC | 설명 | 연결 FR/NFR | 필수 증적 |
|---|---|---|---|
| AC-01 | OAuth 로그인/세션 회전 성공 | FR-01, FR-11 | E2E 로그 + auth_sessions revoke 검증 쿼리 |
| AC-02 | 캐릭터 생성/수정 권한 검증 | FR-02, 3장 RBAC | owner/non-owner 케이스 API 테스트 |
| AC-03 | 매치 생성 일일 제한 + 멱등키 충돌 처리 | FR-03, FR-11 | 409 `DAILY_LIMIT_EXCEEDED` + 409 `IDEMPOTENCY_CONFLICT` |
| AC-04 | 투표 상태/중복 제약 검증 | FR-04 | unique 제약 위반 테스트 + 상태 전이 테스트 |
| AC-05 | 댓글 soft delete + 신고 임계 자동 hide | FR-05, FR-07 | comment 상태 전이 및 조회 제외 검증 |
| AC-06 | AI 평가 성공/실패/재평가 상태 전이 | FR-06, 9장 Queue | worker integration test + DLQ 테스트 |
| AC-07 | 신고 리뷰/조치 감사로그 append-only | FR-07, FR-08, FR-13 | moderation_actions insert-only 검증 |
| AC-08 | `/healthz` `/readyz` `/metrics` 운영 기준 충족 | FR-09, NFR 5.2 | smoke + 내부망 차단 검증 |
| AC-09 | 관리자 검색 필터(status/date/targetType) 정확성 | FR-10 | admin list query snapshot |
| AC-10 | 보안/법적 체크리스트 전부 체크 + Runbook 검증 | 13장, 15장 | 체크리스트 서명 + 리허설 로그 |
| AC-11 | 신고 판정/계정 조치 시 outbox 알림 이벤트 생성/재시도 | FR-21, 7장 notification_events | integration test + retry 로그 |
| AC-12 | privacy_officer 권한 게이트 동작(일반 ADMIN 차단) | 3.3.1, NFR 5.6 | 권한 테스트 + 감사로그 |
| AC-13 | 이의제기 7일 윈도우/1회 제한/자동 escalated 전이 검증 | FR-22, 10장 | integration + e2e(윈도우 만료/중복 제출) |
| AC-14 | 202 비동기 응답 작업은 `/operations/:id`에서 상태 재현 가능(queued→running→succeeded/failed) | 8장, 9장 | integration test + operation audit 로그 |
| AC-15 | 신고 자동/수동 할당이 `report_assignments` append-only로 남고, 담당자 용량(50건) 초과 시 409 차단 | FR-25, 10.1 | integration test(자동할당) + admin assign API 테스트 |
| AC-16 | 내부 worker 콜백 API는 `SYSTEM_WORKER` 토큰만 허용하고 사용자 토큰 접근을 차단 | 3장, 8장 Internal API, 9.13 | auth integration test(401/403) + operation 상태 동기화 검증 |
| AC-17 | 저작권 SLA(24시간) 위반 시 `MATCH_PUBLISH_FREEZE`가 자동 활성화되고 알람(P1) 발화 | 10장 SLA breach, 13.3 | 시뮬레이션 테스트 + 알람 이벤트 로그 |
| AC-18 | 신고 자동할당 p95 10분 이내, 30분 초과 건이 15분 5건 이상일 때 P2 알람 발화 | FR-26, 10.1, 13.2~13.3 | triage 부하 테스트 + 알람 규칙 검증 |

### 14.7 테스트 출구 기준(Release Blocking)

- 필수: Unit/Integration/E2E 파이프라인 모두 green
- 필수: flaky 테스트 최근 20회 기준 실패율 < 2%
- 필수: OpenAPI contract test 실패 0건
- 필수: 보안 스캔(SCA/secret scan) High 이상 0건
- 조건부: 외부 provider 장애로 인한 실패는 mock 재실행으로 1회 재검증 가능

증적 산출물:
- `artifacts/test-report.xml`
- `artifacts/k6-summary.json`
- `artifacts/security-scan.sarif`
- `artifacts/openapi-diff.txt`

### 14.8 CI 파이프라인 최소 단계(강제)

1. `lint + typecheck`
2. `unit`
3. `integration`(postgres/redis ephemeral)
4. `contract`(openapi + schemathesis)
5. `e2e`(mock oauth + real db/redis)
6. `security`(SCA + secret scan + image scan)
7. `build + sbom`

병합 차단 규칙:
- 단계 1~7 중 하나라도 실패하면 main merge 금지.
- `schema.prisma`, `docs/openapi/v1.yaml`, `packages/types/*` 중 2개 이상 변경 시 `contract` 단계 skip 금지.
- `infra/docker/*` 변경 PR은 `deploy-smoke` job(컨테이너 실제 기동) 필수.

---

### 14.9 테스트 케이스 우선순위 매트릭스

| 우선순위 | 범위 | 최소 케이스 수 | 실패 시 조치 |
|---|---|---:|---|
| P0 | 인증/세션회전, 투표 unique, 상태전이, 신고 자동제한 | 20 | main merge 차단 + 핫픽스 우선 |
| P1 | 관리자 액션, 법적요청, outbox 재시도 | 15 | 릴리스 보류, 48시간 내 수정 |
| P2 | 검색/목록/커서 안정성, 관측성 엔드포인트 | 10 | 다음 스프린트 이월 가능(단, 회귀표시 필수) |

규칙:
1. P0 시나리오는 E2E + integration 이중 커버리지 필수.
2. `INVALID_STATE_TRANSITION`, `IDEMPOTENCY_CONFLICT`, `REFRESH_TOKEN_REUSED`는 회귀 세트에 상시 포함한다.
3. flaky 판정은 최근 20회 중 동일 케이스 2회 이상 비결정 실패 시 적용한다.


### 14.9.1 테스트 데이터 시드 고정 규약

반복 가능한 테스트를 위해 시드 데이터셋 버전을 고정한다.

- 시드 파일: `tests/fixtures/seed.v1.sql`
- 필수 시드 엔터티:
  - 사용자 8명(`USER` 4, `CREATOR` 1, `MODERATOR` 2, `ADMIN` 1)
  - 캐릭터 12개(공개 8, 제한 2, hidden 2)
  - 매치 10개(status 분포 포함)
  - 신고 20개(open/in_review/terminal 분포 포함)
- 시드 버전 변경 시 `SEED_VERSION`을 올리고 회귀 테스트 snapshot을 재생성한다.

강제 규칙:
1. CI integration/e2e는 항상 동일 `SEED_VERSION`으로 실행한다.
2. 시드 변경 PR은 영향받는 AC 목록(14.6) 업데이트를 포함해야 한다.
3. 시드 데이터로 재현 불가한 버그는 regression test로 승격할 수 없다(재현성 미달).

### 14.10 RBAC 회귀 테스트 매트릭스 (필수)

권한 누락/과다 허용 회귀를 막기 위해 role x endpoint 매트릭스 테스트를 고정한다.

필수 케이스(최소 24개):
1. `USER`가 `POST /matches` 호출 시 403
2. `CREATOR`가 본인 매치 publish 200, 타인 매치 publish 403
3. `MODERATOR`가 `PATCH /admin/users/:id/status` 호출 시 403
4. `ADMIN(is_privacy_officer=false)`가 legal detail 조회 시 403
5. `ADMIN(is_privacy_officer=true)`가 legal detail 조회 시 200
6. `deleted` 상태 사용자가 `/me` 외 endpoint 접근 시 401
7. `SYSTEM_WORKER` 토큰으로 사용자 endpoint 접근 시 403
8. 사용자 JWT로 `/internal/*` 접근 시 401

검증 규칙:
- 각 케이스는 `expected_status`, `expected_error_code`를 모두 검증한다.
- 권한 테스트는 API unit이 아닌 integration 레벨에서 실제 JWT claim으로 실행한다.
- 릴리스 전 최근 20회 실행 중 flaky 0건이어야 한다.

### 14.11 UAT(운영자 승인 테스트)

릴리스 전 Product + Moderator + Admin이 아래 시나리오를 실제 운영 계정(스테이징)으로 검증한다.

- UAT-01: 신고 생성 → 자동 제한 → 리뷰 dismiss → 상태 복구
- UAT-02: 저작권 신고 high priority 처리 및 24시간 내 임시조치
- UAT-03: privacy_officer만 법적 요청 상세 조회 가능(일반 ADMIN 차단)
- UAT-04: 배포 직후 smoke 8종 + 알람 테스트 2종(P2, P3)

UAT 통과 조건:
1. 시나리오 4개 전부 pass
2. blocker 버그 0건
3. critical/major 버그는 재현 영상+이슈 링크 첨부 후 해결 확인

### 14.12 테스트 증적 파일 규격(Release Gate 입력)

Release Gate 자동 판독을 위해 테스트 증적 파일명/필수 필드를 고정한다.

| 파일 | 생성 단계 | 필수 필드 |
|---|---|---|
| `artifacts/test-report.xml` | unit/integration/e2e 종합 | `suite`, `case`, `status`, `duration_ms` |
| `artifacts/contract-report.json` | contract | `operationId`, `statusCode`, `result`, `errorCode?` |
| `artifacts/k6-summary.json` | 성능 | `vus`, `rps`, `p95_read_ms`, `p95_write_ms`, `error_rate` |
| `artifacts/openapi-diff.txt` | API 계약 | 변경 endpoint 목록 + breaking 여부 |
| `artifacts/security-scan.sarif` | security | `ruleId`, `level`, `artifactLocation` |

강제 규칙:
1. 증적 파일 누락 시 해당 단계 pass라도 Release Gate는 fail 처리한다.
2. `contract-report.json`에서 undocumented statusCode 1건이라도 발견되면 fail.
3. `k6-summary.json`은 최근 3회 중 최댓값/평균값을 함께 기록해야 하며 단발성 pass만으로 합격 처리하지 않는다.

## 15) 보안/법적 리스크 대응 체크리스트

- [ ] OAuth redirect URI allowlist 고정
- [ ] JWT secret 회전 런북 + 최근 점검일 기록
- [ ] 관리자 경로 Cloudflare Access 적용
- [ ] RBAC E2E 테스트 존재
- [ ] 입력 검증(Zod) + ORM 바인딩(SQLi 방지)
- [ ] 출력 sanitize(XSS 방지)
- [ ] 이미지 URL 스킴/도메인 allowlist
- [ ] Rate limit + abuse IP 차단
- [ ] ToS / Privacy / Community Guideline 공개
- [ ] DMCA 접수 채널/기한 명시
- [ ] 법적 로그 1년 보존 정책 문서화
- [ ] 계정 삭제 시 PII 최소화(가명화) 정책 반영
- [ ] 의심 계정 감사로그 추적성(user_id, ip_hash, session_id) 검증
- [ ] 세션 하이재킹 대응(토큰 재사용 탐지 + 전 세션 revoke) 검증
- [ ] 서드파티 의존성 취약점 주간 스캔(SCA) 설정
- [ ] 콘텐츠 신고/삭제 이력의 증적 보관 정책(법적 분쟁 대비) 문서화
- [ ] 미성년자 보호 정책(연령 고지/유해표현 대응) 명시
- [ ] 국제 이전 가능성 대비 데이터 저장 위치/보존기간 고지
- [ ] SBOM 생성(cyclonedx) 및 배포 산출물 보관
- [ ] 컨테이너 이미지 서명/검증(cosign 등) 정책 수립
- [ ] 비밀정보 스캔(gitleaks/trufflehog) CI 필수화
- [ ] 법적 보존/삭제 충돌 시 우선순위 정책(법적 보존 > 일반 삭제) 문서화

---


### 15.1 개인정보/법적 요청 충돌 처리 규칙

1. 법적 보존(`legal_hold=true`) 대상은 일반 삭제 요청보다 우선한다.
2. 삭제 요청 수락 시에도 법적 보존 대상 필드는 분리 보관하고 접근은 `privacy_officer`로 제한한다.
3. 보존 종료 시점(`legal_hold_expires_at`) 도래 후 24시간 내 영구 삭제 배치를 실행한다.
4. 충돌 케이스는 `legal_requests.note`에 근거 조항/결정자/결정시각(UTC) 기록 필수.


### 15.2 보안/법적 체크 항목 증적 포맷(감사 대비)

각 체크 항목은 아래 4요소를 남겨야 완료로 인정한다.
1. `owner` (역할 또는 실명)
2. `evidence` (PR 링크/스크린샷/로그 경로)
3. `verified_at` (UTC timestamp)
4. `next_review_at` (정기 점검 예정 시각)

증적 저장 위치:
- `docs/compliance/security-checklist.md`
- `docs/compliance/legal-checklist.md`

운영 규칙:
- High 위험 항목은 `next_review_at` 최대 30일, Medium 90일, Low 180일.
- 만료된 항목이 1개라도 있으면 Release Gate 자동 실패.

### 15.3 준거 프레임/법적 기준선(출시 전 확인)

본 서비스 운영 시 최소 준수 기준(법률 자문 대체 아님):

1. 대한민국 개인정보보호법(PIPA)
   - 개인정보 처리방침에 수집 항목/목적/보관기간/파기절차/문의채널 명시
   - 이용자 삭제 요청 처리 결과와 시점을 `legal_requests`에 기록
2. 정보통신망법(해당 시)
   - 침해사고 발생 시 내부 보고 체계 및 통지 기준(runbook 연동) 확보
3. DMCA/저작권 대응
   - notice 접수 채널 공개, 접수시각 UTC 기록, 임시조치/최종조치 타임라인 보관
4. 국외 이전/외부 위탁
   - Cloudflare/AI provider 사용 시 데이터 이전 가능성 및 보관 위치를 정책에 명시
5. 미성년자 보호
   - 커뮤니티 가이드라인에 금지 콘텐츠/신고 절차/제재 정책을 명문화

출시 블로킹 조건:
- ToS/Privacy/Community Guideline 문서 3종 URL이 배포 환경에서 접근 가능해야 하며,
- 문서 최종 검토일(`lastReviewedAt`)이 90일 이내여야 한다.

### 15.4 보안/법적 체크리스트 판정 규칙 (Release Blocking)

체크리스트 항목은 다음 severity로 분류하고, 출시 차단 여부를 고정한다.

| severity | 예시 | 미해결 시 조치 |
|---|---|---|
| `blocker` | 관리자 경로 Access 미적용, 비밀정보 평문 노출, 법적 요청 처리흐름 부재 | 즉시 배포 차단 |
| `high` | RBAC E2E 미구현, DMCA 채널 미공개, JWT 회전 런북 부재 | 배포 차단(예외 승인 불가) |
| `medium` | 문서 검토일 경과(90일+), 운영 증적 일부 누락 | 배포 가능하나 7일 내 시정 티켓 필수 |
| `low` | 표현/문서 정합성 경미 이슈 | 차기 스프린트 이월 가능 |

강제 규칙:
1. `blocker/high` 항목이 1개라도 열려 있으면 `17) Release Gate` 자동 실패.
2. 예외 승인 제도는 `medium/low`에만 허용하며, 승인자(`ADMIN Lead`)와 만료일(최대 14일)을 기록해야 한다.
3. checklist 상태는 `docs/compliance/checklist-status.json`으로 기계 판독 가능 형식(`itemId,status,severity,owner,updatedAt`)을 유지한다.

### 15.5 보안/법적 운영 금지사항(Do-Not-Ship)

다음 항목은 발견 즉시 배포를 중단한다.

1. `CF_NO_TLS_VERIFY=true` 운영 반영
2. `_FILE` 기반 시크릿 로딩 실패 후 평문 env fallback 허용
3. `/api/v1/admin/*` 경로 Access 우회 가능(직접 origin 접근 포함)
4. `privacy_officer` 검증 없이 legal/privacy 상세 조회 가능
5. `idempotency_keys`/`auth_sessions`/`legal_requests` 보존정책 미적용 상태로 운영 배포

검증 규칙:
- CI `release-gate`에서 위 5개를 정적 점검 + 스모크 검증으로 확인한다.
- 1개라도 위반 시 `release-gate` 즉시 실패, 예외 승인 불가.

---

### 15.6 보안/개인정보 데이터 분류 및 마스킹 규칙 (구현 고정)

데이터 분류 등급:
- `P0-SECRET`: JWT/refresh token 원문, OAuth code/verifier, DB/Redis 비밀번호, AI provider key
- `P1-PII`: email 원문, oauth_subject 원문, IP 원문(저장 금지), 법적요청 원문 첨부
- `P2-SENSITIVE`: 신고 reason/evidence, moderation note, legal note
- `P3-INTERNAL`: 운영 로그, 메트릭, 일반 서비스 설정

강제 규칙:
1. `P0-SECRET`는 DB/로그 저장 금지(해시 또는 파일 secret 참조만 허용).
2. `P1-PII`는 저장 시 최소화 원칙 적용(`ip_hash`, `oauth_subject hash`)하며 raw 값 조회 API는 `privacy_officer`만 접근 가능.
3. 로그 마스킹 규칙(정규식 기반)을 애플리케이션 시작 시 로드하고, 로드 실패 시 부팅을 중단한다.
4. `error.details`에 `P0/P1` 데이터가 포함되면 안 된다(validator로 차단).
5. 데이터 분류별 보존기간은 7.6 매트릭스를 우선 적용하고, 충돌 시 더 엄격한 보존/파기 정책을 따른다.

### 15.7 법적 요청 처리 RACI + SLA 타임라인 (고정)

| 단계 | 최대 소요시간 | Responsible | 출력물 |
|---|---:|---|---|
| 접수 등록(`received`) | 4시간 | Admin(privacy_officer) | `legal_requests` row + `due_at` 설정 |
| 임시조치(`limited`, 필요 시) | DMCA 24시간 이내 | Moderator + Admin | 대상 상태 제한 + 감사로그 |
| 본조사/판정 | DMCA 72시간, privacy 30일 | Privacy Officer | `resolved|rejected` + 근거 note |
| 결과 통지 기록 | 판정 후 24시간 | Admin | `notification_events` + 송신결과 |

강제 규칙:
1. `privacy_request`는 접수 후 7일 이내 1차 응답 로그가 없으면 P2 알람을 발화한다.
2. `dmca`는 24시간 내 `limited` 또는 `rejected` 중 하나로 전이되지 않으면 P1 알람 + `MATCH_PUBLISH_FREEZE=true`를 강제한다.
3. 법적요청 상태 변경은 `legal_requests` update와 `moderation_actions` insert를 동일 트랜잭션으로 처리한다.

### 15.8 증거자료(신고/법적) Chain of Custody 규칙

신고 증거(`evidence_urls`) 및 법적 요청 첨부자료는 사후 분쟁 대응을 위해 무결성 체인을 유지한다.

강제 규칙:
1. 증거 등록 시 `sha256`, `collected_at`, `collected_by`, `source_url`을 함께 저장한다.
2. 증거 파일 이동/변환 시 원본 hash와 변환본 hash를 모두 남기고, 원본은 읽기전용 보관한다.
3. 증거 접근 이벤트(조회/다운로드)는 `audit_event_type=evidence_access`로 365일 보관한다.
4. 증거 삭제는 `privacy_request` 또는 보존만료 정책으로만 허용하며, 삭제 실행자는 `privacy_officer`로 제한한다.
5. 법적 분쟁 상태(`legal_hold=true`)에서는 증거 hard delete 금지.

### 15.9 의존성/공급망 보안 기준선 (Release Blocking)

1. 이미지/패키지 공급망 검증:
   - 컨테이너 이미지: cosign verify 성공 필수
   - Node 의존성: lockfile 변경 PR은 `pnpm audit --prod --audit-level=high` 통과 필수
   - SBOM(cyclonedx) 생성 후 artifact 보존 1년
2. 서명/검증 실패 시:
   - `release-gate` 즉시 실패
   - 실패 원인(ticket) 생성 + 재검증 전 배포 금지
3. 서드파티 SDK 신규 도입 기준:
   - 유지보수 최근 180일 내 커밋 존재
   - 라이선스 허용 목록(MIT/Apache-2.0/BSD) 외 사용 금지
   - 네트워크 외부 전송 필드 목록 문서화 필수

---

## 16) 마일스톤 (실행 TODO)

### M0 Spec Hardening (Now)
- [x] FR/NFR/API/DB/Queue/Moderation/Deploy/Env/Ops/Test/보안 섹션 일관성 정비
- [x] DTO/커서/Idempotency/운영 안전장치 계약 명시
- [x] 권한 평가 순서/고위험 액션 확인 헤더/감사 무결성 규칙 명문화
- [x] 신고 집계 캐시(`report_targets`) 및 polymorphic target 무결성 전략 명시
- [x] 큐 재시도 스케줄/worker 상태 반영 트랜잭션/알람 심각도 경로 구체화
- [x] 문서 구조 재정렬(중복 bullet 제거, 섹션 내 실행 규칙 정합화)
- [x] OpenAPI 3.1 초안 파일(`docs/openapi/v1.yaml`) 생성 (이번 사이클에서 계약 생성 규칙/소스오브트루스 명문화 완료)
- [x] ERD + 상태전이 다이어그램(`docs/architecture/*.md`) 추가
- [x] compose/cloudflared 샘플 파일 골격/검증 명령 명시(`11.12`)
- [x] `.env.example`를 runtime/dev/prod 분리 템플릿 파일로 실제 분리 생성 (현재 문서에 프로파일 매트릭스/검증 규칙 반영 완료)
- [x] 데이터 보존/파기 매트릭스 + 법적보존 예외 규칙 추가
- [x] 운영 자동화 스크립트(`scripts/ops/backup.sh`, `restore-verify.sh`, `deploy-smoke.sh`, `queue-replay.sh`, `legal-sla-check.sh`, `notification-replay.sh`) 추가
- [x] FR 추적 보드(`docs/project/fr-status.md`) 생성 및 FR-AC 증적 링크 체계 적용
- [x] 컴플라이언스 상태 파일(`docs/compliance/checklist-status.json`) 생성 및 Release Gate 연동
- [x] Cursor 정렬/필터 mismatch 검증 통합 테스트 추가 (`8.18` 규칙)
- [x] 로그 마스킹 게이트 스크립트(`scripts/security/log-redaction-check.sh`) 추가 + CI 연동
- [x] Cloudflare/NAS 장애 복구 로그북(`docs/ops/recovery-log.md`) 템플릿 생성
- [x] OAuth state/PKCE 저장소(`oauth_states`) 및 만료/재사용 방지 테스트 추가
- [x] 운영 배포 매니페스트(`infra/docker/release-manifest.json`) 자동 생성/검증 스크립트 추가
- [x] 2인 승인 토큰 저장소/API(`admin_change_approvals`, `/admin/changes/*`) 구현 + 만료/재사용 테스트 추가

#### M0 미완료 항목 실행계획 (Owner/기한 고정)

| 항목 | 산출물 | Owner | Due (KST) | 완료 판정 |
|---|---|---|---|---|
| OpenAPI 초안 생성 | `docs/openapi/v1.yaml` | Backend Lead | 2026-03-03 | 주요 endpoint 100% + lint 통과 |
| ERD/상태전이 다이어그램 | `docs/architecture/erd.md`, `docs/architecture/state-machine.md` | Tech Lead | 2026-03-04 | 7장/8장과 enum, 상태전이 1:1 일치 |
| env 템플릿 분리 | `env/.env.{dev,prod,runtime}.example` | DevOps | 2026-03-03 | `env:validate` dev/prod 모두 pass |
| 운영 스크립트 작성 | `scripts/ops/*.sh` 6개 | SRE | 2026-03-05 | dry-run + usage 문서 포함 |
| FR 추적 보드 | `docs/project/fr-status.md` | PM/QA | 2026-03-03 | FR-AC 링크 누락 0건 |
| 컴플라이언스 상태파일 | `docs/compliance/checklist-status.json` | Security | 2026-03-04 | blocker/high 상태 머신 검증 pass |
| OAuth state/PKCE 테스트 | auth integration test set | Backend | 2026-03-03 | 만료/재사용/변조 케이스 전부 pass |
| 배포 매니페스트 자동검증 | `infra/docker/release-manifest.json` + `scripts/ops/verify-release-manifest.sh` | DevOps | 2026-03-05 | web/api/worker digest 불일치 0건 |
- [x] 신고 리뷰 이력(`report_reviews`) + 알림 outbox(`notification_events`) 스키마 계약 반영
- [x] `report_appeals`/`legal_requests` 상태전이 가드(terminal/필수 필드) 명문화
- [x] Admin/Legal API 계약(`users status`, `legal_requests`) 추가
- [x] 신고 이의제기 API/DB 계약(`POST /reports/:id/appeal`, `report_appeals`) 추가
- [x] 이의제기 관리자 판정 API 계약(`POST /admin/appeals/:id/review`) 추가
- [x] user_status 상태전이/계정삭제 트랜잭션 가드 명문화
- [x] API 핵심 요청/응답 스키마(매치/투표/신고/리뷰) 및 에러 상세 계약 보강
- [x] Cloudflare/Compose 리소스·시크릿·볼륨 운영 기준 수치화
- [x] API/Queue/Alert/Env 구현 강제 규칙(헤더, SLO, PromQL, `_FILE` 우선순위) 명문화
- [x] API rate-limit 버킷 상세 계약 및 감사로그 필수 필드 매핑(8.15~8.16) 반영
- [x] Queue 공통 운영/장애 등급 규약(9.14~9.15) 추가
- [x] Cloudflare Tunnel 운영 수용 기준 + 네트워크 포트 노출 매트릭스(11.15~11.16) 추가
- [x] 성능/회귀 테스트에 internal auth/idempotency replay/cursor 안정성 케이스 추가(14.4)
- [x] NFR 검증 게이트(측정 방법/합격 기준/증적 파일) 표준화
- [x] 운영 배포 승인/롤백 결정 매트릭스(실패 조건/타임박스) 명문화
- [x] 핵심 API JSON 스키마 고정 규약(nullable/additionalProperties/버전 호환) 추가
- [x] 내부 서비스 인증 주체(`SYSTEM_WORKER`)와 내부 API 계약/토큰 정책 명문화
- [x] 신고/이의제기 SLA breach 시 자동 운영 플래그(`MATCH_PUBLISH_FREEZE`) 및 알람 정책 명시
- [x] DB DDL 완료 기준(필수 인덱스/트리거/append-only 보호) 체크리스트 추가(7.11)
- [x] 큐별 운영 고정 옵션 매트릭스/변경 한계(±20%) 및 변경 모니터링 규칙 추가(9.15)
- [x] 보안/법적 Do-Not-Ship 조건 5개 및 release-gate 차단 규칙 추가(15.5)
- [x] 데이터 분류/마스킹 규칙 + 법적요청 RACI/SLA + 공급망 보안 기준선 추가(15.6~15.8)
- [x] 대용량 전환 임계치/월 파티셔닝 규약 추가(7.12)
- [x] cursor TTL 만료 처리 및 replay 응답 requestId 재사용 규약 추가(8.1.1)
- [x] 외부 synthetic 모니터링 시나리오/알람 기준 추가(13.3.1)
- [x] API 클라이언트 타임아웃/취소/재시도 계약 추가(8.17)
- [x] 큐 중복실행/핫키/오퍼레이션 orphan 정리 규약 추가(9.18)
- [x] 배포 단계별 헬스 게이트/중단 조건 추가(11.17)
- [x] Compose 실행 커맨드 매트릭스/금지 커맨드 정책 추가(11.18)
- [x] 서비스별 필수 환경변수 매트릭스 및 기동 차단 규칙 추가(12.0.1)
- [x] report_targets 정합성 drift 검증/복구 규약 추가(7.11.1)
- [x] 큐 poison job 판정/격리/알람 규칙 추가(9.19)
- [x] 테스트 증적 파일 규격 및 Release Gate 입력 계약 추가(14.11)
- [x] 백업 복구 검증 SQL/판정 기준 고정 추가(13.13)

### M1 Foundation (Week 1)
- [ ] 모노레포 부트스트랩
- [ ] Prisma schema + migration v1 (`notification_events.payload_hash`, `dedupe_key unique` 포함)
- [ ] OAuth + `/me` + refresh rotation
- [ ] env schema + 필수값 누락 시 부팅 실패

### M2 Core Community (Week 2)
- [ ] characters/matches/votes/comments API
- [ ] unique 제약 반영(daily, vote, report)
- [ ] E2E #1~#3

### M3 Async AI (Week 3)
- [ ] BullMQ queue + idempotency + lock + DLQ
- [ ] AI 성공/실패 분기 + 에러 분류
- [ ] E2E #4~#5

### M4 Moderation/Ops (Week 4)
- [ ] reports/moderation API
- [ ] cloudflared + compose 운영 배포
- [ ] observability/backup/runbook
- [ ] E2E #6~#10 + release gate

---

## 17) Release Gate (모두 충족 필수)

- [ ] AC-01~AC-18 전부 pass
- [ ] p95 성능 기준 충족
- [ ] High/Critical 보안 이슈 0건
- [ ] 백업 복구 리허설 성공
- [ ] 운영 알람 6종 테스트 발화 확인
- [ ] Cloudflare Access 정책 운영계정으로 실검증
- [ ] OpenAPI/DTO/Zod drift 0건

---

## 18) 오픈 이슈 (결정 필요)

결정 마감 규칙:
- Open issue는 `owner`, `due_date`, `default_decision`을 반드시 가진다.
- `due_date` 경과 시 `default_decision` 자동 채택 후 다음 마일스톤으로 진행한다.

| id | 이슈 | owner | due_date(KST) | default_decision |
|---|---|---|---|---|
| OI-01 | OAuth 확장(Kakao/Naver) 착수 시점 | Product | 2026-03-15 | MVP 이후(Phase 2) |
| OI-02 | AI provider failover 도입 시점 | Tech Lead | 2026-03-10 | 단일 provider 유지 + 장애 런북 강화 |
| OI-03 | 캐릭터 공개정책 | Moderation Lead | 2026-03-12 | 즉시 공개 + 사후 모더레이션 |
| OI-04 | 법무 escalation 외부 파트너 SLA | Admin | 2026-03-20 | 내부 처리 우선, 외부 SLA 미적용 |
| OI-05 | avatar allowlist 범위 | Security | 2026-03-08 | 자사 CDN만 허용 |
| OI-06 | 자동제한 임계치 차등 여부 | Product + Trust&Safety | 2026-03-18 | 전 카테고리 3건 고정 |



---

## 19) 즉시 코드 착수 순서

1. `packages/db/prisma/schema.prisma`를 7장 기준으로 확정
2. OpenAPI 자동 생성 파이프라인 구성 (DTO/Zod sync)
3. `infra/docker/docker-compose.yml` + `cloudflared` 반영
4. Worker(attempt/backoff/timeout/idempotency/lock/DLQ) 구현
5. E2E 10개 선작성 후 API 병행 구현
