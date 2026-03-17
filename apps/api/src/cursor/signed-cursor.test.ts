import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { signCursor, verifyCursor } from './signed-cursor.ts';

const SECRET = 'test-secret-key-for-hmac';

describe('signCursor / verifyCursor', () => {
  it('sign and verify round-trip succeeds', () => {
    const payload = { endpoint: '/api/feed', after: 'abc123' };
    const cursor = signCursor(payload, SECRET);
    const result = verifyCursor(cursor, SECRET);
    assert.deepStrictEqual(result, { ok: true, data: payload });
  });

  it('tampered cursor fails verification', () => {
    const cursor = signCursor({ endpoint: '/api/feed' }, SECRET);
    const tampered = cursor.slice(0, -1) + 'X';
    const result = verifyCursor(tampered, SECRET);
    assert.deepStrictEqual(result, { ok: false, code: 'CURSOR_TAMPERED' });
  });

  it('cursor for wrong endpoint returns CURSOR_ENDPOINT_MISMATCH', () => {
    const cursor = signCursor({ endpoint: '/api/feed' }, SECRET);
    const result = verifyCursor(cursor, SECRET, '/api/votes');
    assert.deepStrictEqual(result, { ok: false, code: 'CURSOR_ENDPOINT_MISMATCH' });
  });

  it('cursor without dot returns INVALID_CURSOR', () => {
    const result = verifyCursor('nodothere', SECRET);
    assert.deepStrictEqual(result, { ok: false, code: 'INVALID_CURSOR' });
  });

  it('malformed base64 returns INVALID_CURSOR', () => {
    // Build a cursor with valid HMAC over garbage that is not valid JSON
    const garbage = '!!!not-base64';
    const hmac = createHmac('sha256', SECRET).update(garbage).digest('base64url');
    const result = verifyCursor(`${garbage}.${hmac}`, SECRET);
    assert.deepStrictEqual(result, { ok: false, code: 'INVALID_CURSOR' });
  });

  it('verify without expectedEndpoint accepts any endpoint', () => {
    const cursor = signCursor({ endpoint: '/api/anything' }, SECRET);
    const result = verifyCursor(cursor, SECRET);
    assert.equal(result.ok, true);
    assert.ok(result.ok && result.data.endpoint === '/api/anything');
  });

  it('payload data is preserved exactly', () => {
    const payload = {
      endpoint: '/api/feed',
      after: 'cursor-id-999',
      userId: 'user-42',
      extra: 'value with spaces & symbols!',
    };
    const cursor = signCursor(payload, SECRET);
    const result = verifyCursor(cursor, SECRET);
    assert.equal(result.ok, true);
    assert.ok(result.ok);
    assert.deepStrictEqual(result.data, payload);
  });
});
