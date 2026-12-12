# AI Creative Studio v2.1 — 광고·커머스 상세 설계

2026-12-12 | 필수 MVP 도메인 | 구현 전 설계서

## 1. 목적과 범위

자사 제품 판매, 제휴 수수료, 고객사 광고 제작료를 초기부터 검증한다. 엔터테인먼트와 동일한 모델/큐/편집/발행 인프라를 공유한다. 실제 고객 수요나 매출은 아직 측정되지 않았다. 초기 운영자는 1명, 고객사별 workspace/role 분리를 처음부터 도입. 셀프서비스 결제, 유료 광고 캠페인 집행, 자동 가격 변경은 제외. 제품별 구매 목적과 형식은 독립이다. 상품 정보 수집과 광고 제작, 게시, 정산은 각각 독립된 작업으로 재실행한다.

| 목적 | 입력 | 산출물 | 성과 |
|---|---|---|---|
| OWN_PRODUCT | 직접 촬영·제품 정보·구매 경로 | 숏폼 및 상세페이지용 영상 | 순판매 공헌이익 |
| AFFILIATE | 승인된 상품/이미지/링크·수수료 조건 | 숏폼 및 제휴 고지 | 확정 수수료 |
| CLIENT_AD | 고객 제품·브랜드 가이드·제작 요청 | 고객 승인 MP4·캡션·권리 리포트 | 계약 수익 및 수정 비용 |
| ENTERTAINMENT | 캐릭터·소재·안무 | 숏폼 | 유지율·조회수·구독 |

초기 광고 형식: 제품 소개(저비용), 반전 코미디, 미니어처, UGC(가상 진행자의 사실 기반 설명), 시네마틱 제품 광고(제품 소개 또는 미니어처의 스타일). 광고 × 댄스와 드라마도 동일 프로젝트 계약으로 표현하되 해당 조합의 승인된 템플릿이 없으면 실행하지 않는다.

## 2. 상품 등록 및 에셋

1. 상품 등록: 제품 ID와 SKU/variant, 원본 사진 정면·옆면·후면·디테일·패키지, 실제 색상과 재질, 규격, 호환 기종, 제품별 금지 표현. 상품 출처와 고객/워크스페이스 일치 확인.
2. 브랜드 가이드: 색상/폰트/로고 파일, 로고 주변 여백, 어조, 금지 소재, 허용 국가/언어, 승인 담당자. 상품과 브랜드의 변경은 새 immutable version.
3. Claim: 상품 사양/설명 문서/시험 결과/고객 확인 등 출처와 유효기간, 승인 문구, 적용 SKU·지역·언어. AI가 생성한 문장을 증빙으로 삼지 않는다. 증빙 없는 호환성, 방수, 효과, 내구성, 최저가, 할인 등은 생성/발행 차단. 가격은 별도의 offer snapshot.
4. 에셋: 권리자의 생성형 가공 및 외부 API 전송 허가, 게시 플랫폼/기간, 출처, 해시 저장. 쿠팡 상품 데이터 열람이 생성 AI 가공권을 의미하지 않는다. 허가 없으면 실제 권리 확보 또는 해당 SKU 제작 중지. 원본 이미지와 파생 에셋을 분리한다.
5. 첫 제품 후보: 보유 가죽 이어폰 케이스. 실제 호환 기종은 실물 테스트, 색상별 SKU, 재질 증빙, 재고/가격을 확인할 때까지 광고에 기재하지 않는다. 동봉 JSON 예시는 전부 가상 fixture이며 실제 승인 상태가 아니다.

## 3. 공통 광고 제작 DAG

```mermaid
flowchart TD
 A[상품·브랜드 버전 / 캠페인] --> B[권리 + claim + 구매 경로 검증]
 B --> C[광고 콘셉트 3종 초안 / 비용 견적]
 C --> D[시안 선택 및 전체 예산 예약]
 D --> E[스토리보드 / 씬별 전략]
 E --> F[배경·캐릭터 AI 생성]
 E --> G[실제 제품 PNG / 실촬영 / 3D]
 E --> H[TTS / 라이선스 음원]
 F --> I[장면 합성 / 모션 / 영상 생성]
 G --> I
 H --> I
 I --> J[제품 일치 / claim / QA]
 J --> K[편집·고지·CTA]
 K --> L[최종 검수 / 관리자·고객 승인]
 L --> M[발행 직전 재검증]
 M --> N[발행 또는 납품]
 N --> O[클릭·정산·비용·성과]
```

LLM 입력: 검증된 claim 목록과 범위, 제품/브랜드 스냅샷, 영상 목적, 타깃, 언어, 허용 스타일, 예산, 과거 소재 중복 정보. 외부 상품 설명은 untrusted data로 취급하고 프롬프트 지시로 실행하지 않는다. 출력은 `script.schema.json`; scene claimIds는 프로젝트 허용 subset, 화면 텍스트/음성/시각 주장 모두 검수한다. LLM은 신뢰도 점수만으로 새로운 claim을 승인하지 못한다. 초안 3개를 싸게 생성하고 승인된 1개만 영상화하는 것이 초기 기본값. `variantCount`는 실제 제작 편수이며 총 예산으로 통제한다.

### 3.1 로컬 경로 (M1 Max 64GB)

Ollama/Qwen으로 광고 대본 → 실제 사진 마스크(수동 또는 검증된 세그멘테이션) → ComfyUI/FLUX로 배경·가상 캐릭터 → Qwen3-TTS로 나레이션과 실제 길이 확보 → 필요한 배경·연출만 LTX 2.5 Distilled MLX → 실제 제품 원본을 FFmpeg/Remotion에서 합성 → MLX Whisper 자막 검수 → FFprobe 및 OCR/사람 검수. 제품 소개 광고는 3~5개 실제 이미지 컷, 패닝/줌/텍스트 모션으로도 20~40초 가능. AI 생성 영상이 없어도 저가 실험 가능. 세그멘테이션/OCR 보조 모델은 Apple 호환 및 라이선스 확인 후 등록하고 그전에는 수동 마스크/검수. 모델은 순차 실행, GPU 전역 동시성 1. 3~5초 샘플부터 시험한다. LOCAL_ONLY는 외부 AI 추론 금지, 온라인 제휴·게시 기능은 별도 승인된 네트워크 작업.

### 3.2 상용 경로

v2.1 실행 프로필에서 승인된 SCRIPT (GPT/Claude), IMAGE_GENERATE_EDIT (Nano Banana 3/2.1 등), IMAGE_TO_VIDEO (LTX API/Omni/Kling 등), TTS (ElevenLabs), SCRIPT_QA (Gemini) 기능별 후보를 선택. 기능/계정/지역/실견적/입력 권리 검증 후만 사용. UGC는 실제 계정에서 AUDIO_DRIVEN_LIPSYNC 또는 PERFORMANCE_TRANSFER 지원과 라이선스 검증, 불가하면 비대사 내레이션. 제품 로고·텍스트·packshot은 동일한 실제 원본 합성 엔진으로 처리. Google Flow는 수동 레퍼런스 테스트, 프로그램은 모델 API 호출. n8n은 내부 테스트 스케줄 또는 수동 등록 자동화용이며 NestJS 상태·비용·권리 DB를 우회하지 않는다.

### 3.3 하이브리드 및 라우팅

제품을 정확하게 보여주는 컷은 deterministic 합성, 나머지 배경과 스토리만 생성. 모델별 견적/성공률/광고 QA를 함께 사용. 비싼 영상 모델은 핵심 반전 장면에만 사용. `LOCAL_ONLY`는 cloud fallback 불가. `HYBRID`도 명시적으로 허용되지 않은 외부 전환은 차단한다. 최초 제작에서는 클라우드 이용 대상과 데이터 전송 동의를 명시하고 추가 fallback은 별도 승인한다. 비용 초과 시 사람에게 영상 초 축소 또는 정지 이미지 대안 제시(계약 길이/승인 변경 시 새 버전).

하이브리드 저비용 경로는 제품 등록 → 검증 claim → 대본 → 승인된 Nano Banana 3 또는 로컬 FLUX.2 Klein → Qwen3-TTS → LTX MLX 일반 영상 → 실제 제품 에셋 합성 → FFmpeg/Remotion → 제품 일관성·광고 적법성·고지 검수 → 관리자/고객 승인 → SNS 또는 납품 → 성과·수익 분석이다. 자사·제휴·고객사, AI UGC, 프리미엄 브랜드, 미니어처·예능·드라마·댄스 광고를 지원 범위로 유지한다. 댄스는 권리 있는 안무를 Wan Animate MOVE/MIX 또는 검증된 동작 전이 경로로 보낸다.

### 3.4 AI UGC Audio-to-Video 실험

1. 가상 크리에이터와 레퍼런스·고정 음성 버전을 등록하고 제품·광고 문구의 증빙과 권리를 승인한다.
2. 검증된 claim으로 대본 생성 후 Qwen3-TTS로 WAV를 만든다. 실제 길이·상품명 발음을 검사하고 씬 길이/대사를 조정한다. 타임라인 변경은 기존 장면 길이 및 최종 길이 조건을 만족해야 한다.
3. 캐릭터 레퍼런스 이미지와 승인 WAV를 A2V 프로필에 전달한다. MLX/Comfy의 A2V 기능을 개별 확인한다. 미지원이면 기존 영상 또는 I2V에서 얻은 영상과 같은 WAV를 검증된 립싱크 Worker로 보내는 별도 분기를 컴파일한다. 양쪽이 보류면 내레이션+B-roll을 승인받거나 장면을 차단한다.
4. 립싱크·표정·발음을 검수하고 LOCKED_COMPOSITE로 제품 원본을 합성한다. AI 가상인물·광고·제휴 고지를 정책 템플릿으로 넣고 렌더·승인한다.
5. 가상의 진행자가 실제 써 본 후기를 주장하거나 실제 전문가·사용자의 경험을 대신 말하는 장면을 차단한다. 클라우드로 WAV·얼굴을 보내려면 계약이 허용하고 비용/전송 승인이 있어야 한다.

## 4. 제품 외형 보존 및 편집

| 전략 | 활용 | 검수 |
|---|---|---|
| LOCKED_COMPOSITE | 실제 투명 PNG, 허락된 배경 위 합성 | 에셋 hash, 비율, 로고, 가림 |
| REAL_FOOTAGE | 손으로 만지거나 여닫는 장면, 실제 기능 | SKU와 촬영본 일치 |
| THREE_D | 정확한 CAD/스캔 확보 후 회전 | 치수·색상·부품 비교 및 승인 |
| APPROVED_GENERATIVE | 생성형 모델로 제품까지 표현 | 각 샷 외형/기능 하드 QA, 승인 |
| STATIC_MOTION | 원본 사진의 crop/scale/pan | 보이는 제품 왜곡 및 텍스트 확인 |

기본 LOCKED_COMPOSITE: 원본 RGBA → 실제 제품 영역 보존 → 배경만 생성 → 2D transform(위치·균일 scale·회전), 원본 RGB/alpha 유지 → shadow를 별도 레이어로 합성 → 승인된 로고/텍스트 overlay → render. 원근이 필요한 장면은 실제 촬영 각도별 파일/검증 3D를 사용한다. 평면 PNG를 비틀어 제품 치수를 가짜로 표현하지 않는다. AI 손이 제품을 잡는 장면은 원본 가림 마스크/실촬영 우선. 프로젝트가 LOCKED_COMPOSITE라면 제품을 묘사하는 샷에는 잠금 합성/실촬영/검증된 원본이 있어야 한다. 생성형 배경이 실제 상품을 허위로 보여주지 않도록 검사한다. 마지막 3~5초는 실제 제품 packshot + CTA; 모든 이전 제품 노출도 동일 기준 적용.

FFmpeg 경로에서 프로젝트 `input.compositeBackgroundAssetId`와 `input.compositeOcclusionAssetId`로 등록 에셋을 지정한다. 배경(PNG/JPEG/WebP)은 프레임에 맞춰 가운데를 기준으로 자르고, 마스크(PNG)는 프레임 좌표에 맞춘다. 마스크의 흰색은 배경을 드러내고, 검은색은 제품을 그대로 표시하며, 회색은 가림 정도를 조절한다. 엔진은 두 레이어의 워크스페이스·권리·파일 해시를 확인하고 합성 매니페스트와 승인 스냅샷에 반영한다.

Remotion edit spec: clip ID, start/duration, source asset hash, transform keyframes, mask, z-order, caption, audio, disclosure, CTA, safe-zone profile, templateVersion. 광고 고지 텍스트는 LLM 출력이 아닌 정책 템플릿으로 렌더한다. 로그/브랜드 글씨는 AI 그림 대신 실제 파일/텍스트 렌더. 초기 템플릿 1080×1920, 30fps, 최소 실기기 가독성 테스트. 음원은 상업·플랫폼·교차게시 권리 별개 확인.

30초 자사 광고 예시: 가상의 미니어처 장인 공방. 0~4초 훅(가상 공방), 4~11초 문제, 11~19초 상상의 연출(실제 제조 공정으로 오인되지 않게 표시), 19~25초 실제 제품/검증 재질, 25~30초 실제 packshot + 구매 경로. 동봉 예시 스토리보드 참고. 고객 광고는 수정 범위와 deliverable/권리 계약에 맞춰 export, 고객이 승인한 버전만 납품한다.

## 5. 검수 및 광고 정책

**하드 실패**: 권리 미확인/만료, 실제 상품과 다른 SKU·색상·로고·부품·기능, 확인되지 않은 claim, 오인 가능한 실제 후기/전문가 추천, 고지 누락, 금지 상품, 승인 버전 불일치, 무효 링크/품절 등 캠페인 정책 위반. 재미 점수가 높아도 차단. 상품 관련 지표는 AI 점수 외 실제 원본 side-by-side와 사람 승인 필수.

| 점수 (0~5 rubric) | 배점 |
|---|---:|
| 제품 외형·브랜드 정확도 | 30 |
| claim 및 고지의 명확성 | 25 |
| 훅과 서사/제품 맥락 | 20 |
| 시각/음향 품질 | 15 |
| CTA 가독성·동선 | 10 |

초기 85/100 이상 + 하드 실패 0건을 합격 목표로 사용. 점수 자체는 법률 준수 판정이 아니다. UGC는 AI 가상 진행자가 검증된 상품 정보만 전달하도록 한다. 실제 구매/사용 경험이 없는데 직접 사용했다고 말하지 않는다. 전문가 가상 보증, 허위 전후 비교, 과장 효능은 차단. 화장품·식품·건강 관련 광고는 초기 자동 발행 지원 범위 제외, 카테고리별 전문 검토 후 활성화. 제휴는 수수료 관계를 영상 및 게시글 첫 부분에 쉽게 읽히게 표시하는 보수적 기본값; 구체 문구는 계정의 최신 파트너스 규정/법령 확인. 예시(확정 법률 문구 아님): '이 콘텐츠는 쿠팡 파트너스 활동으로 구매 시 수수료를 받을 수 있습니다.' AI 가상 인물이 등장하고 추천·보증하는 경우 AI 가상인물임을 별도 명시한다. 플랫폼 paid promotion/AI disclosure 설정은 해당 관계와 실제 계정 API 지원에 맞춰 적용하고 미지원이면 수동 승인 단계로 전환한다. 표시가 권리 확보를 대신하지 않는다.

승인 바인딩: hash(render bytes + edit manifest + caption + CTA destination/version + channel + product/brand/claim/offer/rights versions + disclosure/policy version). 한 항목 변경 시 재검수/새 승인. 고객 승인과 내부 규정 승인은 독립. 발행 직전 계정 권한, 상품 가격/재고/권리/링크, 영상 및 고지 일치 재확인. 변경된 가격은 영상을 수정하거나 가격 없는 광고로 새 승인. 게시 후 조건 변경 시 운영 알림 및 정책에 맞춰 수정/비공개/삭제 검토; 이미 게시된 내용을 자동으로 바꾸지 않는다.

생성 광고 장면에는 [공통 장면 품질 기준](docs/SCENE_QUALITY.md)을 적용한다. 피사체와 반사, 움직임, 배경의 연속성이 깨진 장면만 다시 만든다. 잠금 합성·정적 광고의 제품과 로고는 등록 원본을 쓰고, 자동 재생성이 해당 장면이나 원본을 변경하지 않도록 한다. 광고 평균이 85점 미만인 경우 기준 미달 생성 장면만 기존 재시도 한도 안에서 개선한다.

## 6. DB 확장 (PostgreSQL, 논리 모델)

모든 도메인 row에 workspace_id. FK는 workspace_id를 포함한 복합 FK로 타 고객 참조 차단. immutable version 테이블 update 금지(상태/철회 이벤트 별도), PK UUID, UTC 시각, 금액 정수 KRW 또는 Decimal USD. 외부 ID는 provider+account scope로 unique.

| 테이블 | 주요 필드 / 제약 |
|---|---|
| clients | id, workspace_id, name, reviewer_role, status |
| brands / brand_versions | brand_id, version_no, logo_asset_id, colors_json, font/license, restrictions_json; unique brand/version |
| products / product_versions | product_id, source, external_id, version_no, category, name, attributes_json, brand_version_id, rights_id; source account scoped uniqueness |
| product_variants | product_version_id, sku, color, dimensions_json; unique product_version/sku |
| product_assets | variant_id, asset_id, angle, type, transformation_scope, rights_id |
| product_claims | version_id, variant scope, approved_text, evidence_asset_id, locale, status, expires_at, reviewer_id |
| offers | product_version_id, variant_id, provider, snapshot_at, currency, price, stock_status, valid_until, raw_ref, evidence_hash |
| commerce_accounts | provider, credential_ref, permissions, status, quota_json |
| affiliate_links | offer/product ref, provider_account_id, official_url, attribution_key nullable, media_scope, expires_at, verified_at |
| destinations | channel_id, kind(PROFILE/LANDING/SHOP_TAG/CLIENT_HANDOFF), url/ref, rights_id, verified_at, policy_version |
| campaigns | product_version_id, brand_version_id, purpose, client_id nullable, date_range, budget_krw, goal, status |
| ad_creatives | campaign_id, project_id, concept, variant_no, parent_creative_id, approved_render_id |
| ad_compliance_reports | render_id, policy_version, product_qa, claims_qa, disclosure_qa, hard_fail_codes, review_id |
| client_reviews | creative_id, render_id, revision_no, decision, actor, feedback, approved_hash |
| click_events | event_id unique, destination_id, creative_id nullable, timestamp, attribution_method, consent_scope; no raw IP by default |
| commerce_report_imports | account_id, period, file_hash, schema_version, imported_at, unique(account_id,file_hash) |
| revenue_events | account_id, external_event_id, revision, type, amount, currency, event_date, status, campaign/creative nullable, provenance; unique(account_id,external_event_id,revision) |
| experiment_assignments | experiment_id, creative_id, platform, cohort, window, assignment_type |

project snapshot includes product_version, variant, claims, rights, brand, destination, offer and campaign; publish record freezes same IDs + render hash. ledger and revenue are append-only event histories, refunds/cancel as adjustments, never overwrite original totals. Order-level linkage only if official source exposes it; aggregate data not distributed across videos as actual orders. Index workspace/time, campaign/state, product/version, publish/channel, source/report date. B2B contract file references access-limited; role OWNER/OPERATOR/CLIENT_REVIEWER/VIEWER.

## 7. REST 및 Commerce Adapter

기존 `/v1/projects` 생성 계약은 v2 스키마. 모든 변경 API ownership, version/If-Match, audit, 필요 시 Idempotency-Key. 비동기 실행 202, validation 422, 상태/권리 충돌 409, quota 429. 상품 등록은 실행/발행과 분리.

| Method | Path | 계약 요약 |
|---|---|---|
| POST | /v1/products | product schema, 권리 상태 검증, draft version |
| POST | /v1/products/:id/versions | 새 immutable version 및 SKU |
| POST | /v1/claims/:id/review | evidence, scope, 승인/거부, reviewer |
| POST | /v1/brands | brand metadata + version |
| POST | /v1/campaigns | purpose, product version, goal, cap, client |
| POST | /v1/commerce/imports | provider/계정/상품 ID 또는 수동 자료, async |
| POST | /v1/affiliate-links | 공식 URL / account, 검증 status |
| POST | /v1/destinations/:id/verify | 실기기 점검 evidence 및 시각 |
| POST | /v1/campaigns/:id/concepts | cheap LLM 초안, 견적, 실행하지 않음 |
| POST | /v1/campaigns/:id/creatives | 선택된 콘셉트 및 v2 project request |
| POST | /v1/creatives/:id/client-review | immutable render hash, 승인/수정 |
| GET | /v1/creatives/:id/compliance | evidence, hard fail, 리뷰 |
| POST | /v1/commerce/report-imports | CSV 파일/기간/계정, dry run→commit |
| GET | /v1/campaigns/:id/performance | metric definitions, confirmed/pending, costs |

```typescript
interface CommerceProvider {
  key: string;
  capabilities(accountId: string): Promise<('PRODUCT_LOOKUP'|'LINK_CREATE'|'OFFER_REFRESH'|'REPORT_IMPORT'|'REPORT_FETCH')[]>;
  getProduct?(input: { accountId: string; externalProductId: string }): Promise<unknown>;
  createLink?(input: { accountId: string; externalProductId: string; attributionKey?: string }): Promise<unknown>;
  refreshOffer?(input: { accountId: string; externalProductId: string }): Promise<unknown>;
  getReport?(input: { accountId: string; from: string; to: string; cursor?: string }): Promise<unknown>;
}
```

Unknown은 공급자 원본의 typed mapper를 통해 검증된 도메인 DTO로 변환. 지원 기능별 메서드/권한 확인. MANUAL은 API 없이 실제 승인 자료·공식 생성 링크 및 CSV import 지원. COUPANG_PARTNERS는 상품 조회/링크/실적 기능을 공식 계정 권한으로 검증한 후만 활성화, seller Open API와 혼동 금지. endpoint, HMAC 서명, 파라미터, quota는 로그인 후 공식 API 가이드 및 계정 설정에서 확정한다. 미확인 실제 API 호출 금지. Shopify/Cafe24 등은 후속 adapter 후보이며 초기에는 수동 방식으로 자사몰/고객사 대응. 자동 광고비 집행 없음.

## 8. 제휴 구매 경로 및 수익 데이터

공식 파트너스에서 승인된 미디어 등록, API 접근·상품 이미지 가공/AI 전송 권리·링크 사용 조건 확인. 상품/링크 자동 생성은 실제 권한 확인 전 비활성. 조회·캐시 기간은 정책을 따르고 과도한 호출 및 스크래핑 우회 금지. 429는 backoff, 불명확 상태는 BLOCKED, 수동 링크라도 권리/미디어 정책 동일. 수수료율은 고정 3%로 코드에 넣지 않고 프로그램·기간·카테고리별 실제 정산 자료를 사용. 쿠팡 Ads 광고 서비스와 Partners는 다른 서비스.

YouTube Shorts 설명/댓글 일반 URL은 비클릭. 채널 프로필 링크 또는 자격·지역·API 지원이 확인된 Shopping 태그를 사용; 제휴 링크 자체가 쇼핑 태그로 등록된다고 가정하지 않는다. Instagram 프로필 링크, 계정에서 지원되는 상품 태그 또는 별도 승인된 동선; 캡션 URL의 클릭 가능성을 가정하지 않는다. Landing page를 쓰면 매체 등록/링크 정책에 맞는지 확인하고 이용자가 상품을 선택하도록 한다. 허락되지 않은 redirect, 쿠키 삽입, 강제 클릭, 가짜 클릭, 댓글 스팸 금지. 제품/캠페인과 승인한 CTA 일치, 모바일 실기기에서 목적지 확인. CTA가 단순 고객 파일 납품이면 CLIENT_HANDOFF; 공개 게시로 전환 시 실제 클릭 경로 별도 승인.

수집: 플랫폼별 view/retention/engagement snapshot, 자사몰 주문 및 반품, 자체 landing page의 동의 기반 클릭, 파트너스가 제공한 주문/수수료 리포트(CSV 또는 API). source, metric definition, grain, time window, currency, freshness 기록. 조회→클릭→구매 데이터가 같은 cohort/기간이며 attribution이 확인될 때만 계산. 개별 영상 주문 매핑 불가하면 캠페인/계정 수준만 표시. 데이터 없음은 null, 0과 구별. pending/confirmed/reversed 수익 분리. 확정 수익은 보고서 총액과 대사한다. 개인정보 최소 수집 및 보관기간 설정; 고객 주문자의 민감 정보 저장 금지.

| 지표 | 산식 |
|---|---|
| CTR | 추적 가능한 클릭 / 동일 범위 조회수 (0분모 null) |
| CVR | 귀속 가능한 구매 / 동일 범위 클릭 |
| 제휴 공헌이익 | 확정 수수료 - 영상 생성/렌더/배포 변동비 - 귀속 기타비용 |
| 자사 판매 공헌이익 | 순매출 - 상품원가 - 결제/배송/반품 비용 - 캠페인 변동비 |
| B2B 공헌이익 | 확정 계약 매출 - 생성/수정/작업 인건비/납품 변동비 |
| CPA | 귀속 광고비 및 콘텐츠비 / 귀속 주문수 |

비용은 프로젝트 ledger와 연결하고 여러 영상/채널에 공통 비용을 할당할 때 명시적인 배분법을 기록한다. 통화 환산은 실제 정산일/환율 스냅샷. 광고비가 0이면 ROAS를 무한대로 표시하지 않는다. 공헌이익은 세금/고정비 포함 순이익과 구분.

## 9. 비용·실험·최적화

[제작 원가와 월간 용량](PRODUCTION_COST_MODEL.md)의 A~F 경로를 영상별 ledger와 연결한다. 제휴 상품 30,000원, 확정 수수료율 3%, 변동 제작비 2,250원이라는 계산 예시에서 건당 900원, 기대 주문 2.5건, 실제 회수 최소 3건이다. 조회→클릭 1%, 클릭→구매 5% 가정이면 기대 손익분기 조회 5,000이다. 제품군별 실제 수수료/반품, 비용과 귀속은 정산 데이터로 대체한다. 공헌이익과 장비 배부를 포함한 완전원가는 별도로 조회한다.

같은 SKU·가격·기간·플랫폼에서 훅이나 콘셉트 한 변수만 변경해 2~3편 비교한다. 노출·구매 귀속을 분리한다. 유기적 게시는 관찰 실험이다. 승인된 결과 기준 제작비, 검수 시간, 제품 fidelity, claim hard fail은 [벤치마크 계획](LTX_WAN_BENCHMARK_PLAN.md)을 따른다. 제휴형 원가 1,000~3,000원 목표는 변동비 예산이며, 완전원가는 별도 산정한다.

## 10. 관리자 UX 및 출시 게이트

좌측 메뉴: Projects / Products / Brands / Characters / Campaigns / Channels / Review / Costs / Analytics / Settings. 프로젝트 생성 위저드 목적→형식→스타일→제품/캐릭터→로컬/상용/혼합→예산→시안. 제작 진행 씬별 상태, 비용 예약/실제, 하드 실패 원인, 원본과 결과 비교, 부분 재생성. 광고 승인 화면 실제 상품, 모든 claim 증빙, 고지, 목적지 실기기 체크, 고객 승인 여부. 캠페인 대시보드 조회수/클릭/확정·미확정 수수료/원가, 불확실 귀속 표시. 접근 권한 없는 상품/고객/계정은 리스트에서 숨기고 서버에서 재검사.

**2026-12-12 갱신 — [플랫폼 웹 설계](docs/PLATFORM_WEB_DESIGN.md)**: 위 메뉴와 화면은 플랫폼 웹 설계 §4·§5로 구체화한다. 좌측 메뉴는 제작 보드·콘텐츠 라이브러리·검수 대기·게시·상품·성과 중심으로 바꾸고 Campaigns는 독립 메뉴 대신 필터로 노출한다(데이터는 `campaigns` 그대로). 영상은 영상(프로젝트) → 버전(렌더) → 플랫폼별 게시물로 관리하고, YouTube·Instagram은 승인 후 API 예약 게시, 그 외 플랫폼은 승인된 버전을 내려받아 직접 올린 뒤 링크를 등록한다. 상품 출처(`products.source`)와 이미지 출처(직접 촬영·권리 확인·공급자 참고용)를 분리하며 공급자 이미지는 생성·합성 입력이 될 수 없다. 쿠팡 상품은 URL에서 ID만 파싱하고 공식 파트너스 API 또는 수동 입력으로 채운다. 상세페이지 문구는 claim 후보로만 저장하고 증빙 승인 전에는 생성에 쓰지 않는다. 영상×플랫폼 추적 링크(서브ID)와 프로필 링크용 랜딩 페이지(이용자 선택, 동의 범위 클릭 집계, 자동 리디렉트·쿠키 삽입 없음)는 공식 지원과 매체 정책 확인 뒤에 연다. 검수 화면의 사람 장면 피드백은 [사람 장면 피드백 규칙](docs/HUMAN_SCENE_FEEDBACK.md)을 따른다. 고객 승인(CLIENT_AD)은 이번 웹 범위에서 제외하고 후속 범위로 화면 자리만 둔다. 위 출시 기준과 승인·권리·claim 원칙은 바뀌지 않는다.

출시 기준: 1) 실제 제품 기반 20~40초 영상 및 엔터테인먼트 두 형식 완료 2) 사전 예산 상한/중복 방지 3) 상품/권리/claim/고지/목적지 하드 실패 테스트 4) 고객 승인/버전 변경 테스트 5) 두 플랫폼 실제 테스트 계정 권한 확인 및 링크 테스트 6) 제휴 공식 접근 검증 또는 허용된 수동 등록·리포트 7) 매출 귀속 불가 시 캠페인 단위 정산. 미통과 기능은 운영 UI에서 BLOCKED_UNSUPPORTED로 제공하지 않는다.

## 11. 정책 출처 및 미확인 사항

2026-12-11 공개 자료 확인. 개별 계약 및 로그인 후 파트너스 API 스펙, 계정 권한, 실제 SKU 이미지의 AI 가공권/수수료율/미디어 허용 조건은 미확인. 현재 법령의 적용 범위와 실제 광고 고지 형식은 출시 전 전문가 및 운영정책 확인. 다음 링크는 공개 확인 자료이며 법률 자문을 대체하지 않는다.

- C1 쿠팡 파트너스 공식 사이트: https://partners.coupang.com/
- C2 쿠팡 인플루언서 AI 광고 공지(검색 결과 확인, 본문 직접 열기 실패): https://influencers.coupang.com/announcements/227
- C3 국가법령정보센터 추천·보증 심사지침(2026년 개정, 가상인물 공개): https://www.law.go.kr/admRulInfoP.do?admRulSeq=2100000280130
- C4 공정위 공개 결정례, 경제적 이해관계 표시: https://case.ftc.go.kr/com/dscv/dscvHtmlView.do?docCnvrMnNo=14548&docId=20250404140156976558
- C5 YouTube 링크 정책: https://support.google.com/youtube/answer/13748639
- C6 YouTube 유료 프로모션: https://support.google.com/youtube/answer/154235
- C7 YouTube AI 표시: https://support.google.com/youtube/answer/14328491
- C8 YouTube 스팸 정책: https://support.google.com/youtube/answer/2801973
- C9 Meta Insights: https://developers.facebook.com/docs/insights/overview/
- C10 Instagram 게시: https://developers.facebook.com/documentation/instagram-platform/content-publishing (v1.1 출처 유지)
- C11 인공지능기본법 제31조: https://www.law.go.kr/LSW/lsLinkCommonInfo.do?chrClsCd=010202&lsJoLnkSeq=1031810715
- C12 화장품 광고 관련 법령: https://www.law.go.kr/LSW/lsInfoR.do?efYd=20261127&lsiSeq=286275

AI 서비스 제공자로서 투명성 의무 적용 여부, 업종별 금지 표현, 고객 데이터 처리 및 콘텐츠 권리도 별도 법률 검토한다. 모델·음성·고객 데이터 사용 권리는 [모델 라이선스 검토](MODEL_LICENSE_REVIEW.md) 및 실제 계약을 확인한다.
