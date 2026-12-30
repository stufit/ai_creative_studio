import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { AppModule } from './app.module';
import { DomainErrorFilter } from './domain-error.filter';
import { PLATFORM_CONTEXT, type PlatformContext } from './platform/context';
import { FLOW_LOOKUP_INTERVAL_MS, flowProduction } from './platform/catalog/flow-production';
import { schedulerFromEnv } from './platform/scheduler';

async function bootstrap(): Promise<void> {
  const app = await NestFactory.create<NestExpressApplication>(AppModule.forRoot());
  // Partners report CSVs are posted as JSON (performance screen); uploads use raw streams with their own cap.
  app.useBodyParser('json', { limit: '2mb' });
  app.useGlobalFilters(new DomainErrorFilter());
  // Loopback only by default (architecture §2.2).
  await app.listen(Number(process.env.API_PORT ?? 4000), process.env.API_HOST ?? '127.0.0.1');
  // Time-driven platform work (automation rules, rights expiry, due posts, local worker heartbeat). ACS_SCHEDULER=false: off.
  const ctx = app.get<PlatformContext>(PLATFORM_CONTEXT);
  const scheduler = await schedulerFromEnv(ctx);
  const flow = flowProduction(ctx);
  const reconcile = () => { void flow.reconcileDelayedResults().catch(() => console.warn('[flow] Delayed result lookup held')); };
  void flow.recoverHeldProduction().catch(() => console.warn('[flow] Automatic production recovery held')).finally(reconcile);
  const flowLookup = flow.automatic ? setInterval(reconcile, FLOW_LOOKUP_INTERVAL_MS).unref() : undefined;
  scheduler?.start(Number(process.env.ACS_SCHEDULER_INTERVAL_MS ?? 15_000));
  if (scheduler) console.info('[scheduler] started');
  const stop = async () => { clearInterval(flowLookup); await scheduler?.stop(); await app.close(); process.exit(0); };
  process.once('SIGINT', stop); process.once('SIGTERM', stop);
}
void bootstrap();
