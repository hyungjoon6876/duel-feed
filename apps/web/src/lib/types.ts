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

export interface Appeal {
  id: string;
  reportId: string;
  reason: string;
  evidenceUrls: string[];
  createdAt: string;
}

export interface CharacterDetail extends Character {
  summary: string;
  stats: CharacterStats;
  isOriginalConfirmed: boolean;
  visibility: 'public' | 'unlisted' | 'private';
  matchCount: number;
  winCount: number;
}

export interface CharacterStats {
  power: number;
  speed: number;
  range: number;
  durability: number;
  precision: number;
}

export type OperationStatus = 'pending' | 'running' | 'completed' | 'failed';

export interface Operation {
  id: string;
  type: string;
  status: OperationStatus;
  progress: number;
  result: string | null;
  createdAt: string;
  completedAt: string | null;
}

export type LegalRequestStatus = 'received' | 'limited' | 'resolved' | 'rejected';
export type LegalRequestType = 'dmca' | 'court_order' | 'privacy_request' | 'other';

export interface LegalRequest {
  id: string;
  type: LegalRequestType;
  targetType: string;
  targetId: string;
  requesterName: string;
  reason: string;
  status: LegalRequestStatus;
  legalHold: boolean;
  dueAt: string | null;
  resolvedBy: string | null;
  resolvedReason: string | null;
  createdAt: string;
  resolvedAt: string | null;
}

export type AppealStatus = 'submitted' | 'accepted' | 'rejected';

export interface AppealDetail {
  id: string;
  reportId: string;
  appellantId: string;
  appellantName: string;
  reason: string;
  evidenceUrls: string[];
  status: AppealStatus;
  reviewNote: string | null;
  reviewedBy: string | null;
  createdAt: string;
  reviewedAt: string | null;
  report: Report;
}

export type ReportAction = 'limit' | 'hide' | 'restore' | 'suspend_user' | 'warn_user' | 'archive';

export interface ReportDetail extends Report {
  reporterName: string;
  reportCount: number;
  assignedModeratorId: string | null;
  assignedModeratorName: string | null;
  instances: ReportInstance[];
  reviewHistory: ReportReview[];
}

export interface ReportInstance {
  id: string;
  reporterId: string;
  reporterName: string;
  type: ReportType;
  reason: string;
  createdAt: string;
}

export interface ReportReview {
  id: string;
  reviewerId: string;
  reviewerName: string;
  decision: string;
  action: string | null;
  note: string;
  createdAt: string;
}

export interface UserAdmin extends User {
  email: string;
  matchCount: number;
  characterCount: number;
}

export type ApprovalStatus = 'pending' | 'approved' | 'rejected';

export interface ChangeApproval {
  id: string;
  actionType: string;
  targetType: string;
  targetId: string;
  requestedBy: string;
  requestedByName: string;
  status: ApprovalStatus;
  approvedBy: string | null;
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
