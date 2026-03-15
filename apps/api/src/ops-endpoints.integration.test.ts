import { after, test } from 'node:test';
import assert from 'node:assert/strict';

process.env.DUEL_FEED_DISABLE_LISTEN = '1';
process.env.CURSOR_SIGNING_SECRET = 'c'.repeat(32);
process.env.GOOGLE_CLIENT_ID = process.env.GOOGLE_CLIENT_ID ?? 'integration-google-client';
process.env.GOOGLE_CALLBACK_URL = process.env.GOOGLE_CALLBACK_URL ?? 'https://duel-api.example.com/api/v1/auth/google/callback';
process.env.DATABASE_URL = process.env.DATABASE_URL ?? 'postgresql://integration';
process.env.REDIS_URL = process.env.REDIS_URL ?? 'redis://integration';
process.env.QUEUE_PREFIX = process.env.QUEUE_PREFIX ?? 'duel';
process.env.QUEUE_ENV_SUFFIX = process.env.QUEUE_ENV_SUFFIX ?? 'dev';
process.env.AI_API_KEY = process.env.AI_API_KEY ?? 'integration-ai-key';
process.env.JWT_ACCESS_SECRET = process.env.JWT_ACCESS_SECRET ?? 'x'.repeat(32);
process.env.JWT_REFRESH_SECRET = process.env.JWT_REFRESH_SECRET ?? 'y'.repeat(32);
process.env.METRICS_INTERNAL_TOKEN = process.env.METRICS_INTERNAL_TOKEN ?? 'integration-metrics-token';
process.env.CLOUDFLARE_ACCESS_AUD = process.env.CLOUDFLARE_ACCESS_AUD ?? 'cf-aud-ops';

const { createApiServer } = await import('./main.js');
const server = createApiServer();
await new Promise<void>((resolve) => server.listen(0, resolve));
const address = server.address();
if (!address || typeof address === 'string') {
  throw new Error('Failed to bind integration server');
}
const baseUrl = `http://127.0.0.1:${address.port}`;

after(async () => {
  await new Promise<void>((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
  });
});

test('health and readiness endpoints return ok/ready on both public and versioned paths', async () => {
  for (const path of ['/healthz', '/api/v1/healthz']) {
    const response = await fetch(`${baseUrl}${path}`);
    assert.equal(response.status, 200);

    const body = (await response.json()) as { data: { status: string } };
    assert.equal(body.data.status, 'ok');
  }

  for (const path of ['/readyz', '/api/v1/readyz']) {
    const response = await fetch(`${baseUrl}${path}`);
    assert.equal(response.status, 200);

    const body = (await response.json()) as { data: { status: string } };
    assert.equal(body.data.status, 'ready');
  }
});

test('metrics stays internal-only on both public and versioned paths', async () => {
  for (const path of ['/metrics', '/api/v1/metrics']) {
    const forbidden = await fetch(`${baseUrl}${path}`);
    assert.equal(forbidden.status, 403);

    const forbiddenBody = (await forbidden.json()) as { error: { details?: { reason?: string } } };
    assert.equal(forbiddenBody.error.details?.reason, 'metrics_internal_only');

    const allowed = await fetch(`${baseUrl}${path}`, {
      headers: { 'x-metrics-internal-token': 'integration-metrics-token' }
    });
    assert.equal(allowed.status, 200);

    const metricsBody = await allowed.text();
    assert.match(metricsBody, /report_assignment_samples_total\s+\d+/);
  }
});

function makeToken(userId: string) {
  return Buffer.from(JSON.stringify({ sessionId: 'ops-session', userId })).toString('base64url');
}

test('admin routes reject authenticated requests that lack Cloudflare Access assertion', async () => {
  const response = await fetch(`${baseUrl}/api/v1/admin/reports`, {
    headers: {
      authorization: `Bearer ${makeToken('admin-user')}`
    }
  });
  assert.equal(response.status, 403);

  const body = (await response.json()) as { error: { details?: { reason?: string } } };
  assert.equal(body.error.details?.reason, 'cloudflare_access_token_required');
});
