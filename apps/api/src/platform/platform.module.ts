import type { Provider, Type } from '@nestjs/common';
import { AuthService } from '../auth/auth.service';
import { RUNTIME, type Runtime } from '../studio.factory';
import { PLATFORM_CONTEXT, PlatformContext } from './context';
import * as catalog from './catalog';
import * as create from './create';
import * as growth from './growth';
import * as ops from './ops';
import * as publish from './publish';
import * as review from './review';
import * as topics from './topics';
import { PlatformSettingsController } from './settings.controller';
import { memoryPlatformStore, prismaPlatformStore } from './store/platform-store';

/** Platform web feature modules (docs/PLATFORM_WEB_DESIGN.md §10). Each feature owns its folder and its index.ts. */
const FEATURES = [ops, create, review, publish, catalog, growth, topics];

export const PLATFORM_CONTROLLERS: Type<unknown>[] = [PlatformSettingsController, ...FEATURES.flatMap((f) => f.CONTROLLERS)];
export const PLATFORM_PROVIDERS: Provider[] = [
  {
    provide: PLATFORM_CONTEXT, inject: [RUNTIME, AuthService],
    useFactory: (r: Runtime, auth: AuthService) => {
      const ctx = new PlatformContext(r.studio, r.db ? prismaPlatformStore(r.db) : memoryPlatformStore(), auth, r.db, r.blobs);
      ctx.renderDir = r.renderDir;
      ctx.inference = r.inference;
      ctx.localWorker = r.localClient;
      ctx.localProvider = r.localProvider;
      ctx.localArtifactDir = r.localArtifactDir;
      for (const f of FEATURES) f.register(ctx);
      return ctx;
    },
  },
  ...FEATURES.flatMap((f) => f.PROVIDERS),
];
