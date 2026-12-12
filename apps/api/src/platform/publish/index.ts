import type { Provider, Type } from '@nestjs/common';
import type { PlatformContext } from '../context';

/** Feature module slot "publish" (see docs/PLATFORM_WEB_DESIGN.md §10). Register controllers, providers and event hooks here. */
export const CONTROLLERS: Type<unknown>[] = [];
export const PROVIDERS: Provider[] = [];
export function register(_ctx: PlatformContext): void {}
