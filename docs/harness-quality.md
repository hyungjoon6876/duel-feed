# 하네스 품질 추적
> 레포지토리: duel-feed-monorepo

## 현재 등급
| 레이어 | 등급 | 점수 |
|--------|------|------|
| 1. 에이전트 운영 | Strong | 10 |
| 2. 레포지토리 지식 | Strong | 10 |
| 3. 워크플로우 | Weak | 4 |
| 4. 코딩 컨벤션 | Strong | 10 |
| 5. 테스팅 | Adequate | 7 |
| 6. 보안 및 시크릿 | Strong | 10 |
| 7. 의존성 관리 | Weak | 4 |
| 8. 에러 핸들링 및 로깅 | Adequate | 7 |
| 9. 문서 일관성 | Strong | 10 |
| 10. 하네스 안정성 | Strong | 10 |
| **종합** | | **8.2** |

## 변경 이력
| 날짜 | 종합 점수 | 변경 요약 |
|------|----------|----------|
| 2026-03-17 | 4.4 | 초기 harness-scaffold 실행 |
| 2026-03-17 | 8.2 | 초기화 완료: CLAUDE.md, AGENTS.md, ARCHITECTURE.md, conventions, testing, core-beliefs 생성 |

---

# 하네스 평가 리포트
> 생성일: 2026-03-17 | 레포지토리: duel-feed-monorepo

## 종합 하네스 점수: 4.4 / 10.0

## 등급 요약
| 레이어 | 등급 | 점수 | 핵심 이슈 |
|--------|------|------|-----------|
| 1. 에이전트 운영 | Missing | 0 | CLAUDE.md, AGENTS.md 없음 — 에이전트 진입점 부재 |
| 2. 레포지토리 지식 | Adequate | 7 | ERD/상태머신 존재, 중앙 ARCHITECTURE.md 없음 |
| 3. 워크플로우 | Weak | 4 | CI 파이프라인 존재, 브랜치/PR/배포 워크플로우 미문서화 |
| 4. 코딩 컨벤션 | Missing | 0 | 풍부한 코드 패턴 존재, 문서화 전무 |
| 5. 테스팅 | Weak | 4 | 55+ 테스트, node:test 일관 사용, 전략 문서 없음 |
| 6. 보안 및 시크릿 | Adequate | 7 | gitleaks, .env.example, Docker secrets — 에이전트 보안 규칙 없음 |
| 7. 의존성 관리 | Weak | 4 | pnpm lock 존재, 자동 업데이트/정책 없음 |
| 8. 에러 핸들링 및 로깅 | Weak | 4 | Result 타입 패턴 일관, 문서화 없음 |
| 9. 문서 일관성 | Adequate | 7 | docs/ 체계적, 진입점(루트 문서) 없음 |
| 10. 하네스 안정성 | Adequate | 7 | 경로 유효, 네이밍 명확, 계층 구조 없음 |
| **종합** | | **4.4** | |

## Part 1: 레이어별 평가

### 레이어 1: 에이전트 운영 레이어
**등급: Missing**
- 근거: CLAUDE.md, AGENTS.md, .claude/settings.json 모두 부재
- 발견 사항: 레포에 에이전트 행동 규칙, 태스크 루프, 자율성 경계 정의 없음. 사용자의 개인 ~/.claude/CLAUDE.md에 워크플로우 원칙이 있으나 레포 레벨 하네스는 전무
- 원칙 위반: 충분한 컨텍스트(1), 안전한 기본값(8), 발견 가능성(6)

### 레이어 2: 레포지토리 지식 레이어
**등급: Adequate**
- 근거: docs/architecture/erd.md (89줄, Mermaid ERD + SQL 검증), docs/architecture/state-machine.md (132줄, 7개 상태 머신), docs/project/fr-status.md (FR 추적 보드)
- 발견 사항: ERD와 상태 머신은 품질 높음 (기계 가독, Mermaid 다이어그램). 중앙화된 ARCHITECTURE.md 없음. README.md 없어 기술 스택, 모듈 경계, 데이터 흐름이 한 곳에 정리되지 않음
- 원칙 위반: 발견 가능성(6) — 에이전트가 아키텍처 정보를 찾으려면 docs/architecture/ 하위를 탐색해야 함

### 레이어 3: 워크플로우 레이어
**등급: Weak**
- 근거: .github/workflows/release-gate.yml (typecheck→unit→integration→security→compliance 5단계 게이트), .github/workflows/security-secrets.yml (gitleaks), docs/ops/deploy-log.md (1 엔트리), docs/db/migration-runbook.md (상세 절차), scripts/ops/ (40+ 운영 스크립트)
- 발견 사항: CI 파이프라인은 있으나 브랜치 전략, PR 프로세스, 코드 리뷰 기준, 릴리스 프로세스가 문서화되지 않음. CONTRIBUTING.md 없음. 풍부한 ops 스크립트가 존재하나 어떤 상황에서 사용하는지 가이드 없음
- 원칙 위반: 충분한 컨텍스트(1), 구체적 지시(4)

### 레이어 4: 코딩 컨벤션 레이어
**등급: Missing**
- 근거: .eslintrc, .prettierrc, biome.json, .editorconfig 모두 없음. docs/conventions.md 없음
- 미문서화 관례 (코드 샘플링 결과):
  - camelCase 변수/함수, PascalCase 타입, SCREAMING_SNAKE_CASE 상수
  - `*Store`/`*Port`/`*Adapter`/`*Handler` 접미사 규칙
  - `.ts` 확장자 import, `node:` prefix, named export only
  - Result 타입 `{ ok: true; data } | { ok: false; code }` 패턴
  - Port/Adapter 패턴, 생성자 DI
- 원칙 위반: 구체적 지시(4), 충분한 컨텍스트(1)

### 레이어 5: 테스팅 레이어
**등급: Weak**
- 근거: CI에서 `node --import tsx --test src/**/*.test.ts` 실행, *.integration.test.ts 분리, worker 55+ 테스트, API RBAC E2E 테스트 존재
- 발견 사항: node:test + node:assert/strict 일관 사용. 테스트 파일 네이밍 *.test.ts / *.integration.test.ts 패턴 일관. 그러나 테스팅 전략 문서 없음, 커버리지 임계값 없음, 모킹 컨벤션(Fake 클래스, Recording 패턴) 미문서화
- 원칙 위반: 구체적 지시(4)

### 레이어 6: 보안 및 시크릿 레이어
**등급: Adequate**
- 근거: .gitignore (.env*, env/.secret.*), .gitleaks.toml (커스텀 규칙), CI gitleaks 스캐닝, env/.env.dev.example + .env.prod.example + .env.runtime.example (모든 변수 문서화), docs/compliance/security-checklist.md (4항목 추적), _FILE 컨벤션 (Docker secrets), scripts/security/log-redaction-check.sh
- 발견 사항: 시크릿 관리 체계 양호. 환경변수 예제 파일 상세. CI 시크릿 스캐닝 활성. 그러나 에이전트 전용 보안 규칙 없음 (어떤 파일을 수정하면 안 되는지, 시크릿 관련 코드 작업 시 주의사항 등)
- 원칙 위반: 안전한 기본값(8) — 에이전트가 보안 민감 영역에서 어떻게 행동해야 하는지 정의 없음

### 레이어 7: 의존성 관리 레이어
**등급: Weak**
- 근거: pnpm-lock.yaml 존재, workspace:* 내부 의존성, turbo.json 태스크 캐싱
- 발견 사항: Lock 파일 관리됨. 그러나 dependabot.yml/renovate.json 없음 (자동 업데이트 없음), .nvmrc/.tool-versions 없음 (Node 버전 CI에서만 v22 고정), 의존성 추가/업데이트 정책 문서 없음, 금지/승인 패키지 목록 없음
- 원칙 위반: 구체적 지시(4)

### 레이어 8: 에러 핸들링 및 로깅 레이어
**등급: Weak**
- 근거: 코드 전반에 일관된 Result 타입 패턴, 핸들러 outcome 타입 (success/retry/final_failure), env에 LOG_LEVEL/METRICS_ENABLED/OTEL 설정, scripts/security/log-redaction-check.sh
- 발견 사항: 에러 핸들링 패턴이 코드베이스에서 매우 일관적이나 전혀 문서화되지 않음. 로깅 레벨 지침 없음, 로그 포맷/구조 표준 없음, 에러 코드 카탈로그 없음
- 원칙 위반: 구체적 지시(4), 충분한 컨텍스트(1)

## Part 2: 종합 분석

### 문서 일관성
**등급: Adequate**
- docs/ 디렉토리가 체계적으로 구성됨 (architecture/, ops/, db/, plans/, compliance/, legal/, project/)
- 문서 간 중복 없음. 각 문서가 고유한 주제 담당
- 약점: 루트 레벨 진입점(README, CLAUDE.md) 없어 문서 발견 경로가 불명확
- fr-status.md가 구현 진행의 단일 진실 원천으로 동작 (원칙 2 충족)

### 하네스 안정성
**등급: Adequate**
- 문서 내 파일 경로 참조 대부분 유효 (plan 문서들이 참조하는 소스 파일 존재)
- 네이밍 자기설명적 (erd.md, state-machine.md, migration-runbook.md)
- 약점: 문서 간 교차 참조 없음 (각 문서가 독립적으로 존재), 루트→docs 계층 구조 없음

### 하네스 약점 (우선순위순)
1. **에이전트 진입점 전무** — CLAUDE.md, AGENTS.md 없어 에이전트가 레포 진입 시 방향을 잡을 수 없음
2. **코딩 컨벤션 미문서화** — 풍부한 패턴이 코드에 존재하나 문서 없음 (새 기여자/에이전트가 기존 패턴을 따르지 않을 위험)
3. **워크플로우 미문서화** — CI 존재하나 개발 프로세스 문서 없음
4. **테스팅 전략 부재** — 일관된 테스트 패턴이 있으나 전략/커버리지 기준 없음
5. **에러 핸들링 미문서화** — Result 타입 패턴이 핵심 관례이나 문서에 포착 안 됨

### 재설계 필요성 판단
기존 docs/ 구조는 양호하며 재편 불필요. 점진적 개선 가능:
- 루트에 CLAUDE.md + AGENTS.md 추가 (진입점)
- ARCHITECTURE.md로 아키텍처 정보 통합
- docs/conventions.md, docs/testing.md 신규 생성
- 기존 docs/ 구조 유지

### 권고사항
1. **[P0] CLAUDE.md 생성** — 에이전트 운영 규칙 + 프로젝트 구조 + 빌드/테스트 명령 + 문서 참조
2. **[P0] AGENTS.md 생성** — 에이전트 역할, 경계, 안전한 기본값
3. **[P1] ARCHITECTURE.md 생성** — 모노레포 구조, 패키지 경계, 데이터 흐름 (기존 ERD/상태머신 참조)
4. **[P1] docs/conventions.md 생성** — 미문서화 관례 포착 (네이밍, Result 타입, DI, 임포트)
5. **[P1] docs/testing.md 생성** — node:test 전략, 파일 네이밍, 모킹 패턴
6. **[P1] docs/core-beliefs.md 생성** — 팀 엔지니어링 원칙
7. **[P1] docs/designs/ + docs/plans/ .gitkeep** — plans/ 이미 존재, designs/ 생성 필요
8. **[P2] .nvmrc 생성** — Node 버전 고정
