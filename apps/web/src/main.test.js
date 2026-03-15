import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';

import { createWebServer } from './main.js';

async function request(path, port) {
  const response = await fetch(`http://127.0.0.1:${port}${path}`);
  const body = await response.text();
  return { status: response.status, body, headers: response.headers };
}

test('GET /healthz returns ok payload', async () => {
  const server = createWebServer();
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');

  const address = server.address();
  assert.ok(address && typeof address === 'object');

  const response = await request('/healthz', address.port);
  assert.equal(response.status, 200);
  assert.match(response.body, /"status":"ok"/);

  await new Promise((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
});
