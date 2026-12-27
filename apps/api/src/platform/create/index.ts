import { NarrationController } from './narration.controller';
import type { Provider, Type } from '@nestjs/common';
import type { PlatformContext } from '../context';
import { AutomationRulesController, ConceptsController } from './create.controller';

/**
 * Feature module slot "create" (docs/PLATFORM_WEB_DESIGN.md §5.5 W05, §5.13 W13, §10 P1-WEB-04/15):
 * concept drafts + selection, automation rules. A scheduler may call `runDueRules(ctx, workspaceId)` from ./rules.core.
 */
export const CONTROLLERS: Type<unknown>[] = [ConceptsController, AutomationRulesController, NarrationController];
export const PROVIDERS: Provider[] = [];
export function register(_ctx: PlatformContext): void {}
export { runDueRules } from './rules.core';
