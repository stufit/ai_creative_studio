-- CreateSchema
CREATE SCHEMA IF NOT EXISTS "public";

-- CreateEnum
CREATE TYPE "Purpose" AS ENUM ('ENTERTAINMENT', 'OWN_PRODUCT', 'AFFILIATE', 'CLIENT_AD');

-- CreateEnum
CREATE TYPE "Format" AS ENUM ('DRAMA', 'COMEDY', 'DANCE', 'UGC', 'MINIATURE', 'PRODUCT_SHOWCASE', 'SITCOM', 'WHAT_IF');

-- CreateEnum
CREATE TYPE "Style" AS ENUM ('REALISTIC', 'ANIMATION_3D', 'ANIMATION_2D', 'CINEMATIC', 'MIXED');

-- CreateEnum
CREATE TYPE "ExecutionMode" AS ENUM ('LOCAL_ONLY', 'CLOUD_ONLY', 'HYBRID');

-- CreateEnum
CREATE TYPE "OptimizationGoal" AS ENUM ('RETENTION', 'REACH', 'CLICKS', 'CONVERSIONS', 'CLIENT_APPROVAL');

-- CreateEnum
CREATE TYPE "ProjectState" AS ENUM ('DRAFT', 'VALIDATING', 'READY', 'GENERATING', 'QUALITY_CHECK', 'RENDERING', 'FINAL_QA', 'AD_COMPLIANCE', 'REVIEW_REQUIRED', 'APPROVED', 'SCHEDULED', 'PUBLISHING', 'PUBLISHED', 'PARTIALLY_PUBLISHED', 'BLOCKED_RIGHTS', 'BLOCKED_POLICY', 'BLOCKED_BUDGET', 'BLOCKED_CLAIM', 'BLOCKED_OFFER', 'BLOCKED_DESTINATION', 'BLOCKED_UNSUPPORTED', 'FAILED', 'CANCEL_REQUESTED', 'CANCELED', 'SUBMIT_UNKNOWN', 'PUBLISH_UNKNOWN', 'RECONCILING');

-- CreateEnum
CREATE TYPE "Role" AS ENUM ('OWNER', 'OPERATOR', 'CLIENT_REVIEWER', 'VIEWER');

-- CreateEnum
CREATE TYPE "Platform" AS ENUM ('YOUTUBE', 'INSTAGRAM');

-- CreateEnum
CREATE TYPE "RightsStatus" AS ENUM ('APPROVED', 'PENDING', 'REJECTED', 'EXPIRED');

-- CreateEnum
CREATE TYPE "Capability" AS ENUM ('MOTION_TRANSFER', 'CHARACTER_REPLACE', 'IMAGE_TO_VIDEO', 'IMAGE_GENERATE', 'IMAGE_EDIT', 'SCRIPT', 'TTS', 'STT', 'QUALITY_CHECK', 'PERFORMANCE_TRANSFER', 'AUDIO_DRIVEN_LIPSYNC', 'VIDEO_EDIT');

-- CreateEnum
CREATE TYPE "ExecutionLocation" AS ENUM ('LOCAL', 'CLOUD');

-- CreateEnum
CREATE TYPE "JobState" AS ENUM ('QUEUED', 'RUNNING', 'SUCCEEDED', 'FAILED', 'CANCELED', 'BLOCKED', 'SKIPPED');

-- CreateEnum
CREATE TYPE "AttemptState" AS ENUM ('QUEUED', 'RUNNING', 'SUCCEEDED', 'FAILED', 'UNKNOWN', 'CANCELED', 'SUBMIT_UNKNOWN');

-- CreateEnum
CREATE TYPE "LedgerType" AS ENUM ('RESERVE', 'SETTLE', 'RELEASE');

-- CreateEnum
CREATE TYPE "ApprovalKind" AS ENUM ('ADMIN', 'CLIENT');

-- CreateEnum
CREATE TYPE "AuthorizationKind" AS ENUM ('PAID_API_CALL', 'EXTERNAL_FALLBACK', 'PUBLIC_PUBLISH');

-- CreateEnum
CREATE TYPE "PublishState" AS ENUM ('PENDING', 'SCHEDULED', 'PUBLISHING', 'PUBLISHED', 'FAILED', 'PUBLISH_UNKNOWN', 'RECONCILING', 'CANCELED');

-- CreateEnum
CREATE TYPE "ProductSource" AS ENUM ('OWN', 'CLIENT', 'AFFILIATE');

-- CreateEnum
CREATE TYPE "ProductCategory" AS ENUM ('GENERAL', 'COSMETIC', 'FOOD', 'HEALTH', 'OTHER_RESTRICTED');

-- CreateEnum
CREATE TYPE "ClaimStatus" AS ENUM ('PENDING', 'APPROVED', 'REJECTED', 'EXPIRED');

-- CreateEnum
CREATE TYPE "DestinationKind" AS ENUM ('PROFILE', 'LANDING', 'SHOP_TAG', 'CLIENT_HANDOFF');

-- CreateEnum
CREATE TYPE "ProductRenderMode" AS ENUM ('LOCKED_COMPOSITE', 'REAL_FOOTAGE', 'APPROVED_GENERATIVE', 'THREE_D');

-- CreateEnum
CREATE TYPE "StockStatus" AS ENUM ('IN_STOCK', 'OUT_OF_STOCK', 'UNKNOWN');

-- CreateEnum
CREATE TYPE "RevenueStatus" AS ENUM ('PENDING', 'CONFIRMED', 'REVERSED');

-- CreateEnum
CREATE TYPE "CampaignStatus" AS ENUM ('DRAFT', 'ACTIVE', 'PAUSED', 'ENDED');

-- CreateEnum
CREATE TYPE "ReviewDecision" AS ENUM ('APPROVED', 'CHANGES_REQUESTED', 'REJECTED');

-- CreateEnum
CREATE TYPE "ImportStatus" AS ENUM ('DRY_RUN', 'COMMITTED', 'REJECTED');

-- CreateTable
CREATE TABLE "users" (
    "id" UUID NOT NULL,
    "email" TEXT NOT NULL,
    "display_name" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "users_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "workspaces" (
    "id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "timezone" TEXT NOT NULL DEFAULT 'Asia/Seoul',
    "monthly_budget_krw" INTEGER NOT NULL DEFAULT 0,
    "daily_budget_krw" INTEGER,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "owner_id" UUID NOT NULL,

    CONSTRAINT "workspaces_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "memberships" (
    "id" UUID NOT NULL,
    "workspace_id" UUID NOT NULL,
    "role" "Role" NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "user_id" UUID NOT NULL,
    "client_id" UUID,

    CONSTRAINT "memberships_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "channels" (
    "id" UUID NOT NULL,
    "workspace_id" UUID NOT NULL,
    "platform" "Platform" NOT NULL,
    "external_channel_id" TEXT NOT NULL,
    "display_name" TEXT,
    "credential_ref" TEXT,
    "enabled" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "channels_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "series" (
    "id" UUID NOT NULL,
    "workspace_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "style_version" TEXT NOT NULL,
    "bible_json" JSONB NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "series_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "characters" (
    "id" UUID NOT NULL,
    "workspace_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "profile_json" JSONB NOT NULL,
    "voice_ref" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "series_id" UUID,
    "rights_id" UUID,

    CONSTRAINT "characters_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "assets" (
    "id" UUID NOT NULL,
    "workspace_id" UUID NOT NULL,
    "key" TEXT NOT NULL,
    "kind" TEXT,
    "mime" TEXT NOT NULL,
    "sha256" TEXT NOT NULL,
    "bytes" BIGINT NOT NULL,
    "duration_ms" INTEGER,
    "width" INTEGER,
    "height" INTEGER,
    "provenance_json" JSONB NOT NULL,
    "finalized_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "rights_id" UUID,

    CONSTRAINT "assets_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "rights_records" (
    "id" UUID NOT NULL,
    "workspace_id" UUID NOT NULL,
    "subject_type" TEXT NOT NULL,
    "subject_ref" TEXT,
    "permission_status" "RightsStatus" NOT NULL DEFAULT 'PENDING',
    "allowed_platforms" TEXT[],
    "commercial_allowed" BOOLEAN NOT NULL DEFAULT false,
    "generative_transform_allowed" BOOLEAN NOT NULL DEFAULT false,
    "external_transfer_allowed" BOOLEAN NOT NULL DEFAULT false,
    "evidence_key" TEXT,
    "expires_at" TIMESTAMPTZ(6),
    "reviewed_at" TIMESTAMPTZ(6),
    "revoked_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "reviewer_id" UUID,

    CONSTRAINT "rights_records_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "projects" (
    "id" UUID NOT NULL,
    "workspace_id" UUID NOT NULL,
    "schema_version" TEXT NOT NULL DEFAULT '2.0',
    "purpose" "Purpose" NOT NULL,
    "format" "Format" NOT NULL,
    "style" "Style" NOT NULL,
    "execution_mode" "ExecutionMode" NOT NULL,
    "optimization_goal" "OptimizationGoal" NOT NULL,
    "duration_sec" INTEGER NOT NULL,
    "aspect_ratio" TEXT NOT NULL DEFAULT '9:16',
    "language" TEXT NOT NULL,
    "max_cost_krw" INTEGER NOT NULL,
    "allow_cloud_fallback" BOOLEAN NOT NULL DEFAULT false,
    "auto_publish" BOOLEAN NOT NULL DEFAULT false,
    "variant_count" INTEGER NOT NULL DEFAULT 1,
    "config_json" JSONB NOT NULL,
    "snapshot_json" JSONB,
    "snapshot_hash" TEXT,
    "state" "ProjectState" NOT NULL DEFAULT 'DRAFT',
    "state_reason" TEXT,
    "version" INTEGER NOT NULL DEFAULT 1,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "campaign_id" UUID,
    "client_id" UUID,
    "series_id" UUID,
    "approved_render_id" UUID,
    "created_by_id" UUID,

    CONSTRAINT "projects_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "scenes" (
    "id" UUID NOT NULL,
    "workspace_id" UUID NOT NULL,
    "script_version" INTEGER NOT NULL,
    "position" INTEGER NOT NULL,
    "scene_key" TEXT NOT NULL,
    "start_ms" INTEGER NOT NULL,
    "duration_ms" INTEGER NOT NULL,
    "scene_purpose" TEXT NOT NULL,
    "render_strategy" TEXT NOT NULL,
    "spec_json" JSONB NOT NULL,
    "reference_assets" JSONB NOT NULL,
    "state" TEXT NOT NULL DEFAULT 'PENDING',
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "project_id" UUID NOT NULL,

    CONSTRAINT "scenes_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "model_registry" (
    "id" UUID NOT NULL,
    "key" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "endpoint" TEXT,
    "version" TEXT,
    "display_name" TEXT,
    "execution_location" "ExecutionLocation" NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT false,
    "capabilities_json" JSONB NOT NULL,
    "rate_json" JSONB NOT NULL,
    "price_version" TEXT,
    "requires_smoke_test" BOOLEAN NOT NULL DEFAULT true,
    "requires_license_review" BOOLEAN NOT NULL DEFAULT true,
    "verified_account_access" BOOLEAN NOT NULL DEFAULT false,
    "benchmark_passed" BOOLEAN NOT NULL DEFAULT false,
    "checked_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "model_registry_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "generation_jobs" (
    "id" UUID NOT NULL,
    "workspace_id" UUID NOT NULL,
    "node_key" TEXT NOT NULL,
    "capability" "Capability" NOT NULL,
    "state" "JobState" NOT NULL DEFAULT 'QUEUED',
    "logical_key" TEXT NOT NULL,
    "input_hash" TEXT NOT NULL,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "project_id" UUID NOT NULL,
    "scene_id" UUID,

    CONSTRAINT "generation_jobs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "generation_attempts" (
    "id" UUID NOT NULL,
    "workspace_id" UUID NOT NULL,
    "attempt_no" INTEGER NOT NULL,
    "provider" TEXT NOT NULL,
    "model_key" TEXT NOT NULL,
    "model_version" TEXT,
    "workflow_hash" TEXT,
    "execution_location" "ExecutionLocation" NOT NULL,
    "external_id" TEXT,
    "state" "AttemptState" NOT NULL DEFAULT 'QUEUED',
    "error_code" TEXT,
    "error_detail" JSONB,
    "submitted_at" TIMESTAMPTZ(6),
    "completed_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "job_id" UUID NOT NULL,
    "output_asset_id" UUID,

    CONSTRAINT "generation_attempts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "cost_ledger" (
    "id" UUID NOT NULL,
    "workspace_id" UUID NOT NULL,
    "type" "LedgerType" NOT NULL,
    "amount_krw" INTEGER NOT NULL,
    "provider_amount_micro_usd" BIGINT,
    "currency" TEXT NOT NULL DEFAULT 'KRW',
    "fx_snapshot" JSONB,
    "price_version" TEXT,
    "event_key" TEXT NOT NULL,
    "note" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "project_id" UUID NOT NULL,
    "attempt_id" UUID,

    CONSTRAINT "cost_ledger_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "quality_reports" (
    "id" UUID NOT NULL,
    "workspace_id" UUID NOT NULL,
    "kind" TEXT NOT NULL,
    "checks_json" JSONB NOT NULL,
    "hard_fail_codes" TEXT[],
    "ai_score" INTEGER,
    "human_score" INTEGER,
    "passed" BOOLEAN NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "project_id" UUID NOT NULL,
    "scene_id" UUID,
    "asset_id" UUID,
    "render_id" UUID,
    "reviewer_id" UUID,

    CONSTRAINT "quality_reports_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "renders" (
    "id" UUID NOT NULL,
    "workspace_id" UUID NOT NULL,
    "version" INTEGER NOT NULL,
    "edit_spec_hash" TEXT NOT NULL,
    "manifest_json" JSONB NOT NULL,
    "manifest_hash" TEXT NOT NULL,
    "output_sha256" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "project_id" UUID NOT NULL,
    "output_asset_id" UUID,

    CONSTRAINT "renders_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "approvals" (
    "id" UUID NOT NULL,
    "workspace_id" UUID NOT NULL,
    "kind" "ApprovalKind" NOT NULL,
    "binding_hash" TEXT NOT NULL,
    "binding_json" JSONB NOT NULL,
    "rights_snapshot_hash" TEXT,
    "approved_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "revoked_at" TIMESTAMPTZ(6),
    "revoke_reason" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "render_id" UUID NOT NULL,
    "reviewer_id" UUID NOT NULL,
    "client_id" UUID,

    CONSTRAINT "approvals_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "admin_authorizations" (
    "id" UUID NOT NULL,
    "workspace_id" UUID NOT NULL,
    "kind" "AuthorizationKind" NOT NULL,
    "max_amount_krw" INTEGER,
    "scope_json" JSONB NOT NULL,
    "reason" TEXT,
    "approved_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expires_at" TIMESTAMPTZ(6),
    "revoked_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "project_id" UUID NOT NULL,
    "approved_by_id" UUID NOT NULL,

    CONSTRAINT "admin_authorizations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "publish_jobs" (
    "id" UUID NOT NULL,
    "workspace_id" UUID NOT NULL,
    "schedule_utc" TIMESTAMPTZ(6),
    "schedule_local" TEXT,
    "state" "PublishState" NOT NULL DEFAULT 'PENDING',
    "external_post_id" TEXT,
    "idempotency_key" TEXT NOT NULL,
    "binding_hash" TEXT NOT NULL,
    "frozen_json" JSONB NOT NULL,
    "published_at" TIMESTAMPTZ(6),
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "render_id" UUID NOT NULL,
    "channel_id" UUID NOT NULL,
    "approval_id" UUID NOT NULL,
    "authorization_id" UUID NOT NULL,
    "destination_id" UUID,

    CONSTRAINT "publish_jobs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "analytics_snapshots" (
    "id" UUID NOT NULL,
    "workspace_id" UUID NOT NULL,
    "sampled_at" TIMESTAMPTZ(6) NOT NULL,
    "metrics_json" JSONB NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "publish_job_id" UUID NOT NULL,

    CONSTRAINT "analytics_snapshots_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "outbox_events" (
    "id" UUID NOT NULL,
    "workspace_id" UUID NOT NULL,
    "topic" TEXT NOT NULL,
    "payload" JSONB NOT NULL,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "published_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "outbox_events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "audit_events" (
    "id" UUID NOT NULL,
    "workspace_id" UUID NOT NULL,
    "actor_id" UUID,
    "action" TEXT NOT NULL,
    "entity_type" TEXT NOT NULL,
    "entity_id" TEXT NOT NULL,
    "event_time" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "correlation_id" TEXT,
    "sanitized_data" JSONB NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "audit_events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "idempotency_keys" (
    "id" UUID NOT NULL,
    "workspace_id" UUID NOT NULL,
    "route" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "request_hash" TEXT NOT NULL,
    "response_json" JSONB,
    "expires_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "idempotency_keys_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "webhook_events" (
    "id" UUID NOT NULL,
    "provider" TEXT NOT NULL,
    "event_key" TEXT NOT NULL,
    "payload_hash" TEXT NOT NULL,
    "received_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "processed_at" TIMESTAMPTZ(6),

    CONSTRAINT "webhook_events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "clients" (
    "id" UUID NOT NULL,
    "workspace_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "reviewer_role" TEXT,
    "status" TEXT NOT NULL DEFAULT 'ACTIVE',
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "clients_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "brands" (
    "id" UUID NOT NULL,
    "workspace_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "client_id" UUID,

    CONSTRAINT "brands_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "brand_versions" (
    "id" UUID NOT NULL,
    "workspace_id" UUID NOT NULL,
    "version_no" INTEGER NOT NULL,
    "colors_json" JSONB NOT NULL,
    "font_json" JSONB NOT NULL,
    "tone_json" JSONB,
    "restrictions_json" JSONB NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "brand_id" UUID NOT NULL,
    "logo_asset_id" UUID,

    CONSTRAINT "brand_versions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "commerce_accounts" (
    "id" UUID NOT NULL,
    "workspace_id" UUID NOT NULL,
    "provider" TEXT NOT NULL,
    "account_ref" TEXT NOT NULL,
    "credential_ref" TEXT,
    "permissions" TEXT[],
    "status" TEXT NOT NULL DEFAULT 'UNVERIFIED',
    "quota_json" JSONB,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "commerce_accounts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "products" (
    "id" UUID NOT NULL,
    "workspace_id" UUID NOT NULL,
    "source" "ProductSource" NOT NULL,
    "external_id" TEXT,
    "name" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "client_id" UUID,
    "commerce_account_id" UUID,

    CONSTRAINT "products_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "product_versions" (
    "id" UUID NOT NULL,
    "workspace_id" UUID NOT NULL,
    "version_no" INTEGER NOT NULL,
    "category" "ProductCategory" NOT NULL,
    "name" TEXT NOT NULL,
    "attributes_json" JSONB NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "product_id" UUID NOT NULL,
    "brand_version_id" UUID NOT NULL,
    "rights_id" UUID NOT NULL,

    CONSTRAINT "product_versions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "product_variants" (
    "id" UUID NOT NULL,
    "workspace_id" UUID NOT NULL,
    "sku" TEXT NOT NULL,
    "color" TEXT,
    "dimensions_json" JSONB,
    "attributes_json" JSONB,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "product_version_id" UUID NOT NULL,

    CONSTRAINT "product_variants_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "product_assets" (
    "id" UUID NOT NULL,
    "workspace_id" UUID NOT NULL,
    "angle" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "transformation_scope" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "variant_id" UUID NOT NULL,
    "asset_id" UUID NOT NULL,
    "rights_id" UUID,

    CONSTRAINT "product_assets_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "product_claims" (
    "id" UUID NOT NULL,
    "workspace_id" UUID NOT NULL,
    "approved_text" TEXT NOT NULL,
    "locale" TEXT NOT NULL,
    "region" TEXT,
    "evidence_source" TEXT,
    "status" "ClaimStatus" NOT NULL DEFAULT 'PENDING',
    "expires_at" TIMESTAMPTZ(6),
    "reviewed_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "product_version_id" UUID NOT NULL,
    "variant_id" UUID,
    "evidence_asset_id" UUID,
    "reviewer_id" UUID,

    CONSTRAINT "product_claims_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "offers" (
    "id" UUID NOT NULL,
    "workspace_id" UUID NOT NULL,
    "provider" TEXT NOT NULL,
    "snapshot_at" TIMESTAMPTZ(6) NOT NULL,
    "currency" TEXT NOT NULL,
    "price_minor" BIGINT,
    "stock_status" "StockStatus" NOT NULL DEFAULT 'UNKNOWN',
    "valid_until" TIMESTAMPTZ(6),
    "raw_ref" TEXT,
    "evidence_hash" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "product_version_id" UUID NOT NULL,
    "variant_id" UUID,

    CONSTRAINT "offers_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "affiliate_links" (
    "id" UUID NOT NULL,
    "workspace_id" UUID NOT NULL,
    "official_url" TEXT NOT NULL,
    "attribution_key" TEXT,
    "media_scope" TEXT,
    "expires_at" TIMESTAMPTZ(6),
    "verified_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "product_version_id" UUID NOT NULL,
    "offer_id" UUID,
    "provider_account_id" UUID,

    CONSTRAINT "affiliate_links_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "destinations" (
    "id" UUID NOT NULL,
    "workspace_id" UUID NOT NULL,
    "kind" "DestinationKind" NOT NULL,
    "url" TEXT,
    "external_ref" TEXT,
    "verified_at" TIMESTAMPTZ(6),
    "verification_evidence_key" TEXT,
    "policy_version" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "channel_id" UUID,
    "rights_id" UUID,
    "affiliate_link_id" UUID,

    CONSTRAINT "destinations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "campaigns" (
    "id" UUID NOT NULL,
    "workspace_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "purpose" "Purpose" NOT NULL,
    "starts_at" TIMESTAMPTZ(6),
    "ends_at" TIMESTAMPTZ(6),
    "budget_krw" INTEGER NOT NULL,
    "goal" "OptimizationGoal" NOT NULL,
    "status" "CampaignStatus" NOT NULL DEFAULT 'DRAFT',
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "product_version_id" UUID NOT NULL,
    "brand_version_id" UUID NOT NULL,
    "client_id" UUID,

    CONSTRAINT "campaigns_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ad_creatives" (
    "id" UUID NOT NULL,
    "workspace_id" UUID NOT NULL,
    "concept" TEXT NOT NULL,
    "variant_no" INTEGER NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "campaign_id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "parent_creative_id" UUID,
    "approved_render_id" UUID,

    CONSTRAINT "ad_creatives_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ad_compliance_reports" (
    "id" UUID NOT NULL,
    "workspace_id" UUID NOT NULL,
    "policy_version" TEXT NOT NULL,
    "product_qa" JSONB NOT NULL,
    "claims_qa" JSONB NOT NULL,
    "disclosure_qa" JSONB NOT NULL,
    "hard_fail_codes" TEXT[],
    "score" INTEGER,
    "passed" BOOLEAN NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "render_id" UUID NOT NULL,
    "review_id" UUID,
    "reviewer_id" UUID,

    CONSTRAINT "ad_compliance_reports_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "client_reviews" (
    "id" UUID NOT NULL,
    "workspace_id" UUID NOT NULL,
    "revision_no" INTEGER NOT NULL,
    "decision" "ReviewDecision" NOT NULL,
    "feedback" TEXT,
    "approved_hash" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "creative_id" UUID NOT NULL,
    "render_id" UUID NOT NULL,
    "actor_id" UUID NOT NULL,

    CONSTRAINT "client_reviews_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "click_events" (
    "id" UUID NOT NULL,
    "workspace_id" UUID NOT NULL,
    "event_id" TEXT NOT NULL,
    "occurred_at" TIMESTAMPTZ(6) NOT NULL,
    "attribution_method" TEXT NOT NULL,
    "consent_scope" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "destination_id" UUID NOT NULL,
    "creative_id" UUID,

    CONSTRAINT "click_events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "commerce_report_imports" (
    "id" UUID NOT NULL,
    "workspace_id" UUID NOT NULL,
    "period_start" TIMESTAMPTZ(6) NOT NULL,
    "period_end" TIMESTAMPTZ(6) NOT NULL,
    "file_hash" TEXT NOT NULL,
    "schema_version" TEXT NOT NULL,
    "status" "ImportStatus" NOT NULL DEFAULT 'DRY_RUN',
    "imported_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "account_id" UUID NOT NULL,
    "imported_by_id" UUID,

    CONSTRAINT "commerce_report_imports_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "revenue_events" (
    "id" UUID NOT NULL,
    "workspace_id" UUID NOT NULL,
    "external_event_id" TEXT NOT NULL,
    "revision" INTEGER NOT NULL,
    "type" TEXT NOT NULL,
    "amount_minor" BIGINT NOT NULL,
    "currency" TEXT NOT NULL,
    "event_date" TIMESTAMPTZ(6) NOT NULL,
    "status" "RevenueStatus" NOT NULL,
    "provenance" JSONB NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "account_id" UUID NOT NULL,
    "campaign_id" UUID,
    "creative_id" UUID,
    "report_import_id" UUID,

    CONSTRAINT "revenue_events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "experiment_assignments" (
    "id" UUID NOT NULL,
    "workspace_id" UUID NOT NULL,
    "experiment_id" TEXT NOT NULL,
    "platform" "Platform" NOT NULL,
    "cohort" TEXT NOT NULL,
    "window_start" TIMESTAMPTZ(6),
    "window_end" TIMESTAMPTZ(6),
    "assignment_type" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "creative_id" UUID NOT NULL,

    CONSTRAINT "experiment_assignments_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "users_email_key" ON "users"("email");

-- CreateIndex
CREATE INDEX "workspaces_owner_id_idx" ON "workspaces"("owner_id");

-- CreateIndex
CREATE INDEX "memberships_user_id_idx" ON "memberships"("user_id");

-- CreateIndex
CREATE INDEX "memberships_client_id_idx" ON "memberships"("client_id");

-- CreateIndex
CREATE UNIQUE INDEX "memberships_workspace_id_id_key" ON "memberships"("workspace_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "memberships_workspace_id_user_id_key" ON "memberships"("workspace_id", "user_id");

-- CreateIndex
CREATE UNIQUE INDEX "channels_workspace_id_id_key" ON "channels"("workspace_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "channels_workspace_id_platform_external_channel_id_key" ON "channels"("workspace_id", "platform", "external_channel_id");

-- CreateIndex
CREATE UNIQUE INDEX "series_workspace_id_id_key" ON "series"("workspace_id", "id");

-- CreateIndex
CREATE INDEX "characters_series_id_idx" ON "characters"("series_id");

-- CreateIndex
CREATE INDEX "characters_rights_id_idx" ON "characters"("rights_id");

-- CreateIndex
CREATE UNIQUE INDEX "characters_workspace_id_id_key" ON "characters"("workspace_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "characters_workspace_id_name_version_key" ON "characters"("workspace_id", "name", "version");

-- CreateIndex
CREATE INDEX "assets_workspace_id_sha256_idx" ON "assets"("workspace_id", "sha256");

-- CreateIndex
CREATE INDEX "assets_rights_id_idx" ON "assets"("rights_id");

-- CreateIndex
CREATE UNIQUE INDEX "assets_workspace_id_id_key" ON "assets"("workspace_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "assets_workspace_id_key_key" ON "assets"("workspace_id", "key");

-- CreateIndex
CREATE INDEX "rights_records_workspace_id_permission_status_idx" ON "rights_records"("workspace_id", "permission_status");

-- CreateIndex
CREATE INDEX "rights_records_reviewer_id_idx" ON "rights_records"("reviewer_id");

-- CreateIndex
CREATE UNIQUE INDEX "rights_records_workspace_id_id_key" ON "rights_records"("workspace_id", "id");

-- CreateIndex
CREATE INDEX "projects_workspace_id_state_idx" ON "projects"("workspace_id", "state");

-- CreateIndex
CREATE INDEX "projects_workspace_id_created_at_idx" ON "projects"("workspace_id", "created_at");

-- CreateIndex
CREATE INDEX "projects_campaign_id_idx" ON "projects"("campaign_id");

-- CreateIndex
CREATE INDEX "projects_client_id_idx" ON "projects"("client_id");

-- CreateIndex
CREATE INDEX "projects_series_id_idx" ON "projects"("series_id");

-- CreateIndex
CREATE INDEX "projects_approved_render_id_idx" ON "projects"("approved_render_id");

-- CreateIndex
CREATE INDEX "projects_created_by_id_idx" ON "projects"("created_by_id");

-- CreateIndex
CREATE UNIQUE INDEX "projects_workspace_id_id_key" ON "projects"("workspace_id", "id");

-- CreateIndex
CREATE INDEX "scenes_project_id_idx" ON "scenes"("project_id");

-- CreateIndex
CREATE UNIQUE INDEX "scenes_workspace_id_id_key" ON "scenes"("workspace_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "scenes_project_id_script_version_position_key" ON "scenes"("project_id", "script_version", "position");

-- CreateIndex
CREATE UNIQUE INDEX "scenes_project_id_script_version_scene_key_key" ON "scenes"("project_id", "script_version", "scene_key");

-- CreateIndex
CREATE UNIQUE INDEX "model_registry_key_key" ON "model_registry"("key");

-- CreateIndex
CREATE INDEX "generation_jobs_project_id_state_idx" ON "generation_jobs"("project_id", "state");

-- CreateIndex
CREATE INDEX "generation_jobs_project_id_idx" ON "generation_jobs"("project_id");

-- CreateIndex
CREATE INDEX "generation_jobs_scene_id_idx" ON "generation_jobs"("scene_id");

-- CreateIndex
CREATE UNIQUE INDEX "generation_jobs_workspace_id_id_key" ON "generation_jobs"("workspace_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "generation_jobs_workspace_id_logical_key_key" ON "generation_jobs"("workspace_id", "logical_key");

-- CreateIndex
CREATE INDEX "generation_attempts_provider_external_id_idx" ON "generation_attempts"("provider", "external_id");

-- CreateIndex
CREATE INDEX "generation_attempts_job_id_idx" ON "generation_attempts"("job_id");

-- CreateIndex
CREATE INDEX "generation_attempts_output_asset_id_idx" ON "generation_attempts"("output_asset_id");

-- CreateIndex
CREATE UNIQUE INDEX "generation_attempts_workspace_id_id_key" ON "generation_attempts"("workspace_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "generation_attempts_job_id_attempt_no_key" ON "generation_attempts"("job_id", "attempt_no");

-- CreateIndex
CREATE UNIQUE INDEX "cost_ledger_event_key_key" ON "cost_ledger"("event_key");

-- CreateIndex
CREATE INDEX "cost_ledger_workspace_id_created_at_idx" ON "cost_ledger"("workspace_id", "created_at");

-- CreateIndex
CREATE INDEX "cost_ledger_project_id_type_idx" ON "cost_ledger"("project_id", "type");

-- CreateIndex
CREATE INDEX "cost_ledger_project_id_idx" ON "cost_ledger"("project_id");

-- CreateIndex
CREATE INDEX "cost_ledger_attempt_id_idx" ON "cost_ledger"("attempt_id");

-- CreateIndex
CREATE UNIQUE INDEX "cost_ledger_workspace_id_id_key" ON "cost_ledger"("workspace_id", "id");

-- CreateIndex
CREATE INDEX "quality_reports_project_id_idx" ON "quality_reports"("project_id");

-- CreateIndex
CREATE INDEX "quality_reports_scene_id_idx" ON "quality_reports"("scene_id");

-- CreateIndex
CREATE INDEX "quality_reports_asset_id_idx" ON "quality_reports"("asset_id");

-- CreateIndex
CREATE INDEX "quality_reports_render_id_idx" ON "quality_reports"("render_id");

-- CreateIndex
CREATE INDEX "quality_reports_reviewer_id_idx" ON "quality_reports"("reviewer_id");

-- CreateIndex
CREATE UNIQUE INDEX "quality_reports_workspace_id_id_key" ON "quality_reports"("workspace_id", "id");

-- CreateIndex
CREATE INDEX "renders_project_id_idx" ON "renders"("project_id");

-- CreateIndex
CREATE INDEX "renders_output_asset_id_idx" ON "renders"("output_asset_id");

-- CreateIndex
CREATE UNIQUE INDEX "renders_workspace_id_id_key" ON "renders"("workspace_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "renders_project_id_version_key" ON "renders"("project_id", "version");

-- CreateIndex
CREATE INDEX "approvals_render_id_kind_idx" ON "approvals"("render_id", "kind");

-- CreateIndex
CREATE INDEX "approvals_render_id_idx" ON "approvals"("render_id");

-- CreateIndex
CREATE INDEX "approvals_reviewer_id_idx" ON "approvals"("reviewer_id");

-- CreateIndex
CREATE INDEX "approvals_client_id_idx" ON "approvals"("client_id");

-- CreateIndex
CREATE UNIQUE INDEX "approvals_workspace_id_id_key" ON "approvals"("workspace_id", "id");

-- CreateIndex
CREATE INDEX "admin_authorizations_project_id_kind_idx" ON "admin_authorizations"("project_id", "kind");

-- CreateIndex
CREATE INDEX "admin_authorizations_project_id_idx" ON "admin_authorizations"("project_id");

-- CreateIndex
CREATE INDEX "admin_authorizations_approved_by_id_idx" ON "admin_authorizations"("approved_by_id");

-- CreateIndex
CREATE UNIQUE INDEX "admin_authorizations_workspace_id_id_key" ON "admin_authorizations"("workspace_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "publish_jobs_idempotency_key_key" ON "publish_jobs"("idempotency_key");

-- CreateIndex
CREATE INDEX "publish_jobs_channel_id_state_idx" ON "publish_jobs"("channel_id", "state");

-- CreateIndex
CREATE INDEX "publish_jobs_render_id_idx" ON "publish_jobs"("render_id");

-- CreateIndex
CREATE INDEX "publish_jobs_channel_id_idx" ON "publish_jobs"("channel_id");

-- CreateIndex
CREATE INDEX "publish_jobs_approval_id_idx" ON "publish_jobs"("approval_id");

-- CreateIndex
CREATE INDEX "publish_jobs_authorization_id_idx" ON "publish_jobs"("authorization_id");

-- CreateIndex
CREATE INDEX "publish_jobs_destination_id_idx" ON "publish_jobs"("destination_id");

-- CreateIndex
CREATE UNIQUE INDEX "publish_jobs_workspace_id_id_key" ON "publish_jobs"("workspace_id", "id");

-- CreateIndex
CREATE INDEX "analytics_snapshots_publish_job_id_idx" ON "analytics_snapshots"("publish_job_id");

-- CreateIndex
CREATE UNIQUE INDEX "analytics_snapshots_workspace_id_id_key" ON "analytics_snapshots"("workspace_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "analytics_snapshots_publish_job_id_sampled_at_key" ON "analytics_snapshots"("publish_job_id", "sampled_at");

-- CreateIndex
CREATE INDEX "outbox_events_published_at_created_at_idx" ON "outbox_events"("published_at", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "outbox_events_workspace_id_id_key" ON "outbox_events"("workspace_id", "id");

-- CreateIndex
CREATE INDEX "audit_events_workspace_id_event_time_idx" ON "audit_events"("workspace_id", "event_time");

-- CreateIndex
CREATE INDEX "audit_events_entity_type_entity_id_idx" ON "audit_events"("entity_type", "entity_id");

-- CreateIndex
CREATE UNIQUE INDEX "audit_events_workspace_id_id_key" ON "audit_events"("workspace_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "idempotency_keys_workspace_id_id_key" ON "idempotency_keys"("workspace_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "idempotency_keys_workspace_id_route_key_key" ON "idempotency_keys"("workspace_id", "route", "key");

-- CreateIndex
CREATE UNIQUE INDEX "webhook_events_event_key_key" ON "webhook_events"("event_key");

-- CreateIndex
CREATE UNIQUE INDEX "clients_workspace_id_id_key" ON "clients"("workspace_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "clients_workspace_id_name_key" ON "clients"("workspace_id", "name");

-- CreateIndex
CREATE INDEX "brands_client_id_idx" ON "brands"("client_id");

-- CreateIndex
CREATE UNIQUE INDEX "brands_workspace_id_id_key" ON "brands"("workspace_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "brands_workspace_id_name_key" ON "brands"("workspace_id", "name");

-- CreateIndex
CREATE INDEX "brand_versions_brand_id_idx" ON "brand_versions"("brand_id");

-- CreateIndex
CREATE INDEX "brand_versions_logo_asset_id_idx" ON "brand_versions"("logo_asset_id");

-- CreateIndex
CREATE UNIQUE INDEX "brand_versions_workspace_id_id_key" ON "brand_versions"("workspace_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "brand_versions_brand_id_version_no_key" ON "brand_versions"("brand_id", "version_no");

-- CreateIndex
CREATE UNIQUE INDEX "commerce_accounts_workspace_id_id_key" ON "commerce_accounts"("workspace_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "commerce_accounts_workspace_id_provider_account_ref_key" ON "commerce_accounts"("workspace_id", "provider", "account_ref");

-- CreateIndex
CREATE INDEX "products_client_id_idx" ON "products"("client_id");

-- CreateIndex
CREATE INDEX "products_commerce_account_id_idx" ON "products"("commerce_account_id");

-- CreateIndex
CREATE UNIQUE INDEX "products_workspace_id_id_key" ON "products"("workspace_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "products_workspace_id_source_commerce_account_id_external_i_key" ON "products"("workspace_id", "source", "commerce_account_id", "external_id");

-- CreateIndex
CREATE INDEX "product_versions_product_id_idx" ON "product_versions"("product_id");

-- CreateIndex
CREATE INDEX "product_versions_brand_version_id_idx" ON "product_versions"("brand_version_id");

-- CreateIndex
CREATE INDEX "product_versions_rights_id_idx" ON "product_versions"("rights_id");

-- CreateIndex
CREATE UNIQUE INDEX "product_versions_workspace_id_id_key" ON "product_versions"("workspace_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "product_versions_product_id_version_no_key" ON "product_versions"("product_id", "version_no");

-- CreateIndex
CREATE INDEX "product_variants_product_version_id_idx" ON "product_variants"("product_version_id");

-- CreateIndex
CREATE UNIQUE INDEX "product_variants_workspace_id_id_key" ON "product_variants"("workspace_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "product_variants_product_version_id_sku_key" ON "product_variants"("product_version_id", "sku");

-- CreateIndex
CREATE INDEX "product_assets_variant_id_idx" ON "product_assets"("variant_id");

-- CreateIndex
CREATE INDEX "product_assets_asset_id_idx" ON "product_assets"("asset_id");

-- CreateIndex
CREATE INDEX "product_assets_rights_id_idx" ON "product_assets"("rights_id");

-- CreateIndex
CREATE UNIQUE INDEX "product_assets_workspace_id_id_key" ON "product_assets"("workspace_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "product_assets_variant_id_asset_id_key" ON "product_assets"("variant_id", "asset_id");

-- CreateIndex
CREATE INDEX "product_claims_product_version_id_status_idx" ON "product_claims"("product_version_id", "status");

-- CreateIndex
CREATE INDEX "product_claims_product_version_id_idx" ON "product_claims"("product_version_id");

-- CreateIndex
CREATE INDEX "product_claims_variant_id_idx" ON "product_claims"("variant_id");

-- CreateIndex
CREATE INDEX "product_claims_evidence_asset_id_idx" ON "product_claims"("evidence_asset_id");

-- CreateIndex
CREATE INDEX "product_claims_reviewer_id_idx" ON "product_claims"("reviewer_id");

-- CreateIndex
CREATE UNIQUE INDEX "product_claims_workspace_id_id_key" ON "product_claims"("workspace_id", "id");

-- CreateIndex
CREATE INDEX "offers_product_version_id_snapshot_at_idx" ON "offers"("product_version_id", "snapshot_at");

-- CreateIndex
CREATE INDEX "offers_product_version_id_idx" ON "offers"("product_version_id");

-- CreateIndex
CREATE INDEX "offers_variant_id_idx" ON "offers"("variant_id");

-- CreateIndex
CREATE UNIQUE INDEX "offers_workspace_id_id_key" ON "offers"("workspace_id", "id");

-- CreateIndex
CREATE INDEX "affiliate_links_product_version_id_idx" ON "affiliate_links"("product_version_id");

-- CreateIndex
CREATE INDEX "affiliate_links_offer_id_idx" ON "affiliate_links"("offer_id");

-- CreateIndex
CREATE INDEX "affiliate_links_provider_account_id_idx" ON "affiliate_links"("provider_account_id");

-- CreateIndex
CREATE UNIQUE INDEX "affiliate_links_workspace_id_id_key" ON "affiliate_links"("workspace_id", "id");

-- CreateIndex
CREATE INDEX "destinations_channel_id_idx" ON "destinations"("channel_id");

-- CreateIndex
CREATE INDEX "destinations_rights_id_idx" ON "destinations"("rights_id");

-- CreateIndex
CREATE INDEX "destinations_affiliate_link_id_idx" ON "destinations"("affiliate_link_id");

-- CreateIndex
CREATE UNIQUE INDEX "destinations_workspace_id_id_key" ON "destinations"("workspace_id", "id");

-- CreateIndex
CREATE INDEX "campaigns_workspace_id_status_idx" ON "campaigns"("workspace_id", "status");

-- CreateIndex
CREATE INDEX "campaigns_product_version_id_idx" ON "campaigns"("product_version_id");

-- CreateIndex
CREATE INDEX "campaigns_brand_version_id_idx" ON "campaigns"("brand_version_id");

-- CreateIndex
CREATE INDEX "campaigns_client_id_idx" ON "campaigns"("client_id");

-- CreateIndex
CREATE UNIQUE INDEX "campaigns_workspace_id_id_key" ON "campaigns"("workspace_id", "id");

-- CreateIndex
CREATE INDEX "ad_creatives_campaign_id_idx" ON "ad_creatives"("campaign_id");

-- CreateIndex
CREATE INDEX "ad_creatives_project_id_idx" ON "ad_creatives"("project_id");

-- CreateIndex
CREATE INDEX "ad_creatives_parent_creative_id_idx" ON "ad_creatives"("parent_creative_id");

-- CreateIndex
CREATE INDEX "ad_creatives_approved_render_id_idx" ON "ad_creatives"("approved_render_id");

-- CreateIndex
CREATE UNIQUE INDEX "ad_creatives_workspace_id_id_key" ON "ad_creatives"("workspace_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "ad_creatives_campaign_id_project_id_variant_no_key" ON "ad_creatives"("campaign_id", "project_id", "variant_no");

-- CreateIndex
CREATE INDEX "ad_compliance_reports_render_id_idx" ON "ad_compliance_reports"("render_id");

-- CreateIndex
CREATE INDEX "ad_compliance_reports_review_id_idx" ON "ad_compliance_reports"("review_id");

-- CreateIndex
CREATE INDEX "ad_compliance_reports_reviewer_id_idx" ON "ad_compliance_reports"("reviewer_id");

-- CreateIndex
CREATE UNIQUE INDEX "ad_compliance_reports_workspace_id_id_key" ON "ad_compliance_reports"("workspace_id", "id");

-- CreateIndex
CREATE INDEX "client_reviews_creative_id_idx" ON "client_reviews"("creative_id");

-- CreateIndex
CREATE INDEX "client_reviews_render_id_idx" ON "client_reviews"("render_id");

-- CreateIndex
CREATE INDEX "client_reviews_actor_id_idx" ON "client_reviews"("actor_id");

-- CreateIndex
CREATE UNIQUE INDEX "client_reviews_workspace_id_id_key" ON "client_reviews"("workspace_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "client_reviews_creative_id_revision_no_key" ON "client_reviews"("creative_id", "revision_no");

-- CreateIndex
CREATE INDEX "click_events_destination_id_idx" ON "click_events"("destination_id");

-- CreateIndex
CREATE INDEX "click_events_creative_id_idx" ON "click_events"("creative_id");

-- CreateIndex
CREATE UNIQUE INDEX "click_events_workspace_id_id_key" ON "click_events"("workspace_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "click_events_workspace_id_event_id_key" ON "click_events"("workspace_id", "event_id");

-- CreateIndex
CREATE INDEX "commerce_report_imports_account_id_idx" ON "commerce_report_imports"("account_id");

-- CreateIndex
CREATE INDEX "commerce_report_imports_imported_by_id_idx" ON "commerce_report_imports"("imported_by_id");

-- CreateIndex
CREATE UNIQUE INDEX "commerce_report_imports_workspace_id_id_key" ON "commerce_report_imports"("workspace_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "commerce_report_imports_account_id_file_hash_key" ON "commerce_report_imports"("account_id", "file_hash");

-- CreateIndex
CREATE INDEX "revenue_events_workspace_id_event_date_idx" ON "revenue_events"("workspace_id", "event_date");

-- CreateIndex
CREATE INDEX "revenue_events_account_id_idx" ON "revenue_events"("account_id");

-- CreateIndex
CREATE INDEX "revenue_events_campaign_id_idx" ON "revenue_events"("campaign_id");

-- CreateIndex
CREATE INDEX "revenue_events_creative_id_idx" ON "revenue_events"("creative_id");

-- CreateIndex
CREATE INDEX "revenue_events_report_import_id_idx" ON "revenue_events"("report_import_id");

-- CreateIndex
CREATE UNIQUE INDEX "revenue_events_workspace_id_id_key" ON "revenue_events"("workspace_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "revenue_events_account_id_external_event_id_revision_key" ON "revenue_events"("account_id", "external_event_id", "revision");

-- CreateIndex
CREATE INDEX "experiment_assignments_creative_id_idx" ON "experiment_assignments"("creative_id");

-- CreateIndex
CREATE UNIQUE INDEX "experiment_assignments_workspace_id_id_key" ON "experiment_assignments"("workspace_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "experiment_assignments_experiment_id_creative_id_platform_key" ON "experiment_assignments"("experiment_id", "creative_id", "platform");

-- AddForeignKey
ALTER TABLE "workspaces" ADD CONSTRAINT "workspaces_owner_id_fkey" FOREIGN KEY ("owner_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "memberships" ADD CONSTRAINT "memberships_workspace_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "memberships" ADD CONSTRAINT "memberships_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "memberships" ADD CONSTRAINT "memberships_workspace_id_client_id_fkey" FOREIGN KEY ("workspace_id", "client_id") REFERENCES "clients"("workspace_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "channels" ADD CONSTRAINT "channels_workspace_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "series" ADD CONSTRAINT "series_workspace_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "characters" ADD CONSTRAINT "characters_workspace_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "characters" ADD CONSTRAINT "characters_workspace_id_series_id_fkey" FOREIGN KEY ("workspace_id", "series_id") REFERENCES "series"("workspace_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "characters" ADD CONSTRAINT "characters_workspace_id_rights_id_fkey" FOREIGN KEY ("workspace_id", "rights_id") REFERENCES "rights_records"("workspace_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "assets" ADD CONSTRAINT "assets_workspace_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "assets" ADD CONSTRAINT "assets_workspace_id_rights_id_fkey" FOREIGN KEY ("workspace_id", "rights_id") REFERENCES "rights_records"("workspace_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "rights_records" ADD CONSTRAINT "rights_records_workspace_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "rights_records" ADD CONSTRAINT "rights_records_reviewer_id_fkey" FOREIGN KEY ("reviewer_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "projects" ADD CONSTRAINT "projects_workspace_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "projects" ADD CONSTRAINT "projects_workspace_id_campaign_id_fkey" FOREIGN KEY ("workspace_id", "campaign_id") REFERENCES "campaigns"("workspace_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "projects" ADD CONSTRAINT "projects_workspace_id_client_id_fkey" FOREIGN KEY ("workspace_id", "client_id") REFERENCES "clients"("workspace_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "projects" ADD CONSTRAINT "projects_workspace_id_series_id_fkey" FOREIGN KEY ("workspace_id", "series_id") REFERENCES "series"("workspace_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "projects" ADD CONSTRAINT "projects_workspace_id_approved_render_id_fkey" FOREIGN KEY ("workspace_id", "approved_render_id") REFERENCES "renders"("workspace_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "projects" ADD CONSTRAINT "projects_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "scenes" ADD CONSTRAINT "scenes_workspace_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "scenes" ADD CONSTRAINT "scenes_workspace_id_project_id_fkey" FOREIGN KEY ("workspace_id", "project_id") REFERENCES "projects"("workspace_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "generation_jobs" ADD CONSTRAINT "generation_jobs_workspace_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "generation_jobs" ADD CONSTRAINT "generation_jobs_workspace_id_project_id_fkey" FOREIGN KEY ("workspace_id", "project_id") REFERENCES "projects"("workspace_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "generation_jobs" ADD CONSTRAINT "generation_jobs_workspace_id_scene_id_fkey" FOREIGN KEY ("workspace_id", "scene_id") REFERENCES "scenes"("workspace_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "generation_attempts" ADD CONSTRAINT "generation_attempts_workspace_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "generation_attempts" ADD CONSTRAINT "generation_attempts_workspace_id_job_id_fkey" FOREIGN KEY ("workspace_id", "job_id") REFERENCES "generation_jobs"("workspace_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "generation_attempts" ADD CONSTRAINT "generation_attempts_workspace_id_output_asset_id_fkey" FOREIGN KEY ("workspace_id", "output_asset_id") REFERENCES "assets"("workspace_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cost_ledger" ADD CONSTRAINT "cost_ledger_workspace_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cost_ledger" ADD CONSTRAINT "cost_ledger_workspace_id_project_id_fkey" FOREIGN KEY ("workspace_id", "project_id") REFERENCES "projects"("workspace_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cost_ledger" ADD CONSTRAINT "cost_ledger_workspace_id_attempt_id_fkey" FOREIGN KEY ("workspace_id", "attempt_id") REFERENCES "generation_attempts"("workspace_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "quality_reports" ADD CONSTRAINT "quality_reports_workspace_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "quality_reports" ADD CONSTRAINT "quality_reports_workspace_id_project_id_fkey" FOREIGN KEY ("workspace_id", "project_id") REFERENCES "projects"("workspace_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "quality_reports" ADD CONSTRAINT "quality_reports_workspace_id_scene_id_fkey" FOREIGN KEY ("workspace_id", "scene_id") REFERENCES "scenes"("workspace_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "quality_reports" ADD CONSTRAINT "quality_reports_workspace_id_asset_id_fkey" FOREIGN KEY ("workspace_id", "asset_id") REFERENCES "assets"("workspace_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "quality_reports" ADD CONSTRAINT "quality_reports_workspace_id_render_id_fkey" FOREIGN KEY ("workspace_id", "render_id") REFERENCES "renders"("workspace_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "quality_reports" ADD CONSTRAINT "quality_reports_reviewer_id_fkey" FOREIGN KEY ("reviewer_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "renders" ADD CONSTRAINT "renders_workspace_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "renders" ADD CONSTRAINT "renders_workspace_id_project_id_fkey" FOREIGN KEY ("workspace_id", "project_id") REFERENCES "projects"("workspace_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "renders" ADD CONSTRAINT "renders_workspace_id_output_asset_id_fkey" FOREIGN KEY ("workspace_id", "output_asset_id") REFERENCES "assets"("workspace_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "approvals" ADD CONSTRAINT "approvals_workspace_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "approvals" ADD CONSTRAINT "approvals_workspace_id_render_id_fkey" FOREIGN KEY ("workspace_id", "render_id") REFERENCES "renders"("workspace_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "approvals" ADD CONSTRAINT "approvals_reviewer_id_fkey" FOREIGN KEY ("reviewer_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "approvals" ADD CONSTRAINT "approvals_workspace_id_client_id_fkey" FOREIGN KEY ("workspace_id", "client_id") REFERENCES "clients"("workspace_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "admin_authorizations" ADD CONSTRAINT "admin_authorizations_workspace_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "admin_authorizations" ADD CONSTRAINT "admin_authorizations_workspace_id_project_id_fkey" FOREIGN KEY ("workspace_id", "project_id") REFERENCES "projects"("workspace_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "admin_authorizations" ADD CONSTRAINT "admin_authorizations_approved_by_id_fkey" FOREIGN KEY ("approved_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "publish_jobs" ADD CONSTRAINT "publish_jobs_workspace_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "publish_jobs" ADD CONSTRAINT "publish_jobs_workspace_id_render_id_fkey" FOREIGN KEY ("workspace_id", "render_id") REFERENCES "renders"("workspace_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "publish_jobs" ADD CONSTRAINT "publish_jobs_workspace_id_channel_id_fkey" FOREIGN KEY ("workspace_id", "channel_id") REFERENCES "channels"("workspace_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "publish_jobs" ADD CONSTRAINT "publish_jobs_workspace_id_approval_id_fkey" FOREIGN KEY ("workspace_id", "approval_id") REFERENCES "approvals"("workspace_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "publish_jobs" ADD CONSTRAINT "publish_jobs_workspace_id_authorization_id_fkey" FOREIGN KEY ("workspace_id", "authorization_id") REFERENCES "admin_authorizations"("workspace_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "publish_jobs" ADD CONSTRAINT "publish_jobs_workspace_id_destination_id_fkey" FOREIGN KEY ("workspace_id", "destination_id") REFERENCES "destinations"("workspace_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "analytics_snapshots" ADD CONSTRAINT "analytics_snapshots_workspace_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "analytics_snapshots" ADD CONSTRAINT "analytics_snapshots_workspace_id_publish_job_id_fkey" FOREIGN KEY ("workspace_id", "publish_job_id") REFERENCES "publish_jobs"("workspace_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "outbox_events" ADD CONSTRAINT "outbox_events_workspace_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "audit_events" ADD CONSTRAINT "audit_events_workspace_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "idempotency_keys" ADD CONSTRAINT "idempotency_keys_workspace_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "clients" ADD CONSTRAINT "clients_workspace_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "brands" ADD CONSTRAINT "brands_workspace_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "brands" ADD CONSTRAINT "brands_workspace_id_client_id_fkey" FOREIGN KEY ("workspace_id", "client_id") REFERENCES "clients"("workspace_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "brand_versions" ADD CONSTRAINT "brand_versions_workspace_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "brand_versions" ADD CONSTRAINT "brand_versions_workspace_id_brand_id_fkey" FOREIGN KEY ("workspace_id", "brand_id") REFERENCES "brands"("workspace_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "brand_versions" ADD CONSTRAINT "brand_versions_workspace_id_logo_asset_id_fkey" FOREIGN KEY ("workspace_id", "logo_asset_id") REFERENCES "assets"("workspace_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "commerce_accounts" ADD CONSTRAINT "commerce_accounts_workspace_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "products" ADD CONSTRAINT "products_workspace_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "products" ADD CONSTRAINT "products_workspace_id_client_id_fkey" FOREIGN KEY ("workspace_id", "client_id") REFERENCES "clients"("workspace_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "products" ADD CONSTRAINT "products_workspace_id_commerce_account_id_fkey" FOREIGN KEY ("workspace_id", "commerce_account_id") REFERENCES "commerce_accounts"("workspace_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "product_versions" ADD CONSTRAINT "product_versions_workspace_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "product_versions" ADD CONSTRAINT "product_versions_workspace_id_product_id_fkey" FOREIGN KEY ("workspace_id", "product_id") REFERENCES "products"("workspace_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "product_versions" ADD CONSTRAINT "product_versions_workspace_id_brand_version_id_fkey" FOREIGN KEY ("workspace_id", "brand_version_id") REFERENCES "brand_versions"("workspace_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "product_versions" ADD CONSTRAINT "product_versions_workspace_id_rights_id_fkey" FOREIGN KEY ("workspace_id", "rights_id") REFERENCES "rights_records"("workspace_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "product_variants" ADD CONSTRAINT "product_variants_workspace_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "product_variants" ADD CONSTRAINT "product_variants_workspace_id_product_version_id_fkey" FOREIGN KEY ("workspace_id", "product_version_id") REFERENCES "product_versions"("workspace_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "product_assets" ADD CONSTRAINT "product_assets_workspace_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "product_assets" ADD CONSTRAINT "product_assets_workspace_id_variant_id_fkey" FOREIGN KEY ("workspace_id", "variant_id") REFERENCES "product_variants"("workspace_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "product_assets" ADD CONSTRAINT "product_assets_workspace_id_asset_id_fkey" FOREIGN KEY ("workspace_id", "asset_id") REFERENCES "assets"("workspace_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "product_assets" ADD CONSTRAINT "product_assets_workspace_id_rights_id_fkey" FOREIGN KEY ("workspace_id", "rights_id") REFERENCES "rights_records"("workspace_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "product_claims" ADD CONSTRAINT "product_claims_workspace_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "product_claims" ADD CONSTRAINT "product_claims_workspace_id_product_version_id_fkey" FOREIGN KEY ("workspace_id", "product_version_id") REFERENCES "product_versions"("workspace_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "product_claims" ADD CONSTRAINT "product_claims_workspace_id_variant_id_fkey" FOREIGN KEY ("workspace_id", "variant_id") REFERENCES "product_variants"("workspace_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "product_claims" ADD CONSTRAINT "product_claims_workspace_id_evidence_asset_id_fkey" FOREIGN KEY ("workspace_id", "evidence_asset_id") REFERENCES "assets"("workspace_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "product_claims" ADD CONSTRAINT "product_claims_reviewer_id_fkey" FOREIGN KEY ("reviewer_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "offers" ADD CONSTRAINT "offers_workspace_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "offers" ADD CONSTRAINT "offers_workspace_id_product_version_id_fkey" FOREIGN KEY ("workspace_id", "product_version_id") REFERENCES "product_versions"("workspace_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "offers" ADD CONSTRAINT "offers_workspace_id_variant_id_fkey" FOREIGN KEY ("workspace_id", "variant_id") REFERENCES "product_variants"("workspace_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "affiliate_links" ADD CONSTRAINT "affiliate_links_workspace_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "affiliate_links" ADD CONSTRAINT "affiliate_links_workspace_id_product_version_id_fkey" FOREIGN KEY ("workspace_id", "product_version_id") REFERENCES "product_versions"("workspace_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "affiliate_links" ADD CONSTRAINT "affiliate_links_workspace_id_offer_id_fkey" FOREIGN KEY ("workspace_id", "offer_id") REFERENCES "offers"("workspace_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "affiliate_links" ADD CONSTRAINT "affiliate_links_workspace_id_provider_account_id_fkey" FOREIGN KEY ("workspace_id", "provider_account_id") REFERENCES "commerce_accounts"("workspace_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "destinations" ADD CONSTRAINT "destinations_workspace_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "destinations" ADD CONSTRAINT "destinations_workspace_id_channel_id_fkey" FOREIGN KEY ("workspace_id", "channel_id") REFERENCES "channels"("workspace_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "destinations" ADD CONSTRAINT "destinations_workspace_id_rights_id_fkey" FOREIGN KEY ("workspace_id", "rights_id") REFERENCES "rights_records"("workspace_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "destinations" ADD CONSTRAINT "destinations_workspace_id_affiliate_link_id_fkey" FOREIGN KEY ("workspace_id", "affiliate_link_id") REFERENCES "affiliate_links"("workspace_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "campaigns" ADD CONSTRAINT "campaigns_workspace_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "campaigns" ADD CONSTRAINT "campaigns_workspace_id_product_version_id_fkey" FOREIGN KEY ("workspace_id", "product_version_id") REFERENCES "product_versions"("workspace_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "campaigns" ADD CONSTRAINT "campaigns_workspace_id_brand_version_id_fkey" FOREIGN KEY ("workspace_id", "brand_version_id") REFERENCES "brand_versions"("workspace_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "campaigns" ADD CONSTRAINT "campaigns_workspace_id_client_id_fkey" FOREIGN KEY ("workspace_id", "client_id") REFERENCES "clients"("workspace_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ad_creatives" ADD CONSTRAINT "ad_creatives_workspace_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ad_creatives" ADD CONSTRAINT "ad_creatives_workspace_id_campaign_id_fkey" FOREIGN KEY ("workspace_id", "campaign_id") REFERENCES "campaigns"("workspace_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ad_creatives" ADD CONSTRAINT "ad_creatives_workspace_id_project_id_fkey" FOREIGN KEY ("workspace_id", "project_id") REFERENCES "projects"("workspace_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ad_creatives" ADD CONSTRAINT "ad_creatives_workspace_id_parent_creative_id_fkey" FOREIGN KEY ("workspace_id", "parent_creative_id") REFERENCES "ad_creatives"("workspace_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ad_creatives" ADD CONSTRAINT "ad_creatives_workspace_id_approved_render_id_fkey" FOREIGN KEY ("workspace_id", "approved_render_id") REFERENCES "renders"("workspace_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ad_compliance_reports" ADD CONSTRAINT "ad_compliance_reports_workspace_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ad_compliance_reports" ADD CONSTRAINT "ad_compliance_reports_workspace_id_render_id_fkey" FOREIGN KEY ("workspace_id", "render_id") REFERENCES "renders"("workspace_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ad_compliance_reports" ADD CONSTRAINT "ad_compliance_reports_workspace_id_review_id_fkey" FOREIGN KEY ("workspace_id", "review_id") REFERENCES "quality_reports"("workspace_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ad_compliance_reports" ADD CONSTRAINT "ad_compliance_reports_reviewer_id_fkey" FOREIGN KEY ("reviewer_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "client_reviews" ADD CONSTRAINT "client_reviews_workspace_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "client_reviews" ADD CONSTRAINT "client_reviews_workspace_id_creative_id_fkey" FOREIGN KEY ("workspace_id", "creative_id") REFERENCES "ad_creatives"("workspace_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "client_reviews" ADD CONSTRAINT "client_reviews_workspace_id_render_id_fkey" FOREIGN KEY ("workspace_id", "render_id") REFERENCES "renders"("workspace_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "client_reviews" ADD CONSTRAINT "client_reviews_actor_id_fkey" FOREIGN KEY ("actor_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "click_events" ADD CONSTRAINT "click_events_workspace_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "click_events" ADD CONSTRAINT "click_events_workspace_id_destination_id_fkey" FOREIGN KEY ("workspace_id", "destination_id") REFERENCES "destinations"("workspace_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "click_events" ADD CONSTRAINT "click_events_workspace_id_creative_id_fkey" FOREIGN KEY ("workspace_id", "creative_id") REFERENCES "ad_creatives"("workspace_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "commerce_report_imports" ADD CONSTRAINT "commerce_report_imports_workspace_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "commerce_report_imports" ADD CONSTRAINT "commerce_report_imports_workspace_id_account_id_fkey" FOREIGN KEY ("workspace_id", "account_id") REFERENCES "commerce_accounts"("workspace_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "commerce_report_imports" ADD CONSTRAINT "commerce_report_imports_imported_by_id_fkey" FOREIGN KEY ("imported_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "revenue_events" ADD CONSTRAINT "revenue_events_workspace_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "revenue_events" ADD CONSTRAINT "revenue_events_workspace_id_account_id_fkey" FOREIGN KEY ("workspace_id", "account_id") REFERENCES "commerce_accounts"("workspace_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "revenue_events" ADD CONSTRAINT "revenue_events_workspace_id_campaign_id_fkey" FOREIGN KEY ("workspace_id", "campaign_id") REFERENCES "campaigns"("workspace_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "revenue_events" ADD CONSTRAINT "revenue_events_workspace_id_creative_id_fkey" FOREIGN KEY ("workspace_id", "creative_id") REFERENCES "ad_creatives"("workspace_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "revenue_events" ADD CONSTRAINT "revenue_events_workspace_id_report_import_id_fkey" FOREIGN KEY ("workspace_id", "report_import_id") REFERENCES "commerce_report_imports"("workspace_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "experiment_assignments" ADD CONSTRAINT "experiment_assignments_workspace_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "experiment_assignments" ADD CONSTRAINT "experiment_assignments_workspace_id_creative_id_fkey" FOREIGN KEY ("workspace_id", "creative_id") REFERENCES "ad_creatives"("workspace_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

