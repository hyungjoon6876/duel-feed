import { createHash, randomBytes } from 'node:crypto';

export type OAuthStartPayload = {
  state: string;
  pkceVerifier: string;
  pkceChallenge: string;
  expiresAt: Date;
};

export type OAuthConsumeResult = {
  valid: boolean;
  reason?: 'oauth_state_invalid' | 'oauth_state_expired' | 'pkce_verification_failed';
};

export interface OAuthStateStorePort {
  create(nowMs?: number): OAuthStartPayload;
  consume(params: { state: string; pkceVerifier: string }, nowMs?: number): OAuthConsumeResult;
}

export type OAuthStateRecord = {
  stateHash: string;
  pkceVerifierHash: string;
  expiresAtMs: number;
  consumedAtMs: number | null;
};

export interface OAuthStateRepositoryPort {
  create(record: OAuthStateRecord): void;
  consume(params: { stateHash: string; pkceVerifierHash: string; nowMs: number }): OAuthConsumeResult;
}

export const OAUTH_STATE_ONE_TIME_TTL_MS = 10 * 60 * 1000;

function sha256(input: string): string {
  return createHash('sha256').update(input).digest('hex');
}

function base64UrlEncode(buffer: Buffer): string {
  return buffer
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/g, '');
}

export function derivePkceChallenge(verifier: string): string {
  const digest = createHash('sha256').update(verifier).digest();
  return base64UrlEncode(digest);
}

export class InMemoryOAuthStateRepository implements OAuthStateRepositoryPort {
  private readonly records = new Map<string, OAuthStateRecord>();

  create(record: OAuthStateRecord): void {
    this.records.set(record.stateHash, record);
  }

  consume(params: { stateHash: string; pkceVerifierHash: string; nowMs: number }): OAuthConsumeResult {
    const record = this.records.get(params.stateHash);
    if (!record || record.consumedAtMs !== null) {
      return { valid: false, reason: 'oauth_state_invalid' };
    }

    if (record.expiresAtMs < params.nowMs) {
      return { valid: false, reason: 'oauth_state_expired' };
    }

    if (record.pkceVerifierHash !== params.pkceVerifierHash) {
      return { valid: false, reason: 'pkce_verification_failed' };
    }

    record.consumedAtMs = params.nowMs;
    return { valid: true };
  }
}

export interface DbOAuthStateAdapter {
  create(record: OAuthStateRecord): void;
  consume(params: { stateHash: string; pkceVerifierHash: string; nowMs: number }): OAuthConsumeResult;
}

export class DbOAuthStateRepository implements OAuthStateRepositoryPort {
  constructor(private readonly adapter: DbOAuthStateAdapter) {}

  create(record: OAuthStateRecord): void {
    this.adapter.create(record);
  }

  consume(params: { stateHash: string; pkceVerifierHash: string; nowMs: number }): OAuthConsumeResult {
    return this.adapter.consume(params);
  }
}

export class OAuthStateStore implements OAuthStateStorePort {
  constructor(
    private readonly ttlMs: number = OAUTH_STATE_ONE_TIME_TTL_MS,
    private readonly repository: OAuthStateRepositoryPort = new InMemoryOAuthStateRepository()
  ) {}

  create(nowMs: number = Date.now()): OAuthStartPayload {
    const state = randomBytes(16).toString('hex');
    const pkceVerifier = base64UrlEncode(randomBytes(48));
    const record: OAuthStateRecord = {
      stateHash: sha256(state),
      pkceVerifierHash: sha256(pkceVerifier),
      expiresAtMs: nowMs + this.ttlMs,
      consumedAtMs: null
    };
    this.repository.create(record);

    return {
      state,
      pkceVerifier,
      pkceChallenge: derivePkceChallenge(pkceVerifier),
      expiresAt: new Date(record.expiresAtMs)
    };
  }

  consume(params: { state: string; pkceVerifier: string }, nowMs: number = Date.now()): OAuthConsumeResult {
    return this.repository.consume({
      stateHash: sha256(params.state),
      pkceVerifierHash: sha256(params.pkceVerifier),
      nowMs
    });
  }
}

type OAuthStateBackend = 'memory' | 'db';

export function createOAuthStateStore(options: {
  ttlMs?: number;
  backend?: OAuthStateBackend;
  repository?: OAuthStateRepositoryPort;
  allowInMemoryFallback?: boolean;
} = {}): OAuthStateStorePort {
  const ttlMs = options.ttlMs ?? OAUTH_STATE_ONE_TIME_TTL_MS;
  const backend = options.backend ?? 'memory';

  if (backend === 'db') {
    if (options.repository) {
      return new OAuthStateStore(ttlMs, options.repository);
    }
    if (options.allowInMemoryFallback) {
      return new OAuthStateStore(ttlMs, new InMemoryOAuthStateRepository());
    }
    throw new Error('oauth_state_db_not_configured');
  }

  return new OAuthStateStore(ttlMs, options.repository ?? new InMemoryOAuthStateRepository());
}
