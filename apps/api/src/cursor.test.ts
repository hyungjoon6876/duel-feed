import test from 'node:test';
import assert from 'node:assert/strict';
import { decodeCursor, encodeCursor } from '@duel-feed/types';

test('cursor encodes and decodes with signature', () => {
  const secret = 'cursor-test-secret';
  const encoded = encodeCursor(
    {
      endpoint: 'GET:/matches',
      sortKey: '2026-03-01T00:00:00.000Z',
      id: '00000000-0000-0000-0000-000000000001',
      issuedAt: '2026-03-02T00:00:00.000Z',
      filterHash: 'abc'
    },
    secret
  );

  const decoded = decodeCursor(encoded, secret);
  assert.equal(decoded.ok, true);
  if (decoded.ok) {
    assert.equal(decoded.payload.endpoint, 'GET:/matches');
    assert.equal(decoded.payload.filterHash, 'abc');
  }
});

test('cursor rejects tampered signatures', () => {
  const secret = 'cursor-test-secret';
  const encoded = encodeCursor(
    {
      endpoint: 'GET:/matches',
      sortKey: '2026-03-01T00:00:00.000Z',
      id: '00000000-0000-0000-0000-000000000001',
      issuedAt: '2026-03-02T00:00:00.000Z'
    },
    secret
  );

  const tampered = `${encoded.slice(0, -1)}x`;
  const decoded = decodeCursor(tampered, secret);
  assert.equal(decoded.ok, false);
  if (!decoded.ok) {
    assert.equal(decoded.reason, 'invalid_cursor_signature');
  }
});
