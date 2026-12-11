# DB 스키마 및 마이그레이션 계획 (Phase 1)

2026-12-11 · PostgreSQL 17 · Prisma 6.19 · 근거: 아키텍처 §9.2, 광고 설계 §6, ADR-0006(관리자 승인 게이트)

## 1. 산출물

| 경로 | 내용 |
|---|---|
| `packages/db/prisma/schema.prisma` | 44개 테이블, 27개 enum |
| `packages/db/prisma/migrations/20261211000000_init/` | M0. `prisma migrate diff --from-empty`로 생성한 DDL (테이블 44, FK 123) |
| `packages/db/prisma/migrations/20261211000100_integrity/` | M1. 수작업 SQL: 불변/append-only 트리거 7개, CHECK 제약 |
| `infra/db/verify_integrity.sql` | 무결성 검증 스크립트 (한 트랜잭션에서 실행 후 ROLLBACK, 데이터 잔류 없음) |
| `packages/db/src/index.ts` | `createPrismaClient()` |

실행: `pnpm db:up` → `pnpm --filter @acs/db migrate:deploy` → `docker exec -i ai_creative_studio-postgres-1 psql -U shortform -d shortform -v ON_ERROR_STOP=1 -q < infra/db/verify_integrity.sql`.
`.env`의 `DATABASE_URL`은 리터럴 URL이어야 한다(Node `--env-file`은 `${VAR}` 치환을 하지 않는다. `.env.example`의 `${POSTGRES_PASSWORD}` 표기는 복사 후 직접 채운다).

## 2. 테이블 목록

**테넌시·권한 (3)** `users`, `workspaces`, `memberships`(역할 OWNER/OPERATOR/CLIENT_REVIEWER/VIEWER, 고객 검수자는 `client_id` 연결)

**콘텐츠 공통 (7)** `channels`, `series`, `characters`, `assets`, `rights_records`, `projects`, `scenes`

**생성·비용 (4)** `model_registry`(전역), `generation_jobs`, `generation_attempts`, `cost_ledger`

**품질·승인·발행 (6)** `quality_reports`, `renders`, `approvals`, `admin_authorizations`, `publish_jobs`, `analytics_snapshots`

**인프라 (4)** `outbox_events`, `audit_events`, `idempotency_keys`, `webhook_events`(전역)

**커머스 (20)** `clients`, `brands`, `brand_versions`, `products`, `product_versions`, `product_variants`, `product_assets`, `product_claims`, `offers`, `commerce_accounts`, `affiliate_links`, `destinations`, `campaigns`, `ad_creatives`, `ad_compliance_reports`, `client_reviews`, `click_events`, `commerce_report_imports`, `revenue_events`, `experiment_assignments`

## 3. 핵심 제약

- **워크스페이스 격리**: `users`, `workspaces`, `model_registry`, `webhook_events`를 제외한 모든 테이블에 `workspace_id`. 도메인 간 FK는 전부 `(workspace_id, x_id) → (workspace_id, id)` 복합 FK이므로 타 워크스페이스 행을 참조하는 INSERT는 DB가 거부한다. 모든 FK는 `ON DELETE RESTRICT`(연쇄 삭제 없음).
- **멱등성**: `generation_jobs unique(workspace_id, logical_key)`, `generation_attempts unique(job_id, attempt_no)`, `cost_ledger.event_key unique`, `publish_jobs.idempotency_key unique`, `webhook_events.event_key unique`, `idempotency_keys unique(workspace_id, route, key)`, `commerce_report_imports unique(account_id, file_hash)`, `revenue_events unique(account_id, external_event_id, revision)`, `click_events unique(workspace_id, event_id)`.
- **불변 버전**(UPDATE/DELETE 트리거 거부): `brand_versions`, `product_versions`, `product_variants`, `offers`. 변경은 새 버전 행, 상태 변화는 `product_claims`·`rights_records` 등 별도 행에 기록.
- **Append-only**(동일 트리거): `cost_ledger`, `revenue_events`, `audit_events`. 환불·취소·정정은 새 행.
- **프로젝트 계약 CHECK** (`project.schema.json` 미러): `max_cost_krw >= 0`, `duration_sec 5..60`(v2.1, 최초 20..40), `variant_count 1..10`, `aspect_ratio = '9:16'`, `auto_publish = false`, `execution_mode = 'HYBRID' OR allow_cloud_fallback = false`, ENTERTAINMENT는 목표 RETENTION/REACH.
- **관리자 승인(ADR-0006)**: `admin_authorizations(kind PAID_API_CALL | EXTERNAL_FALLBACK | PUBLIC_PUBLISH, project_id, max_amount_krw, approved_by_id, expires_at, revoked_at)`. `PAID_API_CALL`은 금액 상한 필수(CHECK). `publish_jobs.authorization_id`와 `approval_id`는 NOT NULL이라 승인 없는 발행 행 자체를 만들 수 없다.
- **승인 바인딩**: `approvals(kind ADMIN|CLIENT, binding_hash, binding_json, revoked_at)`. CLIENT 승인은 `client_id` 필수. `publish_jobs.binding_hash`/`frozen_json`이 발행 시점 스냅샷을 고정한다. `PUBLISHED` 상태는 `external_post_id`와 `published_at`이 있어야 한다.
- **금액**: KRW는 `Int`, 공급자 금액은 `provider_amount_micro_usd BigInt`(sub-cent 보존) + `fx_snapshot`. 매출·가격은 `amount_minor/price_minor BigInt` + `currency`.
- 시각은 모두 `timestamptz`, PK는 UUID, 테이블·컬럼은 snake_case.

## 4. 마이그레이션 단계

| 단계 | 내용 | 상태 |
|---|---|---|
| M0 init | 전체 테이블·enum·인덱스·FK | 적용·검증 완료 |
| M1 integrity | 트리거·CHECK | 적용·검증 완료 |
| M1.1 contract v2.1 | `duration_sec` CHECK 5..60, `ProductRenderMode`에 `STATIC_MOTION` 추가 | 적용·검증 완료 (PostgreSQL 17) |
| M2 repositories | Phase 1 인메모리 저장소를 Prisma 리포지토리로 교체. 예산 예약은 `SELECT … FOR UPDATE`(프로젝트 행) + ledger INSERT 한 트랜잭션, 상태 전이는 `projects.version` 낙관적 잠금, outbox는 같은 트랜잭션에서 기록 | 미착수 |
| M3 seed | `model-registry.example.json` → `model_registry` 적재(전부 `enabled=false`), mock 모델은 dev/test 전용 seed | 미착수 |
| M4 v1.1→v2 변환 | §8.1: `MOTION→ENTERTAINMENT/DANCE`, `STORY→ENTERTAINMENT/DRAMA`, `input.operation→motionOperation`. 스타일·언어·목표·시안 수를 채워 **새 DRAFT**로 생성하고 사용자 검토 후 확정. 기존 승인/발행 ID는 보존하되 새 결과에 상속하지 않는다. v1.1 데이터가 저장소에 없으므로 계획만 존재 | 계획만 |
| M5 운영 | 파티셔닝(`audit_events`, `click_events`, `analytics_snapshots` 시간 기준), 보관 기간 삭제 작업, 읽기 전용 리포트 role | 필요 시 |

규칙: 스키마 변경은 `schema.prisma` 수정 → `prisma migrate dev --create-only`로 SQL 생성 → 검토 후 커밋 → 운영은 `migrate deploy`만 사용. 트리거·CHECK는 Prisma가 모델링하지 않으므로 항상 별도 수작업 migration에 둔다(부분 인덱스는 Prisma가 드리프트로 인식해 삭제하려 하므로 쓰지 않는다). `pnpm --filter @acs/db drift:check`로 DB와 스키마 차이를 확인한다.

## 5. 롤백·백업

- Prisma는 down migration을 만들지 않는다. 운영 변경은 expand → 코드 배포 → contract 순서의 전진형으로만 하고, 파괴적 변경(컬럼/테이블 삭제, enum 값 제거)은 별도 migration으로 분리한다.
- 배포 전 `pg_dump -Fc` 스냅샷, 실패 시 `prisma migrate resolve --rolled-back <name>` 후 수정 migration 적용. 복구 불가 시 스냅샷 복원.
- 불변·append-only 테이블은 트리거 때문에 정정 UPDATE가 막힌다. 긴급 정정은 migration 안에서 `ALTER TABLE … DISABLE TRIGGER`를 명시하고 audit에 기록하는 절차로만 허용한다.
- 정기 백업과 복원 리허설은 아키텍처 §14.3을 따른다(미실행). 개발 DB는 `docker compose -f compose.dev.yaml down -v`로 초기화한다.

> 2026-12-11 갱신: 개발 DB를 PostgreSQL 17(`postgres:17`, 17.12)로 교체했다. 16 볼륨(데이터 없음)을 삭제하고 새 볼륨에 M0·M1을 다시 적용했으며, drift 없음과 `verify_integrity.sql` 전 항목 PASS를 17에서 재확인했다. 아래 결과는 16에서 처음 수행한 것과 동일하다.

## 6. 실제 검증 결과 (2026-12-11, compose `postgres:17`, 127.0.0.1:5432)

```
$ prisma validate            → The schema at prisma/schema.prisma is valid
$ prisma migrate deploy      → Applying 20261211000000_init / 20261211000100_integrity
                               All migrations have been successfully applied.
$ prisma migrate status      → Database schema is up to date!
$ prisma migrate diff (DB ↔ schema) → No difference detected.
$ psql < infra/db/verify_integrity.sql
PASS  44 domain tables exist
PASS  7 immutability/append-only triggers exist
PASS  immutable product_versions UPDATE (rejected: SQLSTATE 23000)
PASS  immutable product_versions DELETE (rejected: SQLSTATE 23000)
PASS  immutable brand_versions UPDATE (rejected: SQLSTATE 23000)
PASS  append-only cost_ledger UPDATE (rejected: SQLSTATE 23000)
PASS  append-only cost_ledger DELETE (rejected: SQLSTATE 23000)
PASS  ledger duplicate event_key (rejected: SQLSTATE 23505)
PASS  generation_jobs duplicate (workspace, logical_key) (rejected: SQLSTATE 23505)
PASS  cross-workspace product_version -> product/brand/rights (rejected: SQLSTATE 23503)
PASS  cross-workspace ledger -> project (rejected: SQLSTATE 23503)
PASS  cross-workspace campaign -> product_version (rejected: SQLSTATE 23503)
PASS  CHECK auto_publish = false (rejected: SQLSTATE 23514)
PASS  CHECK LOCAL_ONLY => no cloud fallback (rejected: SQLSTATE 23514)
PASS  CHECK CLOUD_ONLY => no cloud fallback (rejected: SQLSTATE 23514)
PASS  CHECK max_cost_krw >= 0 (rejected: SQLSTATE 23514)
PASS  CHECK duration 20..40 (rejected: SQLSTATE 23514)
PASS  CHECK entertainment goal (rejected: SQLSTATE 23514)
PASS  CHECK ledger amount >= 0 (rejected: SQLSTATE 23514)
PASS  CHECK PAID_API_CALL authorization needs cap (rejected: SQLSTATE 23514)
PASS  positive control: HYBRID + allow_cloud_fallback accepted
```

검증 후 DB에는 데이터가 없다(스크립트가 ROLLBACK). `packages/db/src/index.ts`는 루트 `tsc --noEmit`에서 오류가 없다. `createPrismaClient()`로 실제 쿼리를 실행하는 테스트는 하지 않았다.

## 7. 설계서와 다른 점

- `scenes`: 설계의 `unique(project_id, position)` 대신 `unique(project_id, script_version, position)`. 대본 버전이 바뀌어도 이전 장면 행을 보존하기 위함.
- `approvals`: `rights_snapshot_hash` 단독이 아니라 광고 설계 §5의 전체 바인딩을 담는 `binding_hash` + `binding_json`을 추가.
- `generation_jobs`에 `workspace_id`, `node_key` 추가(설계의 unique 키가 요구하지만 컬럼 목록에 없었음).
- `projects.mode` → `execution_mode`(계약 필드명과 일치). `snapshot_json`/`snapshot_hash`, `state_reason` 추가.
- 프로젝트 상태 enum에 `FINAL_QA`, `PARTIALLY_PUBLISHED`, `CANCEL_REQUESTED`, `RECONCILING` 등 본문에만 있던 상태를 포함.
- 설계에 없던 테이블: `users`, `memberships`, `admin_authorizations`, `idempotency_keys`, `webhook_events`.
- `destinations.kind`는 설계의 4종만 허용한다. "Shorts 설명 URL"은 enum에 없으므로 등록 자체가 불가능하고, A14의 `BLOCKED_DESTINATION` 판정은 애플리케이션 계층 책임이다.

## 8. 알려진 공백

- 트리거는 `TRUNCATE`와 슈퍼유저의 `DISABLE TRIGGER`를 막지 않는다. 운영 계정 권한 분리(앱 role에 TRUNCATE/DDL 미부여)는 미구현.
- Row Level Security 미적용. 격리는 복합 FK + 애플리케이션의 `workspace_id` 필터에 의존한다.
- "렌더·종류당 유효 승인 1건", "프로젝트당 유효 authorization" 같은 조건부 유일성은 부분 인덱스 없이 애플리케이션에서 보장해야 한다.
- 예산 상한(프로젝트/일/월 합계 ≤ 한도)은 DB 제약이 아니다. M2에서 행 잠금 트랜잭션으로 구현하고 동시성 테스트(T03/A18)를 DB 대상으로 다시 실행해야 한다.
- `scenes.scene_purpose`, `scenes.render_strategy`, `generation_attempts.provider`, 커머스 `status`·`type` 일부는 enum이 아닌 문자열이다(계약이 아직 유동적).
- `model_registry`는 전역 테이블이라 워크스페이스·계정별 접근 가능 여부(account availability)를 담지 못한다. 필요 시 `workspace_model_access` 추가.
- `product_claims`, `rights_records`의 상태 변경 이력 테이블이 없다(현재는 `audit_events`에 의존).
- 인덱스는 FK와 주요 조회 키만 있으며 실제 쿼리 기준 튜닝은 하지 않았다.
- 대량 데이터, 동시성, 백업·복원, Prisma 클라이언트 런타임 쿼리는 검증하지 않았다.

## 9. Phase 2 추가 마이그레이션 (2026-12-11)

| 마이그레이션 | 내용 |
|---|---|
| `20261211000300_runtime_state` | `projects.runtime_json`, `generation_jobs.scene_key`·`artifact_json`, `generation_attempts.reserved_krw`(+ 음수 금지 CHECK), enum 값 `AttemptState.SUBMITTING`·`NOT_ACCEPTED`, `DestinationKind.DESCRIPTION_URL` |
| `20261211000400_project_lease` | `projects.lease_owner`·`lease_expires_at`(+ 둘이 함께 NULL이거나 함께 값이 있어야 한다는 CHECK) |

개발 DB(PostgreSQL 17.12)에 5개 마이그레이션 적용, drift 없음, `verify_integrity.sql` 22 PASS / 0 FAIL.

런타임 이름과 DB enum이 다른 곳은 저장 계층에서 변환한다: 작업 상태 `PENDING`↔`QUEUED`, 플랫폼 `YOUTUBE_SHORTS`↔`YOUTUBE`·`INSTAGRAM_REELS`↔`INSTAGRAM`, 발행 상태 `UNKNOWN`↔`PUBLISH_UNKNOWN`. 승인의 채널 목록은 `approvals.binding_json`, PUBLIC_PUBLISH 승인의 바인딩 해시는 `admin_authorizations.scope_json`에 둔다.

8절의 공백 중 "`createPrismaClient()`로 실제 쿼리를 실행한 적이 없다"는 해소됐다. RLS와 애플리케이션 전용 DB 역할은 여전히 없다.

## 10. 테이블·컬럼 설명 (2026-12-11)

- 설계서: `docs/DB_SCHEMA.md` — 테이블 44개, 컬럼 484개, enum 27개의 설명·타입·키·제약.
- 마이그레이션 `20261211090446_schema_comments` — 모든 테이블·컬럼·enum에 `COMMENT ON`. 구조와 데이터는 바꾸지 않는다. DataGrip 등에서 설명이 보인다.
- 원본은 `packages/db/prisma/schema-comments.txt` 하나다. 설계서와 마이그레이션 SQL은 `packages/db/scripts/schema-docs.ts`가 여기서 만든다.

스키마를 바꿀 때의 절차:

1. 구조 변경 마이그레이션을 만들고 적용한다.
2. `schema-comments.txt`에 새 테이블·컬럼 설명을 적는다.
3. `pnpm --filter @acs/db docs:comments <이름>` → `pnpm db:migrate` → `pnpm --filter @acs/db docs:md`
4. `pnpm --filter @acs/db docs:check`로 DB의 주석이 원본과 일치하는지 확인한다.

설명이 빠진 컬럼이 있으면 3번의 생성 단계가 거부하고, 통합 테스트(`tests/pg`)도 실패한다.
