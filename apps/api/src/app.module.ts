import { type DynamicModule, Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import type { Studio } from '@acs/orchestrator';
import { AuthController } from './auth/auth.controller';
import { AUTH_OPTIONS, type AuthOptions, SessionGuard } from './auth/auth.guard';
import { AuthService } from './auth/auth.service';
import { ClientReviewController } from './client-review.controller';
import { ProjectsController } from './projects.controller';
import { STUDIO, createStudioFromEnv } from './studio.factory';

export interface AppOptions extends Partial<AuthOptions> {
  /** Demo login password for the seeded fictional users (only when the demo data is seeded). */
  demoPassword?: string;
}

/**
 * env: ACS_DEV_HEADER_AUTH=true keeps the legacy x-user-id/x-workspace-id identity (tests, local scripts only).
 * ACS_COOKIE_SECURE=true marks the session cookie Secure. ACS_DEV_PASSWORD sets the demo users' password (default demo1234).
 */
@Module({})
export class AppModule {
  static forRoot(studio?: Studio, options: AppOptions = {}, env: NodeJS.ProcessEnv = process.env): DynamicModule {
    const auth: AuthOptions = {
      devHeaderAuth: options.devHeaderAuth ?? env.ACS_DEV_HEADER_AUTH === 'true',
      cookieSecure: options.cookieSecure ?? env.ACS_COOKIE_SECURE === 'true',
    };
    const seedDemo = !!studio || env.ACS_SEED_DEMO === 'true';
    return {
      module: AppModule,
      controllers: [ProjectsController, AuthController, ClientReviewController],
      providers: [
        { provide: STUDIO, useFactory: async () => studio ?? (await createStudioFromEnv()).studio },
        { provide: AUTH_OPTIONS, useValue: auth },
        {
          provide: AuthService, inject: [STUDIO],
          useFactory: (s: Studio) => {
            const svc = new AuthService(s);
            if (seedDemo && !s.durable) {
              svc.seedDemoUsers(options.demoPassword ?? env.ACS_DEV_PASSWORD ?? 'demo1234');
              if (!studio) console.info('[auth] demo users seeded (owner@demo.local, operator@demo.local, viewer@demo.local, client@demo.local); fictional accounts for local development only');
            }
            return svc;
          },
        },
        { provide: APP_GUARD, useClass: SessionGuard },
      ],
    };
  }
}
