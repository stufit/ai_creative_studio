# Phase 2 결과 — PostgreSQL 저장소 연결 (P1-DB-REPO)

작성일 2026-12-11 · 브랜치 `feat/prisma-repositories`

프로젝트 상태가 이제 PostgreSQL 17에 저장된다. API와 워커를 별도 프로세스로 띄워도 같은 프로젝트를 이어서 처리하고, 프로세스를 재시작해도 상태가 남는다. 실제 모델, 유료 API, SNS 발행은 이번에도 연결하지 않았다. 모든 실행은 Mock Provider로 했다.

## 1. 무엇이 달라졌나

| 항목 | Phase 1 | 지금 |
|---|---|---|
| 상태 저장 | 프로세스 메모리 | PostgreSQL (`ACS_STORE=prisma`) |
| API와 워커 분리 | 불가능 | 가능 (`ACS_QUEUE=bullmq`) |
| 예산 한도 | 단일 프로세스 안에서만 보장 | DB 행 잠금으로 여러 프로세스에 걸쳐 보장 |
| 동시 수정 | 고려 없음 | 버전 충돌 시 한쪽만 성공 (409) |
| 실행 도중 프로세스 종료 | 전부 유실 | 노드 사이 종료는 이어서 진행, 호출 도중 종료는 `SUBMIT_UNKNOWN`으로 멈춤 |
| outbox | 형태만 있음 | 상태 변경과 같은 트랜잭션 |

인메모리 모드는 그대로 남아 있고 기존 테스트가 계속 그 위에서 돈다.

## 2. 구조

결정 내용과 이유는 `docs/adr/0011-prisma-persistence-unit-of-work.md`에 있다. 요약:

- `packages/orchestrator/src/persistence.ts` — `Persistence` 포트. Studio의 모든 작업은 "읽기 → 실행 → 한 트랜잭션으로 커밋"하는 작업 단위다.
- `packages/persistence` — `PrismaPersistence`(읽기·쓰기·lease·ledger), `LocalAssetStore`(개발용 에셋 바이트 저장), 데모 시드.
- 마이그레이션 2개 추가 — `docs/DB_MIGRATION_PLAN.md` 9절.
- Studio의 `createProject`, `getProject`, `approveRender`, `grantAuthorization`, `updateCaption`, `costs`가 비동기로 바뀌었다.

## 3. 검증 결과

| 검사 | 결과 |
|---|---|
| `pnpm typecheck` | 오류 0 |
| `pnpm test` (인메모리, 환경 변수 없음) | 143 통과, 14 건너뜀(DB·Redis 필요) |
| `pnpm test:integration` (PostgreSQL 17.12 + Redis 7.4) | 14 통과 — Postgres 12, API·워커 분리 1, 기존 BullMQ 1 |
| Postgres 스위트 5회 반복 | 5회 모두 통과 |
| `python3 validate_design.py` | PASS |
| 마이그레이션 5개, drift 검사 | 적용 완료, 차이 없음 |
| `infra/db/verify_integrity.sql` | 22 PASS / 0 FAIL |

Postgres 테스트는 실행할 때마다 임시 데이터베이스를 만들어 실제 마이그레이션 파일을 적용하고 끝나면 지운다. 개발 DB에는 쓰지 않는다(실행 후 개발 DB 행 수 0, 남은 임시 DB 없음 확인).

### Postgres 통합 테스트가 확인하는 것

1. 제품 광고가 전 노드를 거쳐 `REVIEW_REQUIRED`에 도달하고, 프로젝트·작업 11개·시도 11개·ledger 33행·렌더·감사 로그가 DB에 있다. 고정 합성은 에셋 저장소에서 읽은 원본 바이트를 썼고 등록된 해시와 일치한다.
2. 댄스(음원 없는 2.0 요청, 음원 있는 2.1 요청)가 `REVIEW_REQUIRED`에 도달한다.
3. 재시작: 다른 프로세스가 승인하고, 또 다른 프로세스가 OWNER의 PUBLIC_PUBLISH 승인을 기록한 뒤 Mock 발행한다. 승인만으로는 발행되지 않는다. 한 채널이 실패한 뒤 재시도하면 이미 성공한 채널에는 다시 올리지 않는다.
4. 프로세스가 노드 사이에서 사라져도 다른 프로세스가 이어서 끝내며, 공급자 호출 합계는 정확히 11회다.
5. 공급자 호출 도중 프로세스가 멈춘 경우: lease가 살아 있는 동안 두 번째 워커는 `PROJECT_BUSY`로 거절되고, lease 만료 후에는 `SUBMIT_UNKNOWN`으로 멈춘다. 재제출은 0회. 운영자가 "접수 안 됨"으로 정리하면 예약이 해제되고 실행이 이어진다.
6. 서로 다른 연결 12개가 동시에 3,000원씩 예약하면 한도 15,000원에서 정확히 5개만 성공한다. ledger는 DB에서 수정이 거부된다.
7. 같은 버전을 읽은 두 작업 중 하나만 커밋된다.
8. 같은 Idempotency-Key를 다른 프로세스에 보내도 실행은 한 번이다.
9. 다른 워크스페이스, UUID가 아닌 ID, 권한 없는 역할은 404/403으로 끝나고 500이 나지 않는다. 접근 거부는 감사 로그에 남는다.
10. 승인 후 캡션 수정과 씬 재생성은 저장된 승인을 철회한다.
11. 유료 Mock 모델은 OWNER 승인이 DB에 없으면 호출 0회, ledger 0행이다. 다른 프로세스에서 기록한 승인은 인정된다.
12. API 프로세스 1개와 워커 2개(BullMQ)가 광고와 댄스를 끝낸다. API는 공급자를 한 번도 호출하지 않고, 논리 작업 하나당 호출은 정확히 한 번이다.

### 변이 검사

안전장치를 하나씩 일부러 망가뜨리고 테스트가 실패하는지 확인했다. 다섯 가지 모두 해당 테스트가 실패했다.

| 망가뜨린 것 | 실패한 테스트 |
|---|---|
| lease 조건 제거 | 5번 |
| 버전 조건 제거 | 7번 |
| 예산 행 잠금(`FOR UPDATE`) 제거 | 6번 (2회 중 2회) |
| 진행 중 시도 감지 제거 | 5번 |
| 제출 전 시도 기록 제거 | 1~5번 등 다수 |

### 실제 프로세스로 한 스모크 테스트

임시 DB에 API(포트 4013)와 워커를 별도 프로세스로 띄웠다.

- 광고·댄스: 생성 `DRAFT` → 실행 202 → `REVIEW_REQUIRED` (워커가 처리)
- API 프로세스를 재시작한 뒤 같은 프로젝트가 `REVIEW_REQUIRED`로 조회되고 렌더 ID가 남아 있다
- 발행 요청: `EXTERNAL_CALL_BLOCKED / PUBLISH_DISABLED`
- 다른 워크스페이스·잘못된 ID: 404
- DB: 작업 18, 시도 18(모두 SUCCEEDED), 미발행 outbox 0, 발행 작업 0, 남은 lease 0

## 4. 작업 중 찾아 고친 문제

- **대기 중인 실행을 다른 키로 한 번 더 시작할 수 있었다.** 실행 요청 직후에는 상태가 아직 `DRAFT`라서 두 번째 요청이 통과했고, 같은 프로젝트에 실행 흐름이 둘 생겼다. 인메모리 모드에도 있던 문제다. 이제 409를 돌려주며 두 모드 모두에 회귀 테스트를 넣었다.
- 이미 기록된 예약을 한도가 찬 상태에서 재전송하면 `BUDGET` 오류가 났다. 재전송은 아무 일도 하지 않도록 고쳤다.

## 5. 개발 원칙 확인

- 유료 API 호출, 외부 전환, SNS 공개 발행: 실행하지 않았다. 연결된 공급자는 Mock뿐이고 Publisher는 테스트용 기록 객체뿐이다. 승인 기록이 DB로 옮겨진 뒤에도 승인 없이는 호출 0회임을 테스트 3·11번이 확인한다.
- 모든 모델 호출은 여전히 `Engine.call` 한 곳을 지나고, 거기서 Provider Adapter와 Model Registry를 쓴다.
- LOCAL_ONLY / CLOUD_ONLY / HYBRID 규칙과 목적·형식·스타일의 독립 관리는 바뀌지 않았다.

## 6. 한계와 미검증

- 워크스페이스 기준 데이터를 노드마다 전부 다시 읽는다. 데이터가 적은 지금은 문제없지만 부하 측정은 하지 않았다.
- 씬·스토리보드·QA 보고서는 `projects.runtime_json`에 들어 있고 전용 테이블은 비어 있다.
- lease 연장(heartbeat)이 없다. 15분보다 긴 노드는 실제 모델을 붙이기 전에 처리해야 한다.
- 인증은 여전히 개발용 헤더다. DB 모드에서는 헤더 값이 UUID여야 한다.
- RLS와 애플리케이션 전용 DB 역할이 없다. 워크스페이스 격리는 애플리케이션 코드와 복합 FK에 의존한다.
- 제품·브랜드·권리 데이터를 등록하는 API가 없어서 데모 시드로만 넣을 수 있다(P1-PRODUCT-API).
- 에셋 바이트는 로컬 디렉터리(`ACS_ASSET_DIR`)에 있다. 객체 스토리지는 아직 없다.
- 워커가 여러 대일 때 outbox 중계가 같은 행을 중복 전송할 수 있다. BullMQ의 작업 ID로 중복이 걸러지며 테스트 12번에서 실패 0건이었지만, 장시간 부하에서는 확인하지 않았다.

## 7. 실행 방법

```bash
pnpm db:up && pnpm db:migrate        # PostgreSQL 17 + Redis, 마이그레이션 6개
pnpm test                            # 인메모리 143개
pnpm test:integration                # Postgres + BullMQ 14개 (.env의 DATABASE_URL 사용)

# API와 워커를 따로 띄우기 (.env에 ACS_STORE=prisma, ACS_QUEUE=bullmq, ACS_SEED_DEMO=true)
node --env-file=.env --import tsx apps/api/src/main.ts
node --env-file=.env --import tsx apps/worker/src/main.ts
pnpm exec tsx tests/pg/print-demo-requests.ts   # 데모 UUID가 들어간 요청 본문과 헤더 값 출력
```

## 8. 다음 단계 후보

1. P1-PRODUCT-API — 제품·브랜드·claim·캠페인·목적지 등록 API (시드 없이 데이터를 넣을 수 있게)
2. FFmpeg 실제 렌더러
3. 로컬 어댑터(ComfyUI·Ollama) + 폴링 큐와 lease 연장(P1-POLL)
4. P1-AUTH — 헤더 인증 제거
