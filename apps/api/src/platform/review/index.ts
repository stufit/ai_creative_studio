import type { Provider, Type } from '@nestjs/common';
import type { PlatformContext } from '../context';
import { ReviewController } from './review.controller';

/** Feature module slot "review" (docs/PLATFORM_WEB_DESIGN.md §5.8, §6.3, §7; P1-WEB-05/06/07). */
export const CONTROLLERS: Type<unknown>[] = [ReviewController];
export const PROVIDERS: Provider[] = [];
export function register(_ctx: PlatformContext): void {}
