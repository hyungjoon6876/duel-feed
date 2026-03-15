-- CreateSchema
CREATE SCHEMA IF NOT EXISTS "public";

-- Required extensions
CREATE EXTENSION IF NOT EXISTS "pgcrypto";
CREATE EXTENSION IF NOT EXISTS "citext";

-- CreateEnum
CREATE TYPE "UserRole" AS ENUM ('USER', 'CREATOR', 'MODERATOR', 'ADMIN');

-- CreateEnum
CREATE TYPE "UserStatus" AS ENUM ('active', 'suspended', 'deleted');

-- CreateEnum
CREATE TYPE "MatchStatus" AS ENUM ('draft', 'evaluating', 'evaluated', 'evaluation_failed', 'limited', 'archived');

-- CreateEnum
CREATE TYPE "CommentStatus" AS ENUM ('visible', 'hidden_by_report', 'deleted');

-- CreateEnum
CREATE TYPE "ReportStatus" AS ENUM ('open', 'in_review', 'dismissed', 'action_taken', 'escalated');

-- CreateEnum
CREATE TYPE "ReportType" AS ENUM ('copyright', 'harassment', 'spam', 'other');

-- CreateEnum
CREATE TYPE "VoteSide" AS ENUM ('left', 'right');

-- CreateEnum
CREATE TYPE "ModAction" AS ENUM ('limit', 'hide', 'restore', 'suspend_user', 'warn_user', 'archive', 'appeal_review');

-- CreateTable
CREATE TABLE "users" (
    "id" UUID NOT NULL,
    "oauth_provider" TEXT NOT NULL DEFAULT 'google',
    "oauth_subject" TEXT NOT NULL,
    "email" CITEXT NOT NULL,
    "display_name" VARCHAR(40) NOT NULL,
    "role" "UserRole" NOT NULL DEFAULT 'USER',
    "status" "UserStatus" NOT NULL DEFAULT 'active',
    "is_privacy_officer" BOOLEAN NOT NULL DEFAULT false,
    "legal_hold_until" TIMESTAMPTZ(6),
    "last_login_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "users_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "service_principals" (
    "id" UUID NOT NULL,
    "name" VARCHAR(80) NOT NULL,
    "role" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'active',
    "last_rotated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "service_principals_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "auth_sessions" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "refresh_token_hash" TEXT NOT NULL,
    "user_agent" TEXT,
    "ip_hash" TEXT,
    "expires_at" TIMESTAMPTZ(6) NOT NULL,
    "revoked_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "auth_sessions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "oauth_states" (
    "id" UUID NOT NULL,
    "state_hash" CHAR(64) NOT NULL,
    "pkce_verifier_hash" CHAR(64) NOT NULL,
    "redirect_uri" TEXT NOT NULL,
    "expires_at" TIMESTAMPTZ(6) NOT NULL,
    "consumed_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "oauth_states_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "characters" (
    "id" UUID NOT NULL,
    "creator_user_id" UUID NOT NULL,
    "name" VARCHAR(60) NOT NULL,
    "summary" VARCHAR(300) NOT NULL,
    "avatar_url" TEXT NOT NULL,
    "core_stats" JSONB NOT NULL,
    "traits" JSONB NOT NULL DEFAULT '{}',
    "meta" JSONB NOT NULL DEFAULT '{}',
    "is_original_confirmed" BOOLEAN NOT NULL,
    "visibility" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "characters_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "matches" (
    "id" UUID NOT NULL,
    "created_by_user_id" UUID NOT NULL,
    "left_character_id" UUID NOT NULL,
    "right_character_id" UUID NOT NULL,
    "status" "MatchStatus" NOT NULL DEFAULT 'evaluating',
    "title" VARCHAR(120) NOT NULL,
    "description" TEXT,
    "ai_result" JSONB,
    "evaluation_error_code" TEXT,
    "evaluation_attempts" INTEGER NOT NULL DEFAULT 0,
    "evaluated_at" TIMESTAMPTZ(6),
    "published_at" TIMESTAMPTZ(6),
    "limited_at" TIMESTAMPTZ(6),
    "archived_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "matches_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "votes" (
    "id" UUID NOT NULL,
    "match_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "side" "VoteSide" NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "votes_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "comments" (
    "id" UUID NOT NULL,
    "match_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "content" VARCHAR(1000) NOT NULL,
    "status" "CommentStatus" NOT NULL DEFAULT 'visible',
    "report_count" INTEGER NOT NULL DEFAULT 0,
    "deleted_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "comments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "reports" (
    "id" UUID NOT NULL,
    "reporter_user_id" UUID NOT NULL,
    "target_type" TEXT NOT NULL,
    "target_id" UUID NOT NULL,
    "type" "ReportType" NOT NULL,
    "reason" VARCHAR(1000) NOT NULL,
    "status" "ReportStatus" NOT NULL DEFAULT 'open',
    "resolution_note" VARCHAR(1000),
    "resolved_by_user_id" UUID,
    "resolved_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "reports_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "report_assignments" (
    "id" UUID NOT NULL,
    "report_id" UUID NOT NULL,
    "assignee_user_id" UUID NOT NULL,
    "assigned_by_user_id" UUID,
    "queue_priority" TEXT NOT NULL DEFAULT 'normal',
    "reason" VARCHAR(500) NOT NULL,
    "unassigned_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "report_assignments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "report_reviews" (
    "id" UUID NOT NULL,
    "report_id" UUID NOT NULL,
    "reviewer_user_id" UUID NOT NULL,
    "from_status" "ReportStatus" NOT NULL,
    "to_status" "ReportStatus" NOT NULL,
    "decision" TEXT NOT NULL,
    "action" "ModAction",
    "note" VARCHAR(1000) NOT NULL,
    "evidence_urls" JSONB NOT NULL DEFAULT '[]',
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "report_reviews_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "report_appeals" (
    "id" UUID NOT NULL,
    "report_id" UUID NOT NULL,
    "appellant_user_id" UUID NOT NULL,
    "reason" VARCHAR(1000) NOT NULL,
    "evidence_urls" JSONB NOT NULL DEFAULT '[]',
    "status" TEXT NOT NULL DEFAULT 'submitted',
    "reviewed_by_user_id" UUID,
    "review_note" VARCHAR(1000),
    "reviewed_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "report_appeals_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "report_targets" (
    "target_type" TEXT NOT NULL,
    "target_id" UUID NOT NULL,
    "open_count" INTEGER NOT NULL DEFAULT 0,
    "in_review_count" INTEGER NOT NULL DEFAULT 0,
    "total_count" INTEGER NOT NULL DEFAULT 0,
    "distinct_reporter_count" INTEGER NOT NULL DEFAULT 0,
    "last_reported_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "report_targets_pkey" PRIMARY KEY ("target_type","target_id")
);

-- CreateTable
CREATE TABLE "daily_permissions" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "action_type" TEXT NOT NULL,
    "action_date" DATE NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "daily_permissions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "moderation_actions" (
    "id" UUID NOT NULL,
    "moderator_user_id" UUID NOT NULL,
    "target_type" TEXT NOT NULL,
    "target_id" UUID NOT NULL,
    "action" "ModAction" NOT NULL,
    "reason" VARCHAR(1000) NOT NULL,
    "metadata" JSONB NOT NULL DEFAULT '{}',
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "moderation_actions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "legal_requests" (
    "id" UUID NOT NULL,
    "request_type" TEXT NOT NULL,
    "requester" TEXT NOT NULL,
    "target_type" TEXT NOT NULL,
    "target_id" UUID,
    "status" TEXT NOT NULL,
    "note" TEXT,
    "legal_hold" BOOLEAN NOT NULL DEFAULT false,
    "legal_hold_expires_at" TIMESTAMPTZ(6),
    "handled_by_user_id" UUID,
    "due_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "legal_requests_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "notification_events" (
    "id" UUID NOT NULL,
    "event_type" TEXT NOT NULL,
    "recipient_user_id" UUID,
    "channel" TEXT NOT NULL,
    "payload" JSONB NOT NULL,
    "payload_hash" CHAR(64) NOT NULL,
    "dedupe_key" VARCHAR(160) NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "attempt_count" INTEGER NOT NULL DEFAULT 0,
    "next_attempt_at" TIMESTAMPTZ(6),
    "last_error" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "notification_events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "idempotency_keys" (
    "id" UUID NOT NULL,
    "scope" TEXT NOT NULL,
    "idempotency_key" VARCHAR(128) NOT NULL,
    "request_hash" CHAR(64) NOT NULL,
    "response_status" INTEGER NOT NULL,
    "response_body" JSONB NOT NULL,
    "resource_id" UUID,
    "expires_at" TIMESTAMPTZ(6) NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "idempotency_keys_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "background_operations" (
    "id" UUID NOT NULL,
    "operation_type" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'queued',
    "resource_type" TEXT NOT NULL,
    "resource_id" UUID NOT NULL,
    "requested_by_user_id" UUID NOT NULL,
    "reason" VARCHAR(1000) NOT NULL,
    "progress" INTEGER NOT NULL DEFAULT 0,
    "result" JSONB,
    "error_code" TEXT,
    "error_message" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    "completed_at" TIMESTAMPTZ(6),

    CONSTRAINT "background_operations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "admin_change_approvals" (
    "id" UUID NOT NULL,
    "change_id" VARCHAR(64) NOT NULL,
    "target_type" TEXT NOT NULL,
    "target_id" UUID,
    "requested_by_user_id" UUID NOT NULL,
    "approved_by_user_id" UUID,
    "approval_token_hash" CHAR(64) NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "reason" VARCHAR(1000) NOT NULL,
    "expires_at" TIMESTAMPTZ(6) NOT NULL,
    "approved_at" TIMESTAMPTZ(6),
    "consumed_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "admin_change_approvals_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "users_email_key" ON "users"("email");

-- CreateIndex
CREATE INDEX "users_role_idx" ON "users"("role");

-- CreateIndex
CREATE INDEX "users_status_idx" ON "users"("status");

-- CreateIndex
CREATE INDEX "users_is_privacy_officer_idx" ON "users"("is_privacy_officer");

-- CreateIndex
CREATE INDEX "users_legal_hold_until_idx" ON "users"("legal_hold_until");

-- CreateIndex
CREATE INDEX "users_created_at_idx" ON "users"("created_at" DESC);

-- CreateIndex
CREATE UNIQUE INDEX "users_oauth_provider_oauth_subject_key" ON "users"("oauth_provider", "oauth_subject");

-- CreateIndex
CREATE UNIQUE INDEX "service_principals_name_key" ON "service_principals"("name");

-- CreateIndex
CREATE INDEX "service_principals_status_idx" ON "service_principals"("status");

-- CreateIndex
CREATE INDEX "service_principals_last_rotated_at_idx" ON "service_principals"("last_rotated_at" DESC);

-- CreateIndex
CREATE UNIQUE INDEX "auth_sessions_refresh_token_hash_key" ON "auth_sessions"("refresh_token_hash");

-- CreateIndex
CREATE INDEX "auth_sessions_user_id_revoked_at_idx" ON "auth_sessions"("user_id", "revoked_at");

-- CreateIndex
CREATE INDEX "auth_sessions_expires_at_idx" ON "auth_sessions"("expires_at");

-- CreateIndex
CREATE UNIQUE INDEX "oauth_states_state_hash_key" ON "oauth_states"("state_hash");

-- CreateIndex
CREATE INDEX "oauth_states_expires_at_idx" ON "oauth_states"("expires_at");

-- CreateIndex
CREATE INDEX "oauth_states_consumed_at_idx" ON "oauth_states"("consumed_at");

-- CreateIndex
CREATE INDEX "characters_creator_user_id_idx" ON "characters"("creator_user_id");

-- CreateIndex
CREATE INDEX "characters_visibility_created_at_idx" ON "characters"("visibility", "created_at" DESC);

-- CreateIndex
CREATE INDEX "matches_status_created_at_idx" ON "matches"("status", "created_at" DESC);

-- CreateIndex
CREATE INDEX "matches_published_at_idx" ON "matches"("published_at" DESC);

-- CreateIndex
CREATE INDEX "matches_created_by_user_id_created_at_idx" ON "matches"("created_by_user_id", "created_at" DESC);

-- CreateIndex
CREATE INDEX "votes_match_id_side_idx" ON "votes"("match_id", "side");

-- CreateIndex
CREATE INDEX "votes_user_id_created_at_idx" ON "votes"("user_id", "created_at" DESC);

-- CreateIndex
CREATE UNIQUE INDEX "votes_match_id_user_id_key" ON "votes"("match_id", "user_id");

-- CreateIndex
CREATE INDEX "comments_match_id_created_at_idx" ON "comments"("match_id", "created_at" ASC);

-- CreateIndex
CREATE INDEX "comments_status_match_id_idx" ON "comments"("status", "match_id");

-- CreateIndex
CREATE INDEX "comments_user_id_created_at_idx" ON "comments"("user_id", "created_at" DESC);

-- CreateIndex
CREATE INDEX "reports_status_created_at_idx" ON "reports"("status", "created_at" ASC);

-- CreateIndex
CREATE INDEX "reports_target_type_target_id_idx" ON "reports"("target_type", "target_id");

-- CreateIndex
CREATE INDEX "reports_target_type_target_id_status_idx" ON "reports"("target_type", "target_id", "status");

-- CreateIndex
CREATE UNIQUE INDEX "reports_reporter_user_id_target_type_target_id_type_key" ON "reports"("reporter_user_id", "target_type", "target_id", "type");

-- CreateIndex
CREATE INDEX "report_assignments_assignee_user_id_unassigned_at_created_a_idx" ON "report_assignments"("assignee_user_id", "unassigned_at", "created_at" ASC);

-- CreateIndex
CREATE INDEX "report_assignments_report_id_created_at_idx" ON "report_assignments"("report_id", "created_at" DESC);

-- CreateIndex
CREATE INDEX "report_assignments_queue_priority_created_at_idx" ON "report_assignments"("queue_priority", "created_at" ASC);

-- CreateIndex
CREATE INDEX "report_reviews_report_id_created_at_idx" ON "report_reviews"("report_id", "created_at" DESC);

-- CreateIndex
CREATE INDEX "report_reviews_reviewer_user_id_created_at_idx" ON "report_reviews"("reviewer_user_id", "created_at" DESC);

-- CreateIndex
CREATE INDEX "report_appeals_status_created_at_idx" ON "report_appeals"("status", "created_at" ASC);

-- CreateIndex
CREATE INDEX "report_appeals_appellant_user_id_created_at_idx" ON "report_appeals"("appellant_user_id", "created_at" DESC);

-- CreateIndex
CREATE UNIQUE INDEX "report_appeals_report_id_appellant_user_id_key" ON "report_appeals"("report_id", "appellant_user_id");

-- CreateIndex
CREATE INDEX "report_targets_target_type_distinct_reporter_count_last_rep_idx" ON "report_targets"("target_type", "distinct_reporter_count" DESC, "last_reported_at" DESC);

-- CreateIndex
CREATE UNIQUE INDEX "daily_permissions_user_id_action_type_action_date_key" ON "daily_permissions"("user_id", "action_type", "action_date");

-- CreateIndex
CREATE INDEX "moderation_actions_target_type_target_id_idx" ON "moderation_actions"("target_type", "target_id");

-- CreateIndex
CREATE INDEX "moderation_actions_created_at_idx" ON "moderation_actions"("created_at" DESC);

-- CreateIndex
CREATE INDEX "legal_requests_request_type_status_idx" ON "legal_requests"("request_type", "status");

-- CreateIndex
CREATE INDEX "legal_requests_created_at_idx" ON "legal_requests"("created_at" DESC);

-- CreateIndex
CREATE INDEX "legal_requests_due_at_idx" ON "legal_requests"("due_at");

-- CreateIndex
CREATE INDEX "legal_requests_status_due_at_idx" ON "legal_requests"("status", "due_at");

-- CreateIndex
CREATE INDEX "legal_requests_legal_hold_legal_hold_expires_at_idx" ON "legal_requests"("legal_hold", "legal_hold_expires_at");

-- CreateIndex
CREATE UNIQUE INDEX "notification_events_dedupe_key_key" ON "notification_events"("dedupe_key");

-- CreateIndex
CREATE INDEX "notification_events_status_next_attempt_at_idx" ON "notification_events"("status", "next_attempt_at");

-- CreateIndex
CREATE INDEX "notification_events_recipient_user_id_created_at_idx" ON "notification_events"("recipient_user_id", "created_at" DESC);

-- CreateIndex
CREATE INDEX "notification_events_event_type_created_at_idx" ON "notification_events"("event_type", "created_at" DESC);

-- CreateIndex
CREATE INDEX "notification_events_payload_hash_idx" ON "notification_events"("payload_hash");

-- CreateIndex
CREATE INDEX "idempotency_keys_expires_at_idx" ON "idempotency_keys"("expires_at");

-- CreateIndex
CREATE UNIQUE INDEX "idempotency_keys_scope_idempotency_key_key" ON "idempotency_keys"("scope", "idempotency_key");

-- CreateIndex
CREATE INDEX "background_operations_requested_by_user_id_created_at_idx" ON "background_operations"("requested_by_user_id", "created_at" DESC);

-- CreateIndex
CREATE INDEX "background_operations_resource_type_resource_id_created_at_idx" ON "background_operations"("resource_type", "resource_id", "created_at" DESC);

-- CreateIndex
CREATE INDEX "background_operations_status_created_at_idx" ON "background_operations"("status", "created_at" ASC);

-- CreateIndex
CREATE UNIQUE INDEX "admin_change_approvals_change_id_key" ON "admin_change_approvals"("change_id");

-- CreateIndex
CREATE UNIQUE INDEX "admin_change_approvals_approval_token_hash_key" ON "admin_change_approvals"("approval_token_hash");

-- CreateIndex
CREATE INDEX "admin_change_approvals_status_expires_at_idx" ON "admin_change_approvals"("status", "expires_at" ASC);

-- CreateIndex
CREATE INDEX "admin_change_approvals_requested_by_user_id_created_at_idx" ON "admin_change_approvals"("requested_by_user_id", "created_at" DESC);

-- CreateIndex
CREATE INDEX "admin_change_approvals_approved_by_user_id_created_at_idx" ON "admin_change_approvals"("approved_by_user_id", "created_at" DESC);

-- AddForeignKey
ALTER TABLE "auth_sessions" ADD CONSTRAINT "auth_sessions_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "characters" ADD CONSTRAINT "characters_creator_user_id_fkey" FOREIGN KEY ("creator_user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "matches" ADD CONSTRAINT "matches_created_by_user_id_fkey" FOREIGN KEY ("created_by_user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "matches" ADD CONSTRAINT "matches_left_character_id_fkey" FOREIGN KEY ("left_character_id") REFERENCES "characters"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "matches" ADD CONSTRAINT "matches_right_character_id_fkey" FOREIGN KEY ("right_character_id") REFERENCES "characters"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "votes" ADD CONSTRAINT "votes_match_id_fkey" FOREIGN KEY ("match_id") REFERENCES "matches"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "votes" ADD CONSTRAINT "votes_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "comments" ADD CONSTRAINT "comments_match_id_fkey" FOREIGN KEY ("match_id") REFERENCES "matches"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "comments" ADD CONSTRAINT "comments_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "reports" ADD CONSTRAINT "reports_reporter_user_id_fkey" FOREIGN KEY ("reporter_user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "reports" ADD CONSTRAINT "reports_resolved_by_user_id_fkey" FOREIGN KEY ("resolved_by_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "report_assignments" ADD CONSTRAINT "report_assignments_report_id_fkey" FOREIGN KEY ("report_id") REFERENCES "reports"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "report_assignments" ADD CONSTRAINT "report_assignments_assignee_user_id_fkey" FOREIGN KEY ("assignee_user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "report_assignments" ADD CONSTRAINT "report_assignments_assigned_by_user_id_fkey" FOREIGN KEY ("assigned_by_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "report_reviews" ADD CONSTRAINT "report_reviews_report_id_fkey" FOREIGN KEY ("report_id") REFERENCES "reports"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "report_reviews" ADD CONSTRAINT "report_reviews_reviewer_user_id_fkey" FOREIGN KEY ("reviewer_user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "report_appeals" ADD CONSTRAINT "report_appeals_report_id_fkey" FOREIGN KEY ("report_id") REFERENCES "reports"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "report_appeals" ADD CONSTRAINT "report_appeals_appellant_user_id_fkey" FOREIGN KEY ("appellant_user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "report_appeals" ADD CONSTRAINT "report_appeals_reviewed_by_user_id_fkey" FOREIGN KEY ("reviewed_by_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "moderation_actions" ADD CONSTRAINT "moderation_actions_moderator_user_id_fkey" FOREIGN KEY ("moderator_user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "legal_requests" ADD CONSTRAINT "legal_requests_handled_by_user_id_fkey" FOREIGN KEY ("handled_by_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "notification_events" ADD CONSTRAINT "notification_events_recipient_user_id_fkey" FOREIGN KEY ("recipient_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "background_operations" ADD CONSTRAINT "background_operations_requested_by_user_id_fkey" FOREIGN KEY ("requested_by_user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "admin_change_approvals" ADD CONSTRAINT "admin_change_approvals_requested_by_user_id_fkey" FOREIGN KEY ("requested_by_user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "admin_change_approvals" ADD CONSTRAINT "admin_change_approvals_approved_by_user_id_fkey" FOREIGN KEY ("approved_by_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;


-- PLAN 7.11 / 7.2.1 guardrails not representable directly in Prisma schema
CREATE UNIQUE INDEX IF NOT EXISTS "report_assignments_active_assignee_unique"
  ON "report_assignments" ("report_id")
  WHERE "unassigned_at" IS NULL;

CREATE INDEX IF NOT EXISTS "idx_matches_public_feed"
  ON "matches" ("status", "published_at" DESC, "id" DESC)
  WHERE "published_at" IS NOT NULL;

CREATE INDEX IF NOT EXISTS "idx_comments_match_visible"
  ON "comments" ("match_id", "created_at" ASC)
  WHERE "deleted_at" IS NULL;

CREATE INDEX IF NOT EXISTS "idx_reports_open_queue"
  ON "reports" ("status", "target_type", "created_at" ASC)
  WHERE "status" IN ('open', 'in_review');

CREATE OR REPLACE FUNCTION validate_report_target_exists()
RETURNS trigger AS $$
BEGIN
  IF NEW.target_type = 'character' THEN
    IF NOT EXISTS (SELECT 1 FROM characters WHERE id = NEW.target_id) THEN
      RAISE EXCEPTION 'INVALID_REPORT_TARGET:character' USING ERRCODE = '23514';
    END IF;
  ELSIF NEW.target_type = 'comment' THEN
    IF NOT EXISTS (SELECT 1 FROM comments WHERE id = NEW.target_id) THEN
      RAISE EXCEPTION 'INVALID_REPORT_TARGET:comment' USING ERRCODE = '23514';
    END IF;
  ELSIF NEW.target_type = 'match' THEN
    IF NOT EXISTS (SELECT 1 FROM matches WHERE id = NEW.target_id) THEN
      RAISE EXCEPTION 'INVALID_REPORT_TARGET:match' USING ERRCODE = '23514';
    END IF;
  ELSE
    RAISE EXCEPTION 'INVALID_REPORT_TARGET:type' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_validate_report_target_exists ON reports;
CREATE TRIGGER trg_validate_report_target_exists
  BEFORE INSERT OR UPDATE OF target_type, target_id ON reports
  FOR EACH ROW EXECUTE FUNCTION validate_report_target_exists();

CREATE OR REPLACE FUNCTION prevent_append_only_mutation()
RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'APPEND_ONLY_TABLE:%', TG_TABLE_NAME USING ERRCODE = '23514';
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_moderation_actions_append_only_update ON moderation_actions;
DROP TRIGGER IF EXISTS trg_moderation_actions_append_only_delete ON moderation_actions;
DROP TRIGGER IF EXISTS trg_report_reviews_append_only_update ON report_reviews;
DROP TRIGGER IF EXISTS trg_report_reviews_append_only_delete ON report_reviews;
DROP TRIGGER IF EXISTS trg_report_appeals_append_only_update ON report_appeals;
DROP TRIGGER IF EXISTS trg_report_appeals_append_only_delete ON report_appeals;

CREATE TRIGGER trg_moderation_actions_append_only_update
  BEFORE UPDATE ON moderation_actions
  FOR EACH ROW EXECUTE FUNCTION prevent_append_only_mutation();
CREATE TRIGGER trg_moderation_actions_append_only_delete
  BEFORE DELETE ON moderation_actions
  FOR EACH ROW EXECUTE FUNCTION prevent_append_only_mutation();

CREATE TRIGGER trg_report_reviews_append_only_update
  BEFORE UPDATE ON report_reviews
  FOR EACH ROW EXECUTE FUNCTION prevent_append_only_mutation();
CREATE TRIGGER trg_report_reviews_append_only_delete
  BEFORE DELETE ON report_reviews
  FOR EACH ROW EXECUTE FUNCTION prevent_append_only_mutation();

CREATE TRIGGER trg_report_appeals_append_only_update
  BEFORE UPDATE ON report_appeals
  FOR EACH ROW EXECUTE FUNCTION prevent_append_only_mutation();
CREATE TRIGGER trg_report_appeals_append_only_delete
  BEFORE DELETE ON report_appeals
  FOR EACH ROW EXECUTE FUNCTION prevent_append_only_mutation();
