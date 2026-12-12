import type { Provider, Type } from '@nestjs/common';
import type { PlatformContext } from '../context';
import { LandingPageController, PerformanceController, PublicLandingController, TrackingLinksController } from './controllers';
import { deactivateForProject, issueForApproval } from './tracking';

/** Feature module slot "growth" (docs/PLATFORM_WEB_DESIGN.md §10): tracking links, landing page (W11), performance (W12). */
export const CONTROLLERS: Type<unknown>[] = [TrackingLinksController, LandingPageController, PublicLandingController, PerformanceController];
export const PROVIDERS: Provider[] = [];
export function register(ctx: PlatformContext): void {
  ctx.events.on('approval.granted', async (e) => { await issueForApproval(ctx, e); });
  ctx.events.on('approval.revoked', async (e) => { await deactivateForProject(ctx, e); });
}
