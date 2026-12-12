import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { AppModule } from './app.module';
import { DomainErrorFilter } from './domain-error.filter';

async function bootstrap(): Promise<void> {
  const app = await NestFactory.create<NestExpressApplication>(AppModule.forRoot());
  // Partners report CSVs are posted as JSON (performance screen); uploads use raw streams with their own cap.
  app.useBodyParser('json', { limit: '2mb' });
  app.useGlobalFilters(new DomainErrorFilter());
  // Loopback only by default (architecture §2.2).
  await app.listen(Number(process.env.API_PORT ?? 4000), process.env.API_HOST ?? '127.0.0.1');
}
void bootstrap();
