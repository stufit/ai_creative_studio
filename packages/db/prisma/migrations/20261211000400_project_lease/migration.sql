-- Execution lease: at most one worker advances a project at a time. Without it, a duplicate queue delivery would see
-- the other worker's in-flight attempt and wrongly conclude the process had crashed (SUBMIT_UNKNOWN).
ALTER TABLE "projects" ADD COLUMN "lease_owner" TEXT, ADD COLUMN "lease_expires_at" TIMESTAMPTZ(6);
ALTER TABLE "projects" ADD CONSTRAINT projects_lease_pair CHECK ((lease_owner IS NULL) = (lease_expires_at IS NULL));
