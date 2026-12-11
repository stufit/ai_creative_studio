import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';
import { DomainErrorFilter } from './domain-error.filter';

async function bootstrap(): Promise<void> {
  const app = await NestFactory.create(AppModule.forRoot());
  app.useGlobalFilters(new DomainErrorFilter());
  // Loopback only by default (architecture §2.2).
  await app.listen(Number(process.env.API_PORT ?? 4000), process.env.API_HOST ?? '127.0.0.1');
}
void bootstrap();
