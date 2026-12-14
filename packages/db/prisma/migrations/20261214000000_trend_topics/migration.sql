-- Trend topic discovery, first slice (ADR-0014, YouTube Data API only).
CREATE TYPE "TrendRunState" AS ENUM ('RUNNING', 'SUCCEEDED', 'PARTIAL', 'FAILED');

CREATE TYPE "TopicCategory" AS ENUM ('HISTORY', 'SCIENCE', 'NATURE_ANIMAL', 'LANGUAGE', 'SEASON_CULTURE', 'MYTH_FOLKLORE', 'HERITAGE_PLACE', 'FOOD', 'TECH_EXPLAINER', 'SPORTS_SCIENCE');

CREATE TYPE "TopicPath" AS ENUM ('DIRECT', 'ABSTRACTED');

CREATE TYPE "TopicGateState" AS ENUM ('PASS', 'ABSTRACT_ONLY', 'HOLD', 'REJECTED', 'NOISE');

CREATE TYPE "TopicCandidateState" AS ENUM ('NEW', 'ANGLES_PENDING', 'READY', 'APPROVED', 'DISMISSED', 'EXPIRED');

CREATE TYPE "TopicAngleState" AS ENUM ('DRAFT', 'SELECTED', 'REJECTED_BY_CHECK');

CREATE TYPE "TopicDecisionAction" AS ENUM ('APPROVE', 'DISMISS', 'BLOCK', 'CLASSIFY');

CREATE TYPE "TopicBlockKind" AS ENUM ('TERM', 'CATEGORY');

CREATE TYPE "TopicHandoffState" AS ENUM ('WAITING_FORMAT', 'READY_FOR_FORMAT', 'CONSUMED');

CREATE TABLE "trend_runs" (
    "id" UUID NOT NULL,
    "workspace_id" UUID NOT NULL,
    "source_key" TEXT NOT NULL,
    "trigger" TEXT NOT NULL,
    "state" "TrendRunState" NOT NULL DEFAULT 'RUNNING',
    "policy_version" TEXT NOT NULL,
    "quota_day" TEXT NOT NULL,
    "units_spent" INTEGER NOT NULL DEFAULT 0,
    "calls_json" JSONB NOT NULL,
    "counts_json" JSONB NOT NULL,
    "error_code" TEXT,
    "started_at" TIMESTAMPTZ(6) NOT NULL,
    "finished_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "trend_runs_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "trend_observations" (
    "id" UUID NOT NULL,
    "workspace_id" UUID NOT NULL,
    "run_id" UUID,
    "source_key" TEXT NOT NULL,
    "external_key" TEXT NOT NULL,
    "region" TEXT NOT NULL,
    "language" TEXT,
    "signal" INTEGER,
    "signal_unit" TEXT NOT NULL,
    "observed_bucket" TEXT NOT NULL,
    "observed_at" TIMESTAMPTZ(6) NOT NULL,
    "evidence_json" JSONB NOT NULL,
    "payload_hash" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "trend_observations_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "topic_candidates" (
    "id" UUID NOT NULL,
    "workspace_id" UUID NOT NULL,
    "day" TEXT NOT NULL,
    "cluster_key" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "keywords" TEXT[],
    "category" "TopicCategory",
    "path" "TopicPath",
    "gate_state" "TopicGateState" NOT NULL,
    "gate_codes" TEXT[],
    "policy_version" TEXT NOT NULL,
    "first_seen_at" TIMESTAMPTZ(6) NOT NULL,
    "last_seen_at" TIMESTAMPTZ(6) NOT NULL,
    "signal_strength" DOUBLE PRECISION,
    "velocity" DOUBLE PRECISION,
    "source_keys" TEXT[],
    "score" DOUBLE PRECISION,
    "score_json" JSONB NOT NULL,
    "evidence_json" JSONB NOT NULL,
    "validation_json" JSONB,
    "forbidden_terms" TEXT[],
    "state" "TopicCandidateState" NOT NULL DEFAULT 'NEW',
    "expires_at" TIMESTAMPTZ(6) NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "topic_candidates_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "topic_candidate_members" (
    "id" UUID NOT NULL,
    "workspace_id" UUID NOT NULL,
    "candidate_id" UUID NOT NULL,
    "observation_id" UUID,
    "external_key" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "topic_candidate_members_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "topic_angles" (
    "id" UUID NOT NULL,
    "workspace_id" UUID NOT NULL,
    "candidate_id" UUID NOT NULL,
    "position" INTEGER NOT NULL,
    "format" TEXT NOT NULL,
    "duration_sec" INTEGER NOT NULL,
    "title" TEXT NOT NULL,
    "hook" TEXT NOT NULL,
    "beats_json" JSONB NOT NULL,
    "shortability" TEXT,
    "forbidden_terms" TEXT[],
    "check_codes" TEXT[],
    "model_ref" TEXT NOT NULL,
    "state" "TopicAngleState" NOT NULL DEFAULT 'DRAFT',
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "topic_angles_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "topic_decisions" (
    "id" UUID NOT NULL,
    "workspace_id" UUID NOT NULL,
    "candidate_id" UUID NOT NULL,
    "angle_id" UUID,
    "actor_id" TEXT NOT NULL,
    "action" "TopicDecisionAction" NOT NULL,
    "reason_code" TEXT,
    "note" TEXT,
    "policy_version" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "topic_decisions_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "topic_blocklist" (
    "id" UUID NOT NULL,
    "workspace_id" UUID NOT NULL,
    "kind" "TopicBlockKind" NOT NULL,
    "value" TEXT NOT NULL,
    "reason" TEXT,
    "created_by" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "topic_blocklist_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "topic_briefs" (
    "id" UUID NOT NULL,
    "workspace_id" UUID NOT NULL,
    "candidate_id" UUID NOT NULL,
    "angle_id" UUID NOT NULL,
    "decision_id" UUID NOT NULL,
    "schema" TEXT NOT NULL,
    "brief_json" JSONB NOT NULL,
    "brief_hash" TEXT NOT NULL,
    "consumer" TEXT NOT NULL,
    "handoff_state" "TopicHandoffState" NOT NULL,
    "project_id" UUID,
    "consumed_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "topic_briefs_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "trend_runs_workspace_id_source_key_quota_day_idx" ON "trend_runs"("workspace_id", "source_key", "quota_day");

CREATE UNIQUE INDEX "trend_runs_workspace_id_id_key" ON "trend_runs"("workspace_id", "id");

CREATE INDEX "trend_observations_workspace_id_observed_at_idx" ON "trend_observations"("workspace_id", "observed_at");

CREATE UNIQUE INDEX "trend_observations_workspace_id_id_key" ON "trend_observations"("workspace_id", "id");

CREATE UNIQUE INDEX "trend_observations_workspace_id_source_key_external_key_obs_key" ON "trend_observations"("workspace_id", "source_key", "external_key", "observed_bucket");

CREATE INDEX "topic_candidates_workspace_id_day_gate_state_idx" ON "topic_candidates"("workspace_id", "day", "gate_state");

CREATE UNIQUE INDEX "topic_candidates_workspace_id_id_key" ON "topic_candidates"("workspace_id", "id");

CREATE UNIQUE INDEX "topic_candidates_workspace_id_cluster_key_day_key" ON "topic_candidates"("workspace_id", "cluster_key", "day");

CREATE UNIQUE INDEX "topic_candidate_members_candidate_id_external_key_key" ON "topic_candidate_members"("candidate_id", "external_key");

CREATE UNIQUE INDEX "topic_angles_workspace_id_id_key" ON "topic_angles"("workspace_id", "id");

CREATE UNIQUE INDEX "topic_angles_candidate_id_position_key" ON "topic_angles"("candidate_id", "position");

CREATE INDEX "topic_decisions_workspace_id_created_at_idx" ON "topic_decisions"("workspace_id", "created_at");

CREATE UNIQUE INDEX "topic_decisions_workspace_id_id_key" ON "topic_decisions"("workspace_id", "id");

CREATE UNIQUE INDEX "topic_blocklist_workspace_id_id_key" ON "topic_blocklist"("workspace_id", "id");

CREATE UNIQUE INDEX "topic_blocklist_workspace_id_kind_value_key" ON "topic_blocklist"("workspace_id", "kind", "value");

CREATE INDEX "topic_briefs_workspace_id_handoff_state_idx" ON "topic_briefs"("workspace_id", "handoff_state");

CREATE UNIQUE INDEX "topic_briefs_workspace_id_id_key" ON "topic_briefs"("workspace_id", "id");

CREATE UNIQUE INDEX "topic_briefs_candidate_id_key" ON "topic_briefs"("candidate_id");

ALTER TABLE "trend_runs" ADD CONSTRAINT "trend_runs_workspace_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "trend_observations" ADD CONSTRAINT "trend_observations_workspace_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "topic_candidates" ADD CONSTRAINT "topic_candidates_workspace_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "topic_candidate_members" ADD CONSTRAINT "topic_candidate_members_workspace_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "topic_candidate_members" ADD CONSTRAINT "topic_candidate_members_candidate_id_fkey" FOREIGN KEY ("candidate_id") REFERENCES "topic_candidates"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "topic_candidate_members" ADD CONSTRAINT "topic_candidate_members_observation_id_fkey" FOREIGN KEY ("observation_id") REFERENCES "trend_observations"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "topic_angles" ADD CONSTRAINT "topic_angles_workspace_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "topic_angles" ADD CONSTRAINT "topic_angles_candidate_id_fkey" FOREIGN KEY ("candidate_id") REFERENCES "topic_candidates"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "topic_decisions" ADD CONSTRAINT "topic_decisions_workspace_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "topic_decisions" ADD CONSTRAINT "topic_decisions_candidate_id_fkey" FOREIGN KEY ("candidate_id") REFERENCES "topic_candidates"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "topic_blocklist" ADD CONSTRAINT "topic_blocklist_workspace_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "topic_briefs" ADD CONSTRAINT "topic_briefs_workspace_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "topic_briefs" ADD CONSTRAINT "topic_briefs_candidate_id_fkey" FOREIGN KEY ("candidate_id") REFERENCES "topic_candidates"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- topic_decisions is an immutable record (ADR-0014 §3): no UPDATE, no DELETE.
CREATE TRIGGER topic_decisions_no_update BEFORE UPDATE ON "topic_decisions" FOR EACH ROW EXECUTE FUNCTION acs_reject_mutation('immutable');
CREATE TRIGGER topic_decisions_no_delete BEFORE DELETE ON "topic_decisions" FOR EACH ROW EXECUTE FUNCTION acs_reject_mutation('immutable');

-- A brief is frozen at approval (topic-brief/v1, hash stored). Only the hand-off fields may change afterwards.
CREATE OR REPLACE FUNCTION topic_briefs_frozen() RETURNS trigger AS $$
BEGIN
  IF NEW.brief_json IS DISTINCT FROM OLD.brief_json OR NEW.brief_hash IS DISTINCT FROM OLD.brief_hash OR NEW.schema IS DISTINCT FROM OLD.schema
     OR NEW.candidate_id IS DISTINCT FROM OLD.candidate_id OR NEW.angle_id IS DISTINCT FROM OLD.angle_id OR NEW.decision_id IS DISTINCT FROM OLD.decision_id THEN
    RAISE EXCEPTION 'topic_briefs: the approved brief is frozen';
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;
CREATE TRIGGER topic_briefs_frozen BEFORE UPDATE ON "topic_briefs" FOR EACH ROW EXECUTE FUNCTION topic_briefs_frozen();
CREATE TRIGGER topic_briefs_no_delete BEFORE DELETE ON "topic_briefs" FOR EACH ROW EXECUTE FUNCTION acs_reject_mutation('append-only');
