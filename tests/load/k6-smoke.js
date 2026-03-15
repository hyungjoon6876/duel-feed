/**
 * k6 Smoke Test — 10min at 50 RPS (read-heavy)
 *
 * Run:
 *   k6 run tests/load/k6-smoke.js
 *   k6 run --out json=artifacts/k6-summary.json tests/load/k6-smoke.js
 *
 * PLAN.md §14.4: 10min 50 RPS, 5xx < 1%
 */
import http from 'k6/http';
import { check, sleep } from 'k6';
import { Rate, Trend } from 'k6/metrics';

// ---------------------------------------------------------------------------
// Custom metrics
// ---------------------------------------------------------------------------
const listLatency = new Trend('match_list_duration', true);
const detailLatency = new Trend('match_detail_duration', true);
const errorRate = new Rate('custom_error_rate');

// ---------------------------------------------------------------------------
// Options — ramp to 50 VUs over 1 min, hold 8 min, ramp down 1 min
// ---------------------------------------------------------------------------
export const options = {
  stages: [
    { duration: '1m', target: 50 },
    { duration: '8m', target: 50 },
    { duration: '1m', target: 0 },
  ],
  thresholds: {
    http_req_duration: ['p(95)<300', 'p(99)<900'],
    http_req_failed: ['rate<0.01'],
    custom_error_rate: ['rate<0.01'],
  },
  noConnectionReuse: false,
  userAgent: 'k6-smoke/1.0 (duel-feed)',
};

const BASE = __ENV.API_BASE || 'http://localhost:18080/api/v1';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Forge a dev-mode Bearer token (base64url encoded JSON). */
function makeToken(userId) {
  // k6 does not expose Buffer so we use a manual base64url encode via
  // the built-in encoding utilities. We inline a simple approach.
  const json = JSON.stringify({ sessionId: `k6-${userId}`, userId });
  const b64 = encoding.b64encode(json, 'rawurl');
  return b64;
}

// k6 encoding module
import encoding from 'k6/encoding';

function authHeaders(userId, role) {
  return {
    Authorization: `Bearer ${makeToken(userId)}`,
    'X-Actor-Role': role,
    'Content-Type': 'application/json',
  };
}

// ---------------------------------------------------------------------------
// Default function — runs per virtual user iteration
// ---------------------------------------------------------------------------
export default function () {
  // --- Step 1: List matches (read-heavy) ---
  const listRes = http.get(`${BASE}/matches?limit=20`);
  listLatency.add(listRes.timings.duration);

  const listOk = check(listRes, {
    'list matches 200': (r) => r.status === 200,
    'list has data': (r) => {
      try {
        const body = JSON.parse(r.body);
        return body.data !== undefined;
      } catch {
        return false;
      }
    },
  });
  errorRate.add(!listOk);

  // --- Step 2: Get first match detail ---
  try {
    const parsed = JSON.parse(listRes.body);
    const items = parsed.data?.items || parsed.data;
    if (Array.isArray(items) && items.length > 0) {
      const matchId = items[0].id;
      const detailRes = http.get(`${BASE}/matches/${matchId}`);
      detailLatency.add(detailRes.timings.duration);

      const detailOk = check(detailRes, {
        'detail 200': (r) => r.status === 200,
        'detail has id': (r) => {
          try {
            return JSON.parse(r.body).data.id === matchId;
          } catch {
            return false;
          }
        },
      });
      errorRate.add(!detailOk);
    }
  } catch {
    // Parsing failure — skip detail step
  }

  // --- Step 3: Health check (lightweight) ---
  const healthRes = http.get(`${BASE}/healthz`);
  check(healthRes, {
    'healthz 200': (r) => r.status === 200,
  });

  // Pace to ~50 RPS across VUs (each iteration takes ~0.1s pause)
  sleep(0.1);
}

// ---------------------------------------------------------------------------
// Lifecycle hooks
// ---------------------------------------------------------------------------
export function setup() {
  // Validate API is reachable
  const res = http.get(`${BASE}/healthz`);
  if (res.status !== 200) {
    throw new Error(`API health check failed: status=${res.status}`);
  }
  return { startedAt: new Date().toISOString() };
}

export function teardown(data) {
  console.log(`k6 smoke test completed. Started at: ${data.startedAt}`);
}
