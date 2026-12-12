import type { Actor } from '@acs/orchestrator';

/**
 * In-process hooks between platform features, so a feature can react to another without editing its files
 * (e.g. growth issues tracking links when review approves). Handlers run in registration order and are awaited;
 * a failing handler is logged and does not undo the action that emitted the event (that action is already committed).
 */
export interface PlatformEventMap {
  /** A render was approved (and, for OWNER, PUBLIC_PUBLISH authorized). channelIds = API + manual channels bound by the approval. */
  'approval.granted': { actor: Actor; projectId: string; renderId: string; approvalId: string; channelIds: string[]; authorizationId?: string };
  /** Every approval of the project was voided (caption change, scene feedback, regenerate, cancel). */
  'approval.revoked': { actor: Actor; projectId: string; reason: string };
  /** A project was created from the wizard / a concept / an automation rule. */
  'project.created': { actor: Actor; projectId: string; conceptDraftId?: string; automationRuleId?: string };
  /** A post changed state (scheduled, published, canceled, manual link registered...). */
  'post.changed': { actor: Actor | null; workspaceId: string; postId: string; projectId: string; state: string };
}
export type PlatformEvent = keyof PlatformEventMap;
type Handler<E extends PlatformEvent> = (e: PlatformEventMap[E]) => Promise<void> | void;

export class PlatformEvents {
  private readonly handlers = new Map<PlatformEvent, Handler<PlatformEvent>[]>();
  on<E extends PlatformEvent>(event: E, h: Handler<E>): void {
    this.handlers.set(event, [...(this.handlers.get(event) ?? []), h as Handler<PlatformEvent>]);
  }
  async emit<E extends PlatformEvent>(event: E, payload: PlatformEventMap[E]): Promise<void> {
    for (const h of this.handlers.get(event) ?? []) {
      try { await h(payload); } catch (e) { console.warn(`[platform] ${event} handler failed: ${e instanceof Error ? e.message : String(e)}`); }
    }
  }
}
