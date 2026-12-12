import type { Provider, Type } from '@nestjs/common';
import type { PlatformContext } from '../context';
import { CatalogController } from './catalog.controller';
import { CatalogService } from './catalog.service';

/** Feature module slot "catalog" (docs/PLATFORM_WEB_DESIGN.md §5.6, §5.7, §6.2; P1-WEB-09/10/11). */
export const CONTROLLERS: Type<unknown>[] = [CatalogController];
export const PROVIDERS: Provider[] = [];
export function register(_ctx: PlatformContext): void {}

/** For a scheduler (ops): RIGHTS_EXPIRING notifications for one workspace. Also run whenever /v1/rights is read. */
export const checkRightsExpiry = (ctx: PlatformContext, workspaceId: string): Promise<number> => new CatalogService(ctx).notifyRightsExpiry(workspaceId);
