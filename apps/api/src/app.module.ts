import { type DynamicModule, Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import type { Studio } from '@acs/orchestrator';
import { AuthController } from './auth/auth.controller';
import { AUTH_OPTIONS, type AuthOptions, SessionGuard } from './auth/auth.guard';
import { AuthService, PrismaAuthStore } from './auth/auth.service';
import { ClientReviewController } from './client-review.controller';
import { PLATFORM_CONTROLLERS, PLATFORM_PROVIDERS } from './platform/platform.module';
import { ProjectsController } from './projects.controller';
import { RUNTIME, type Runtime, STUDIO, createStudioFromEnv } from './studio.factory';

export interface AppOptions extends Partial<AuthOptions> {
  /** Demo login password for the seeded fictional users (only when the demo data is seeded). */
  demoPassword?: string;
}

/**
 * env: ACS_DEV_HEADER_AUTH=true keeps the legacy x-user-id/x-workspace-id identity (tests, local scripts only).
 * ACS_COOKIE_SECURE=true marks the session cookie Secure. ACS_DEV_PASSWORD sets the demo users' password (default demo1234).
 * Pass a Studio (in-memory tests) or a whole Runtime (durable tests: studio + PrismaClient); otherwise the env decides.
 */
@Module({})
export class AppModule {
  static forRoot(given?: Studio | Runtime, options: AppOptions = {}, env: NodeJS.ProcessEnv = process.env): DynamicModule {
    const auth: AuthOptions = {
      devHeaderAuth: options.devHeaderAuth ?? env.ACS_DEV_HEADER_AUTH === 'true',
      cookieSecure: options.cookieSecure ?? env.ACS_COOKIE_SECURE === 'true',
    };
    const runtime: Runtime | undefined = given && 'studio' in given && !('durable' in given) ? given : given ? { studio: given as Studio } : undefined;
    const seedDemo = !!runtime || env.ACS_SEED_DEMO === 'true';
    return {
      module: AppModule,
      controllers: [ProjectsController, AuthController, ClientReviewController, ...PLATFORM_CONTROLLERS],
      providers: [
        { provide: RUNTIME, useFactory: async (): Promise<Runtime> => runtime ?? (await createStudioFromEnv(env)) },
        { provide: STUDIO, inject: [RUNTIME], useFactory: (r: Runtime) => r.studio },
        { provide: AUTH_OPTIONS, useValue: auth },
        {
          provide: AuthService, inject: [RUNTIME],
          useFactory: async (r: Runtime) => {
            const svc = new AuthService(r.studio, Date.now, r.db ? new PrismaAuthStore(r.db) : undefined);
            if (seedDemo) {
              await svc.seedDemoUsers(options.demoPassword ?? env.ACS_DEV_PASSWORD ?? 'demo1234', r.studio.durable, r.studio);
              if (!runtime) console.info('[auth] demo users have a password (owner@demo.local, operator@demo.local, viewer@demo.local; automated flows: e2e-owner@demo.local, e2e-viewer@demo.local); fictional accounts for local development only');
            }
            return svc;
          },
        },
        { provide: APP_GUARD, useClass: SessionGuard },
        ...PLATFORM_PROVIDERS,
      ],
    };
  }
}
