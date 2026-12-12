import type { Provider, Type } from '@nestjs/common';
import type { PlatformContext } from '../context';
import { ChannelsController, LibraryController, PostsController } from './publish.controller';

/**
 * Feature module slot "publish" (see docs/PLATFORM_WEB_DESIGN.md §10): W02 library, W03 video detail, W09 publish
 * schedule, W10 channels. Posts are created by review through posts/posts.core.ts (createPostsForApproval); this slot
 * owns everything after that. No event hooks: posts are never created from events, so nothing can be duplicated.
 */
export const CONTROLLERS: Type<unknown>[] = [LibraryController, PostsController, ChannelsController];
export const PROVIDERS: Provider[] = [];
export function register(_ctx: PlatformContext): void {}
