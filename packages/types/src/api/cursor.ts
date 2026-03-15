import { createHmac, timingSafeEqual } from 'node:crypto';

export type CursorPayload = {
  endpoint: string;
  sortKey: string;
  id: string;
  issuedAt: string;
  filterHash?: string;
};

function toBase64Url(value: string): string {
  return Buffer.from(value, 'utf8').toString('base64url');
}

function fromBase64Url(value: string): string {
  return Buffer.from(value, 'base64url').toString('utf8');
}

function sign(payloadEncoded: string, secret: string): string {
  return createHmac('sha256', secret).update(payloadEncoded).digest('base64url');
}

export function encodeCursor(payload: CursorPayload, secret: string): string {
  const payloadEncoded = toBase64Url(JSON.stringify(payload));
  const signature = sign(payloadEncoded, secret);
  return `${payloadEncoded}.${signature}`;
}

export type CursorDecodeResult =
  | { ok: true; payload: CursorPayload }
  | { ok: false; reason: 'invalid_cursor_format' | 'invalid_cursor_signature' | 'cursor_payload_invalid' };

export function decodeCursor(cursor: string, secret: string): CursorDecodeResult {
  const [payloadEncoded, signature] = cursor.split('.');
  if (!payloadEncoded || !signature) {
    return { ok: false, reason: 'invalid_cursor_format' };
  }

  const expected = sign(payloadEncoded, secret);
  const expectedBuffer = Buffer.from(expected);
  const signatureBuffer = Buffer.from(signature);
  if (expectedBuffer.length !== signatureBuffer.length || !timingSafeEqual(expectedBuffer, signatureBuffer)) {
    return { ok: false, reason: 'invalid_cursor_signature' };
  }

  try {
    const payload = JSON.parse(fromBase64Url(payloadEncoded)) as CursorPayload;
    if (!payload.endpoint || !payload.sortKey || !payload.id || !payload.issuedAt) {
      return { ok: false, reason: 'cursor_payload_invalid' };
    }

    return { ok: true, payload };
  } catch {
    return { ok: false, reason: 'cursor_payload_invalid' };
  }
}
