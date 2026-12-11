-- Phase 2 (P1-DB-REPO): columns the orchestrator needs to persist its run state.
-- projects.runtime_json   : plan, storyboard, per-scene state, caption, disclosures, QA/compliance reports, route audit.
-- generation_jobs         : scene_key (storyboard scene id; scenes are not yet normalized into the scenes table) + artifact.
-- generation_attempts     : reserved_krw so an interrupted attempt's reservation can be released on reconcile.
ALTER TYPE "AttemptState" ADD VALUE IF NOT EXISTS 'SUBMITTING';
ALTER TYPE "AttemptState" ADD VALUE IF NOT EXISTS 'NOT_ACCEPTED';
ALTER TYPE "DestinationKind" ADD VALUE IF NOT EXISTS 'DESCRIPTION_URL';

ALTER TABLE "projects" ADD COLUMN "runtime_json" JSONB;
ALTER TABLE "generation_jobs" ADD COLUMN "scene_key" TEXT, ADD COLUMN "artifact_json" JSONB;
ALTER TABLE "generation_attempts" ADD COLUMN "reserved_krw" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "generation_attempts" ADD CONSTRAINT generation_attempts_reserved_nonneg CHECK (reserved_krw >= 0);
