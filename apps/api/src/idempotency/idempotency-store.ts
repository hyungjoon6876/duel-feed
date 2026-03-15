import { createHash } from 'node:crypto';

type IdempotencyRecord = {
  requestHash: string;
  status: number;
  body: unknown;
  headers?: Record<string, string>;
  expiresAtMs: number;
};

export type ReplayResult =
  | { type: 'miss' }
  | { type: 'replay'; status: number; body: unknown; headers?: Record<string, string> }
  | { type: 'conflict' };

function stableStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;

  const entries = Object.entries(value as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b));
  return `{${entries
    .map(([key, val]) => `${JSON.stringify(key)}:${stableStringify(val)}`)
    .join(',')}}`;
}

function sha256(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

export class IdempotencyStore {
  private readonly records = new Map<string, IdempotencyRecord>();

  constructor(private readonly ttlMs: number = 24 * 60 * 60 * 1000) {}

  check(scope: string, key: string, body: unknown, nowMs: number = Date.now()): ReplayResult {
    this.cleanup(nowMs);

    const requestHash = sha256(stableStringify(body));
    const record = this.records.get(`${scope}:${key}`);
    if (!record) return { type: 'miss' };
    if (record.requestHash !== requestHash) return { type: 'conflict' };

    return {
      type: 'replay',
      status: record.status,
      body: record.body,
      headers: record.headers
    };
  }

  save(scope: string, key: string, body: unknown, response: { status: number; body: unknown; headers?: Record<string, string> }, nowMs: number = Date.now()) {
    this.records.set(`${scope}:${key}`, {
      requestHash: sha256(stableStringify(body)),
      status: response.status,
      body: response.body,
      headers: response.headers,
      expiresAtMs: nowMs + this.ttlMs
    });
  }

  private cleanup(nowMs: number) {
    for (const [key, value] of this.records.entries()) {
      if (value.expiresAtMs <= nowMs) this.records.delete(key);
    }
  }
}
