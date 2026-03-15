import { randomUUID } from 'node:crypto';
import type { DbOAuthStateAdapter, OAuthConsumeResult, OAuthStateRecord } from './oauth-state-store.js';

type OAuthStateRow = {
  state_hash: string;
  pkce_verifier_hash: string;
  redirect_uri: string;
  expires_at: string | Date;
  consumed_at: string | Date | null;
};

export interface OAuthStateSqlExecutor {
  queryOne(sql: string, params: readonly unknown[]): unknown;
  execute(sql: string, params: readonly unknown[]): number;
}

function toIsoFromMs(ms: number): string {
  return new Date(ms).toISOString();
}

function toMs(value: string | Date): number {
  return value instanceof Date ? value.getTime() : Date.parse(value);
}

export class SqlOAuthStateAdapter implements DbOAuthStateAdapter {
  constructor(
    private readonly db: OAuthStateSqlExecutor,
    private readonly redirectUri: string = '/api/v1/auth/google/callback'
  ) {}

  create(record: OAuthStateRecord): void {
    const inserted = this.db.execute(
      `insert into oauth_states (id, state_hash, pkce_verifier_hash, redirect_uri, expires_at, consumed_at)
       values ($1::uuid, $2, $3, $4, $5::timestamptz, null)`,
      [randomUUID(), record.stateHash, record.pkceVerifierHash, this.redirectUri, toIsoFromMs(record.expiresAtMs)]
    );

    if (inserted !== 1) {
      throw new Error('oauth_state_db_write_failed');
    }
  }

  consume(params: { stateHash: string; pkceVerifierHash: string; nowMs: number }): OAuthConsumeResult {
    try {
      const row = this.db.queryOne(
        `select state_hash, pkce_verifier_hash, redirect_uri, expires_at, consumed_at
           from oauth_states
          where state_hash = $1
            and redirect_uri = $2`,
        [params.stateHash, this.redirectUri]
      );

      const typedRow = row as OAuthStateRow | undefined;

      if (!typedRow || typedRow.consumed_at !== null) {
        return { valid: false, reason: 'oauth_state_invalid' };
      }

      if (typedRow.redirect_uri !== this.redirectUri) {
        return { valid: false, reason: 'oauth_state_invalid' };
      }

      if (toMs(typedRow.expires_at) < params.nowMs) {
        return { valid: false, reason: 'oauth_state_expired' };
      }

      if (typedRow.pkce_verifier_hash !== params.pkceVerifierHash) {
        return { valid: false, reason: 'pkce_verification_failed' };
      }

      const updated = this.db.execute(
        `update oauth_states
            set consumed_at = $2::timestamptz
          where state_hash = $1
            and pkce_verifier_hash = $3
            and redirect_uri = $4
            and expires_at >= $2::timestamptz
            and consumed_at is null`,
        [params.stateHash, toIsoFromMs(params.nowMs), params.pkceVerifierHash, this.redirectUri]
      );

      if (updated === 0) {
        return { valid: false, reason: 'oauth_state_invalid' };
      }

      return { valid: true };
    } catch {
      return { valid: false, reason: 'oauth_state_invalid' };
    }
  }
}
