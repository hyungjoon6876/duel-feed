import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';

export type SessionRevocationReason = 'rotation' | 'logout' | 'session_limit' | 'expired' | 'security_reuse';

export type SessionRecord = {
  id: string;
  userId: string;
  refreshTokenHash: string;
  expiresAtMs: number;
  revokedAtMs: number | null;
  revokedReason: SessionRevocationReason | null;
  createdAtMs: number;
};

export type RotateResult =
  | { ok: true; session: SessionRecord; refreshToken: string }
  | { ok: false; reason: 'UNAUTHORIZED' | 'REFRESH_TOKEN_REUSED' };

function sha256(input: string): string {
  return createHash('sha256').update(input).digest('hex');
}

function equalsHash(a: string, b: string) {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  if (left.length !== right.length) return false;
  return timingSafeEqual(left, right);
}

export class AuthSessionStore {
  private readonly sessions = new Map<string, SessionRecord>();

  constructor(
    private readonly maxSessionsPerUser: number = 5,
    private readonly refreshTtlMs: number = 30 * 24 * 60 * 60 * 1000
  ) {}

  issue(userId: string, nowMs: number = Date.now()) {
    const refreshToken = randomBytes(32).toString('hex');
    const refreshTokenHash = sha256(refreshToken);
    const session: SessionRecord = {
      id: randomUUID(),
      userId,
      refreshTokenHash,
      expiresAtMs: nowMs + this.refreshTtlMs,
      revokedAtMs: null,
      revokedReason: null,
      createdAtMs: nowMs
    };

    this.sessions.set(session.id, session);
    this.revokeOldestIfNeeded(userId, nowMs);

    return { session, refreshToken };
  }

  rotate(refreshToken: string, nowMs: number = Date.now()): RotateResult {
    const hashed = sha256(refreshToken);
    const active = [...this.sessions.values()].find((session) => equalsHash(session.refreshTokenHash, hashed));

    if (!active) {
      return { ok: false, reason: 'UNAUTHORIZED' };
    }

    if (active.expiresAtMs <= nowMs) {
      active.revokedAtMs = nowMs;
      active.revokedReason = 'expired';
      return { ok: false, reason: 'UNAUTHORIZED' };
    }

    if (active.revokedAtMs !== null) {
      if (active.revokedReason === 'rotation') {
        active.revokedReason = 'security_reuse';
        this.revokeAllForUser(active.userId, nowMs, 'security_reuse');
        return { ok: false, reason: 'REFRESH_TOKEN_REUSED' };
      }
      return { ok: false, reason: 'UNAUTHORIZED' };
    }

    active.revokedAtMs = nowMs;
    active.revokedReason = 'rotation';
    const replacement = this.issue(active.userId, nowMs);
    return { ok: true, session: replacement.session, refreshToken: replacement.refreshToken };
  }

  revokeByRefreshToken(refreshToken: string, nowMs: number = Date.now()) {
    const hashed = sha256(refreshToken);
    for (const session of this.sessions.values()) {
      if (equalsHash(session.refreshTokenHash, hashed)) {
        session.revokedAtMs = nowMs;
        session.revokedReason = 'logout';
      }
    }
  }

  private revokeAllForUser(userId: string, nowMs: number, reason: SessionRevocationReason) {
    for (const session of this.sessions.values()) {
      if (session.userId === userId) {
        session.revokedAtMs = nowMs;
        session.revokedReason = reason;
      }
    }
  }

  private revokeOldestIfNeeded(userId: string, nowMs: number) {
    const active = [...this.sessions.values()]
      .filter((session) => session.userId === userId && session.revokedAtMs === null)
      .sort((a, b) => a.createdAtMs - b.createdAtMs);

    while (active.length > this.maxSessionsPerUser) {
      const oldest = active.shift();
      if (oldest) {
        oldest.revokedAtMs = nowMs;
        oldest.revokedReason = 'session_limit';
      }
    }
  }
}
