-- State Transition Guard Functions (PLAN.md §7.9)
-- These enforce valid state transitions at the DB level as a safety net.

-- ============================================================
-- assert_match_transition
-- ============================================================
CREATE OR REPLACE FUNCTION assert_match_transition(
  p_from match_status, p_to match_status,
  p_has_ai_result boolean, p_has_error_code boolean, p_open_report_count integer
) RETURNS void AS $$
BEGIN
  IF NOT (
    (p_from = 'evaluating' AND p_to = 'evaluated' AND p_has_ai_result) OR
    (p_from = 'evaluating' AND p_to = 'evaluation_failed' AND p_has_error_code) OR
    (p_from IN ('evaluated', 'evaluation_failed') AND p_to = 'limited' AND p_open_report_count >= 3) OR
    (p_from = 'limited' AND p_to IN ('evaluated', 'evaluation_failed')) OR
    (p_from IN ('evaluated', 'evaluation_failed', 'limited') AND p_to = 'archived')
    -- NOTE: evaluation_failed → evaluating 직접 전이 금지 (PLAN.md §7.3)
    -- 재평가는 POST /admin/matches/:id/re-evaluate → queue enqueue 경유만 허용
  ) THEN
    RAISE EXCEPTION 'INVALID_STATE_TRANSITION:match' USING ERRCODE = '23514';
  END IF;
END;
$$ LANGUAGE plpgsql IMMUTABLE;

-- ============================================================
-- assert_comment_transition
-- ============================================================
CREATE OR REPLACE FUNCTION assert_comment_transition(
  p_from comment_status, p_to comment_status,
  p_open_report_count integer, p_actor_role text
) RETURNS void AS $$
BEGIN
  IF NOT (
    (p_from = 'visible' AND p_to = 'hidden_by_report' AND p_open_report_count >= 3) OR
    (p_from = 'visible' AND p_to = 'deleted') OR
    (p_from = 'hidden_by_report' AND p_to = 'visible' AND p_actor_role IN ('MODERATOR', 'ADMIN')) OR
    (p_from = 'hidden_by_report' AND p_to = 'deleted')
  ) THEN
    RAISE EXCEPTION 'INVALID_STATE_TRANSITION:comment' USING ERRCODE = '23514';
  END IF;
END;
$$ LANGUAGE plpgsql IMMUTABLE;

-- ============================================================
-- assert_report_transition
-- ============================================================
CREATE OR REPLACE FUNCTION assert_report_transition(
  p_from report_status, p_to report_status,
  p_decision text, p_action text
) RETURNS void AS $$
BEGIN
  IF NOT (
    (p_from = 'open' AND p_to = 'in_review') OR
    (p_from IN ('open', 'in_review') AND p_to = 'dismissed' AND p_decision = 'dismissed') OR
    (p_from IN ('open', 'in_review') AND p_to = 'action_taken' AND p_decision = 'action_taken' AND p_action IS NOT NULL) OR
    (p_from IN ('open', 'in_review') AND p_to = 'escalated' AND p_decision = 'escalated')
  ) THEN
    RAISE EXCEPTION 'INVALID_STATE_TRANSITION:report' USING ERRCODE = '23514';
  END IF;
END;
$$ LANGUAGE plpgsql IMMUTABLE;

-- ============================================================
-- assert_user_transition
-- ============================================================
CREATE OR REPLACE FUNCTION assert_user_transition(
  p_from user_status, p_to user_status
) RETURNS void AS $$
BEGIN
  IF NOT (
    (p_from = 'active' AND p_to = 'suspended') OR
    (p_from = 'active' AND p_to = 'deleted') OR
    (p_from = 'suspended' AND p_to = 'active') OR
    (p_from = 'suspended' AND p_to = 'deleted')
  ) THEN
    RAISE EXCEPTION 'INVALID_STATE_TRANSITION:user' USING ERRCODE = '23514';
  END IF;
END;
$$ LANGUAGE plpgsql IMMUTABLE;

-- ============================================================
-- assert_legal_request_transition
-- ============================================================
CREATE OR REPLACE FUNCTION assert_legal_request_transition(
  p_from text, p_to text,
  p_request_type text, p_handled_by uuid
) RETURNS void AS $$
BEGIN
  IF NOT (
    (p_from = 'pending' AND p_to = 'resolved' AND p_handled_by IS NOT NULL) OR
    (p_from = 'pending' AND p_to = 'rejected' AND p_handled_by IS NOT NULL)
  ) THEN
    RAISE EXCEPTION 'INVALID_STATE_TRANSITION:legal_request' USING ERRCODE = '23514';
  END IF;
END;
$$ LANGUAGE plpgsql IMMUTABLE;

-- ============================================================
-- sp_transition_match_status
-- ============================================================
CREATE OR REPLACE FUNCTION sp_transition_match_status(
  p_match_id uuid, p_to_status match_status,
  p_ai_result jsonb DEFAULT NULL, p_error_code text DEFAULT NULL
) RETURNS TABLE(before_status match_status, after_status match_status) AS $$
DECLARE
  v_current match_status;
  v_open_reports integer;
BEGIN
  SELECT status INTO v_current FROM matches WHERE id = p_match_id FOR UPDATE;
  IF v_current IS NULL THEN
    RAISE EXCEPTION 'NOT_FOUND:match' USING ERRCODE = '02000';
  END IF;

  SELECT COALESCE(open_count, 0) INTO v_open_reports
  FROM report_targets WHERE target_type = 'match' AND target_id = p_match_id;

  PERFORM assert_match_transition(
    v_current, p_to_status,
    p_ai_result IS NOT NULL, p_error_code IS NOT NULL,
    COALESCE(v_open_reports, 0)
  );

  UPDATE matches SET
    status = p_to_status,
    ai_result = COALESCE(p_ai_result, ai_result),
    evaluation_error_code = COALESCE(p_error_code, evaluation_error_code),
    evaluated_at = CASE WHEN p_to_status = 'evaluated' THEN NOW() ELSE evaluated_at END,
    limited_at = CASE WHEN p_to_status = 'limited' THEN NOW() ELSE limited_at END,
    archived_at = CASE WHEN p_to_status = 'archived' THEN NOW() ELSE archived_at END,
    evaluation_attempts = evaluation_attempts + CASE WHEN p_to_status IN ('evaluated', 'evaluation_failed') THEN 1 ELSE 0 END,
    updated_at = NOW()
  WHERE id = p_match_id;

  before_status := v_current;
  after_status := p_to_status;
  RETURN NEXT;
END;
$$ LANGUAGE plpgsql;

-- ============================================================
-- sp_transition_comment_status
-- ============================================================
CREATE OR REPLACE FUNCTION sp_transition_comment_status(
  p_comment_id uuid, p_to_status comment_status,
  p_actor_role text DEFAULT NULL
) RETURNS TABLE(before_status comment_status, after_status comment_status) AS $$
DECLARE
  v_current comment_status;
  v_open_reports integer;
BEGIN
  SELECT status INTO v_current FROM comments WHERE id = p_comment_id FOR UPDATE;
  IF v_current IS NULL THEN
    RAISE EXCEPTION 'NOT_FOUND:comment' USING ERRCODE = '02000';
  END IF;

  SELECT COALESCE(open_count, 0) INTO v_open_reports
  FROM report_targets WHERE target_type = 'comment' AND target_id = p_comment_id;

  PERFORM assert_comment_transition(v_current, p_to_status, COALESCE(v_open_reports, 0), COALESCE(p_actor_role, 'USER'));

  UPDATE comments SET
    status = p_to_status,
    deleted_at = CASE WHEN p_to_status = 'deleted' THEN NOW() ELSE deleted_at END,
    updated_at = NOW()
  WHERE id = p_comment_id;

  before_status := v_current;
  after_status := p_to_status;
  RETURN NEXT;
END;
$$ LANGUAGE plpgsql;

-- ============================================================
-- sp_transition_report_status
-- ============================================================
CREATE OR REPLACE FUNCTION sp_transition_report_status(
  p_report_id uuid, p_to_status report_status,
  p_decision text DEFAULT NULL, p_action text DEFAULT NULL,
  p_resolved_by uuid DEFAULT NULL
) RETURNS TABLE(before_status report_status, after_status report_status) AS $$
DECLARE
  v_current report_status;
BEGIN
  SELECT status INTO v_current FROM reports WHERE id = p_report_id FOR UPDATE;
  IF v_current IS NULL THEN
    RAISE EXCEPTION 'NOT_FOUND:report' USING ERRCODE = '02000';
  END IF;

  PERFORM assert_report_transition(v_current, p_to_status, p_decision, p_action);

  UPDATE reports SET
    status = p_to_status,
    resolved_at = CASE WHEN p_to_status IN ('dismissed', 'action_taken') THEN NOW() ELSE resolved_at END,
    resolved_by_user_id = COALESCE(p_resolved_by, resolved_by_user_id),
    updated_at = NOW()
  WHERE id = p_report_id;

  before_status := v_current;
  after_status := p_to_status;
  RETURN NEXT;
END;
$$ LANGUAGE plpgsql;
