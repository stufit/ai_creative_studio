import type {
  AutomationRule, ClaimCandidate, ConceptDraft, LandingItem, LandingPage, Notification, NotificationSetting, PlatformSetting, Post, PrismaClient,
  SceneFeedback, TopicAngle, TopicBlock, TopicBrief, TopicCandidate, TopicCandidateMember, TopicDecision, TrackingLink, TrendObservation, TrendRun,
} from '@acs/db';
import { type Collection, type CollectionSpec, MemoryCollection, PrismaCollection, type Row } from './collection';

/**
 * Platform web data (docs/PLATFORM_WEB_DESIGN.md §8) that is not part of a project aggregate. Row types are the Prisma
 * model types. In-memory mode keeps them in process maps (lost on restart, like the in-memory Studio); PostgreSQL mode
 * writes the tables of migration 20261212100000_platform_web.
 *
 * Writes here are NOT in the same transaction as the Studio's project unit of work: a service that changes both does the
 * Studio call first (it holds the domain rules and may refuse) and then records the platform rows.
 */
export type { AutomationRule, ClaimCandidate, ConceptDraft, LandingItem, LandingPage, Notification, NotificationSetting, PlatformSetting, Post, SceneFeedback, TrackingLink };
export type { TopicAngle, TopicBlock, TopicBrief, TopicCandidate, TopicCandidateMember, TopicDecision, TrendObservation, TrendRun };

const SPECS = {
  posts: { name: 'posts', updatedAt: true, unique: [['workspaceId', 'platform', 'externalPostId'], ['workspaceId', 'url'], ['publishJobId']] } as CollectionSpec<Post>,
  conceptDrafts: { name: 'concept_drafts', updatedAt: true, unique: [['groupId', 'position']], jsonFields: [] } as CollectionSpec<ConceptDraft>,
  claimCandidates: { name: 'claim_candidates', updatedAt: true } as CollectionSpec<ClaimCandidate>,
  automationRules: { name: 'automation_rules', updatedAt: true } as CollectionSpec<AutomationRule>,
  notifications: { name: 'notifications', unique: [['workspaceId', 'dedupeKey']] } as CollectionSpec<Notification>,
  notificationSettings: { name: 'notification_settings', updatedAt: true, unique: [['workspaceId', 'kind']] } as CollectionSpec<NotificationSetting>,
  sceneFeedback: { name: 'scene_feedback', updatedAt: true, appendOnly: { mutable: ['attemptId', 'resultRenderId', 'actualCostKrw', 'state', 'invalidatedApprovalId', 'estimateKrw', 'estimateSec', 'previewTokenHash'] } } as CollectionSpec<SceneFeedback>,
  trackingLinks: { name: 'tracking_links', updatedAt: true, unique: [['workspaceId', 'projectId', 'platform', 'affiliateLinkId'], ['workspaceId', 'subId']] } as CollectionSpec<TrackingLink>,
  landingPages: { name: 'landing_pages', updatedAt: true, unique: [['handle']] } as CollectionSpec<LandingPage>,
  landingItems: { name: 'landing_items', updatedAt: true, unique: [['landingPageId', 'trackingLinkId']] } as CollectionSpec<LandingItem>,
  platformSettings: { name: 'platform_settings', updatedAt: true, unique: [['workspaceId']] } as CollectionSpec<PlatformSetting>,
  // Trend topics (ADR-0014, migration 20261214000000_trend_topics).
  trendRuns: { name: 'trend_runs', updatedAt: true, jsonFields: [] } as CollectionSpec<TrendRun>,
  trendObservations: { name: 'trend_observations', unique: [['workspaceId', 'sourceKey', 'externalKey', 'observedBucket']] } as CollectionSpec<TrendObservation>,
  topicCandidates: { name: 'topic_candidates', updatedAt: true, unique: [['workspaceId', 'clusterKey', 'day']], jsonFields: ['validationJson'] } as CollectionSpec<TopicCandidate>,
  topicCandidateMembers: { name: 'topic_candidate_members', unique: [['candidateId', 'externalKey']] } as CollectionSpec<TopicCandidateMember>,
  topicAngles: { name: 'topic_angles', updatedAt: true, unique: [['candidateId', 'position']] } as CollectionSpec<TopicAngle>,
  // Immutable (database trigger refuses UPDATE and DELETE).
  topicDecisions: { name: 'topic_decisions', appendOnly: { mutable: [] } } as CollectionSpec<TopicDecision>,
  topicBlocklist: { name: 'topic_blocklist', unique: [['workspaceId', 'kind', 'value']] } as CollectionSpec<TopicBlock>,
  // Frozen brief; only the hand-off fields change (database trigger).
  topicBriefs: { name: 'topic_briefs', updatedAt: true, unique: [['candidateId']], appendOnly: { mutable: ['handoffState', 'projectId', 'consumedAt', 'automationIssue'] } } as CollectionSpec<TopicBrief>,
};

export interface PlatformStore {
  readonly durable: boolean;
  posts: Collection<Post>;
  conceptDrafts: Collection<ConceptDraft>;
  claimCandidates: Collection<ClaimCandidate>;
  automationRules: Collection<AutomationRule>;
  notifications: Collection<Notification>;
  notificationSettings: Collection<NotificationSetting>;
  sceneFeedback: Collection<SceneFeedback>;
  trackingLinks: Collection<TrackingLink>;
  landingPages: Collection<LandingPage>;
  landingItems: Collection<LandingItem>;
  platformSettings: Collection<PlatformSetting>;
  trendRuns: Collection<TrendRun>;
  trendObservations: Collection<TrendObservation>;
  topicCandidates: Collection<TopicCandidate>;
  topicCandidateMembers: Collection<TopicCandidateMember>;
  topicAngles: Collection<TopicAngle>;
  topicDecisions: Collection<TopicDecision>;
  topicBlocklist: Collection<TopicBlock>;
  topicBriefs: Collection<TopicBrief>;
}

export function memoryPlatformStore(now: () => Date = () => new Date()): PlatformStore {
  const m = <T extends Row>(s: CollectionSpec<T>) => new MemoryCollection<T>(s, now);
  return {
    durable: false,
    posts: m(SPECS.posts), conceptDrafts: m(SPECS.conceptDrafts), claimCandidates: m(SPECS.claimCandidates), automationRules: m(SPECS.automationRules),
    notifications: m(SPECS.notifications), notificationSettings: m(SPECS.notificationSettings), sceneFeedback: m(SPECS.sceneFeedback),
    trackingLinks: m(SPECS.trackingLinks), landingPages: m(SPECS.landingPages), landingItems: m(SPECS.landingItems), platformSettings: m(SPECS.platformSettings),
    trendRuns: m(SPECS.trendRuns), trendObservations: m(SPECS.trendObservations), topicCandidates: m(SPECS.topicCandidates),
    topicCandidateMembers: m(SPECS.topicCandidateMembers), topicAngles: m(SPECS.topicAngles), topicDecisions: m(SPECS.topicDecisions),
    topicBlocklist: m(SPECS.topicBlocklist), topicBriefs: m(SPECS.topicBriefs),
  };
}

export function prismaPlatformStore(db: PrismaClient): PlatformStore {
  const p = <T extends Row>(s: CollectionSpec<T>, d: unknown) => new PrismaCollection<T>(s, d as ConstructorParameters<typeof PrismaCollection>[1]);
  return {
    durable: true,
    posts: p(SPECS.posts, db.post), conceptDrafts: p(SPECS.conceptDrafts, db.conceptDraft), claimCandidates: p(SPECS.claimCandidates, db.claimCandidate),
    automationRules: p(SPECS.automationRules, db.automationRule), notifications: p(SPECS.notifications, db.notification),
    notificationSettings: p(SPECS.notificationSettings, db.notificationSetting), sceneFeedback: p(SPECS.sceneFeedback, db.sceneFeedback),
    trackingLinks: p(SPECS.trackingLinks, db.trackingLink), landingPages: p(SPECS.landingPages, db.landingPage), landingItems: p(SPECS.landingItems, db.landingItem),
    platformSettings: p(SPECS.platformSettings, db.platformSetting),
    trendRuns: p(SPECS.trendRuns, db.trendRun), trendObservations: p(SPECS.trendObservations, db.trendObservation),
    topicCandidates: p(SPECS.topicCandidates, db.topicCandidate), topicCandidateMembers: p(SPECS.topicCandidateMembers, db.topicCandidateMember),
    topicAngles: p(SPECS.topicAngles, db.topicAngle), topicDecisions: p(SPECS.topicDecisions, db.topicDecision),
    topicBlocklist: p(SPECS.topicBlocklist, db.topicBlock), topicBriefs: p(SPECS.topicBriefs, db.topicBrief),
  };
}
