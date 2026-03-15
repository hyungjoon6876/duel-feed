# Recovery Log

Cloudflare Tunnel/NAS/서비스 복구 작업 로그.

## 규칙

- 모든 항목은 UTC/KST 동시 기록
- `incident_id` 필수
- 복구 완료 후 24시간 내 lessons learned 작성

---

## Entry Template

### Incident: `<incident_id>`
- Severity: `P1|P2|P3`
- Started At (UTC): `YYYY-MM-DDTHH:mm:ssZ`
- Started At (KST): `YYYY-MM-DD HH:mm:ss`
- Detected By: `alert name / human`
- Commander: `name or role`

### Impact
- 영향 범위:
- 사용자 영향:
- 쓰기/읽기 영향:

### Recovery Steps
| step | action | owner | started_at(UTC) | ended_at(UTC) | status | notes |
|---|---|---|---|---|---|---|
| 1 | postgres/redis 복구 | | | | | |
| 2 | api readiness 복구 | | | | | |
| 3 | worker consumer 복구 | | | | | |
| 4 | web 경로 복구 | | | | | |
| 5 | cloudflared 복구/검증 | | | | | |

### Required Verification (pass/fail)
- [ ] `api /readyz` 3회 연속 200
- [ ] `web /` 3회 연속 200
- [ ] queue active consumer >= 1
- [ ] 외부 `/healthz` 200
- [ ] 외부 `/metrics` 403/404
- [ ] admin 경로 비인가 403

### Timings
- Mitigation Started (UTC):
- Service Restored (UTC):
- Full Verification Done (UTC):
- RTO (minutes):
- Rollback Used: `true|false`

### Root Cause (initial)

### Follow-up Actions
| action | owner | due_date(KST) | status |
|---|---|---|---|
|  |  |  |  |

---

## Log Entries

<!-- 새 incident를 위 템플릿으로 아래에 append -->
