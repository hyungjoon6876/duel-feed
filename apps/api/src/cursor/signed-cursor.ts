import { createHmac } from 'node:crypto';

export function signCursor(payload: Record<string, string>, secret: string): string {
  const json = JSON.stringify(payload);
  const payloadB64 = Buffer.from(json).toString('base64url');
  const hmac = createHmac('sha256', secret).update(payloadB64).digest('base64url');
  return `${payloadB64}.${hmac}`;
}

export type VerifyResult =
  | { ok: true; data: Record<string, string> }
  | { ok: false; code: 'INVALID_CURSOR' | 'CURSOR_TAMPERED' | 'CURSOR_ENDPOINT_MISMATCH' };

export function verifyCursor(cursor: string, secret: string, expectedEndpoint?: string): VerifyResult {
  const dotIdx = cursor.indexOf('.');
  if (dotIdx < 0) return { ok: false, code: 'INVALID_CURSOR' };

  const payloadB64 = cursor.slice(0, dotIdx);
  const signature = cursor.slice(dotIdx + 1);

  const expected = createHmac('sha256', secret).update(payloadB64).digest('base64url');
  if (signature !== expected) return { ok: false, code: 'CURSOR_TAMPERED' };

  try {
    const data = JSON.parse(Buffer.from(payloadB64, 'base64url').toString());
    if (expectedEndpoint && data.endpoint !== expectedEndpoint) {
      return { ok: false, code: 'CURSOR_ENDPOINT_MISMATCH' };
    }
    return { ok: true, data };
  } catch {
    return { ok: false, code: 'INVALID_CURSOR' };
  }
}
