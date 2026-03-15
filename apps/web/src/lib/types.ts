// ── Domain enums (mirror DB schema) ──────────────────────────────

export type UserRole = 'USER' | 'CREATOR' | 'MODERATOR' | 'ADMIN';
export type UserStatus = 'active' | 'suspended' | 'deleted';

export type MatchStatus =
  | 'draft'
  | 'evaluating'
  | 'evaluated'
  | 'evaluation_failed'
  | 'limited'
  | 'archived';

export type CommentStatus = 'visible' | 'hidden' | 'deleted';
export type ReportStatus = 'open' | 'in_review' | 'dismissed' | 'action_taken' | 'escalated';
export type ReportType = 'copyright' | 'harassment' | 'spam' | 'other';

// ── Resource types ───────────────────────────────────────────────

export interface User {
  id: string;
  displayName: string;
  role: UserRole;
  status: UserStatus;
  createdAt: string;
}

export interface Character {
  id: string;
  name: string;
  tagline: string;
  imageUrl: string | null;
  creatorId: string;
  createdAt: string;
}

export interface Match {
  id: string;
  characterA: Character;
  characterB: Character;
  status: MatchStatus;
  winnerId: string | null;
  evaluation: string | null;
  voteCountA: number;
  voteCountB: number;
  commentCount: number;
  createdAt: string;
  evaluatedAt: string | null;
}

export interface MatchSummary {
  id: string;
  characterAName: string;
  characterBName: string;
  characterAImage: string | null;
  characterBImage: string | null;
  status: MatchStatus;
  winnerId: string | null;
  voteCountA: number;
  voteCountB: number;
  commentCount: number;
  createdAt: string;
}

export interface Vote {
  id: string;
  matchId: string;
  characterId: string;
  userId: string;
  createdAt: string;
}

export interface Comment {
  id: string;
  matchId: string;
  userId: string;
  userDisplayName: string;
  body: string;
  status: CommentStatus;
  createdAt: string;
}

export interface Report {
  id: string;
  type: ReportType;
  targetType: 'match' | 'comment' | 'character';
  targetId: string;
  reason: string;
  status: ReportStatus;
  reporterId: string;
  createdAt: string;
}

// ── API response envelope ────────────────────────────────────────

export interface ApiMeta {
  nextCursor?: string;
  total?: number;
}

export type ApiResponse<T> =
  | { ok: true; data: T; meta?: ApiMeta }
  | { ok: false; error: { code: string; message: string; retryable: boolean } };
