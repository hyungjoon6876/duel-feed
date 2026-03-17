# Contract Tests

Property-based API contract tests using [Schemathesis](https://github.com/schemathesis/schemathesis) against the Duel Feed OpenAPI spec (`docs/openapi/v1.yaml`).

## Prerequisites

```bash
pip install schemathesis
# or
pipx install schemathesis
```

## Usage

### Full run (requires a running API server)

```bash
# Start the API first
cd apps/api && pnpm dev &

# Run contract tests
tests/contract/run-contract.sh
```

### Dry-run (spec validation only, no server needed)

```bash
tests/contract/run-contract.sh --dry-run
```

### Environment variables

| Variable       | Default                    | Description                        |
| -------------- | -------------------------- | ---------------------------------- |
| `API_URL`      | `http://localhost:18080`   | Base URL of the running API        |
| `MAX_EXAMPLES` | `50`                       | Hypothesis max examples per target |
| `ROOT_DIR`     | *(auto-detected)*          | Monorepo root directory            |

### Example: CI with custom settings

```bash
API_URL=http://staging:18080 MAX_EXAMPLES=200 tests/contract/run-contract.sh
```

## Artifacts

All outputs land in `artifacts/` at the repo root:

| File                         | Description                          |
| ---------------------------- | ------------------------------------ |
| `contract-report.json`       | Schemathesis JSON report             |
| `contract-cassette.yaml`     | VCR cassette of all HTTP interactions |

## What it checks

Schemathesis runs `--checks all`, which includes:

- **not_a_server_error** -- no 5xx responses
- **status_code_conformance** -- status codes match the spec
- **content_type_conformance** -- Content-Type matches the spec
- **response_headers_conformance** -- required headers present
- **response_schema_conformance** -- response bodies match declared schemas
- **negative_data_rejection** -- invalid payloads are rejected

## Exit codes

| Code | Meaning                |
| ---- | ---------------------- |
| `0`  | All checks passed      |
| `1`  | One or more failures   |
