-- Migration: CHECK constraints + GIN indices for all domain tables
-- Generated: 2026-03-15
-- Purpose: Add data-integrity CHECK constraints and JSONB GIN indices
--          identified in the Duel Feed MVP audit.

BEGIN;

-- ============================================================
-- 1. characters
-- ============================================================
ALTER TABLE "characters"
  ADD CONSTRAINT chk_characters_name_length
    CHECK (char_length(name) BETWEEN 2 AND 60);

ALTER TABLE "characters"
  ADD CONSTRAINT chk_characters_summary_length
    CHECK (char_length(summary) BETWEEN 10 AND 300);

ALTER TABLE "characters"
  ADD CONSTRAINT chk_characters_visibility
    CHECK (visibility IN ('public', 'limited', 'hidden'));

-- GIN indices for JSONB search
CREATE INDEX idx_characters_core_stats_gin
  ON "characters" USING GIN (core_stats);

CREATE INDEX idx_characters_traits_gin
  ON "characters" USING GIN (traits);

-- ============================================================
-- 2. matches
-- ============================================================
ALTER TABLE "matches"
  ADD CONSTRAINT chk_matches_different_characters
    CHECK (left_character_id <> right_character_id);

ALTER TABLE "matches"
  ADD CONSTRAINT chk_matches_title_length
    CHECK (char_length(title) BETWEEN 4 AND 120);

ALTER TABLE "matches"
  ADD CONSTRAINT chk_matches_eval_attempts
    CHECK (evaluation_attempts >= 0);

-- ============================================================
-- 3. comments
-- ============================================================
ALTER TABLE "comments"
  ADD CONSTRAINT chk_comments_content_length
    CHECK (char_length(content) BETWEEN 1 AND 1000);

ALTER TABLE "comments"
  ADD CONSTRAINT chk_comments_report_count
    CHECK (report_count >= 0);

-- ============================================================
-- 4. reports
-- ============================================================
ALTER TABLE "reports"
  ADD CONSTRAINT chk_reports_target_type
    CHECK (target_type IN ('character', 'comment', 'match'));

ALTER TABLE "reports"
  ADD CONSTRAINT chk_reports_reason_length
    CHECK (char_length(reason) BETWEEN 10 AND 1000);

-- ============================================================
-- 5. report_assignments
-- ============================================================
ALTER TABLE "report_assignments"
  ADD CONSTRAINT chk_assignments_priority
    CHECK (queue_priority IN ('high', 'normal', 'low'));

-- ============================================================
-- 6. report_reviews
-- ============================================================
ALTER TABLE "report_reviews"
  ADD CONSTRAINT chk_reviews_decision
    CHECK (decision IN ('dismissed', 'action_taken', 'escalated'));

ALTER TABLE "report_reviews"
  ADD CONSTRAINT chk_reviews_note_length
    CHECK (char_length(note) BETWEEN 10 AND 1000);

-- ============================================================
-- 7. report_appeals
-- ============================================================
ALTER TABLE "report_appeals"
  ADD CONSTRAINT chk_appeals_reason_length
    CHECK (char_length(reason) BETWEEN 10 AND 1000);

ALTER TABLE "report_appeals"
  ADD CONSTRAINT chk_appeals_status
    CHECK (status IN ('submitted', 'accepted', 'rejected'));

-- ============================================================
-- 8. moderation_actions
-- ============================================================
ALTER TABLE "moderation_actions"
  ADD CONSTRAINT chk_mod_target_type
    CHECK (target_type IN ('user', 'character', 'comment', 'match', 'report'));

-- ============================================================
-- 9. legal_requests
-- ============================================================
ALTER TABLE "legal_requests"
  ADD CONSTRAINT chk_legal_request_type
    CHECK (request_type IN ('dmca', 'court_order', 'privacy_request', 'other'));

ALTER TABLE "legal_requests"
  ADD CONSTRAINT chk_legal_status
    CHECK (status IN ('received', 'limited', 'resolved', 'rejected'));

-- ============================================================
-- 10. notification_events
-- ============================================================
ALTER TABLE "notification_events"
  ADD CONSTRAINT chk_notif_event_type
    CHECK (event_type IN ('report_decision', 'account_suspended', 'account_restored', 'legal_request_updated'));

ALTER TABLE "notification_events"
  ADD CONSTRAINT chk_notif_channel
    CHECK (channel IN ('in_app', 'email', 'webhook'));

ALTER TABLE "notification_events"
  ADD CONSTRAINT chk_notif_status
    CHECK (status IN ('pending', 'sent', 'failed'));

-- ============================================================
-- 11. background_operations
-- ============================================================
ALTER TABLE "background_operations"
  ADD CONSTRAINT chk_bg_op_type
    CHECK (operation_type IN ('re_evaluate_match', 'appeal_review', 'user_delete'));

ALTER TABLE "background_operations"
  ADD CONSTRAINT chk_bg_status
    CHECK (status IN ('queued', 'running', 'succeeded', 'failed', 'canceled'));

ALTER TABLE "background_operations"
  ADD CONSTRAINT chk_bg_resource_type
    CHECK (resource_type IN ('match', 'report_appeal', 'user'));

ALTER TABLE "background_operations"
  ADD CONSTRAINT chk_bg_progress
    CHECK (progress BETWEEN 0 AND 100);

-- ============================================================
-- 12. idempotency_keys
-- ============================================================
ALTER TABLE "idempotency_keys"
  ADD CONSTRAINT chk_idem_scope
    CHECK (scope IN ('create_match', 're_evaluate'));

-- ============================================================
-- 13. admin_change_approvals
-- ============================================================
ALTER TABLE "admin_change_approvals"
  ADD CONSTRAINT chk_approval_target_type
    CHECK (target_type IN ('user_delete', 'legal_resolve', 'queue_replay', 'queue_pause_resume'));

ALTER TABLE "admin_change_approvals"
  ADD CONSTRAINT chk_approval_status
    CHECK (status IN ('pending', 'approved', 'consumed', 'expired', 'revoked'));

ALTER TABLE "admin_change_approvals"
  ADD CONSTRAINT chk_approval_reason_length
    CHECK (char_length(reason) BETWEEN 10 AND 1000);

COMMIT;
