/**
 * k6 Soak Test — 2h at 30 RPS (memory leak detection)
 *
 * Run:
 *   k6 run tests/load/k6-soak.js
 *   k6 run --out json=artifacts/k6-summary.json tests/load/k6-soak.js
 *
 * PLAN.md §14.4: 2h 30 RPS, process RSS increase rate < 10%/hour.
 *
 * This test samples /metrics periodically (if accessible) to track RSS
 * growth. The primary purpose is sustained load to surface leaks in
 * connection pools, in-memory stores, or event listeners.
 */
import http from 'k6/http';
import { check, sleep } from 'k6';
import { Rate, Trend, Counter, Gauge } from 'k6/metrics';
import encoding from 'k6/encoding';

// ---------------------------------------------------------------------------
// Custom metrics
// ---------------------------------------------------------------------------
const readLatency = new Trend('read_duration', true);
const writeLatency = new Trend('write_duration', true);
const errorRate = new Rate('custom_error_rate');
const iterationCount = new Counter('total_iterations');
const memoryCheckGauge = new Gauge('memory_check_count');

// ---------------------------------------------------------------------------
// Options — constant 30 VUs for 2 hours
// ---------------------------------------------------------------------------
export const options = {
  stages: [
    { duration: '2m', target: 30 },   // ramp up
    { duration: '116m', target: 30 },  // sustained load (1h56m)
    { duration: '2m', target: 0 },     // ramp down
  ],
  thresholds: {
    http_req_duration: ['p(95)<500', 'p(99)<1500'],
    http_req_failed: ['rate<0.01'],
    custom_error_rate: ['rate<0.02'],
  },
  noConnectionReuse: false,
  userAgent: 'k6-soak/1.0 (duel-feed)',
};

const BASE = __ENV.API_BASE || 'http://localhost:18080/api/v1';
const METRICS_TOKEN = __ENV.METRICS_TOKEN || 'dev-internal-metrics-token';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------
function makeToken(userId) {
  const json = JSON.stringify({ sessionId: `k6-soak-${userId}`, userId });
  return encoding.b64encode(json, 'rawurl');
}

function authHeaders(userId, role) {
  return {
    Authorization: `Bearer ${makeToken(userId)}`,
    'X-Actor-Role': role || 'USER',
    'Content-Type': 'application/json',
  };
}

// Known seed data
const MATCH_ID = 'eab5b58f-2ddf-4a7f-b6ef-f3db6af7ba20';
const MATCH_DETAIL_ID = 'af58ca31-7d77-47cc-a371-ac0fd2fcefb2';

let vuIteration = 0;

// ---------------------------------------------------------------------------
// Default function — mixed reads/writes at ~30 RPS across 30 VUs
// ---------------------------------------------------------------------------
export default function () {
  vuIteration++;
  iterationCount.add(1);
  const userId = `k6-soak-${__VU}-${vuIteration}`;

  const roll = Math.random();

  if (roll < 0.35) {
    // --- Read: list matches ---
    const res = http.get(`${BASE}/matches?limit=20`);
    readLatency.add(res.timings.duration);
    const ok = check(res, { 'list 200': (r) => r.status === 200 });
    errorRate.add(!ok);
  } else if (roll < 0.55) {
    // --- Read: match detail (alternating IDs) ---
    const id = Math.random() < 0.5 ? MATCH_ID : MATCH_DETAIL_ID;
    const res = http.get(`${BASE}/matches/${id}`);
    readLatency.add(res.timings.duration);
    const ok = check(res, { 'detail 200': (r) => r.status === 200 });
    errorRate.add(!ok);
  } else if (roll < 0.70) {
    // --- Read: comments list ---
    const res = http.get(`${BASE}/matches/${MATCH_ID}/comments?limit=20`);
    readLatency.add(res.timings.duration);
    const ok = check(res, {
      'comments 200': (r) => r.status === 200,
    });
    errorRate.add(!ok);
  } else if (roll < 0.80) {
    // --- Write: vote (most will 409 after first vote) ---
    const side = Math.random() < 0.5 ? 'left' : 'right';
    const res = http.post(
      `${BASE}/matches/${MATCH_ID}/votes`,
      JSON.stringify({ side }),
      { headers: authHeaders(userId, 'USER') }
    );
    writeLatency.add(res.timings.duration);
    const ok = check(res, {
      'vote ok': (r) => r.status === 201 || r.status === 409,
    });
    errorRate.add(!ok);
  } else if (roll < 0.90) {
    // --- Write: comment ---
    const res = http.post(
      `${BASE}/matches/${MATCH_ID}/comments`,
      JSON.stringify({ content: `soak comment #${vuIteration} from VU ${__VU}` }),
      { headers: authHeaders(userId, 'USER') }
    );
    writeLatency.add(res.timings.duration);
    const ok = check(res, {
      'comment ok': (r) => r.status === 201 || r.status === 429,
    });
    errorRate.add(!ok);
  } else if (roll < 0.95) {
    // --- Health check ---
    const res = http.get(`${BASE}/healthz`);
    readLatency.add(res.timings.duration);
    check(res, { 'healthz 200': (r) => r.status === 200 });
  } else {
    // --- Memory probe: query /metrics endpoint ---
    const res = http.get(`${BASE}/metrics`, {
      headers: { 'X-Metrics-Internal-Token': METRICS_TOKEN },
    });
    if (res.status === 200) {
      memoryCheckGauge.add(1);
      // Log RSS data to k6 output for post-analysis
      const lines = (res.body || '').split('\n');
      const rssLine = lines.find((l) => l.startsWith('process_resident_memory_bytes'));
      if (rssLine) {
        console.log(`[soak-memory] ${rssLine} at ${new Date().toISOString()}`);
      }
    }
  }

  // Pace: ~1 iteration/sec per VU = ~30 RPS total
  sleep(0.8 + Math.random() * 0.4);
}

// ---------------------------------------------------------------------------
// Lifecycle
// ---------------------------------------------------------------------------
export function setup() {
  const res = http.get(`${BASE}/healthz`);
  if (res.status !== 200) {
    throw new Error(`API health check failed: status=${res.status}`);
  }

  // Capture initial metrics for post-run comparison
  const metricsRes = http.get(`${BASE}/metrics`, {
    headers: { 'X-Metrics-Internal-Token': METRICS_TOKEN },
  });

  return {
    startedAt: new Date().toISOString(),
    initialMetrics: metricsRes.status === 200 ? metricsRes.body : null,
  };
}

export function teardown(data) {
  // Capture final metrics
  const metricsRes = http.get(`${BASE}/metrics`, {
    headers: { 'X-Metrics-Internal-Token': METRICS_TOKEN },
  });

  console.log(`k6 soak test completed.`);
  console.log(`  Started at: ${data.startedAt}`);
  console.log(`  Ended at:   ${new Date().toISOString()}`);
  if (metricsRes.status === 200) {
    console.log(`  Final metrics snapshot:`);
    console.log(metricsRes.body);
  }
}
