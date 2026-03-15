# Security Checklist Evidence

| item_id | owner | evidence | verified_at (UTC) | next_review_at (UTC) | status |
|---|---|---|---|---|---|
| SEC-ACCESS-ADMIN | Security | apps/api/src/main.ts, apps/api/src/admin-api.integration.test.ts (`/api/v1/admin/*` now fail closed on missing/wrong `cf-access-jwt-assertion`, future-issued `iat`, optional issuer mismatch, RS256 signature verification via single PEM / kid→PEM map / JWKS, JWKS cache+rotation, and JWKS outage/empty/timeout fail-closed paths are all covered) | 2026-03-14T01:41:00Z | 2026-04-13T00:00:00Z | pass |
| SEC-SECRET-SCAN | Backend | .github/workflows/security-secrets.yml, .gitleaks.toml, scripts/security/log-redaction-check.sh | 2026-03-05T07:20:00Z | 2026-04-04T00:00:00Z | in_progress |
| SEC-RBAC-E2E | Backend | apps/api/src/rbac-e2e.integration.test.ts, apps/api/package.json (test:rbac-e2e) | 2026-03-05T07:20:00Z | 2026-04-04T00:00:00Z | pass |
| SEC-RATE-LIMIT | Backend | apps/api/src/rate-limit/rate-limiter.ts | 2026-03-05T00:00:00Z | 2026-04-04T00:00:00Z | pass |
