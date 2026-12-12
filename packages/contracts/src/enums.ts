/** Enumerations shared by every package. Values mirror project.schema.json v2.0. */
export const PURPOSES = ['ENTERTAINMENT', 'OWN_PRODUCT', 'AFFILIATE', 'CLIENT_AD'] as const;
export type Purpose = (typeof PURPOSES)[number];
export const COMMERCIAL_PURPOSES: readonly Purpose[] = ['OWN_PRODUCT', 'AFFILIATE', 'CLIENT_AD'];
export const isCommercial = (p: Purpose): boolean => COMMERCIAL_PURPOSES.includes(p);

export const FORMATS = ['DRAMA', 'COMEDY', 'DANCE', 'UGC', 'MINIATURE', 'PRODUCT_SHOWCASE', 'SITCOM', 'WHAT_IF'] as const;
export type Format = (typeof FORMATS)[number];

export const STYLES = ['REALISTIC', 'ANIMATION_3D', 'ANIMATION_2D', 'CINEMATIC', 'MIXED'] as const;
export type Style = (typeof STYLES)[number];

export const EXECUTION_MODES = ['LOCAL_ONLY', 'CLOUD_ONLY', 'HYBRID'] as const;
export type ExecutionMode = (typeof EXECUTION_MODES)[number];

export const OPTIMIZATION_GOALS = ['RETENTION', 'REACH', 'CLICKS', 'CONVERSIONS', 'CLIENT_APPROVAL'] as const;
export type OptimizationGoal = (typeof OPTIMIZATION_GOALS)[number];

export const MOTION_OPERATIONS = ['TRANSFER', 'REPLACE'] as const;
export const PRESENTER_TYPES = ['FICTIONAL_AI', 'CONSENTED_ACTOR', 'VOICE_ONLY'] as const;
/** Project-level product strategy (project.schema.json). */
export const PRODUCT_RENDER_MODES = ['LOCKED_COMPOSITE', 'REAL_FOOTAGE', 'APPROVED_GENERATIVE', 'THREE_D', 'STATIC_MOTION'] as const;
/** Contract limits for a finished piece (v2.1). Short benchmark clips use a separate path, not a project. */
export const DURATION_SEC = { min: 5, max: 60 } as const;
export type ProductRenderMode = (typeof PRODUCT_RENDER_MODES)[number];
/** Scene-level strategy (script.schema.json). See ADR-0004 for the mapping between the two. */
export const RENDER_STRATEGIES = ['GENERATIVE', 'LOCKED_COMPOSITE', 'REAL_FOOTAGE', 'THREE_D', 'STATIC_MOTION'] as const;
export type RenderStrategy = (typeof RENDER_STRATEGIES)[number];
export const SCENE_PURPOSES = ['HOOK', 'SETUP', 'CONFLICT', 'TWIST', 'ENDING', 'PROBLEM', 'DEMO', 'PRODUCT_REVEAL', 'CTA', 'DISCLOSURE'] as const;
export const AUDIO_STRATEGIES = ['TTS', 'LICENSED_AUDIO', 'ORIGINAL_AUDIO', 'SILENT'] as const;

export const PRODUCT_SOURCES = ['OWN', 'CLIENT', 'AFFILIATE'] as const;
export const PRODUCT_CATEGORIES = ['GENERAL', 'COSMETIC', 'FOOD', 'HEALTH', 'OTHER_RESTRICTED'] as const;
export type ProductCategory = (typeof PRODUCT_CATEGORIES)[number];
export const REVIEW_STATUSES = ['PENDING', 'APPROVED', 'REJECTED', 'EXPIRED'] as const;
export type ReviewStatus = (typeof REVIEW_STATUSES)[number];

export const DESTINATION_KINDS = ['PROFILE', 'LANDING', 'SHOP_TAG', 'CLIENT_HANDOFF', 'DESCRIPTION_URL'] as const;
export type DestinationKind = (typeof DESTINATION_KINDS)[number];
/**
 * Posting platforms (runtime names). YouTube Shorts and Instagram Reels are published through the platform API;
 * TikTok and OTHER are manual platforms: a person uploads the approved file and registers the link (platform web §2.3).
 * Rights records list the platforms they allow with these names (rights_records.allowed_platforms).
 */
export const PLATFORMS = ['YOUTUBE_SHORTS', 'INSTAGRAM_REELS', 'TIKTOK', 'OTHER'] as const;
export type Platform = (typeof PLATFORMS)[number];
export const API_PUBLISH_PLATFORMS = ['YOUTUBE_SHORTS', 'INSTAGRAM_REELS'] as const satisfies readonly Platform[];
export const MANUAL_PUBLISH_PLATFORMS = ['TIKTOK', 'OTHER'] as const satisfies readonly Platform[];
export const ROLES = ['OWNER', 'OPERATOR', 'CLIENT_REVIEWER', 'VIEWER'] as const;
export type Role = (typeof ROLES)[number];
