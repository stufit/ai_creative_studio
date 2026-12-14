import type { Provider, Type } from '@nestjs/common';
import type { PlatformContext } from '../context';
import { TopicsController } from './topics.controller';

/**
 * Feature module slot "topics" (ADR-0014, docs/PLATFORM_WEB_DESIGN.md §5.16 W17): trend collection,
 * gates 1–2, score, topic inbox, approval → frozen `topic-brief/v1` + hand-off record for the NARRATED_EXPLAINER format.
 * The daily collection runs as a BullMQ repeatable job in the worker (apps/worker/src/trend-job.ts), off by default.
 */
export const CONTROLLERS: Type<unknown>[] = [TopicsController];
export const PROVIDERS: Provider[] = [];
export function register(_ctx: PlatformContext): void {}
export { collectTopics, collectYouTubeTopics, generateTopicAngles, purgeYouTubeData, expireCandidates, kstDay } from './collect';
export { MlxScriptAngleGenerator } from './angles';
