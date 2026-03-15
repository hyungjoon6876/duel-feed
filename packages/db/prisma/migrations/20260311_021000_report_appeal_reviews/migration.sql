-- CreateTable
CREATE TABLE "report_appeal_reviews" (
    "id" UUID NOT NULL,
    "appeal_id" UUID NOT NULL,
    "report_id" UUID NOT NULL,
    "reviewer_user_id" UUID NOT NULL,
    "decision" VARCHAR(32) NOT NULL,
    "action" VARCHAR(32) NOT NULL DEFAULT 'none',
    "note" VARCHAR(1000) NOT NULL,
    "evidence_urls" JSONB NOT NULL DEFAULT '[]',
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "report_appeal_reviews_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "report_appeal_reviews_appeal_id_created_at_idx" ON "report_appeal_reviews"("appeal_id", "created_at" DESC);

-- CreateIndex
CREATE INDEX "report_appeal_reviews_report_id_created_at_idx" ON "report_appeal_reviews"("report_id", "created_at" DESC);

-- CreateIndex
CREATE INDEX "report_appeal_reviews_reviewer_user_id_created_at_idx" ON "report_appeal_reviews"("reviewer_user_id", "created_at" DESC);

-- ForeignKey
ALTER TABLE "report_appeal_reviews" ADD CONSTRAINT "report_appeal_reviews_appeal_id_fkey" FOREIGN KEY ("appeal_id") REFERENCES "report_appeals"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- ForeignKey
ALTER TABLE "report_appeal_reviews" ADD CONSTRAINT "report_appeal_reviews_report_id_fkey" FOREIGN KEY ("report_id") REFERENCES "reports"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- ForeignKey
ALTER TABLE "report_appeal_reviews" ADD CONSTRAINT "report_appeal_reviews_reviewer_user_id_fkey" FOREIGN KEY ("reviewer_user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

DROP TRIGGER IF EXISTS trg_report_appeal_reviews_append_only_update ON report_appeal_reviews;
DROP TRIGGER IF EXISTS trg_report_appeal_reviews_append_only_delete ON report_appeal_reviews;
CREATE TRIGGER trg_report_appeal_reviews_append_only_update
  BEFORE UPDATE ON report_appeal_reviews
  FOR EACH ROW EXECUTE FUNCTION prevent_append_only_mutation();
CREATE TRIGGER trg_report_appeal_reviews_append_only_delete
  BEFORE DELETE ON report_appeal_reviews
  FOR EACH ROW EXECUTE FUNCTION prevent_append_only_mutation();
