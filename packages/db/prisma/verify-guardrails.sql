-- Post-deploy verification for baseline guardrails (PLAN 7.11)

SELECT indexname
FROM pg_indexes
WHERE tablename IN ('matches', 'comments', 'report_assignments', 'idempotency_keys')
ORDER BY tablename, indexname;

SELECT tgname, tgrelid::regclass AS table_name
FROM pg_trigger
WHERE tgrelid = 'reports'::regclass
  AND NOT tgisinternal
ORDER BY tgname;

SELECT relname, n_tup_ins, n_tup_upd, n_tup_del
FROM pg_stat_user_tables
WHERE relname IN ('moderation_actions', 'report_reviews', 'report_appeals', 'report_appeal_reviews')
ORDER BY relname;
