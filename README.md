# AI Creative Studio

AI로 숏폼 영상(9:16, 5~60초)을 만드는 제작 시스템이다. **광고·커머스**와 **엔터테인먼트**를 하나의 파이프라인에서 다룬다. 요청을 받으면 대본 → 이미지·영상·음성 생성 → 품질 검사 → 편집 → 광고 심사 → 사람의 검수까지 진행하고, 승인된 영상만 별도 요청으로 발행한다.

> **현재 상태 (2026-12-11, Phase 2)**
> 파이프라인 전체가 **Mock Provider**로 end-to-end 동작하고, 상태는 PostgreSQL 17에 저장된다.
> 실제 AI 모델, 유료 API, SNS 발행은 **연결되어 있지 않다.** 지금 만들어지는 영상은 실제 파일이 아니라 자리표시 결과물이다.

**v2.1 설계 (2026-12-12)**는 광고·커머스와 엔터테인먼트를 같은 MVP로 개발한다. M1 Max 64GB에서 LTX 2.5 Distilled MLX의 일반 영상, Wan Animate의 모션 전이·인물 교체, Qwen3-TTS의 음성을 우선 검증한다. 상용 이미지는 Nano Banana 3, 로컬 이미지는 FLUX.2 Klein 4B가 비교 출발점이다. 실행 프로필·품질·원가·라이선스 승격 기준은 [기술 설계서](AI_CREATIVE_STUDIO_ARCHITECTURE.md)에 정리했다.

## 목차

1. [핵심 원칙](#1-핵심-원칙)
2. [무엇이 되고 무엇이 안 되는가](#2-무엇이-되고-무엇이-안-되는가)
3. [빠른 시작](#3-빠른-시작)
4. [동작 방식](#4-동작-방식)
5. [저장소 구조](#5-저장소-구조)
6. [API](#6-api)
7. [환경 변수](#7-환경-변수)
8. [데이터베이스](#8-데이터베이스)
9. [테스트와 검증](#9-테스트와-검증)
10. [문서 안내](#10-문서-안내)
11. [로드맵](#11-로드맵)

## 1. 핵심 원칙

| 원칙 | 구현 |
|---|---|
| 광고·커머스와 엔터테인먼트를 같은 MVP에 포함 | 하나의 프로젝트 계약과 하나의 워크플로 템플릿. 조건에 따라 노드가 켜지고 꺼진다 |
| 공통 스택 | NestJS(API) · BullMQ(큐) · PostgreSQL 17 · Next.js(웹) |
| 실행 모드 3종 | `LOCAL_ONLY` · `CLOUD_ONLY` · `HYBRID` |
| 목적·형식·스타일을 독립 관리 | `purpose` × `format` × `style`을 따로 고르고, 실행 가능한 조합은 지원 매트릭스가 판정한다 |
| 제품·브랜드·캠페인·제품 일관성 검증 | 제품 원본 이미지를 바이트 그대로 합성하고 해시로 대조한다. 승인된 문구(claim)만 말한다 |
| 모든 AI 모델은 Provider Adapter로 호출 | 모델을 부르는 코드 경로는 `Engine.call` 하나뿐이다 |
| 모델명과 가격은 Model Registry에서 관리 | 코드에는 실제 모델명이 없다. 레지스트리 키로만 가리킨다 |
| **관리자 승인 없이 유료 API 호출, 외부 전환, SNS 공개 발행을 하지 않는다** | 세 가지 모두 OWNER가 남긴 허가 기록이 DB에 있어야 실행된다 |

### 관리자 승인이 필요한 세 가지

| 행위 | 필요한 허가 | 추가 조건 |
|---|---|---|
| 유료 모델 호출 | `PAID_API_CALL` (한도 금액 포함) | 배포 스위치 `ACS_ALLOW_PAID_PROVIDERS=true`, 프로젝트 예산 한도 이내 |
| HYBRID에서 클라우드 모델 사용 | `EXTERNAL_FALLBACK` | 프로젝트에 `allowCloudFallback=true` |
| SNS 공개 발행 | `PUBLIC_PUBLISH` | 유효한 검수 승인이 있고, 승인 이후 영상·문구·근거 데이터가 바뀌지 않았을 것 |

`HYBRID`는 "로컬 우선"이다. 로컬 모델이 실패했든 처음부터 로컬 모델이 없든, 클라우드 모델을 쓰는 순간 외부 전환으로 보고 위 허가를 요구한다. 처음부터 클라우드를 쓰려면 `CLOUD_ONLY`로 만든다.

## 2. 무엇이 되고 무엇이 안 되는가

**된다**

- 프로젝트 생성·실행·조회·비용 조회·씬 재생성·검수 승인·관리자 허가 API
- 제품 광고(`OWN_PRODUCT` × `PRODUCT_SHOWCASE` / `MINIATURE`)와 댄스(`ENTERTAINMENT` × `DANCE`) 워크플로 전 구간
- 권리·claim·목적지·가격·예산·승인 게이트와 상태 기계
- PostgreSQL 저장, API와 워커의 프로세스 분리, 재시작 후 이어서 진행
- 예산 한도의 동시성 보장, 중복 호출 방지, 호출 도중 중단 시 자동 재제출 금지
- `ACS_LOCAL_INFERENCE_URL`로 로컬 추론 워커 연결. 프로필은 smoke PASS 또는 명시적 allowlist를 통해 활성화
- `ACS_RENDERER=ffmpeg`로 실제 MP4 렌더링. DAG를 실행하는 프로세스에 설정하고 실제 추론 에셋과 PNG 합성을 사용한다. 기본 출력은 `$ACS_LOCAL_HOME/renders`
- 자동 쇼츠·광고의 피사체, 움직임, 물 반사와 배경 연속성을 검수하고 실패 장면만 재생성한다. [장면 품질과 부분 재생성](docs/SCENE_QUALITY.md)
- 주제 인박스의 승인에서 공개 출처, 대본, 장면 이미지, 로컬 영상·음성, 웹 검수까지 이어간다. [쇼츠 제작과 Flow 웹 연동](docs/SHORTS_PRODUCTION.md)

**안 된다 (아직 만들지 않았다)**

- SNS 발행 — 발행기가 연결되어 있지 않아 요청하면 `PUBLISH_DISABLED`로 거절된다
- 로그인 — 개발용 헤더(`x-user-id`, `x-workspace-id`)로 사용자를 구분한다. **공유 환경에 배포하면 안 된다**
- 제품·브랜드·권리 등록 API — 데이터는 데모 시드로만 넣을 수 있다
- 지원 매트릭스 밖의 조합(제휴·고객사 광고, 드라마 등)은 `BLOCKED_UNSUPPORTED`로 멈춘다
- 웹 화면은 뼈대뿐이다

## 3. 빠른 시작

필요한 것: Node.js 22 이상, pnpm 10, Docker(PostgreSQL·Redis용), Python 3(설계 검사용, 선택).

### 3.1 설치하고 테스트만 돌리기 (DB 불필요)

```bash
pnpm install
pnpm test          # 인메모리 테스트 143개
```

### 3.2 가장 간단한 실행 — 인메모리, 프로세스 하나

DB 없이 API 하나만 띄운다. 상태는 메모리에 있고 재시작하면 사라진다.

```bash
pnpm dev:api       # http://127.0.0.1:4000
```

```bash
H=(-H 'x-user-id: user_operator' -H 'x-workspace-id: ws_demo' -H 'content-type: application/json')

# 1) 설계 예제로 제품 광고 프로젝트 생성
ID=$(node -e 'console.log(JSON.stringify(require("./project.examples.json").own_product))' \
  | curl -s -X POST http://127.0.0.1:4000/v1/projects "${H[@]}" --data @- \
  | node -pe 'JSON.parse(require("fs").readFileSync(0)).id')

# 2) 실행 (Idempotency-Key 필수)
curl -s -X POST http://127.0.0.1:4000/v1/projects/$ID/run "${H[@]}" -H 'Idempotency-Key: demo-1'

# 3) 결과 조회 → state: REVIEW_REQUIRED
curl -s http://127.0.0.1:4000/v1/projects/$ID "${H[@]}"
```

### 3.3 PostgreSQL + 워커 분리 실행

```bash
cp .env.example .env
# .env에서 POSTGRES_PASSWORD를 정하고, DATABASE_URL에는 그 비밀번호를 직접 적는다
# (Node의 --env-file은 ${POSTGRES_PASSWORD} 치환을 하지 않는다)
# 5432·6379가 이미 쓰이고 있으면 POSTGRES_PORT·REDIS_PORT를 바꾸고 DATABASE_URL·REDIS_URL의 포트도 같이 바꾼다

pnpm db:up         # PostgreSQL 17 + Redis 7.4 (127.0.0.1에만 열린다)
pnpm db:generate   # Prisma Client 생성 (pnpm은 설치 시 prisma postinstall을 실행하지 않는다)
pnpm db:migrate    # 마이그레이션 6개 적용

# 터미널 1 — API (요청을 받아 큐에 넣기만 한다)
node --env-file=.env --import tsx apps/api/src/main.ts
# 터미널 2 — 워커 (노드를 실제로 실행한다)
node --env-file=.env --import tsx apps/worker/src/main.ts
```

DB 모드에서는 모든 ID가 UUID다. 설계 예제의 읽기 쉬운 ID(`pv_demo` 등)를 데모 시드의 UUID로 바꾼 요청 본문과 헤더 값은 아래 명령이 출력한다.

```bash
pnpm exec tsx tests/pg/print-demo-requests.ts
```

`GET /v1/health`의 `store` 값으로 지금 어떤 저장소로 떠 있는지 확인할 수 있다(`postgresql` 또는 `in-memory`).

### 3.4 웹 + 로컬 모델로 한 번에 띄우기 (개발용)

```bash
scripts/dev-local.sh local   # 로컬 추론 워커(MLX) + API + 워커 + 웹(127.0.0.1:3100)
scripts/dev-local.sh mock    # 모델 없이 모의 공급자로
```

- PostgreSQL·Redis는 띄우거나 끄지 않는다. 포트가 닫혀 있으면 안내만 하고 멈춘다(`pnpm db:up`은 직접 실행).
- `local`은 `ACS_INFERENCE=local`을 설정한다. 루프백 URL만 허용하고, 토큰은 `$ACS_LOCAL_HOME/run/dev-inference-token`(0600)에 만든다. 다른 러너·추론 워커 프로세스가 이미 있으면 시작하지 않는다.
- 로그는 `.data/dev-logs/*.log`에 남는다. Ctrl-C를 누르면 이 스크립트가 띄운 PID만 종료한다.
- 웹 상단 배지(`실행: 로컬 모델(MLX)`)와 `GET /v1/health`의 `inference`로 모드, 렌더러, 워커 연결, 프로필을 확인한다. 제작 보드의 로컬 GPU 큐는 실행 중 노드, 워커 진행률, 메모리 압력, 스왑을 보여 준다.

## 4. 동작 방식

### 4.1 영상 한 편의 흐름

```mermaid
flowchart LR
  A[프로젝트 생성<br/>DRAFT] --> B[검증·권리·제품·claim<br/>VALIDATING]
  B --> C[계획·대본<br/>READY]
  C --> D[이미지·영상·음성 생성<br/>GENERATING]
  D --> E[씬 품질 검사<br/>QUALITY_CHECK]
  E --> F[편집<br/>RENDERING]
  F --> G[최종 QA · 광고 심사]
  G --> H[사람의 검수<br/>REVIEW_REQUIRED]
  H -->|승인| I[APPROVED]
  I -->|관리자 발행 허가 + 별도 요청| J[PUBLISHED]
  B -.문제 발견.-> X[BLOCKED_*]
  D -.호출 결과 불명.-> Y[SUBMIT_UNKNOWN]
```

- 실행은 `REVIEW_REQUIRED`에서 **반드시 멈춘다.** 자동 발행은 계약 단계에서 거부된다(`autoPublish=true` → 422).
- `BLOCKED_*`는 원인을 고친 뒤 다시 실행하면 이어서 진행한다.
- `SUBMIT_UNKNOWN`은 공급자가 요청을 받았는지 알 수 없는 상태다. 유료 호출이 중복될 수 있으므로 자동으로 재제출하지 않고 운영자가 확인한다.

### 4.2 구성 요소

```mermaid
flowchart TB
  Web[Next.js 웹] --> API[NestJS API]
  API -->|상태 변경 + outbox<br/>한 트랜잭션| PG[(PostgreSQL 17)]
  API -->|작업 전달| Q[[BullMQ / Redis]]
  Q --> W[워커]
  W --> ENG[오케스트레이터 엔진<br/>DAG 노드 1개 = 작업 1개]
  ENG --> PG
  ENG --> RT[라우터 + 승인 가드]
  RT --> REG[Model Registry]
  RT --> PA[Provider Adapter]
  PA --> L[로컬 모델]
  PA --> C[클라우드 API]
```

- **워크플로**는 `workflow-template.example.json`에서 DAG로 컴파일된다. 큐 작업 하나가 노드 하나를 실행한다.
- **상태는 PostgreSQL이 기준**이다. Redis는 작업 전달만 한다. "다음 노드를 실행하라"는 메시지는 상태 변경과 같은 트랜잭션에 저장한 뒤 큐로 보낸다(outbox).
- **예산**은 호출 전에 예상액을 예약하고, 끝나면 실제 금액으로 확정한다. 예약은 프로젝트 행을 잠근 채 처리하므로 여러 워커가 동시에 실행해도 한도를 넘지 않는다.
- **제품 일관성**: 제품이 나오는 씬은 AI가 제품을 다시 그리지 않는다. 등록된 원본 이미지를 그대로 합성하고, 광고 심사가 원본 해시와 대조한다.
- **승인 바인딩**: 검수 승인은 영상 파일, 편집 지시서, 자막 문구, CTA 목적지, 게시 채널, 근거 데이터, 표시 문구, 정책 버전을 하나의 해시로 묶는다. 하나라도 바뀌면 승인이 무효가 된다.

## 5. 저장소 구조

pnpm 워크스페이스 모노레포다. 패키지는 빌드 없이 소스(`src/index.ts`)를 직접 참조하고 `tsx`로 실행한다.

```
apps/
  api/            NestJS API (프로젝트·승인·허가·발행 라우트)
  worker/         BullMQ 워커
  web/            Next.js 웹 (뼈대)
packages/
  contracts/      프로젝트·대본·제품 계약(Zod), 상태 기계, Provider 인터페이스, 오류 코드, 해시
  providers/      Model Registry, 라우터, 외부 호출 가드, Mock Provider
  workflows/      워크플로 템플릿 → DAG 컴파일, 지원 매트릭스
  compliance/     권리·claim·목적지·가격 검사, 표시 의무, 광고 심사, 승인 바인딩 해시
  quality/        기술 검사, 모션·광고 평가 기준
  render/         편집 지시서, 고정 합성 매니페스트, Mock 렌더러
  commerce/       수동 커머스 입력, 성과 지표 계산
  orchestrator/   엔진, Studio(유스케이스), 예산, 큐·저장소 포트, 인메모리 구현
  persistence/    PostgreSQL 저장소(Prisma), 에셋 저장, 데모 시드
  db/             Prisma 스키마, 마이그레이션, 테이블 설명 원본과 문서 생성기
tests/
  e2e/            인메모리 end-to-end 테스트
  pg/             PostgreSQL·BullMQ 통합 테스트
docs/             구현 문서 (결과, ADR, DB 설계서, 작업 목록)
infra/db/         DB 무결성 검사 SQL
(루트)            설계 패키지 — 아키텍처·광고 설계서, JSON Schema, 예제, 레지스트리, 인수 테스트
```

의존 방향은 한쪽이다: `contracts` ← 도메인 패키지들 ← `orchestrator` ← `persistence` ← `apps`. `orchestrator`는 Prisma를 모른다.

## 6. API

모든 경로는 `/v1` 아래에 있다. 인증은 개발용 헤더 두 개다: `x-user-id`, `x-workspace-id`.

| 메서드·경로 | 설명 | 권한 |
|---|---|---|
| `GET /health` | 상태와 저장소 종류 | — |
| `POST /projects` | 프로젝트 생성. 실행하지는 않는다 | OPERATOR 이상 |
| `GET /projects/:id` | 상태, 노드별 진행, 씬, QA·심사 결과 | 구성원 |
| `POST /projects/:id/run` | 실행 시작. `Idempotency-Key` 헤더 필수. 202 | OPERATOR 이상 |
| `GET /projects/:id/costs` | 한도, 사용액, 확정액 | 구성원 |
| `POST /projects/:id/scenes/:sceneId/regenerate` | 씬 하나만 다시 생성. 기존 승인은 철회된다 | OPERATOR 이상 |
| `POST /projects/:id/renders/:renderId/approve` | 검수 승인. 본문 `{channelIds}` | OPERATOR 이상 |
| `POST /projects/:id/authorizations` | 관리자 허가. 본문 `{kind, maxAmountKrw?, expiresAt?}` | **OWNER만** |
| `POST /projects/:id/publish` | 발행 요청. 현재는 항상 `PUBLISH_DISABLED` | OPERATOR 이상 |

오류 응답은 `{code, reason, message, issues}` 형식이다.

| code | HTTP | 뜻 |
|---|---|---|
| `VALIDATION` · `UNSUPPORTED` | 422 | 요청이 계약에 맞지 않는다 |
| `NOT_FOUND` | 404 | 없거나, 다른 워크스페이스의 것이다(둘을 구분해 주지 않는다) |
| `FORBIDDEN` | 403 | 역할이 부족하다 |
| `CONFLICT` · `INVALID_TRANSITION` | 409 | 현재 상태에서 할 수 없거나, 다른 요청과 충돌했다 |
| `APPROVAL_REQUIRED` · `EXTERNAL_CALL_BLOCKED` | 409 | 승인·허가가 없다 |
| `BUDGET` | 429 | 예산 한도를 넘는다 |
| `DEPENDENCY` | 503 | 외부 의존성 문제 |

요청 본문 형식은 `project.schema.json`, 예시는 `project.examples.json`에 있다.

## 7. 환경 변수

`.env.example`을 `.env`로 복사해서 쓴다. `.env`는 커밋하지 않는다.

| 변수 | 기본 | 설명 |
|---|---|---|
| `POSTGRES_PASSWORD` | — | compose의 PostgreSQL 비밀번호 |
| `POSTGRES_PORT` · `REDIS_PORT` | `5432` · `6379` | compose가 호스트에 여는 포트. 바꾸면 아래 URL의 포트도 맞춘다 |
| `DATABASE_URL` | — | PostgreSQL 연결 문자열. 비밀번호를 직접 적는다 |
| `REDIS_URL` | `redis://127.0.0.1:6379` | BullMQ용 Redis |
| `API_PORT` · `API_HOST` | `4000` · `127.0.0.1` | API 바인딩. 기본은 로컬 전용 |
| `ACS_STORE` | (없음 = 인메모리) | `prisma`면 PostgreSQL에 저장 |
| `ACS_QUEUE` | (없음 = API가 직접 실행) | `bullmq`면 API는 큐에 넣기만 하고 워커가 실행. `ACS_STORE=prisma`일 때만 적용 |
| `ACS_QUEUE_NAME` | `acs-orchestrate` | 큐 이름 |
| `ACS_ASSET_DIR` | `.data/assets` | 에셋 파일을 두는 로컬 디렉터리 |
| `ACS_SEED_DEMO` | `false` | `true`면 가상의 데모 데이터를 한 번 넣는다 |
| `ACS_ALLOW_MOCK_PROVIDERS` | `false` | `true`여야 Mock Provider가 등록된다 |
| `ACS_ALLOW_PAID_PROVIDERS` | `false` | 유료 모델의 배포 단위 차단 스위치. 지금은 유료 어댑터가 없어 켜도 호출되지 않는다 |
| `ACS_MODEL_REGISTRY` · `ACS_WORKFLOW_TEMPLATE` | 루트의 예제 파일 | 레지스트리·템플릿 파일 경로 |
| `FAL_KEY` 등 공급자 키 | 비어 있음 | 실제 어댑터를 붙이기 전까지 비워 둔다 |

`pnpm dev:api`와 `pnpm dev:worker`는 `.env`를 읽지 않고 인메모리 + Mock + 데모 시드로 뜬다.

## 8. 데이터베이스

- PostgreSQL 17, 테이블 44개. 모든 업무 테이블은 `workspace_id`를 갖고 외래 키도 워크스페이스를 포함한 복합 키라서, 다른 워크스페이스의 행은 DB 수준에서 참조할 수 없다.
- 비용 원장, 감사 로그, 제품·브랜드 버전 등은 트리거로 수정·삭제가 막혀 있다.
- **테이블과 컬럼 설명은 [`docs/DB_SCHEMA.md`](docs/DB_SCHEMA.md)에 있다.** 같은 설명이 `COMMENT ON`으로 DB에 들어 있어 DataGrip 같은 도구에서도 보인다.

```bash
pnpm db:up                             # PostgreSQL + Redis 컨테이너
pnpm db:migrate                        # 마이그레이션 적용
pnpm --filter @acs/db migrate:status   # 적용 상태
pnpm --filter @acs/db drift:check      # 스키마와 DB의 차이
pnpm --filter @acs/db docs:check       # DB 주석이 설명 원본과 일치하는지
```

스키마를 바꾸면 설명도 함께 고쳐야 한다. 절차는 `docs/DB_MIGRATION_PLAN.md` 10절에 있다. 설명이 빠진 컬럼이 있으면 통합 테스트가 실패한다.

## 9. 테스트와 검증

| 명령 | 내용 | 필요한 것 |
|---|---|---|
| `pnpm test` | 인메모리 테스트 143개 (계약, 라우팅, 게이트, 광고·댄스 E2E, API) | 없음 |
| `pnpm test:db` | PostgreSQL 통합 테스트 | `.env`, PostgreSQL |
| `pnpm test:integration` | PostgreSQL + BullMQ 통합 테스트 15개 | `.env`, PostgreSQL, Redis |
| `pnpm typecheck` | 전체 타입 검사 | 없음 |
| `pnpm validate:design` | 설계 패키지 정적 검사 (스키마·예제·DAG·레지스트리) | Python 3, `pip install jsonschema` |

PostgreSQL 테스트는 실행할 때마다 임시 데이터베이스를 만들어 실제 마이그레이션을 적용하고 끝나면 지운다. 개발 DB의 데이터는 건드리지 않는다.

통합 테스트가 확인하는 것: 광고·댄스 전 구간, 프로세스 재시작 후 이어서 진행, 호출 도중 중단 시 `SUBMIT_UNKNOWN`, 동시 예약에서 예산 한도 유지, 버전 충돌, 멱등 실행, 워크스페이스 격리, 승인 철회, 관리자 허가 없이는 유료 호출 0회, API 1개 + 워커 2개 구성. 자세한 결과는 `docs/PHASE2_RESULTS.md`에 있다.

## 10. 문서 안내

**구현 문서 (`docs/`)**

| 문서 | 내용 |
|---|---|
| `PHASE1_RESULTS.md` · `PHASE2_RESULTS.md` | 단계별로 만든 것, 검증 결과, 한계 |
| `DB_SCHEMA.md` | 테이블·컬럼·enum 설명 |
| `DB_MIGRATION_PLAN.md` | 마이그레이션 구성, 제약, 검증, 스키마 변경 절차 |
| `IMPLEMENTATION_TASKS.md` | 작업 목록과 인수 테스트 추적 |
| `PLATFORM_WEB_DESIGN.md` · `HUMAN_SCENE_FEEDBACK.md` · `design/wireframes/` | 운영 웹 기획·화면 명세·와이어프레임, 사람 장면 피드백 규칙 |
| `DESIGN_REVIEW.md` | 설계서 검토에서 찾은 모순 25건과 결정 |
| `adr/0001`~`0013` | 설계 결정 기록 (스택, 실행 모드, 승인 게이트, 예산, 저장소 등) |

**설계 패키지 (루트) — 구현의 기준 문서**

1. `AI_CREATIVE_STUDIO_ARCHITECTURE.md` — 공통 시스템, 로컬 실행, 상용 API, DB·큐·편집·게시
2. `COMMERCE_ADVERTISING_DESIGN.md` — 자사·제휴·고객사 광고, 제품 보존, claim, 구매 경로, 캠페인, 정책
3. `project.schema.json` · `script.schema.json` · `product.schema.json`과 예제 — API 계약. 예제는 가상의 데이터이며 실제 상품 승인 자료가 아니다
4. `workflow-template.example.json` — 현행 Mock 호환 DAG와 새 `design` 분기
5. `model-registry.example.json` · [모델 검토](MODEL_REVIEW_2026-12-11.md) · `model-pricing.csv` — 기존 런타임 호환 스냅샷과 v2.1 실행 프로필. 모든 실제 모델은 비활성
6. `ACCEPTANCE_TESTS.md` · `CHANGELOG.md` · `validate_design.py` — 인수 테스트 계획, 변경 이력, 정적 검사
7. `benchmark_template.csv` · `ad-benchmark-template.csv` · `video-benchmark-template.csv` — 공통·광고·영상 벤치마크 양식
8. [로컬 추론 설계](LOCAL_INFERENCE_DESIGN.md) · [macOS 설치](LOCAL_MODEL_INSTALLATION.md) — 로컬 Worker의 역할, GPU 동시성, 등록·생성·조회·취소 계약
9. [벤치마크 계획](LTX_WAN_BENCHMARK_PLAN.md) · [제작 원가](PRODUCTION_COST_MODEL.md) · [라이선스 검토](MODEL_LICENSE_REVIEW.md) — 초기 도입 판단과 계정·권리 검토

계약 버전은 v2.1이다(2.0 요청도 받는다). 새 장면별 실행 정책과 추론 계약은 설계 overlay이며 현재 프로젝트 요청/대본 형식에 바로 전송하지 않는다. `execution-profile.example.json`과 `local-worker.schema.json`에서 예시와 스키마를 볼 수 있다. v1.1의 `engine` 필드는 `purpose`/`format`으로 바뀌었고, 기존 데이터를 옮기는 코드는 없다.

## 11. 로드맵

초기 2주는 Track A~D의 검증을 병행한다. 4주차까지 제품 광고 30초, 드라마·댄스/교체, 고정 음성 UGC의 품질·시간·원가를 비교한다. 이후 8주 MVP 범위는 벤치마크 결과와 권리 확보 여부에 맞춰 결정한다.

| 트랙 | 첫 검증 |
|---|---|
| A 공통 인프라 | Local Inference Worker와 Registry, Provider Adapter, FFmpeg 실제 렌더, 권한·상품 등록 |
| B 제품 광고 | 제품/claim/제품 에셋 등록, Nano Banana·LTX·Qwen3-TTS 비교 및 30초 LOCKED_COMPOSITE |
| C 모션·엔터테인먼트 | Wan Animate MOVE/MIX, LTX Motion Transfer/Kling 비교, 드라마 일반 영상 |
| D AI UGC | 고정 캐릭터·음성, Qwen3-TTS, LTX A2V와 립싱크·광고 고지 |

실제 클라우드·유료 모델 사용과 SNS 발행은 승인 게이트를 통과한 뒤 연결한다. [8주 계획](AI_CREATIVE_STUDIO_ARCHITECTURE.md#15-mvp-병렬-개발-로드맵완료-기준).
