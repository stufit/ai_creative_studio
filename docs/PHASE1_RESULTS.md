# Phase 1 구현 결과 및 검증

2026-12-11 · Node 22.23.2 · pnpm 10.31 · macOS (Apple Silicon) · PostgreSQL 17 / Redis 7.4 (compose.dev.yaml)

**요약** 공통 계약과 Provider 인터페이스 위에서 제품 광고(OWN_PRODUCT × MINIATURE/PRODUCT_SHOWCASE)와 댄스(ENTERTAINMENT × DANCE) 두 워크플로가 Mock Provider로 생성부터 사람 검수 대기까지 끝까지 돈다. 실제 모델 호출, 유료 API 호출, SNS 발행은 한 건도 하지 않았다. 생성물은 자리표시 데이터이며 실제 영상이 아니다.

## 1. 무엇을 만들었나

```
apps/api        NestJS REST (9 라우트)          apps/worker   BullMQ 어댑터
apps/web        Next.js 뼈대                    packages/db   Prisma 스키마 + 마이그레이션
packages/contracts   Zod 계약, 상태 머신, Provider 인터페이스, 승인 타입
packages/providers   레지스트리, 라우터, 외부 호출 가드, Mock Provider
packages/workflows   DAG 컴파일러, 지원 매트릭스
packages/compliance  권리/claim/목적지 게이트, 고지, 광고 하드 실패, 승인 바인딩
packages/quality     기술 검사, rubric          packages/render  잠금 합성, edit spec, Mock 렌더러
packages/commerce    MANUAL 어댑터, 지표 비율    packages/orchestrator  엔진, 예산, 서비스
```

TypeScript 약 3,400줄(테스트 포함). 설계 원본 파일은 수정하지 않았다.

## 2. 두 워크플로의 실제 동작

| | 제품 광고 | 댄스 |
|---|---|---|
| 요청 | `project.examples.json`의 `own_product` (HYBRID, 30초) | `entertainment_dance` (LOCAL_ONLY, 30초) |
| 실행 노드 | validate → rights → product_snapshot → claims → plan → storyboard → assets → audio → generate → composite → scene_qa → render → final_qa → ad_qa → approval | validate → rights → plan → storyboard → assets → motion → scene_qa → render → final_qa → approval |
| 건너뛴 노드 | motion | product_snapshot, claims, audio, generate, composite, ad_qa |
| Provider 호출 | SCRIPT 1, IMAGE_GENERATE 3, IMAGE_TO_VIDEO 3, TTS 1, QUALITY_CHECK 3 | SCRIPT 1, MOTION_TRANSFER 3(10초 × 3), QUALITY_CHECK 3 |
| 제품 처리 | 장면 4·5는 등록 원본을 잠금 합성, 원본 sha256 대조 | 해당 없음 |
| 고지 | AI_GENERATED, FICTIONAL_DEPICTION + CTA(목적지 고정) | AI_GENERATED |
| QA | 91점(기준 85), 하드 실패 0 | 85점(기준 80) |
| 종료 상태 | `REVIEW_REQUIRED` → 사람 승인 → `APPROVED` | 동일 |
| 클라우드 호출 | 0 (HYBRID 로컬 우선) | 0 (LOCAL_ONLY) |

점수는 mock이 돌려준 고정값이라 품질을 뜻하지 않는다. 흐름과 기준 적용만 검증한다.

## 3. 검증 결과

| 검사 | 명령 | 결과 |
|---|---|---|
| 설계 정적 검사 | `python3 validate_design.py` | PASS |
| 타입 검사 | `pnpm typecheck` | 오류 0 |
| 단위·E2E | `pnpm test` | 11개 파일 142건 통과, 1건 skip(Redis 필요) |
| Redis 통합 포함 | `pnpm test:integration` 포함 전체 | 12개 파일 143건 통과 |
| 웹 빌드 | `next build` | 성공 |
| API 실제 기동 | `tsx apps/api/src/main.ts` + curl | 광고·댄스 모두 202 → `REVIEW_REQUIRED`, `autoPublish=true` → 422 |
| DB 마이그레이션 | `prisma migrate deploy` → 실제 Postgres 17 | 마이그레이션 3건, 44 테이블, 트리거 7, 무결성 검사 22항목 통과 |
| 변이 검사 | 유료 호출 가드를 무력화 | 8건 실패(가드 테스트가 실제로 감지함), 원복 후 통과 |

테스트 구성: 계약 동등성 42, 상태 머신 4, provider 24, 워크플로 7, compliance 10, quality 3, commerce 2, 광고/댄스 E2E 3, 가드레일 E2E 33, v2.1 E2E 9, API 5, BullMQ 1.

API 스모크 테스트에서 결함 하나를 찾아 고쳤다. Idempotency-Key가 워크스페이스 단위로만 구분되어, 같은 키로 두 번째 프로젝트를 실행하면 첫 프로젝트의 결과를 돌려주고 실행되지 않았다. 키 범위를 프로젝트 단위로 바꾸고 회귀 테스트를 추가했다.

## 4. 개발 원칙별 확인

| 원칙 | 구현 | 증거(테스트) |
|---|---|---|
| 광고와 엔터테인먼트 동일 MVP | 같은 엔진·DAG·계약 | 두 E2E, A23 |
| 공통 스택 | NestJS API, BullMQ 워커, Prisma/Postgres 스키마, Next.js | API 테스트, BullMQ 통합, 마이그레이션 적용. **런타임 저장은 아직 인메모리** |
| 세 실행 모드 | 라우터 모드 필터. HYBRID의 클라우드 사용은 사유와 무관하게 외부 전환 | T01, CLOUD_ONLY E2E, HYBRID 로컬 실패·로컬 부재 각 3단계 |
| 목적·형식·스타일 독립 | 독립 필드 + 지원 매트릭스 | A01, A24 |
| 제품·브랜드·캠페인·일관성 | 스냅샷, claim 게이트, 잠금 합성 해시 | A08, A11, A12, A14 |
| Provider Adapter 경유 | `Engine.call()` 단일 경로 | 호출 수 검증 |
| 모델명·가격은 레지스트리 | 코드에 실제 모델명 없음, 49개 전부 비활성 | 레지스트리 테스트, A24 |
| 승인 없는 유료 호출 금지 | PAID_API_CALL + 배포 스위치 | 승인 없음/스위치 꺼짐/금액 초과 각각 호출 0 |
| 승인 없는 외부 전환 금지 | allowCloudFallback + EXTERNAL_FALLBACK | fallback 3단계 테스트 |
| 승인 없는 공개 발행 금지 | 렌더 승인 + PUBLIC_PUBLISH + preflight, Phase 1은 발행기 미등록 | 발행 테스트 5건 |

## 4.1 계약 v2.1 추가분 (2026-12-11)

- **음원**: `audioAssetId`가 있으면 댄스 장면은 `LICENSED_AUDIO`, 편집 명세에 음원 해시가 들어가고 승인에 묶인다. 음원 권리가 미승인·만료이거나 자산 종류가 오디오가 아니면 `BLOCKED_RIGHTS`. 승인 후 음원 파일이 바뀌면 발행이 거부된다.
- **STATIC_MOTION**: 20초 제품 소개 광고가 이미지·영상 생성 호출 0건으로 완성된다(대본 1, 내레이션 1). 5개 장면 모두 등록 원본 해시와 일치.
- **길이**: 5·12·60초에서 광고와 댄스가 끝까지 돈다. 4초·61초는 422.
- **HYBRID**: 로컬 모델이 없는 기능도 승인 없이는 클라우드로 가지 않는다.

## 5. 한계와 미검증

- **저장소가 인메모리다.** 재시작하면 상태가 사라지고 API·워커 분리 실행이 안 된다. DB 스키마는 검증됐지만 런타임과 연결되지 않았다. Prisma 클라이언트로 쿼리를 실행해 본 적도 없다.
- **미디어가 가짜다.** 렌더러는 edit spec에서 계산한 probe를 돌려줄 뿐 MP4를 만들지 않는다. A26(ffprobe·전체 decode), 제품 픽셀 보존은 검증되지 않았다.
- **실제 어댑터가 없다.** ComfyUI·Ollama·fal 등은 인터페이스만 맞춰 두었다. Mac 메모리 압력, 생성 시간, 실제 가격은 전혀 측정하지 않았다.
- **인증이 임시다.** `x-user-id`/`x-workspace-id` 헤더를 그대로 믿는다. 외부에 노출하면 안 된다(기본 바인딩 127.0.0.1).
- 가짜 후기 탐지는 정규식 몇 개다. 놓칠 수 있으므로 통과가 안전을 뜻하지 않는다.
- 동시성 보장(예산, GPU 세마포어)은 단일 프로세스 안에서만 성립한다.
- 미구현: 다중 시안, 고객 승인, 제휴/offer 흐름, 정산 import, 예약 발행, webhook, 업로드/SSRF 방어, 일·월 예산, 드라마·UGC 등 나머지 형식, 관리자 화면.
- DB: 트리거 7개 중 3개 테이블만 개별 시험했다. RLS와 앱 전용 DB role이 없다.

## 6. 실행 방법

```bash
pnpm install
pnpm test                 # Redis 없이
pnpm db:up                # .env에 POSTGRES_PASSWORD 설정 후
pnpm db:migrate
pnpm test:integration     # 실제 Redis로 BullMQ 경로
pnpm dev:api              # http://127.0.0.1:4000, mock + demo fixture
pnpm dev:web              # http://127.0.0.1:3100
```

로컬에 compose의 Postgres(127.0.0.1:5432)·Redis(127.0.0.1:6379) 컨테이너가 떠 있는 상태다. `.env`는 gitignore 대상이다.

## 7. 다음 단계 진입 전 결정 필요

`docs/DESIGN_REVIEW.md` §3의 4건(HYBRID 해석, 댄스 음원, 짧은 클립 경로, STATIC_MOTION)과, 다음 단계 범위. 권장 순서는 P1-DB-REPO → P1-RENDER-FFMPEG → P1-LOCAL-ADAPTERS다(`docs/IMPLEMENTATION_TASKS.md`).
