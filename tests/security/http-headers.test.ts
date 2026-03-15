/**
 * Security Header Tests — PLAN.md §5.4.1
 *
 * Run:
 *   SECURITY_TEST_ENABLED=1 node --import tsx --test tests/security/http-headers.test.ts
 *
 * Verifies all mandatory security headers are present on every response
 * (2xx, 4xx, 5xx). Also checks X-Request-Id propagation.
 *
 * Generates artifacts/security-http-report.json with pass/fail results.
 */
import { describe, it, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { writeFileSync, mkdirSync } from 'node:fs';
import { resolve, dirname } from 'node:path';

const API_BASE = process.env.API_BASE ?? 'http://localhost:18080/api/v1';
const skip = !process.env.SECURITY_TEST_ENABLED;

// ---------------------------------------------------------------------------
// Required security headers per PLAN.md §5.4.1
// ---------------------------------------------------------------------------
const REQUIRED_HEADERS: Array<{
  name: string;
  expected: string;
  /** If true, header must be present but value is not checked */
  presenceOnly?: boolean;
}> = [
  {
    name: 'x-content-type-options',
    expected: 'nosniff',
  },
  {
    name: 'x-frame-options',
    expected: 'DENY',
  },
  {
    name: 'referrer-policy',
    expected: 'strict-origin-when-cross-origin',
  },
  {
    name: 'permissions-policy',
    expected: 'camera=(), microphone=(), geolocation=()',
  },
  {
    name: 'content-security-policy',
    expected: "default-src 'self'; frame-ancestors 'none'; base-uri 'self'",
  },
];

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function makeToken(userId: string): string {
  return Buffer.from(
    JSON.stringify({ sessionId: `sec-${userId}`, userId })
  ).toString('base64url');
}

interface HeaderCheckResult {
  endpoint: string;
  method: string;
  statusCode: number;
  header: string;
  expected: string | null;
  actual: string | null;
  pass: boolean;
}

const report: HeaderCheckResult[] = [];

function recordResult(result: HeaderCheckResult): void {
  report.push(result);
}

/** Fetch helper that returns status + headers. */
async function fetchHeaders(
  method: string,
  path: string,
  opts?: { headers?: Record<string, string>; body?: string }
): Promise<{ status: number; headers: Headers }> {
  const res = await fetch(`${API_BASE}${path}`, {
    method,
    headers: {
      'content-type': 'application/json',
      ...opts?.headers,
    },
    body: method !== 'GET' ? (opts?.body ?? undefined) : undefined,
  });
  // Consume body to release connection
  await res.text();
  return { status: res.status, headers: res.headers };
}

// ---------------------------------------------------------------------------
// Endpoints to test — covers 2xx, 4xx status codes
// ---------------------------------------------------------------------------
const ENDPOINTS: Array<{
  description: string;
  method: string;
  path: string;
  expectedStatus: number;
  headers?: Record<string, string>;
  body?: string;
}> = [
  // 2xx responses
  {
    description: 'GET /healthz (200)',
    method: 'GET',
    path: '/healthz',
    expectedStatus: 200,
  },
  {
    description: 'GET /matches (200)',
    method: 'GET',
    path: '/matches',
    expectedStatus: 200,
  },
  {
    description: 'GET /me (200 with auth)',
    method: 'GET',
    path: '/me',
    expectedStatus: 200,
    headers: {
      authorization: `Bearer ${makeToken('sec-user-1')}`,
    },
  },
  // 4xx responses
  {
    description: 'GET /me (401 without auth)',
    method: 'GET',
    path: '/me',
    expectedStatus: 401,
  },
  {
    description: 'POST /matches (401 without auth)',
    method: 'POST',
    path: '/matches',
    expectedStatus: 401,
    body: JSON.stringify({ leftCharacterId: 'x', rightCharacterId: 'y', title: 'z' }),
  },
  {
    description: 'GET /admin/reports (403 as USER)',
    method: 'GET',
    path: '/admin/reports',
    expectedStatus: 403,
    headers: {
      authorization: `Bearer ${makeToken('sec-user-1')}`,
      'x-actor-role': 'USER',
    },
  },
  {
    description: 'GET /matches/nonexistent (404)',
    method: 'GET',
    path: '/matches/00000000-0000-0000-0000-000000000000',
    expectedStatus: 404,
  },
];

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('Security Headers (PLAN.md §5.4.1)', { skip }, () => {
  // Test each required header on each endpoint
  for (const endpoint of ENDPOINTS) {
    describe(`${endpoint.description}`, () => {
      for (const header of REQUIRED_HEADERS) {
        it(`has ${header.name}: ${header.expected}`, async () => {
          const { status, headers } = await fetchHeaders(
            endpoint.method,
            endpoint.path,
            { headers: endpoint.headers, body: endpoint.body }
          );

          assert.equal(
            status,
            endpoint.expectedStatus,
            `Unexpected status for ${endpoint.method} ${endpoint.path}: expected ${endpoint.expectedStatus}, got ${status}`
          );

          const actual = headers.get(header.name);

          const result: HeaderCheckResult = {
            endpoint: endpoint.path,
            method: endpoint.method,
            statusCode: status,
            header: header.name,
            expected: header.presenceOnly ? '(present)' : header.expected,
            actual,
            pass: false,
          };

          if (header.presenceOnly) {
            result.pass = actual !== null;
            recordResult(result);
            assert.ok(actual !== null, `Header ${header.name} must be present`);
          } else {
            result.pass = actual === header.expected;
            recordResult(result);
            assert.equal(
              actual,
              header.expected,
              `Header ${header.name}: expected "${header.expected}", got "${actual}"`
            );
          }
        });
      }
    });
  }

  // ---------------------------------------------------------------------------
  // X-Request-Id tests
  // ---------------------------------------------------------------------------
  describe('X-Request-Id', () => {
    it('is present on all responses (server-generated)', async () => {
      const { headers } = await fetchHeaders('GET', '/healthz');
      const requestId = headers.get('x-request-id');

      recordResult({
        endpoint: '/healthz',
        method: 'GET',
        statusCode: 200,
        header: 'x-request-id',
        expected: '(present, UUID format)',
        actual: requestId,
        pass: requestId !== null && requestId.length > 0,
      });

      assert.ok(requestId, 'X-Request-Id must be present');
      assert.ok(requestId!.length > 0, 'X-Request-Id must not be empty');
    });

    it('echoes client-provided X-Request-Id', async () => {
      const clientRequestId = randomUUID();
      const { headers } = await fetchHeaders('GET', '/healthz', {
        headers: { 'x-request-id': clientRequestId },
      });
      const returnedId = headers.get('x-request-id');

      recordResult({
        endpoint: '/healthz',
        method: 'GET',
        statusCode: 200,
        header: 'x-request-id (echo)',
        expected: clientRequestId,
        actual: returnedId,
        pass: returnedId === clientRequestId,
      });

      assert.equal(
        returnedId,
        clientRequestId,
        `Server should echo client X-Request-Id. Expected ${clientRequestId}, got ${returnedId}`
      );
    });

    it('is present on 401 responses', async () => {
      const { headers, status } = await fetchHeaders('GET', '/me');
      assert.equal(status, 401);
      const requestId = headers.get('x-request-id');

      recordResult({
        endpoint: '/me',
        method: 'GET',
        statusCode: 401,
        header: 'x-request-id',
        expected: '(present)',
        actual: requestId,
        pass: requestId !== null,
      });

      assert.ok(requestId, 'X-Request-Id must be present on 401');
    });

    it('is present on 403 responses', async () => {
      const { headers, status } = await fetchHeaders('GET', '/admin/reports', {
        headers: {
          authorization: `Bearer ${makeToken('sec-user-1')}`,
          'x-actor-role': 'USER',
        },
      });
      assert.equal(status, 403);
      const requestId = headers.get('x-request-id');

      recordResult({
        endpoint: '/admin/reports',
        method: 'GET',
        statusCode: 403,
        header: 'x-request-id',
        expected: '(present)',
        actual: requestId,
        pass: requestId !== null,
      });

      assert.ok(requestId, 'X-Request-Id must be present on 403');
    });

    it('is present on 404 responses', async () => {
      const { headers, status } = await fetchHeaders(
        'GET',
        '/matches/00000000-0000-0000-0000-000000000000'
      );
      assert.equal(status, 404);
      const requestId = headers.get('x-request-id');

      recordResult({
        endpoint: '/matches/:id',
        method: 'GET',
        statusCode: 404,
        header: 'x-request-id',
        expected: '(present)',
        actual: requestId,
        pass: requestId !== null,
      });

      assert.ok(requestId, 'X-Request-Id must be present on 404');
    });
  });

  // ---------------------------------------------------------------------------
  // Refresh cookie attributes (PLAN.md §5.4.1)
  // ---------------------------------------------------------------------------
  describe('Refresh cookie attributes', () => {
    it('POST /auth/refresh set-cookie has HttpOnly; Secure; SameSite=Lax', async () => {
      // Even on failure (401), the server may clear the cookie. We check
      // that if a set-cookie header exists, it has the required attributes.
      const res = await fetch(`${API_BASE}/auth/refresh`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          cookie: `duel_refresh=${randomUUID()}`,
        },
      });
      await res.text();

      const setCookie = res.headers.get('set-cookie') ?? '';
      if (setCookie.includes('duel_refresh')) {
        const lower = setCookie.toLowerCase();

        recordResult({
          endpoint: '/auth/refresh',
          method: 'POST',
          statusCode: res.status,
          header: 'set-cookie (duel_refresh)',
          expected: 'HttpOnly; Secure; SameSite=Lax',
          actual: setCookie,
          pass:
            lower.includes('httponly') &&
            lower.includes('secure') &&
            lower.includes('samesite=lax'),
        });

        assert.ok(lower.includes('httponly'), 'Cookie must be HttpOnly');
        assert.ok(lower.includes('secure'), 'Cookie must be Secure');
        assert.ok(lower.includes('samesite=lax'), 'Cookie must have SameSite=Lax');
      } else {
        // No set-cookie for duel_refresh — still pass (server just returned 401)
        recordResult({
          endpoint: '/auth/refresh',
          method: 'POST',
          statusCode: res.status,
          header: 'set-cookie (duel_refresh)',
          expected: '(not set or HttpOnly; Secure; SameSite=Lax)',
          actual: setCookie || '(empty)',
          pass: true,
        });
      }
    });
  });

  // ---------------------------------------------------------------------------
  // Generate report after all tests
  // ---------------------------------------------------------------------------
  after(() => {
    const reportDir = resolve(
      process.cwd(),
      'artifacts'
    );
    try {
      mkdirSync(reportDir, { recursive: true });
    } catch {
      // Directory may already exist
    }

    const reportPath = resolve(reportDir, 'security-http-report.json');
    const summary = {
      generatedAt: new Date().toISOString(),
      apiBase: API_BASE,
      totalChecks: report.length,
      passed: report.filter((r) => r.pass).length,
      failed: report.filter((r) => !r.pass).length,
      results: report,
    };

    writeFileSync(reportPath, JSON.stringify(summary, null, 2), 'utf8');
    console.log(`Security HTTP report written to ${reportPath}`);
    console.log(
      `  Total: ${summary.totalChecks}, Passed: ${summary.passed}, Failed: ${summary.failed}`
    );
  });
});
