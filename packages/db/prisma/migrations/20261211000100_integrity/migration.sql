-- M1 integrity: rules Prisma cannot express (triggers, CHECK constraints).
-- Prisma's schema diff ignores triggers and CHECK constraints, so these do not cause drift.

-- 1) Immutable version/snapshot tables: no UPDATE, no DELETE.
CREATE OR REPLACE FUNCTION acs_reject_mutation() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'acs: % on "%" is not allowed (% table)', TG_OP, TG_TABLE_NAME, TG_ARGV[0]
    USING ERRCODE = 'integrity_constraint_violation';
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER brand_versions_immutable    BEFORE UPDATE OR DELETE ON "brand_versions"    FOR EACH ROW EXECUTE FUNCTION acs_reject_mutation('immutable');
CREATE TRIGGER product_versions_immutable  BEFORE UPDATE OR DELETE ON "product_versions"  FOR EACH ROW EXECUTE FUNCTION acs_reject_mutation('immutable');
CREATE TRIGGER product_variants_immutable  BEFORE UPDATE OR DELETE ON "product_variants"  FOR EACH ROW EXECUTE FUNCTION acs_reject_mutation('immutable');
CREATE TRIGGER offers_immutable            BEFORE UPDATE OR DELETE ON "offers"            FOR EACH ROW EXECUTE FUNCTION acs_reject_mutation('immutable');

-- 2) Append-only event histories.
CREATE TRIGGER cost_ledger_append_only     BEFORE UPDATE OR DELETE ON "cost_ledger"       FOR EACH ROW EXECUTE FUNCTION acs_reject_mutation('append-only');
CREATE TRIGGER revenue_events_append_only  BEFORE UPDATE OR DELETE ON "revenue_events"    FOR EACH ROW EXECUTE FUNCTION acs_reject_mutation('append-only');
CREATE TRIGGER audit_events_append_only    BEFORE UPDATE OR DELETE ON "audit_events"      FOR EACH ROW EXECUTE FUNCTION acs_reject_mutation('append-only');

-- 3) Project contract invariants (mirror project.schema.json v2.0).
ALTER TABLE "projects"
  ADD CONSTRAINT projects_max_cost_nonneg      CHECK (max_cost_krw >= 0),
  ADD CONSTRAINT projects_duration_range       CHECK (duration_sec BETWEEN 20 AND 40),
  ADD CONSTRAINT projects_variant_count_range  CHECK (variant_count BETWEEN 1 AND 10),
  ADD CONSTRAINT projects_aspect_ratio         CHECK (aspect_ratio = '9:16'),
  ADD CONSTRAINT projects_no_auto_publish      CHECK (auto_publish = false),
  ADD CONSTRAINT projects_fallback_only_hybrid CHECK (execution_mode = 'HYBRID' OR allow_cloud_fallback = false),
  ADD CONSTRAINT projects_entertainment_goal   CHECK (purpose <> 'ENTERTAINMENT' OR optimization_goal IN ('RETENTION', 'REACH')),
  ADD CONSTRAINT projects_version_positive     CHECK (version >= 1);

-- 4) Money and counters.
ALTER TABLE "workspaces"           ADD CONSTRAINT workspaces_budget_nonneg   CHECK (monthly_budget_krw >= 0 AND (daily_budget_krw IS NULL OR daily_budget_krw >= 0));
ALTER TABLE "campaigns"            ADD CONSTRAINT campaigns_budget_nonneg    CHECK (budget_krw >= 0),
                                   ADD CONSTRAINT campaigns_date_range       CHECK (starts_at IS NULL OR ends_at IS NULL OR starts_at <= ends_at);
ALTER TABLE "cost_ledger"          ADD CONSTRAINT cost_ledger_amount_nonneg  CHECK (amount_krw >= 0 AND (provider_amount_micro_usd IS NULL OR provider_amount_micro_usd >= 0));
ALTER TABLE "admin_authorizations" ADD CONSTRAINT admin_auth_amount_nonneg   CHECK (max_amount_krw IS NULL OR max_amount_krw >= 0),
                                   ADD CONSTRAINT admin_auth_paid_has_cap    CHECK (kind <> 'PAID_API_CALL' OR max_amount_krw IS NOT NULL);
ALTER TABLE "generation_attempts"  ADD CONSTRAINT attempts_no_positive       CHECK (attempt_no >= 1);
ALTER TABLE "scenes"               ADD CONSTRAINT scenes_time_range          CHECK (start_ms >= 0 AND duration_ms BETWEEN 1000 AND 10000 AND position >= 0);
ALTER TABLE "renders"              ADD CONSTRAINT renders_version_positive   CHECK (version >= 1);
ALTER TABLE "offers"               ADD CONSTRAINT offers_price_nonneg        CHECK (price_minor IS NULL OR price_minor >= 0);

-- 5) Approval / publish invariants.
ALTER TABLE "approvals"    ADD CONSTRAINT approvals_revoke_after_approve CHECK (revoked_at IS NULL OR revoked_at >= approved_at),
                           ADD CONSTRAINT approvals_client_kind         CHECK (kind <> 'CLIENT' OR client_id IS NOT NULL);
ALTER TABLE "publish_jobs" ADD CONSTRAINT publish_published_has_post_id CHECK (state <> 'PUBLISHED' OR (external_post_id IS NOT NULL AND published_at IS NOT NULL));
ALTER TABLE "commerce_report_imports" ADD CONSTRAINT report_period_range CHECK (period_start <= period_end);
