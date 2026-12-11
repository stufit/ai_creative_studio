import { type DynamicModule, Module } from '@nestjs/common';
import type { Studio } from '@acs/orchestrator';
import { ProjectsController } from './projects.controller';
import { STUDIO, createStudioFromEnv } from './studio.factory';

@Module({})
export class AppModule {
  static forRoot(studio?: Studio): DynamicModule {
    return { module: AppModule, controllers: [ProjectsController], providers: [{ provide: STUDIO, useFactory: async () => studio ?? (await createStudioFromEnv()).studio }] };
  }
}
