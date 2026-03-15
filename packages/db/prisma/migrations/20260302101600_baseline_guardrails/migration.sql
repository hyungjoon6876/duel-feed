-- Duel Feed baseline guardrails migration (PLAN 7.11 / 7.11.1)
-- Safe to run after Prisma-generated base tables exist.

CREATE EXTENSION IF NOT EXISTS citext;
CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- 1) partial unique index: only one active assignment per report
CREATE UNIQUE INDEX IF NOT EXISTS uq_report_assignments_active
  ON report_assignments (report_id)
  WHERE unassigned_at IS NULL;

-- 2) feed index for public matches listing
CREATE INDEX IF NOT EXISTS idx_matches_public_feed
  ON matches (status, published_at DESC, id DESC)
  WHERE published_at IS NOT NULL;

-- 3) soft-delete friendly comments listing index
CREATE INDEX IF NOT EXISTS idx_comments_match_visible
  ON comments (match_id, created_at ASC)
  WHERE deleted_at IS NULL;

-- 4) open moderation queue index
CREATE INDEX IF NOT EXISTS idx_reports_open_queue
  ON reports (status, target_type, created_at ASC)
  WHERE status IN ('open', 'in_review');

-- 5) append-only protection
CREATE OR REPLACE FUNCTION raise_append_only_violation()
RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'APPEND_ONLY_TABLE:%', TG_TABLE_NAME USING ERRCODE = '23514';
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_moderation_actions_append_only ON moderation_actions;
CREATE TRIGGER trg_moderation_actions_append_only
  BEFORE UPDATE OR DELETE ON moderation_actions
  FOR EACH ROW EXECUTE FUNCTION raise_append_only_violation();

DROP TRIGGER IF EXISTS trg_report_reviews_append_only ON report_reviews;
CREATE TRIGGER trg_report_reviews_append_only
  BEFORE UPDATE OR DELETE ON report_reviews
  FOR EACH ROW EXECUTE FUNCTION raise_append_only_violation();

DROP TRIGGER IF EXISTS trg_report_appeals_append_only ON report_appeals;
CREATE TRIGGER trg_report_appeals_append_only
  BEFORE UPDATE OR DELETE ON report_appeals
  FOR EACH ROW EXECUTE FUNCTION raise_append_only_violation();

-- 6) polymorphic target existence guard for reports
CREATE OR REPLACE FUNCTION validate_report_target_exists()
RETURNS trigger AS $$
BEGIN
  IF NEW.target_type = 'character' THEN
    IF NOT EXISTS (SELECT 1 FROM characters WHERE id = NEW.target_id) THEN
      RAISE EXCEPTION 'REPORT_TARGET_NOT_FOUND:character' USING ERRCODE = '23514';
    END IF;
  ELSIF NEW.target_type = 'comment' THEN
    IF NOT EXISTS (SELECT 1 FROM comments WHERE id = NEW.target_id) THEN
      RAISE EXCEPTION 'REPORT_TARGET_NOT_FOUND:comment' USING ERRCODE = '23514';
    END IF;
  ELSIF NEW.target_type = 'match' THEN
    IF NOT EXISTS (SELECT 1 FROM matches WHERE id = NEW.target_id) THEN
      RAISE EXCEPTION 'REPORT_TARGET_NOT_FOUND:match' USING ERRCODE = '23514';
    END IF;
  ELSE
    RAISE EXCEPTION 'REPORT_TARGET_TYPE_INVALID:%', NEW.target_type USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_reports_validate_target ON reports;
CREATE TRIGGER trg_reports_validate_target
  BEFORE INSERT OR UPDATE OF target_type, target_id ON reports
  FOR EACH ROW EXECUTE FUNCTION validate_report_target_exists();

-- 7) report_targets refresh helper (7.11.1 drift repair target)
CREATE OR REPLACE FUNCTION refresh_report_target_counts(p_target_type text, p_target_id uuid)
RETURNS void AS $$
BEGIN
  INSERT INTO report_targets (
    target_type,
    target_id,
    open_count,
    in_review_count,
    total_count,
    distinct_reporter_count,
    last_reported_at
  )
  SELECT
    p_target_type,
    p_target_id,
    COALESCE(COUNT(*) FILTER (WHERE status = 'open'), 0) AS open_count,
    COALESCE(COUNT(*) FILTER (WHERE status = 'in_review'), 0) AS in_review_count,
    COALESCE(COUNT(*), 0) AS total_count,
    COALESCE(COUNT(DISTINCT reporter_user_id) FILTER (WHERE status IN ('open', 'in_review')), 0) AS distinct_reporter_count,
    COALESCE(MAX(created_at), NOW()) AS last_reported_at
  FROM reports
  WHERE target_type = p_target_type
    AND target_id = p_target_id
  ON CONFLICT (target_type, target_id)
  DO UPDATE SET
    open_count = EXCLUDED.open_count,
    in_review_count = EXCLUDED.in_review_count,
    total_count = EXCLUDED.total_count,
    distinct_reporter_count = EXCLUDED.distinct_reporter_count,
    last_reported_at = EXCLUDED.last_reported_at;
END;
$$ LANGUAGE plpgsql;
