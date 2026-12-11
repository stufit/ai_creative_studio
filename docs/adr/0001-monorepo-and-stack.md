# ADR-0001 모노레포와 공통 스택

상태: 채택 (2026-12-11)

**결정** pnpm workspace 단일 저장소. `apps/api`(NestJS 11), `apps/worker`(BullMQ), `apps/web`(Next.js), `packages/{contracts, providers, workflows, compliance, commerce, quality, render, orchestrator, db}`. PostgreSQL 17 + Prisma 6, Redis 7. TypeScript strict, 테스트는 Vitest. 패키지는 빌드 없이 소스(`src/index.ts`)를 직접 참조하고 `tsx`로 실행한다.

**이유** 광고와 엔터테인먼트가 계약·큐·편집·발행을 공유해야 하므로(ARCH §2, COMM §1) 도메인 로직을 프레임워크와 분리된 패키지에 두고 API·워커가 같은 코드를 쓴다. `orchestrator`는 NestJS·BullMQ·Prisma를 모르며 포트(`JobQueue`, `Renderer`, `Publisher`, `GenerationProvider`)만 안다.

**설계서와의 차이** ARCH §9.1에 없던 `packages/orchestrator`, `packages/db`를 추가했다. `apps/audio-worker`, `fixtures/`, `infra/`의 배포 구성은 아직 없다.

**결과** NestJS DI는 `@Inject(token)`만 사용한다(esbuild 계열 실행기가 `emitDecoratorMetadata`를 지원하지 않기 때문).
