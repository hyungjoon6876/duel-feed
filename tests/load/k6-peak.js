/**
 * k6 Peak Test — 5min at 100 RPS (mixed read/write)
 *
 * Run:
 *   k6 run tests/load/k6-peak.js
 *   k6 run --out json=artifacts/k6-summary.json tests/load/k6-peak.js
 *
 * PLAN.md §14.4: 5min 100 RPS, p95 read/write targets
 *   - p95 read  < 300ms
 *   - p95 write < 500ms
 */
import http from 'k6/http';
import { check, sleep } from 'k6';
import { Rate, Trend, Counter } from 'k6/metrics';
import encoding from 'k6/encoding';

// ---------------------------------------------------------------------------
// Custom metrics
// ---------------------------------------------------------------------------
const readLatency = new Trend('read_duration', true);
const writeLatency = new Trend('write_duration', true);
const errorRate = new Rate('custom_error_rate');
const voteCount = new Counter('votes_created');
const commentCount = new Counter('comments_created');

// ---------------------------------------------------------------------------
// Options — ramp to 100 VUs over 30s, hold 4min, ramp down 30s
// ---------------------------------------------------------------------------
export const options = {
  stages: [
    { duration: '30s', target: 100 },
    { duration: '4m', target: 100 },
    { duration: '30s', target: 0 },
  ],
  thresholds: {
    read_duration: ['p(95)<300'],
    write_duration: ['p(95)<500'],
    http_req_failed: ['rate<0.01'],
    custom_error_rate: ['rate<0.05'],
  },
  noConnectionReuse: false,
  userAgent: 'k6-peak/1.0 (duel-feed)',
};

const BASE = __ENV.API_BASE || 'http://localhost:18080/api/v1';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------
function makeToken(userId) {
  const json = JSON.stringify({ sessionId: `k6-${userId}`, userId });
  return encoding.b64encode(json, 'rawurl');
}

function authHeaders(userId, role) {
  return {
    Authorization: `Bearer ${makeToken(userId)}`,
    'X-Actor-Role': role || 'USER',
    'Content-Type': 'application/json',
  };
}

// Unique IDs per VU iteration
let vuIteration = 0;

// Known match ID from seed data
const MATCH_ID = 'eab5b58f-2ddf-4a7f-b6ef-f3db6af7ba20';

// ---------------------------------------------------------------------------
// Default function — 70% reads, 30% writes
// ---------------------------------------------------------------------------
export default function () {
  vuIteration++;
  const userId = `k6-user-${__VU}-${vuIteration}`;

  const roll = Math.random();

  if (roll < 0.40) {
    // --- Read: list matches ---
    const res = http.get(`${BASE}/matches?limit=20`);
    readLatency.add(res.timings.duration);
    const ok = check(res, { 'list 200': (r) => r.status === 200 });
    errorRate.add(!ok);
  } else if (roll < 0.70) {
    // --- Read: match detail ---
    const res = http.get(`${BASE}/matches/${MATCH_ID}`);
    readLatency.add(res.timings.duration);
    const ok = check(res, { 'detail 200': (r) => r.status === 200 });
    errorRate.add(!ok);
  } else if (roll < 0.85) {
    // --- Write: vote ---
    const side = Math.random() < 0.5 ? 'left' : 'right';
    const res = http.post(
      `${BASE}/matches/${MATCH_ID}/votes`,
      JSON.stringify({ side }),
      { headers: authHeaders(userId, 'USER') }
    );
    writeLatency.add(res.timings.duration);
    // 201=created, 409=already voted (expected for repeat VUs)
    const ok = check(res, {
      'vote 201 or 409': (r) => r.status === 201 || r.status === 409,
    });
    errorRate.add(!ok);
    if (res.status === 201) voteCount.add(1);
  } else if (roll < 0.95) {
    // --- Write: comment ---
    const res = http.post(
      `${BASE}/matches/${MATCH_ID}/comments`,
      JSON.stringify({ content: `k6 peak test comment from ${userId}` }),
      { headers: authHeaders(userId, 'USER') }
    );
    writeLatency.add(res.timings.duration);
    // 201=created, 429=rate limited
    const ok = check(res, {
      'comment 201 or 429': (r) => r.status === 201 || r.status === 429,
    });
    errorRate.add(!ok);
    if (res.status === 201) commentCount.add(1);
  } else {
    // --- Read: health check ---
    const res = http.get(`${BASE}/healthz`);
    readLatency.add(res.timings.duration);
    check(res, { 'healthz 200': (r) => r.status === 200 });
  }

  // Pace to keep ~100 RPS across 100 VUs
  sleep(0.05 + Math.random() * 0.05);
}

// ---------------------------------------------------------------------------
// Lifecycle
// ---------------------------------------------------------------------------
export function setup() {
  const res = http.get(`${BASE}/healthz`);
  if (res.status !== 200) {
    throw new Error(`API health check failed: status=${res.status}`);
  }
  return { startedAt: new Date().toISOString() };
}

export function teardown(data) {
  console.log(`k6 peak test completed. Started at: ${data.startedAt}`);
}
