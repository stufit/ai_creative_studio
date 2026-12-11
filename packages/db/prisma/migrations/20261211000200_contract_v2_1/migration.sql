-- Contract v2.1: finished-piece length 5..60s (was 20..40), STATIC_MOTION product render mode.
-- audioAssetId lives in projects.config_json (the frozen request), so no column change is needed.
ALTER TYPE "ProductRenderMode" ADD VALUE IF NOT EXISTS 'STATIC_MOTION';

ALTER TABLE "projects" DROP CONSTRAINT projects_duration_range;
ALTER TABLE "projects" ADD CONSTRAINT projects_duration_range CHECK (duration_sec BETWEEN 5 AND 60);
