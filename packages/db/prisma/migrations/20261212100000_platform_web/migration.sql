-- CreateEnum
CREATE TYPE "ProjectOrigin" AS ENUM ('SYSTEM', 'EXTERNAL');

-- CreateEnum
CREATE TYPE "RenderCause" AS ENUM ('INITIAL', 'AUTO_REGEN', 'HUMAN_FEEDBACK', 'CAPTION');

-- CreateEnum
CREATE TYPE "PublishMode" AS ENUM ('API', 'MANUAL');

-- CreateEnum
CREATE TYPE "InfoSource" AS ENUM ('PARTNERS_API', 'MANUAL');

-- CreateEnum
CREATE TYPE "AssetOrigin" AS ENUM ('OWN_PHOTO', 'LICENSED', 'PROVIDER_REFERENCE');

-- CreateEnum
CREATE TYPE "PostKind" AS ENUM ('API', 'MANUAL_SYSTEM', 'EXTERNAL');

-- CreateEnum
CREATE TYPE "PostState" AS ENUM ('SCHEDULED', 'PUBLISHING', 'PUBLISHED', 'FAILED', 'PUBLISH_UNKNOWN', 'RECONCILING', 'CANCELED', 'BLOCKED', 'MANUAL_PENDING', 'REMOVED');

-- CreateEnum
CREATE TYPE "ConceptState" AS ENUM ('DRAFT', 'SELECTED', 'ARCHIVED');

-- CreateEnum
CREATE TYPE "ClaimCandidateSource" AS ENUM ('PROVIDER_PAGE_COPY', 'USER', 'PROVIDER_API');

-- CreateEnum
CREATE TYPE "ClaimCandidateState" AS ENUM ('CANDIDATE', 'PROMOTED', 'DISMISSED');

-- CreateEnum
CREATE TYPE "RuleState" AS ENUM ('ACTIVE', 'PAUSED');

-- CreateEnum
CREATE TYPE "TrackingLinkStatus" AS ENUM ('ACTIVE', 'EXPIRED', 'DISABLED', 'SOLD_OUT');

-- CreateEnum
CREATE TYPE "AttributionLevel" AS ENUM ('TRACKING_LINK', 'CAMPAIGN', 'ACCOUNT');

-- CreateEnum
CREATE TYPE "SceneFeedbackState" AS ENUM ('REJECTED_BY_POLICY', 'QUEUED', 'DONE', 'FAILED');

-- CreateEnum
CREATE TYPE "MetricSource" AS ENUM ('API', 'MANUAL');

-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "Platform" ADD VALUE 'TIKTOK';
ALTER TYPE "Platform" ADD VALUE 'OTHER';

-- AlterTable
ALTER TABLE "analytics_snapshots" ADD COLUMN     "post_id" UUID,
ADD COLUMN     "source" "MetricSource" NOT NULL DEFAULT 'API',
ALTER COLUMN "publish_job_id" DROP NOT NULL;

-- AlterTable
ALTER TABLE "channels" ADD COLUMN     "last_published_at" TIMESTAMPTZ(6),
ADD COLUMN     "profile_link_verified_at" TIMESTAMPTZ(6),
ADD COLUMN     "profile_url" TEXT,
ADD COLUMN     "publish_mode" "PublishMode" NOT NULL DEFAULT 'API',
ADD COLUMN     "scopes" TEXT[] DEFAULT ARRAY[]::TEXT[],
ADD COLUMN     "status" TEXT NOT NULL DEFAULT 'DISCONNECTED',
ADD COLUMN     "test_upload_verified_at" TIMESTAMPTZ(6),
ADD COLUMN     "token_expires_at" TIMESTAMPTZ(6);

-- AlterTable
ALTER TABLE "click_events" ADD COLUMN     "landing_page_id" UUID,
ADD COLUMN     "src_platform" TEXT,
ADD COLUMN     "tracking_link_id" UUID;

-- AlterTable
ALTER TABLE "product_assets" ADD COLUMN     "approved_at" TIMESTAMPTZ(6),
ADD COLUMN     "derivation" TEXT,
ADD COLUMN     "origin" "AssetOrigin" NOT NULL DEFAULT 'LICENSED',
ADD COLUMN     "parent_asset_id" UUID;

-- AlterTable
ALTER TABLE "product_versions" ADD COLUMN     "info_source" "InfoSource" NOT NULL DEFAULT 'MANUAL';

-- AlterTable
ALTER TABLE "projects" ADD COLUMN     "archived_at" TIMESTAMPTZ(6),
ADD COLUMN     "automation_rule_id" UUID,
ADD COLUMN     "concept_draft_id" UUID,
ADD COLUMN     "external_json" JSONB,
ADD COLUMN     "origin" "ProjectOrigin" NOT NULL DEFAULT 'SYSTEM',
ADD COLUMN     "title" TEXT;

-- AlterTable
ALTER TABLE "renders" ADD COLUMN     "cause" "RenderCause" NOT NULL DEFAULT 'INITIAL',
ADD COLUMN     "parent_render_id" UUID;

-- AlterTable
ALTER TABLE "revenue_events" ADD COLUMN     "attribution_level" "AttributionLevel" NOT NULL DEFAULT 'CAMPAIGN',
ADD COLUMN     "tracking_link_id" UUID;

-- AlterTable
ALTER TABLE "users" ADD COLUMN     "password_hash" TEXT;

-- CreateTable
CREATE TABLE "user_sessions" (
    "id" UUID NOT NULL,
    "token_hash" TEXT NOT NULL,
    "user_id" UUID NOT NULL,
    "workspace_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expires_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "user_sessions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "client_review_links" (
    "id" UUID NOT NULL,
    "workspace_id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "render_id" UUID NOT NULL,
    "token_hash" TEXT NOT NULL,
    "client_label" TEXT NOT NULL,
    "created_by" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expires_at" TIMESTAMPTZ(6) NOT NULL,
    "revoked_at" TIMESTAMPTZ(6),

    CONSTRAINT "client_review_links_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "client_review_decisions" (
    "id" UUID NOT NULL,
    "workspace_id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "render_id" UUID NOT NULL,
    "link_id" UUID NOT NULL,
    "revision_no" INTEGER NOT NULL,
    "decision" "ReviewDecision" NOT NULL,
    "reviewer_name" TEXT NOT NULL,
    "feedback" TEXT NOT NULL,
    "binding_hash" TEXT NOT NULL,
    "approval_id" UUID,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "client_review_decisions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "posts" (
    "id" UUID NOT NULL,
    "workspace_id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "render_id" UUID,
    "channel_id" UUID,
    "platform" "Platform" NOT NULL,
    "kind" "PostKind" NOT NULL,
    "publish_job_id" UUID,
    "approval_id" UUID,
    "url" TEXT,
    "external_post_id" TEXT,
    "state" "PostState" NOT NULL,
    "state_reason" TEXT,
    "scheduled_at_utc" TIMESTAMPTZ(6),
    "schedule_local" TEXT,
    "published_at" TIMESTAMPTZ(6),
    "removed_at" TIMESTAMPTZ(6),
    "registered_by" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "posts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "concept_drafts" (
    "id" UUID NOT NULL,
    "workspace_id" UUID NOT NULL,
    "group_id" UUID NOT NULL,
    "position" INTEGER NOT NULL,
    "purpose" "Purpose" NOT NULL,
    "format" "Format" NOT NULL,
    "style" "Style" NOT NULL,
    "campaign_id" UUID,
    "product_version_id" UUID,
    "automation_rule_id" UUID,
    "request_json" JSONB NOT NULL,
    "script_json" JSONB NOT NULL,
    "keyframe_asset_id" UUID,
    "estimate_json" JSONB NOT NULL,
    "model_ref" TEXT NOT NULL,
    "state" "ConceptState" NOT NULL DEFAULT 'DRAFT',
    "selected_project_id" UUID,
    "created_by" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "concept_drafts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "claim_candidates" (
    "id" UUID NOT NULL,
    "workspace_id" UUID NOT NULL,
    "product_version_id" UUID NOT NULL,
    "variant_id" UUID,
    "text" TEXT NOT NULL,
    "source" "ClaimCandidateSource" NOT NULL,
    "untrusted" BOOLEAN NOT NULL DEFAULT true,
    "risk_tags" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "state" "ClaimCandidateState" NOT NULL DEFAULT 'CANDIDATE',
    "promoted_claim_id" UUID,
    "created_by" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "claim_candidates_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "automation_rules" (
    "id" UUID NOT NULL,
    "workspace_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "series_id" UUID,
    "purpose" "Purpose" NOT NULL,
    "format" "Format" NOT NULL,
    "style" "Style" NOT NULL,
    "execution_mode" "ExecutionMode" NOT NULL,
    "request_json" JSONB NOT NULL,
    "schedule_json" JSONB NOT NULL,
    "daily_cap" INTEGER NOT NULL DEFAULT 1,
    "monthly_cap" INTEGER NOT NULL DEFAULT 30,
    "per_video_budget_krw" INTEGER NOT NULL DEFAULT 0,
    "publish_slots_json" JSONB NOT NULL,
    "channel_ids" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "state" "RuleState" NOT NULL DEFAULT 'ACTIVE',
    "version" INTEGER NOT NULL DEFAULT 1,
    "last_run_at" TIMESTAMPTZ(6),
    "created_by" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "automation_rules_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "notifications" (
    "id" UUID NOT NULL,
    "workspace_id" UUID NOT NULL,
    "kind" TEXT NOT NULL,
    "severity" TEXT NOT NULL,
    "entity_type" TEXT NOT NULL,
    "entity_id" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "href" TEXT,
    "dedupe_key" TEXT NOT NULL,
    "read_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "notifications_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "notification_settings" (
    "id" UUID NOT NULL,
    "workspace_id" UUID NOT NULL,
    "kind" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "notification_settings_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "scene_feedback" (
    "id" UUID NOT NULL,
    "workspace_id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "scene_id" TEXT NOT NULL,
    "base_render_id" UUID NOT NULL,
    "author_id" TEXT NOT NULL,
    "text" TEXT NOT NULL,
    "policy_result_json" JSONB NOT NULL,
    "estimate_krw" INTEGER,
    "estimate_sec" INTEGER,
    "preview_token_hash" TEXT,
    "attempt_id" UUID,
    "result_render_id" UUID,
    "actual_cost_krw" INTEGER,
    "invalidated_approval_id" UUID,
    "state" "SceneFeedbackState" NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "scene_feedback_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "tracking_links" (
    "id" UUID NOT NULL,
    "workspace_id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "platform" "Platform" NOT NULL,
    "affiliate_link_id" UUID,
    "destination_id" UUID,
    "campaign_id" UUID,
    "sub_id" TEXT,
    "official_url" TEXT NOT NULL,
    "status" "TrackingLinkStatus" NOT NULL DEFAULT 'ACTIVE',
    "issued_at" TIMESTAMPTZ(6) NOT NULL,
    "approval_id" UUID,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "tracking_links_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "landing_pages" (
    "id" UUID NOT NULL,
    "workspace_id" UUID NOT NULL,
    "handle" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "destination_id" UUID,
    "disclosure_template_version" TEXT NOT NULL,
    "published_version" INTEGER NOT NULL DEFAULT 0,
    "verified_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "landing_pages_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "landing_items" (
    "id" UUID NOT NULL,
    "workspace_id" UUID NOT NULL,
    "landing_page_id" UUID NOT NULL,
    "tracking_link_id" UUID NOT NULL,
    "position" INTEGER NOT NULL,
    "visible" BOOLEAN NOT NULL DEFAULT true,
    "hidden_reason" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "landing_items_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "platform_settings" (
    "id" UUID NOT NULL,
    "workspace_id" UUID NOT NULL,
    "flags_json" JSONB NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "platform_settings_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "user_sessions_token_hash_key" ON "user_sessions"("token_hash");

-- CreateIndex
CREATE INDEX "user_sessions_user_id_idx" ON "user_sessions"("user_id");

-- CreateIndex
CREATE INDEX "user_sessions_expires_at_idx" ON "user_sessions"("expires_at");

-- CreateIndex
CREATE UNIQUE INDEX "client_review_links_token_hash_key" ON "client_review_links"("token_hash");

-- CreateIndex
CREATE INDEX "client_review_links_project_id_idx" ON "client_review_links"("project_id");

-- CreateIndex
CREATE UNIQUE INDEX "client_review_links_workspace_id_id_key" ON "client_review_links"("workspace_id", "id");

-- CreateIndex
CREATE INDEX "client_review_decisions_project_id_idx" ON "client_review_decisions"("project_id");

-- CreateIndex
CREATE INDEX "client_review_decisions_link_id_idx" ON "client_review_decisions"("link_id");

-- CreateIndex
CREATE UNIQUE INDEX "client_review_decisions_workspace_id_id_key" ON "client_review_decisions"("workspace_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "posts_publish_job_id_key" ON "posts"("publish_job_id");

-- CreateIndex
CREATE INDEX "posts_project_id_idx" ON "posts"("project_id");

-- CreateIndex
CREATE INDEX "posts_workspace_id_state_idx" ON "posts"("workspace_id", "state");

-- CreateIndex
CREATE INDEX "posts_workspace_id_scheduled_at_utc_idx" ON "posts"("workspace_id", "scheduled_at_utc");

-- CreateIndex
CREATE UNIQUE INDEX "posts_workspace_id_id_key" ON "posts"("workspace_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "posts_workspace_id_platform_external_post_id_key" ON "posts"("workspace_id", "platform", "external_post_id");

-- CreateIndex
CREATE UNIQUE INDEX "posts_workspace_id_url_key" ON "posts"("workspace_id", "url");

-- CreateIndex
CREATE INDEX "concept_drafts_workspace_id_state_idx" ON "concept_drafts"("workspace_id", "state");

-- CreateIndex
CREATE UNIQUE INDEX "concept_drafts_workspace_id_id_key" ON "concept_drafts"("workspace_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "concept_drafts_group_id_position_key" ON "concept_drafts"("group_id", "position");

-- CreateIndex
CREATE INDEX "claim_candidates_product_version_id_idx" ON "claim_candidates"("product_version_id");

-- CreateIndex
CREATE INDEX "claim_candidates_workspace_id_state_idx" ON "claim_candidates"("workspace_id", "state");

-- CreateIndex
CREATE UNIQUE INDEX "claim_candidates_workspace_id_id_key" ON "claim_candidates"("workspace_id", "id");

-- CreateIndex
CREATE INDEX "automation_rules_workspace_id_state_idx" ON "automation_rules"("workspace_id", "state");

-- CreateIndex
CREATE UNIQUE INDEX "automation_rules_workspace_id_id_key" ON "automation_rules"("workspace_id", "id");

-- CreateIndex
CREATE INDEX "notifications_workspace_id_read_at_idx" ON "notifications"("workspace_id", "read_at");

-- CreateIndex
CREATE UNIQUE INDEX "notifications_workspace_id_id_key" ON "notifications"("workspace_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "notifications_workspace_id_dedupe_key_key" ON "notifications"("workspace_id", "dedupe_key");

-- CreateIndex
CREATE UNIQUE INDEX "notification_settings_workspace_id_id_key" ON "notification_settings"("workspace_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "notification_settings_workspace_id_kind_key" ON "notification_settings"("workspace_id", "kind");

-- CreateIndex
CREATE INDEX "scene_feedback_project_id_scene_id_idx" ON "scene_feedback"("project_id", "scene_id");

-- CreateIndex
CREATE UNIQUE INDEX "scene_feedback_workspace_id_id_key" ON "scene_feedback"("workspace_id", "id");

-- CreateIndex
CREATE INDEX "tracking_links_project_id_idx" ON "tracking_links"("project_id");

-- CreateIndex
CREATE UNIQUE INDEX "tracking_links_workspace_id_id_key" ON "tracking_links"("workspace_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "tracking_links_workspace_id_project_id_platform_affiliate_l_key" ON "tracking_links"("workspace_id", "project_id", "platform", "affiliate_link_id");

-- CreateIndex
CREATE UNIQUE INDEX "tracking_links_workspace_id_sub_id_key" ON "tracking_links"("workspace_id", "sub_id");

-- CreateIndex
CREATE UNIQUE INDEX "landing_pages_handle_key" ON "landing_pages"("handle");

-- CreateIndex
CREATE UNIQUE INDEX "landing_pages_workspace_id_id_key" ON "landing_pages"("workspace_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "landing_items_workspace_id_id_key" ON "landing_items"("workspace_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "landing_items_landing_page_id_tracking_link_id_key" ON "landing_items"("landing_page_id", "tracking_link_id");

-- CreateIndex
CREATE UNIQUE INDEX "platform_settings_workspace_id_key" ON "platform_settings"("workspace_id");

-- CreateIndex
CREATE INDEX "analytics_snapshots_post_id_idx" ON "analytics_snapshots"("post_id");

-- CreateIndex
CREATE UNIQUE INDEX "analytics_snapshots_post_id_sampled_at_key" ON "analytics_snapshots"("post_id", "sampled_at");

-- CreateIndex
CREATE INDEX "click_events_tracking_link_id_idx" ON "click_events"("tracking_link_id");

-- CreateIndex
CREATE INDEX "revenue_events_tracking_link_id_idx" ON "revenue_events"("tracking_link_id");

-- AddForeignKey
ALTER TABLE "analytics_snapshots" ADD CONSTRAINT "analytics_snapshots_workspace_id_post_id_fkey" FOREIGN KEY ("workspace_id", "post_id") REFERENCES "posts"("workspace_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "click_events" ADD CONSTRAINT "click_events_workspace_id_tracking_link_id_fkey" FOREIGN KEY ("workspace_id", "tracking_link_id") REFERENCES "tracking_links"("workspace_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "revenue_events" ADD CONSTRAINT "revenue_events_workspace_id_tracking_link_id_fkey" FOREIGN KEY ("workspace_id", "tracking_link_id") REFERENCES "tracking_links"("workspace_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "user_sessions" ADD CONSTRAINT "user_sessions_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "user_sessions" ADD CONSTRAINT "user_sessions_workspace_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "client_review_links" ADD CONSTRAINT "client_review_links_workspace_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "client_review_links" ADD CONSTRAINT "client_review_links_workspace_id_project_id_fkey" FOREIGN KEY ("workspace_id", "project_id") REFERENCES "projects"("workspace_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "client_review_links" ADD CONSTRAINT "client_review_links_workspace_id_render_id_fkey" FOREIGN KEY ("workspace_id", "render_id") REFERENCES "renders"("workspace_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "client_review_decisions" ADD CONSTRAINT "client_review_decisions_workspace_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "client_review_decisions" ADD CONSTRAINT "client_review_decisions_workspace_id_link_id_fkey" FOREIGN KEY ("workspace_id", "link_id") REFERENCES "client_review_links"("workspace_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "posts" ADD CONSTRAINT "posts_workspace_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "posts" ADD CONSTRAINT "posts_workspace_id_project_id_fkey" FOREIGN KEY ("workspace_id", "project_id") REFERENCES "projects"("workspace_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "posts" ADD CONSTRAINT "posts_workspace_id_render_id_fkey" FOREIGN KEY ("workspace_id", "render_id") REFERENCES "renders"("workspace_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "posts" ADD CONSTRAINT "posts_workspace_id_channel_id_fkey" FOREIGN KEY ("workspace_id", "channel_id") REFERENCES "channels"("workspace_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "concept_drafts" ADD CONSTRAINT "concept_drafts_workspace_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "claim_candidates" ADD CONSTRAINT "claim_candidates_workspace_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "automation_rules" ADD CONSTRAINT "automation_rules_workspace_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_workspace_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "notification_settings" ADD CONSTRAINT "notification_settings_workspace_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "scene_feedback" ADD CONSTRAINT "scene_feedback_workspace_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "scene_feedback" ADD CONSTRAINT "scene_feedback_workspace_id_project_id_fkey" FOREIGN KEY ("workspace_id", "project_id") REFERENCES "projects"("workspace_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "tracking_links" ADD CONSTRAINT "tracking_links_workspace_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "tracking_links" ADD CONSTRAINT "tracking_links_workspace_id_project_id_fkey" FOREIGN KEY ("workspace_id", "project_id") REFERENCES "projects"("workspace_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "landing_pages" ADD CONSTRAINT "landing_pages_workspace_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "landing_items" ADD CONSTRAINT "landing_items_workspace_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "landing_items" ADD CONSTRAINT "landing_items_workspace_id_landing_page_id_fkey" FOREIGN KEY ("workspace_id", "landing_page_id") REFERENCES "landing_pages"("workspace_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "landing_items" ADD CONSTRAINT "landing_items_workspace_id_tracking_link_id_fkey" FOREIGN KEY ("workspace_id", "tracking_link_id") REFERENCES "tracking_links"("workspace_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "platform_settings" ADD CONSTRAINT "platform_settings_workspace_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- ---------------------------------------------------------------- integrity (docs/PLATFORM_WEB_DESIGN.md §8)
-- An external video is a record, not a production: it never has a pipeline state other than PUBLISHED.
ALTER TABLE "projects" ADD CONSTRAINT "projects_external_published_chk" CHECK ("origin" <> 'EXTERNAL' OR "state" = 'PUBLISHED');
-- API and MANUAL_SYSTEM posts carry the approval they were published under (ADR-0010); EXTERNAL posts carry no system render.
ALTER TABLE "posts" ADD CONSTRAINT "posts_approval_chk" CHECK ("kind" = 'EXTERNAL' OR "approval_id" IS NOT NULL);
ALTER TABLE "posts" ADD CONSTRAINT "posts_external_render_chk" CHECK ("kind" <> 'EXTERNAL' OR "render_id" IS NULL);
ALTER TABLE "posts" ADD CONSTRAINT "posts_system_render_chk" CHECK ("kind" = 'EXTERNAL' OR "render_id" IS NOT NULL);
ALTER TABLE "posts" ADD CONSTRAINT "posts_published_link_chk" CHECK ("state" <> 'PUBLISHED' OR "url" IS NOT NULL OR "external_post_id" IS NOT NULL);
-- At most one draft of a group of three becomes a video.
CREATE UNIQUE INDEX "concept_drafts_one_selected_per_group" ON "concept_drafts" ("group_id") WHERE "state" = 'SELECTED';
-- Candidates are untrusted data until a person promotes them with evidence.
ALTER TABLE "claim_candidates" ADD CONSTRAINT "claim_candidates_promoted_chk" CHECK ("state" <> 'PROMOTED' OR "promoted_claim_id" IS NOT NULL);
ALTER TABLE "automation_rules" ADD CONSTRAINT "automation_rules_caps_chk" CHECK ("daily_cap" BETWEEN 1 AND 10 AND "monthly_cap" >= "daily_cap" AND "per_video_budget_krw" >= 0);
ALTER TABLE "scene_feedback" ADD CONSTRAINT "scene_feedback_text_len_chk" CHECK (char_length("text") BETWEEN 1 AND 300);

-- Scene feedback is an immutable record: only the result fields may change (HF-08).
CREATE OR REPLACE FUNCTION scene_feedback_immutable() RETURNS trigger AS $$
BEGIN
  IF NEW.text IS DISTINCT FROM OLD.text OR NEW.author_id IS DISTINCT FROM OLD.author_id OR NEW.project_id IS DISTINCT FROM OLD.project_id
     OR NEW.scene_id IS DISTINCT FROM OLD.scene_id OR NEW.base_render_id IS DISTINCT FROM OLD.base_render_id
     OR NEW.policy_result_json IS DISTINCT FROM OLD.policy_result_json OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'scene_feedback: original text, author, scene and policy result are immutable';
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;
CREATE TRIGGER scene_feedback_immutable BEFORE UPDATE ON "scene_feedback" FOR EACH ROW EXECUTE FUNCTION scene_feedback_immutable();
CREATE TRIGGER scene_feedback_no_delete BEFORE DELETE ON "scene_feedback" FOR EACH ROW EXECUTE FUNCTION acs_reject_mutation('append-only');
