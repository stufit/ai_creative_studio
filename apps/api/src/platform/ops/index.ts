import type { Provider, Type } from '@nestjs/common';
import type { PlatformContext } from '../context';
import { NotificationsController } from './notifications.controller';
import { OpsController } from './ops.controller';

/**
 * Feature module slot "ops" (see docs/PLATFORM_WEB_DESIGN.md §10): nav counts, home (W01), board + local GPU queue (W04),
 * notification centre (W14), costs (W15). Feature status (W16) uses the shared settings controller.
 * Project-state notifications (REVIEW_REQUIRED / FAILED / BLOCKED) are raised on read by syncProjectNotifications.
 */
export const CONTROLLERS: Type<unknown>[] = [OpsController, NotificationsController];
export const PROVIDERS: Provider[] = [];
export function register(_ctx: PlatformContext): void {}
