# Duel Feed 상태전이 다이어그램 (MVP v1)

`PLAN.md` 7.3/7.3.1을 코드 구현 전에 시각화한 상태전이 기준 문서.

## 1) Match 상태 (`matches.status`)

```mermaid
stateDiagram-v2
  [*] --> draft
  draft --> evaluating: publish request
  evaluating --> evaluated: AI success
  evaluating --> evaluation_failed: retries exhausted
  evaluated --> limited: report threshold/mod action
  evaluation_failed --> limited: report threshold/mod action
  limited --> evaluated: restore (last_stable=evaluated)
  limited --> evaluation_failed: restore (last_stable=evaluation_failed)
  draft --> archived: admin archive
  evaluating --> archived: admin archive
  evaluated --> archived: admin archive
  evaluation_failed --> archived: admin archive
  limited --> archived: admin archive

  archived --> [*]
```

금지 전이:
- `archived -> *`
- `evaluation_failed -> evaluating` (재평가 API enqueue 경유 필수)

가드:
- `evaluating -> evaluated`: `ai_result` + `evaluated_at` 필수
- `evaluating -> evaluation_failed`: `evaluation_error_code` 필수
- `limited -> evaluated|evaluation_failed`: 활성 신고 0건

## 2) Comment 상태 (`comments.status`)

```mermaid
stateDiagram-v2
  [*] --> visible
  visible --> hidden_by_report: report threshold
  hidden_by_report --> visible: moderator restore + open/in_review=0
  visible --> deleted: owner/mod delete
  hidden_by_report --> deleted: owner/mod delete
  deleted --> [*]
```

금지 전이:
- `deleted -> *`

## 3) Report 상태 (`reports.status`)

```mermaid
stateDiagram-v2
  [*] --> open
  open --> in_review: review start (same tx 가능)
  in_review --> dismissed: decision=dismissed
  in_review --> action_taken: decision=action_taken
  in_review --> escalated: decision=escalated

  dismissed --> [*]
  action_taken --> [*]
  escalated --> [*]
```

금지 전이:
- terminal(`dismissed|action_taken|escalated`)에서 추가 판정

## 4) Appeal 상태 (`report_appeals.status`)

```mermaid
stateDiagram-v2
  [*] --> submitted
  submitted --> accepted: admin decision + action required
  submitted --> rejected: admin decision + action must be null
  accepted --> [*]
  rejected --> [*]
```

금지 전이:
- `accepted|rejected -> *`

## 5) Legal Request 상태 (`legal_requests.status`)

```mermaid
stateDiagram-v2
  [*] --> received
  received --> limited
  received --> resolved
  received --> rejected
  limited --> resolved
  limited --> rejected
  resolved --> [*]
  rejected --> [*]
```

가드:
- terminal 진입 시 `handled_by_user_id` 필수
- `privacy_request`: `due_at <= created_at + 30d`
- `dmca`: `due_at <= created_at + 72h`

## 6) User 상태 (`users.status`)

```mermaid
stateDiagram-v2
  [*] --> active
  active --> suspended
  suspended --> active
  active --> deleted
  suspended --> deleted
  deleted --> [*]
```

가드:
- `deleted -> *` 금지
- 삭제 전이와 동시에 세션 revoke + PII 가명화 트랜잭션 처리

## 7) Outbox 상태 (`notification_events.status`)

```mermaid
stateDiagram-v2
  [*] --> pending
  pending --> sent
  pending --> failed
  failed --> pending: retry scheduler
  sent --> [*]
```

가드:
- `sent -> *` 금지
- `failed`: `last_error`, `next_attempt_at` 필수
- `sent`: `next_attempt_at` null
