import 'reflect-metadata';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import type { Studio } from '@acs/orchestrator';
import { AppModule } from '../../src/app.module';
import { DomainErrorFilter } from '../../src/domain-error.filter';
import { PLATFORM_CONTEXT, type PlatformContext } from '../../src/platform/context';
import { createStudio } from '../../src/studio.factory';

export const PASSWORD = 'test-pass-1';

/** In-memory API with the demo fixtures and session auth (header identity off). */
export async function platformApp(env: Record<string, string> = {}): Promise<{ app: INestApplication; studio: Studio; ctx: PlatformContext; http: () => ReturnType<typeof request>; login: (email: string) => Promise<string> }> {
  const studio = createStudio({ ACS_ALLOW_MOCK_PROVIDERS: 'true', ACS_SEED_DEMO: 'true', ...env });
  const mod = await Test.createTestingModule({ imports: [AppModule.forRoot(studio, { devHeaderAuth: false, demoPassword: PASSWORD })] }).compile();
  const app = mod.createNestApplication();
  app.useGlobalFilters(new DomainErrorFilter());
  await app.init();
  const http = () => request(app.getHttpServer());
  const login = async (email: string) => {
    const res = await http().post('/v1/auth/login').send({ email, password: PASSWORD });
    if (res.status !== 200) throw new Error(`login ${email}: ${res.status}`);
    return ([] as string[]).concat(res.headers['set-cookie'] ?? [])[0]!.split(';')[0]!;
  };
  return { app, studio, ctx: app.get(PLATFORM_CONTEXT), http, login };
}
