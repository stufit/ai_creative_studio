# ADR-0008 Phase 1 저장소: 스키마는 PostgreSQL, 런타임은 인메모리

상태: 대체됨 — ADR-0011 (2026-12-11, PostgreSQL 저장소 연결 완료). 아래는 Phase 1 당시의 기록이다.

**결정** DB 스키마와 마이그레이션은 완성해 실제 PostgreSQL 17에 적용·검증했다(`docs/DB_MIGRATION_PLAN.md`). 그러나 Phase 1의 오케스트레이터는 `InMemoryStore`에 상태를 둔다. 레코드 형태와 유일 키(logical key, ledger event key, 발행 idempotency key)는 DB 스키마와 맞췄다.

**이유** 첫 단계의 목표는 계약·게이트·두 워크플로의 동작 검증이다. 저장 계층을 동시에 붙이면 검증 대상이 흐려진다.

**결과와 위험**
- 프로세스가 끝나면 상태가 사라진다. API와 워커를 별도 프로세스로 띄우면 상태를 공유하지 못한다.
- 예산 동시성은 단일 프로세스의 동기 구간으로만 보장된다. DB 전환 시 프로젝트 행 잠금 + ledger INSERT를 한 트랜잭션으로 구현해야 한다.
- outbox는 형태만 있고 트랜잭션 보장이 없다.
- 다음 단계 최우선 작업이 Prisma 리포지토리 교체다(P1-DB-REPO).
