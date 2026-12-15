# 데이터베이스 테이블 설계서

> 이 문서는 생성된 파일이다. 설명의 원본은 `packages/db/prisma/schema-comments.txt`이고, 타입·제약·키는 실제 데이터베이스 카탈로그에서 읽어 온다.
> 고치려면 원본 파일을 수정한 뒤 `pnpm --filter @acs/db docs:comments <이름>`(COMMENT ON 마이그레이션 생성) → `pnpm db:migrate` → `pnpm --filter @acs/db docs:md` 순으로 실행한다.
> 같은 설명이 `COMMENT ON`으로 DB에 들어 있어 DataGrip 등에서도 그대로 보인다.

대상: PostgreSQL 17 · 테이블 66개 · enum 51개 · 컬럼 799개

## 1. 읽는 법

| 표시 | 뜻 |
|---|---|
| **사용 중** (34개) | 지금 런타임이 읽고 쓴다 |
| **읽기 전용** (15개) | 지금 런타임이 읽기만 한다. 데이터는 데모 시드로 넣으며 등록 API는 다음 단계(P1-PRODUCT-API)에서 만든다 |
| **미사용(예약)** (17개) | 스키마만 있고 아직 어떤 코드도 쓰지 않는다 |
| PK / FK → 테이블 / UQ | 기본 키 / 외래 키와 그 대상 / 유일 제약에 포함 |

공통 규칙

- **테넌시**: 업무 테이블은 모두 `workspace_id`를 갖고, 다른 업무 테이블을 가리키는 FK는 `(workspace_id, 대상_id)` 복합 키다. 다른 워크스페이스의 행은 DB 수준에서 참조할 수 없다. `users`, `workspaces`, `model_registry`, `webhook_events`만 전역이다.
- **삭제**: 모든 FK는 `ON DELETE RESTRICT`다. 참조되는 행은 지울 수 없다.
- **ID**: 모든 기본 키는 UUID다.
- **시각**: 모두 `timestamptz`(UTC 저장)다.
- **금액**: 원화는 정수(원), 외화는 최소 단위 또는 100만분의 1 USD 정수다. 부동소수점을 쓰지 않는다.
- **불변·추가 전용**: 일부 테이블은 트리거로 수정·삭제가 막혀 있다(각 테이블의 "트리거" 항목).
- **JSON 컬럼**: 구조가 자주 바뀌거나 통째로 읽는 값이다. 내용은 각 컬럼 설명에 적었다.

## 2. 전체 구조

```mermaid
erDiagram
  workspaces ||--o{ memberships : "구성원"
  users ||--o{ memberships : "역할"
  workspaces ||--o{ projects : "소유"
  rights_records ||--o{ assets : "사용 권리"
  brands ||--o{ brand_versions : "버전"
  products ||--o{ product_versions : "버전"
  brand_versions ||--o{ product_versions : "브랜드 가이드"
  product_versions ||--o{ product_variants : "옵션(SKU)"
  product_variants ||--o{ product_assets : "실물 사진"
  assets ||--o{ product_assets : "파일"
  product_versions ||--o{ product_claims : "승인 문구"
  product_versions ||--o{ offers : "가격 스냅샷"
  product_versions ||--o{ campaigns : "광고 대상"
  campaigns ||--o{ projects : "광고 프로젝트"
  projects ||--o{ generation_jobs : "AI 요청"
  generation_jobs ||--o{ generation_attempts : "모델 호출"
  projects ||--o{ cost_ledger : "비용"
  generation_attempts ||--o{ cost_ledger : "호출별 비용"
  projects ||--o{ renders : "완성 영상"
  renders ||--o{ approvals : "검수 승인"
  projects ||--o{ admin_authorizations : "관리자 허가"
  renders ||--o{ publish_jobs : "게시"
  approvals ||--o{ publish_jobs : "근거 승인"
  admin_authorizations ||--o{ publish_jobs : "근거 허가"
  channels ||--o{ publish_jobs : "대상 채널"
```

영상 한 편의 흐름: `projects` 한 행이 만들어지고 → 실행 중 AI 요청마다 `generation_jobs`·`generation_attempts`·`cost_ledger`가 쌓이고 → 편집 결과가 `renders`에 저장되고 → 사람이 `approvals`로 승인하고 → 관리자가 `admin_authorizations`로 발행을 허가해야 → `publish_jobs`가 생긴다. 그 과정의 모든 행위는 `audit_events`에 남는다.

## 3. 테이블 목록

### 계정·테넌시

사용자, 워크스페이스(테넌트), 역할, 고객사. 다른 모든 데이터는 워크스페이스에 속한다.

| 테이블 | 상태 | 설명 |
|---|---|---|
| [`users`](#users) | 사용 중 | 로그인 사용자 |
| [`workspaces`](#workspaces) | 읽기 전용 | 테넌트(작업 공간) |
| [`memberships`](#memberships) | 읽기 전용 | 사용자가 워크스페이스에서 갖는 역할 |
| [`clients`](#clients) | 미사용(예약) | 광고주(고객사) |

### 권리·에셋

업로드한 원본 파일과 그 파일을 어디까지 써도 되는지에 대한 기록. 권리 확인 없이는 생성도 외부 전송도 시작하지 않는다.

| 테이블 | 상태 | 설명 |
|---|---|---|
| [`rights_records`](#rights_records) | 읽기 전용 | 인물·제품·음원·영상 같은 대상을 어떤 범위로 사용할 수 있는지에 대한 권리 확인 기록 |
| [`assets`](#assets) | 읽기 전용 | 업로드했거나 생성된 파일 한 개의 메타데이터 |

### 브랜드·제품

광고에 쓰는 브랜드와 제품의 사실 정보. 버전 행은 불변이어서, 이미 만든 광고가 어떤 정보를 근거로 했는지 나중에도 재현할 수 있다.

| 테이블 | 상태 | 설명 |
|---|---|---|
| [`brands`](#brands) | 읽기 전용 | 브랜드 |
| [`brand_versions`](#brand_versions) | 읽기 전용 | 브랜드 가이드의 한 버전 |
| [`products`](#products) | 읽기 전용 | 제품 |
| [`product_versions`](#product_versions) | 읽기 전용 | 제품 정보의 한 버전(이름, 분류, 속성) |
| [`product_variants`](#product_variants) | 읽기 전용 | 제품 버전의 옵션 하나(색상·사이즈 등 SKU 단위) |
| [`product_assets`](#product_assets) | 읽기 전용 | 제품 변형과 그 실물 사진(에셋)의 연결 |
| [`product_claims`](#product_claims) | 읽기 전용 | 광고에서 말해도 된다고 검토·승인된 문구(claim)와 그 근거 |

### 커머스·캠페인

판매 조건, 광고가 유도하는 목적지, 캠페인, 그리고 성과·수익 수집.

| 테이블 | 상태 | 설명 |
|---|---|---|
| [`commerce_accounts`](#commerce_accounts) | 미사용(예약) | 커머스·제휴 플랫폼 계정 연결 |
| [`offers`](#offers) | 읽기 전용 | 특정 시점의 판매 조건(가격·재고) 스냅샷 |
| [`affiliate_links`](#affiliate_links) | 미사용(예약) | 제휴 판매용 공식 추적 링크 |
| [`destinations`](#destinations) | 읽기 전용 | 광고의 CTA(행동 유도)가 시청자를 보내는 곳 |
| [`campaigns`](#campaigns) | 읽기 전용 | 광고 캠페인 |
| [`ad_creatives`](#ad_creatives) | 미사용(예약) | 캠페인 안의 광고 소재 한 개(콘셉트·변형 단위) |
| [`experiment_assignments`](#experiment_assignments) | 미사용(예약) | 소재 비교 실험에서 어떤 소재를 어느 플랫폼·집단·기간에 배정했는지에 대한 기록 |
| [`click_events`](#click_events) | 미사용(예약) | 목적지 링크 클릭 한 건 |
| [`commerce_report_imports`](#commerce_report_imports) | 미사용(예약) | 커머스 플랫폼의 수익 보고서 파일을 가져온 이력 |
| [`revenue_events`](#revenue_events) | 미사용(예약) | 판매·수수료·취소 등 수익 이벤트 한 건 |

### 프로젝트·생성

영상 한 편을 만드는 작업의 요청, 진행 상태, AI 호출 기록, 결과물.

| 테이블 | 상태 | 설명 |
|---|---|---|
| [`series`](#series) | 미사용(예약) | 엔터테인먼트 콘텐츠의 시리즈 |
| [`characters`](#characters) | 미사용(예약) | 재사용하는 캐릭터의 설정(외형·성격·목소리) |
| [`projects`](#projects) | 사용 중 | 영상 한 편을 만드는 작업 |
| [`scenes`](#scenes) | 미사용(예약) | 스토리보드의 씬 한 개를 행으로 정규화한 테이블 |
| [`generation_jobs`](#generation_jobs) | 사용 중 | AI에게 맡긴 "논리적 요청" 한 건(예: 씬 s2의 영상 생성) |
| [`generation_attempts`](#generation_attempts) | 사용 중 | 논리적 요청을 실제 모델에 한 번 호출한 기록 |
| [`cost_ledger`](#cost_ledger) | 사용 중 | 비용 원장 |
| [`quality_reports`](#quality_reports) | 미사용(예약) | 씬·에셋·렌더에 대한 품질 검사 결과를 행으로 정규화한 테이블 |
| [`renders`](#renders) | 사용 중 | 편집을 마친 완성 영상의 한 버전 |

### 검수·승인·발행

사람의 결정을 기록하는 테이블. 승인 없이는 유료 호출도, 외부 전환도, 공개 발행도 일어나지 않는다.

| 테이블 | 상태 | 설명 |
|---|---|---|
| [`ad_compliance_reports`](#ad_compliance_reports) | 미사용(예약) | 광고 심사 결과(제품 일관성, 문구, 표시 의무)를 행으로 정규화한 테이블 |
| [`client_reviews`](#client_reviews) | 미사용(예약) | 고객사 검수 담당자가 소재에 대해 내린 결정과 수정 요청의 이력 |
| [`approvals`](#approvals) | 사용 중 | 완성 영상에 대한 사람의 검수 승인 |
| [`admin_authorizations`](#admin_authorizations) | 사용 중 | 관리자(OWNER)의 명시적 허가 |
| [`channels`](#channels) | 읽기 전용 | 영상을 올릴 SNS 채널(계정) |
| [`publish_jobs`](#publish_jobs) | 사용 중 | 승인된 영상을 한 채널에 올리는 작업 한 건 |
| [`analytics_snapshots`](#analytics_snapshots) | 미사용(예약) | 게시물의 성과 지표를 특정 시점에 수집한 기록 |

### 시스템·감사

신뢰성(멱등성, 메시지 전달)과 추적(감사 로그), 모델 등록 정보.

| 테이블 | 상태 | 설명 |
|---|---|---|
| [`model_registry`](#model_registry) | 미사용(예약) | AI 모델 등록부를 DB에 적재하기 위한 테이블 |
| [`webhook_events`](#webhook_events) | 미사용(예약) | 공급자가 보낸 웹훅 수신 기록 |
| [`idempotency_keys`](#idempotency_keys) | 사용 중 | API 요청의 Idempotency-Key 기록 |
| [`outbox_events`](#outbox_events) | 사용 중 | 트랜잭션 아웃박스 |
| [`audit_events`](#audit_events) | 사용 중 | 감사 로그 |

### 플랫폼 웹

운영 웹(docs/PLATFORM_WEB_DESIGN.md §8)을 위한 세션, 게시물, 시안, 알림, 장면 피드백, 추적 링크와 랜딩.

| 테이블 | 상태 | 설명 |
|---|---|---|
| [`user_sessions`](#user_sessions) | 사용 중 | 로그인 세션 |
| [`client_review_links`](#client_review_links) | 사용 중 | 고객 검수 링크 |
| [`client_review_decisions`](#client_review_decisions) | 사용 중 | 고객 검수 링크로 들어온 고객 결정 |
| [`posts`](#posts) | 사용 중 | 게시물 |
| [`concept_drafts`](#concept_drafts) | 사용 중 | 영상화 전 시안 |
| [`claim_candidates`](#claim_candidates) | 사용 중 | 주장 후보 |
| [`automation_rules`](#automation_rules) | 사용 중 | 시리즈·자동화 규칙 |
| [`notifications`](#notifications) | 사용 중 | 알림 센터 항목 |
| [`notification_settings`](#notification_settings) | 사용 중 | 알림 종류별 켜기/끄기 |
| [`scene_feedback`](#scene_feedback) | 사용 중 | 사람 장면 피드백(HF-01~11) |
| [`tracking_links`](#tracking_links) | 사용 중 | 추적 링크 |
| [`landing_pages`](#landing_pages) | 사용 중 | 프로필 링크용 랜딩 페이지 |
| [`landing_items`](#landing_items) | 사용 중 | 랜딩 페이지의 상품 카드 |
| [`platform_settings`](#platform_settings) | 사용 중 | 워크스페이스별 기능 설정(파트너스 API·영상별 귀속·랜딩 공개·게시 어댑터 등) |

### 트렌드 주제 발굴

ADR-0014 첫 단계(YouTube Data API 단일 소스). 수집 → 정규화·클러스터 → 게이트 1·2 → 점수 → 주제 인박스(W17) → 승인 시 대본 브리프. YouTube API 데이터는 30일 뒤 삭제, 근거 제목은 7일 뒤 지운다.

| 테이블 | 상태 | 설명 |
|---|---|---|
| [`trend_runs`](#trend_runs) | 사용 중 | 트렌드 수집 1회의 기록 |
| [`trend_observations`](#trend_observations) | 사용 중 | 소스에서 본 관측 1건(YouTube 영상, 위키 문서 또는 Google Trends 검색어) |
| [`topic_candidates`](#topic_candidates) | 사용 중 | 주제 후보(클러스터 1개, KST 날짜별 1행) |
| [`topic_candidate_members`](#topic_candidate_members) | 사용 중 | 후보를 이루는 관측(근거 추적) |
| [`topic_angles`](#topic_angles) | 사용 중 | 후보의 각도(로컬 모델이 고정 스키마로 채움, 후보당 최대 3개) |
| [`topic_decisions`](#topic_decisions) | 사용 중 | 주제에 대한 사람의 결정(승인·제외·차단·카테고리 지정) |
| [`topic_blocklist`](#topic_blocklist) | 사용 중 | 워크스페이스 차단 목록 |
| [`topic_briefs`](#topic_briefs) | 사용 중 | 승인 시 고정한 대본 브리프(topic-brief/v1)와 설명형 형식(NARRATED_EXPLAINER)으로의 인계 기록 |

## 4. 테이블 상세

### users

**사용 중** · 계정·테넌시

로그인 사용자. 워크스페이스와 무관한 전역 계정이며, 어떤 워크스페이스에서 무엇을 할 수 있는지는 memberships가 정한다. 비밀번호 로그인(P1-AUTH)에 쓰이며 세션은 user_sessions에 있다.

| 컬럼 | 타입 | NULL | 기본값 | 키 | 설명 |
|---|---|---|---|---|---|
| `id` | uuid |  |  | PK | 기본 키(UUID). 애플리케이션이 생성한다. |
| `email` | text |  |  | UQ | 로그인 이메일. 전체에서 유일하다. |
| `display_name` | text |  |  |  | 화면에 표시하는 이름. |
| `created_at` | timestamptz |  | `CURRENT_TIMESTAMP` |  | 행이 처음 저장된 시각(UTC). |
| `password_hash` | text | O |  |  | scrypt 비밀번호 해시(`scrypt$salt$hash`). 비밀번호 원문은 저장하지 않는다. 비어 있으면 비밀번호 로그인 불가. |

- **유일 제약**: (`email`)

### workspaces

**읽기 전용** · 계정·테넌시

테넌트(작업 공간). 제품·프로젝트·비용 등 모든 업무 데이터의 소유 단위이자 격리 경계다.

| 컬럼 | 타입 | NULL | 기본값 | 키 | 설명 |
|---|---|---|---|---|---|
| `id` | uuid |  |  | PK | 기본 키(UUID). 다른 모든 테이블의 workspace_id가 이 값을 가리킨다. |
| `name` | text |  |  |  | 워크스페이스 이름. |
| `timezone` | text |  | `'Asia/Seoul'` |  | 예약 발행 시각 등을 해석할 때 쓰는 IANA 시간대. 기본값 Asia/Seoul. |
| `monthly_budget_krw` | integer |  | `0` |  | 워크스페이스 전체의 월 비용 한도(원). 0 이상. 아직 런타임이 검사하지 않는다(P1-OPS). |
| `daily_budget_krw` | integer | O |  |  | 워크스페이스 전체의 일 비용 한도(원). NULL이면 일 한도 없음. 아직 런타임이 검사하지 않는다. |
| `created_at` | timestamptz |  | `CURRENT_TIMESTAMP` |  | 행이 처음 저장된 시각(UTC). |
| `owner_id` | uuid |  |  | FK → users | 워크스페이스를 만든 소유자(users.id). |

- **CHECK**: `workspaces_budget_nonneg` — `(((monthly_budget_krw >= 0) AND ((daily_budget_krw IS NULL) OR (daily_budget_krw >= 0))))`

### memberships

**읽기 전용** · 계정·테넌시

사용자가 워크스페이스에서 갖는 역할. (workspace_id, user_id)당 한 행. 행이 없으면 그 사용자에게 워크스페이스는 존재하지 않는 것처럼 보인다(404).

| 컬럼 | 타입 | NULL | 기본값 | 키 | 설명 |
|---|---|---|---|---|---|
| `id` | uuid |  |  | PK | 기본 키(UUID). 애플리케이션이 생성한다. |
| `workspace_id` | uuid |  |  | FK → workspaces, UQ | 이 행이 속한 워크스페이스(테넌트). 모든 조회는 이 값으로 범위를 제한하며, 다른 테이블을 가리키는 FK도 (workspace_id, id) 복합 키라서 다른 워크스페이스의 행을 참조할 수 없다. |
| `role` | Role |  |  |  | 역할. OWNER(관리자 승인 가능) / OPERATOR(제작·실행·검수) / CLIENT_REVIEWER(고객 검수) / VIEWER(조회만). |
| `created_at` | timestamptz |  | `CURRENT_TIMESTAMP` |  | 행이 처음 저장된 시각(UTC). |
| `user_id` | uuid |  |  | FK → users, UQ | 구성원(users.id). |
| `client_id` | uuid | O |  | FK → clients | 역할이 CLIENT_REVIEWER일 때, 검수할 수 있는 고객사(clients.id). 그 외에는 NULL. |

- **유일 제약**: (`workspace_id`, `user_id`)

### clients

**미사용(예약)** · 계정·테넌시

광고주(고객사). CLIENT_AD 목적의 캠페인·제품·브랜드가 누구 것인지, 누가 고객 검수를 하는지를 묶는다.

| 컬럼 | 타입 | NULL | 기본값 | 키 | 설명 |
|---|---|---|---|---|---|
| `id` | uuid |  |  | PK | 기본 키(UUID). 애플리케이션이 생성한다. |
| `workspace_id` | uuid |  |  | FK → workspaces, UQ | 이 행이 속한 워크스페이스(테넌트). 모든 조회는 이 값으로 범위를 제한하며, 다른 테이블을 가리키는 FK도 (workspace_id, id) 복합 키라서 다른 워크스페이스의 행을 참조할 수 없다. |
| `name` | text |  |  | UQ | 고객사 이름. 워크스페이스 안에서 유일하다. |
| `reviewer_role` | text | O |  |  | 고객사 검수 담당자의 직함·역할 메모. |
| `status` | text |  | `'ACTIVE'` |  | 거래 상태. 기본값 ACTIVE. |
| `created_at` | timestamptz |  | `CURRENT_TIMESTAMP` |  | 행이 처음 저장된 시각(UTC). |

- **유일 제약**: (`workspace_id`, `name`)

### rights_records

**읽기 전용** · 권리·에셋

인물·제품·음원·영상 같은 대상을 어떤 범위로 사용할 수 있는지에 대한 권리 확인 기록. 프로젝트 실행의 첫 관문(rights 노드)이 이 행을 검사한다.

| 컬럼 | 타입 | NULL | 기본값 | 키 | 설명 |
|---|---|---|---|---|---|
| `id` | uuid |  |  | PK | 기본 키(UUID). 애플리케이션이 생성한다. |
| `workspace_id` | uuid |  |  | FK → workspaces | 이 행이 속한 워크스페이스(테넌트). 모든 조회는 이 값으로 범위를 제한하며, 다른 테이블을 가리키는 FK도 (workspace_id, id) 복합 키라서 다른 워크스페이스의 행을 참조할 수 없다. |
| `subject_type` | text |  |  |  | 권리의 대상 종류(예: 인물, 제품 이미지, 음원). 자유 텍스트. |
| `subject_ref` | text | O |  |  | 대상을 가리키는 외부 식별자나 메모. |
| `permission_status` | RightsStatus |  | `'PENDING'` |  | 검토 상태. APPROVED만 사용 가능하다. PENDING / REJECTED / EXPIRED면 프로젝트가 BLOCKED_RIGHTS로 멈춘다. |
| `allowed_platforms` | text[] | O |  |  | 게시가 허용된 플랫폼 목록. 런타임 이름으로 저장한다(YOUTUBE_SHORTS, INSTAGRAM_REELS, TIKTOK, OTHER). 승인·게시 시 프로젝트가 쓰는 모든 권리 기록이 채널의 플랫폼을 포함해야 한다. |
| `commercial_allowed` | boolean |  | `false` |  | 상업적(광고·제휴) 사용 허용 여부. 상업 목적 프로젝트는 true여야 한다. |
| `generative_transform_allowed` | boolean |  | `false` |  | 대상을 생성형 AI로 변형·합성해도 되는지 여부. |
| `external_transfer_allowed` | boolean |  | `false` |  | 대상을 외부(클라우드) AI API로 전송해도 되는지 여부. false면 클라우드 모델을 쓸 수 없다. |
| `evidence_key` | text | O |  |  | 계약서·동의서 등 증빙 파일의 저장소 키. |
| `expires_at` | timestamptz | O |  |  | 권리 만료 시각. 지나면 사용할 수 없다. NULL이면 만료 없음. |
| `reviewed_at` | timestamptz | O |  |  | 검토를 마친 시각. |
| `revoked_at` | timestamptz | O |  |  | 권리가 철회된 시각. 값이 있으면 상태와 관계없이 사용할 수 없다. |
| `created_at` | timestamptz |  | `CURRENT_TIMESTAMP` |  | 행이 처음 저장된 시각(UTC). |
| `reviewer_id` | uuid | O |  | FK → users | 검토한 사용자(users.id). |

- **CHECK**: `rights_records_allowed_platforms_check` — `((allowed_platforms <@ ARRAY['YOUTUBE_SHORTS', 'INSTAGRAM_REELS', 'TIKTOK', 'OTHER']))`

### assets

**읽기 전용** · 권리·에셋

업로드했거나 생성된 파일 한 개의 메타데이터. 파일 바이트는 객체 저장소(개발 환경은 ACS_ASSET_DIR 디렉터리)에 있고 여기에는 위치와 해시만 둔다.

| 컬럼 | 타입 | NULL | 기본값 | 키 | 설명 |
|---|---|---|---|---|---|
| `id` | uuid |  |  | PK | 기본 키(UUID). 애플리케이션이 생성한다. |
| `workspace_id` | uuid |  |  | FK → workspaces, UQ | 이 행이 속한 워크스페이스(테넌트). 모든 조회는 이 값으로 범위를 제한하며, 다른 테이블을 가리키는 FK도 (workspace_id, id) 복합 키라서 다른 워크스페이스의 행을 참조할 수 없다. |
| `key` | text |  |  | UQ | 저장소 안의 파일 경로(키). 워크스페이스 안에서 유일하다. |
| `kind` | text | O |  |  | 파일의 용도. 현재 값: PRODUCT_IMAGE(제품 원본 이미지), CHARACTER(캐릭터 이미지), MOTION_VIDEO(모션 참조 영상), AUDIO(음원), EVIDENCE(증빙 문서). |
| `mime` | text |  |  |  | 파일 MIME 형식(예: image/png, video/mp4). |
| `sha256` | text |  |  |  | 파일 내용의 SHA-256(16진수). 제품 원본이 바뀌지 않았는지 검증하는 기준값이며 승인 바인딩에도 들어간다. |
| `bytes` | bigint |  |  |  | 파일 크기(바이트). |
| `duration_ms` | integer | O |  |  | 영상·음원의 길이(밀리초). 해당 없으면 NULL. |
| `width` | integer | O |  |  | 이미지·영상의 가로 픽셀. 해당 없으면 NULL. |
| `height` | integer | O |  |  | 이미지·영상의 세로 픽셀. 해당 없으면 NULL. |
| `provenance_json` | jsonb |  |  |  | 출처 정보(업로드한 사람, 생성한 모델, 원본 에셋 등). |
| `finalized_at` | timestamptz | O |  |  | 업로드가 끝나 해시 검증까지 마친 시각. NULL이면 아직 업로드 중이다. |
| `created_at` | timestamptz |  | `CURRENT_TIMESTAMP` |  | 행이 처음 저장된 시각(UTC). |
| `rights_id` | uuid | O |  | FK → rights_records | 이 파일의 사용 권리 기록(rights_records.id). |

- **유일 제약**: (`workspace_id`, `key`)

### brands

**읽기 전용** · 브랜드·제품

브랜드. 실제 내용(색, 폰트, 금지 사항)은 brand_versions에 버전별로 쌓인다.

| 컬럼 | 타입 | NULL | 기본값 | 키 | 설명 |
|---|---|---|---|---|---|
| `id` | uuid |  |  | PK | 기본 키(UUID). 애플리케이션이 생성한다. |
| `workspace_id` | uuid |  |  | FK → workspaces, UQ | 이 행이 속한 워크스페이스(테넌트). 모든 조회는 이 값으로 범위를 제한하며, 다른 테이블을 가리키는 FK도 (workspace_id, id) 복합 키라서 다른 워크스페이스의 행을 참조할 수 없다. |
| `name` | text |  |  | UQ | 브랜드 이름. 워크스페이스 안에서 유일하다. |
| `created_at` | timestamptz |  | `CURRENT_TIMESTAMP` |  | 행이 처음 저장된 시각(UTC). |
| `client_id` | uuid | O |  | FK → clients | 고객사 브랜드인 경우 그 고객사(clients.id). 자사 브랜드면 NULL. |

- **유일 제약**: (`workspace_id`, `name`)

### brand_versions

**읽기 전용** · 브랜드·제품

브랜드 가이드의 한 버전. 저장 후에는 수정·삭제가 DB 트리거로 막혀 있으며, 바꾸려면 새 버전을 추가한다.

| 컬럼 | 타입 | NULL | 기본값 | 키 | 설명 |
|---|---|---|---|---|---|
| `id` | uuid |  |  | PK | 기본 키(UUID). 애플리케이션이 생성한다. |
| `workspace_id` | uuid |  |  | FK → workspaces | 이 행이 속한 워크스페이스(테넌트). 모든 조회는 이 값으로 범위를 제한하며, 다른 테이블을 가리키는 FK도 (workspace_id, id) 복합 키라서 다른 워크스페이스의 행을 참조할 수 없다. |
| `version_no` | integer |  |  | UQ | 브랜드 안에서 1부터 올라가는 버전 번호. |
| `colors_json` | jsonb |  |  |  | 브랜드 색상 팔레트. |
| `font_json` | jsonb |  |  |  | 브랜드 폰트 지정. |
| `tone_json` | jsonb | O |  |  | 문구의 어조·말투 가이드. |
| `restrictions_json` | jsonb |  |  |  | 금지 표현, 로고 사용 제한 등 지켜야 할 제약. |
| `created_at` | timestamptz |  | `CURRENT_TIMESTAMP` |  | 행이 처음 저장된 시각(UTC). |
| `brand_id` | uuid |  |  | FK → brands, UQ | 소속 브랜드(brands.id). |
| `logo_asset_id` | uuid | O |  | FK → assets | 로고 파일(assets.id). |

- **유일 제약**: (`brand_id`, `version_no`)
- **트리거**: `brand_versions_immutable` — UPDATE/DELETE를 거부한다

### products

**읽기 전용** · 브랜드·제품

제품. 실제 내용은 product_versions에 버전별로 쌓인다.

| 컬럼 | 타입 | NULL | 기본값 | 키 | 설명 |
|---|---|---|---|---|---|
| `id` | uuid |  |  | PK | 기본 키(UUID). 애플리케이션이 생성한다. |
| `workspace_id` | uuid |  |  | FK → workspaces, UQ | 이 행이 속한 워크스페이스(테넌트). 모든 조회는 이 값으로 범위를 제한하며, 다른 테이블을 가리키는 FK도 (workspace_id, id) 복합 키라서 다른 워크스페이스의 행을 참조할 수 없다. |
| `source` | ProductSource |  |  | UQ | 제품의 출처. OWN(자사 제품) / CLIENT(고객사 제품) / AFFILIATE(제휴 판매 제품). |
| `external_id` | text | O |  | UQ | 커머스 플랫폼에서의 상품 ID. 직접 등록한 제품이면 NULL. |
| `name` | text |  |  |  | 제품 이름. |
| `created_at` | timestamptz |  | `CURRENT_TIMESTAMP` |  | 행이 처음 저장된 시각(UTC). |
| `client_id` | uuid | O |  | FK → clients | 고객사 제품인 경우 그 고객사(clients.id). |
| `commerce_account_id` | uuid | O |  | FK → commerce_accounts, UQ | 제휴 제품인 경우 상품을 가져온 커머스 계정(commerce_accounts.id). |

- **유일 제약**: (`workspace_id`, `source`, `commerce_account_id`, `external_id`)

### product_versions

**읽기 전용** · 브랜드·제품

제품 정보의 한 버전(이름, 분류, 속성). 저장 후에는 수정·삭제가 DB 트리거로 막혀 있다. 프로젝트는 특정 버전을 지정해서 만들고, 실행 시점에 그 내용을 스냅샷으로 고정한다.

| 컬럼 | 타입 | NULL | 기본값 | 키 | 설명 |
|---|---|---|---|---|---|
| `id` | uuid |  |  | PK | 기본 키(UUID). 애플리케이션이 생성한다. |
| `workspace_id` | uuid |  |  | FK → workspaces | 이 행이 속한 워크스페이스(테넌트). 모든 조회는 이 값으로 범위를 제한하며, 다른 테이블을 가리키는 FK도 (workspace_id, id) 복합 키라서 다른 워크스페이스의 행을 참조할 수 없다. |
| `version_no` | integer |  |  | UQ | 제품 안에서 1부터 올라가는 버전 번호. |
| `category` | ProductCategory |  |  |  | 제품 분류. GENERAL만 자동 제작 대상이다. COSMETIC / FOOD / HEALTH / OTHER_RESTRICTED는 표현 규제가 강해 실행이 차단된다. |
| `name` | text |  |  |  | 이 버전에서의 제품 표시 이름. |
| `attributes_json` | jsonb |  |  |  | 소재·색상·크기 등 광고에서 말해도 되는 사실 속성. |
| `created_at` | timestamptz |  | `CURRENT_TIMESTAMP` |  | 행이 처음 저장된 시각(UTC). |
| `product_id` | uuid |  |  | FK → products, UQ | 소속 제품(products.id). |
| `brand_version_id` | uuid |  |  | FK → brand_versions | 이 제품 버전이 따르는 브랜드 가이드 버전(brand_versions.id). |
| `rights_id` | uuid |  |  | FK → rights_records | 제품을 광고에 사용할 권리 기록(rights_records.id). |
| `info_source` | InfoSource |  | `'MANUAL'` |  | 상품 정보 출처. PARTNERS_API(공식 파트너스 API) / MANUAL(사람이 직접 입력). 스크래핑 값은 존재하지 않는다. |

- **유일 제약**: (`product_id`, `version_no`)
- **트리거**: `product_versions_immutable` — UPDATE/DELETE를 거부한다

### product_variants

**읽기 전용** · 브랜드·제품

제품 버전의 옵션 하나(색상·사이즈 등 SKU 단위). 저장 후 수정·삭제가 DB 트리거로 막혀 있다. 광고 프로젝트는 변형 하나를 지정한다.

| 컬럼 | 타입 | NULL | 기본값 | 키 | 설명 |
|---|---|---|---|---|---|
| `id` | uuid |  |  | PK | 기본 키(UUID). 애플리케이션이 생성한다. |
| `workspace_id` | uuid |  |  | FK → workspaces | 이 행이 속한 워크스페이스(테넌트). 모든 조회는 이 값으로 범위를 제한하며, 다른 테이블을 가리키는 FK도 (workspace_id, id) 복합 키라서 다른 워크스페이스의 행을 참조할 수 없다. |
| `sku` | text |  |  | UQ | 재고 관리 코드. 제품 버전 안에서 유일하다. |
| `color` | text | O |  |  | 색상 이름. |
| `dimensions_json` | jsonb | O |  |  | 치수·무게. |
| `attributes_json` | jsonb | O |  |  | 이 변형에만 해당하는 속성. |
| `created_at` | timestamptz |  | `CURRENT_TIMESTAMP` |  | 행이 처음 저장된 시각(UTC). |
| `product_version_id` | uuid |  |  | FK → product_versions, UQ | 소속 제품 버전(product_versions.id). |

- **유일 제약**: (`product_version_id`, `sku`)
- **트리거**: `product_variants_immutable` — UPDATE/DELETE를 거부한다

### product_assets

**읽기 전용** · 브랜드·제품

제품 변형과 그 실물 사진(에셋)의 연결. 여기 연결된 이미지만 "등록된 제품 원본"으로 인정되어 고정 합성에 쓰이고, 광고 QA가 해시를 대조한다.

| 컬럼 | 타입 | NULL | 기본값 | 키 | 설명 |
|---|---|---|---|---|---|
| `id` | uuid |  |  | PK | 기본 키(UUID). 애플리케이션이 생성한다. |
| `workspace_id` | uuid |  |  | FK → workspaces | 이 행이 속한 워크스페이스(테넌트). 모든 조회는 이 값으로 범위를 제한하며, 다른 테이블을 가리키는 FK도 (workspace_id, id) 복합 키라서 다른 워크스페이스의 행을 참조할 수 없다. |
| `angle` | text |  |  |  | 촬영 각도(예: FRONT, SIDE). |
| `type` | text |  |  |  | 사진 종류(예: PACKSHOT, LIFESTYLE). |
| `transformation_scope` | text |  |  |  | 이 사진에 허용된 가공 범위(예: LOCKED_COMPOSITE_ONLY = 원본 그대로 합성만 허용). |
| `created_at` | timestamptz |  | `CURRENT_TIMESTAMP` |  | 행이 처음 저장된 시각(UTC). |
| `variant_id` | uuid |  |  | FK → product_variants, UQ | 제품 변형(product_variants.id). |
| `asset_id` | uuid |  |  | FK → assets, UQ | 사진 파일(assets.id). |
| `rights_id` | uuid | O |  | FK → rights_records | 사진 자체의 사용 권리 기록(rights_records.id). 제품 권리와 다를 때만 적는다. |
| `approved_at` | timestamptz | O |  |  | 사람이 파생 결과(마스크)를 확인하고 승인한 시각. 승인된 파생 에셋만 잠금 합성 입력이 된다. |
| `derivation` | text | O |  |  | 파생 방식(MASK_CUTOUT 등). 원본이면 NULL. |
| `origin` | AssetOrigin |  | `'LICENSED'` |  | 이미지 출처. OWN_PHOTO(직접 촬영) / LICENSED(권리 확인된 제공 이미지) / PROVIDER_REFERENCE(공급자 이미지, 화면 참고용이며 생성·합성 입력 금지). |
| `parent_asset_id` | uuid | O |  |  | 파생 에셋의 원본(배경 분리 전 사진). 원본 자신이면 NULL. |

- **유일 제약**: (`variant_id`, `asset_id`)

### product_claims

**읽기 전용** · 브랜드·제품

광고에서 말해도 된다고 검토·승인된 문구(claim)와 그 근거. 프로젝트가 요청한 claim이 APPROVED가 아니거나 대상 변형을 포함하지 않으면 BLOCKED_CLAIM으로 멈춘다.

| 컬럼 | 타입 | NULL | 기본값 | 키 | 설명 |
|---|---|---|---|---|---|
| `id` | uuid |  |  | PK | 기본 키(UUID). 애플리케이션이 생성한다. |
| `workspace_id` | uuid |  |  | FK → workspaces | 이 행이 속한 워크스페이스(테넌트). 모든 조회는 이 값으로 범위를 제한하며, 다른 테이블을 가리키는 FK도 (workspace_id, id) 복합 키라서 다른 워크스페이스의 행을 참조할 수 없다. |
| `approved_text` | text |  |  |  | 승인된 문구 원문. 광고 대사·자막은 이 문구의 범위를 넘을 수 없다. |
| `locale` | text |  |  |  | 문구의 언어·지역(예: ko-KR). |
| `region` | text | O |  |  | 문구를 쓸 수 있는 판매 지역. NULL이면 제한 없음. |
| `evidence_source` | text | O |  |  | 근거 자료의 출처 설명(시험 성적서, 제조사 문서 등). |
| `status` | ClaimStatus |  | `'PENDING'` |  | 검토 상태. PENDING / APPROVED / REJECTED / EXPIRED. APPROVED만 사용 가능. |
| `expires_at` | timestamptz | O |  |  | 문구의 유효 기한. NULL이면 만료 없음. |
| `reviewed_at` | timestamptz | O |  |  | 검토를 마친 시각. |
| `created_at` | timestamptz |  | `CURRENT_TIMESTAMP` |  | 행이 처음 저장된 시각(UTC). |
| `product_version_id` | uuid |  |  | FK → product_versions | 문구가 적용되는 제품 버전(product_versions.id). |
| `variant_id` | uuid | O |  | FK → product_variants | 문구가 특정 변형에만 해당할 때 그 변형(product_variants.id). NULL이면 제품 버전의 모든 변형에 적용된다. |
| `evidence_asset_id` | uuid | O |  | FK → assets | 근거 문서 파일(assets.id). |
| `reviewer_id` | uuid | O |  | FK → users | 검토한 사용자(users.id). |

### commerce_accounts

**미사용(예약)** · 커머스·캠페인

커머스·제휴 플랫폼 계정 연결. 상품과 가격을 가져오고 수익 보고서를 받는 출처다.

| 컬럼 | 타입 | NULL | 기본값 | 키 | 설명 |
|---|---|---|---|---|---|
| `id` | uuid |  |  | PK | 기본 키(UUID). 애플리케이션이 생성한다. |
| `workspace_id` | uuid |  |  | FK → workspaces, UQ | 이 행이 속한 워크스페이스(테넌트). 모든 조회는 이 값으로 범위를 제한하며, 다른 테이블을 가리키는 FK도 (workspace_id, id) 복합 키라서 다른 워크스페이스의 행을 참조할 수 없다. |
| `provider` | text |  |  | UQ | 플랫폼 이름. |
| `account_ref` | text |  |  | UQ | 플랫폼에서의 계정 식별자. |
| `credential_ref` | text | O |  |  | 인증 정보가 저장된 비밀 저장소의 참조 이름. 비밀 값 자체는 DB에 넣지 않는다. |
| `permissions` | text[] | O |  |  | 이 연결에 부여된 권한 목록. |
| `status` | text |  | `'UNVERIFIED'` |  | 연결 상태. 기본값 ACTIVE. |
| `quota_json` | jsonb | O |  |  | API 호출 한도와 사용량. |
| `created_at` | timestamptz |  | `CURRENT_TIMESTAMP` |  | 행이 처음 저장된 시각(UTC). |

- **유일 제약**: (`workspace_id`, `provider`, `account_ref`)

### offers

**읽기 전용** · 커머스·캠페인

특정 시점의 판매 조건(가격·재고) 스냅샷. 저장 후 수정·삭제가 DB 트리거로 막혀 있다. 광고에 가격을 표시하려면 유효한 스냅샷이 있어야 하며, 품절이거나 기한이 지나면 BLOCKED_OFFER로 멈춘다.

| 컬럼 | 타입 | NULL | 기본값 | 키 | 설명 |
|---|---|---|---|---|---|
| `id` | uuid |  |  | PK | 기본 키(UUID). 애플리케이션이 생성한다. |
| `workspace_id` | uuid |  |  | FK → workspaces | 이 행이 속한 워크스페이스(테넌트). 모든 조회는 이 값으로 범위를 제한하며, 다른 테이블을 가리키는 FK도 (workspace_id, id) 복합 키라서 다른 워크스페이스의 행을 참조할 수 없다. |
| `provider` | text |  |  |  | 가격 정보를 가져온 출처(플랫폼 또는 수동 입력). |
| `snapshot_at` | timestamptz |  |  |  | 가격·재고를 확인한 시각. |
| `currency` | text |  |  |  | 통화 코드(예: KRW). |
| `price_minor` | bigint | O |  |  | 통화 최소 단위로 표시한 가격(원화는 원 단위 정수). NULL이면 가격 미확인. |
| `stock_status` | StockStatus |  | `'UNKNOWN'` |  | 재고 상태. IN_STOCK / OUT_OF_STOCK / UNKNOWN. IN_STOCK만 광고에 쓸 수 있다. |
| `valid_until` | timestamptz | O |  |  | 이 조건을 믿어도 되는 기한. 지나면 다시 확인해야 한다. |
| `raw_ref` | text | O |  |  | 원본 응답이나 화면 캡처의 저장 위치. |
| `evidence_hash` | text |  |  |  | 원본 증빙의 해시. 나중에 가격 표시 근거를 입증할 때 쓴다. |
| `created_at` | timestamptz |  | `CURRENT_TIMESTAMP` |  | 행이 처음 저장된 시각(UTC). |
| `product_version_id` | uuid |  |  | FK → product_versions | 대상 제품 버전(product_versions.id). |
| `variant_id` | uuid | O |  | FK → product_variants | 대상 변형(product_variants.id). NULL이면 제품 버전 전체. |

- **CHECK**: `offers_price_nonneg` — `(((price_minor IS NULL) OR (price_minor >= 0)))`
- **트리거**: `offers_immutable` — UPDATE/DELETE를 거부한다

### affiliate_links

**미사용(예약)** · 커머스·캠페인

제휴 판매용 공식 추적 링크. 임의로 만든 URL이 아니라 플랫폼이 발급한 링크만 광고에 쓸 수 있게 한다.

| 컬럼 | 타입 | NULL | 기본값 | 키 | 설명 |
|---|---|---|---|---|---|
| `id` | uuid |  |  | PK | 기본 키(UUID). 애플리케이션이 생성한다. |
| `workspace_id` | uuid |  |  | FK → workspaces | 이 행이 속한 워크스페이스(테넌트). 모든 조회는 이 값으로 범위를 제한하며, 다른 테이블을 가리키는 FK도 (workspace_id, id) 복합 키라서 다른 워크스페이스의 행을 참조할 수 없다. |
| `official_url` | text |  |  |  | 플랫폼이 발급한 공식 제휴 링크. |
| `attribution_key` | text | O |  |  | 판매를 이 링크로 귀속시키는 추적 키. |
| `media_scope` | text | O |  |  | 링크 사용이 허용된 매체 범위. |
| `expires_at` | timestamptz | O |  |  | 링크 만료 시각. |
| `verified_at` | timestamptz | O |  |  | 링크가 실제로 동작하는지 확인한 시각. |
| `created_at` | timestamptz |  | `CURRENT_TIMESTAMP` |  | 행이 처음 저장된 시각(UTC). |
| `product_version_id` | uuid |  |  | FK → product_versions | 대상 제품 버전(product_versions.id). |
| `offer_id` | uuid | O |  | FK → offers | 이 링크와 연결된 판매 조건(offers.id). |
| `provider_account_id` | uuid | O |  | FK → commerce_accounts | 링크를 발급한 커머스 계정(commerce_accounts.id). |

### destinations

**읽기 전용** · 커머스·캠페인

광고의 CTA(행동 유도)가 시청자를 보내는 곳. 검증되지 않았거나 클릭할 수 없는 형태면 BLOCKED_DESTINATION으로 멈춘다.

| 컬럼 | 타입 | NULL | 기본값 | 키 | 설명 |
|---|---|---|---|---|---|
| `id` | uuid |  |  | PK | 기본 키(UUID). 애플리케이션이 생성한다. |
| `workspace_id` | uuid |  |  | FK → workspaces | 이 행이 속한 워크스페이스(테넌트). 모든 조회는 이 값으로 범위를 제한하며, 다른 테이블을 가리키는 FK도 (workspace_id, id) 복합 키라서 다른 워크스페이스의 행을 참조할 수 없다. |
| `kind` | DestinationKind |  |  |  | 목적지 종류. PROFILE(프로필 링크) / LANDING(랜딩 페이지) / SHOP_TAG(쇼핑 태그) / CLIENT_HANDOFF(고객사에 전달만) / DESCRIPTION_URL(설명란 URL — 클릭 불가라 사용 금지). |
| `url` | text | O |  |  | 목적지 주소. 종류에 따라 없을 수 있다. |
| `external_ref` | text | O |  |  | 플랫폼 안에서의 목적지 식별자(프로필 링크 ID, 쇼핑 태그 ID 등). |
| `verified_at` | timestamptz | O |  |  | 목적지가 실제로 열리고 올바른 제품으로 연결되는지 확인한 시각. NULL이면 미검증이라 쓸 수 없다. |
| `verification_evidence_key` | text | O |  |  | 검증 증빙(화면 캡처 등)의 저장소 키. |
| `policy_version` | text |  |  |  | 검증 당시 적용한 플랫폼 정책 버전. |
| `created_at` | timestamptz |  | `CURRENT_TIMESTAMP` |  | 행이 처음 저장된 시각(UTC). |
| `channel_id` | uuid | O |  | FK → channels | 목적지가 특정 채널에 속할 때 그 채널(channels.id). |
| `rights_id` | uuid | O |  | FK → rights_records | 목적지 사용 권리 기록(rights_records.id). |
| `affiliate_link_id` | uuid | O |  | FK → affiliate_links | 제휴 링크로 연결되는 목적지일 때 그 링크(affiliate_links.id). |

### campaigns

**읽기 전용** · 커머스·캠페인

광고 캠페인. 하나의 제품 버전과 브랜드 버전을 대상으로 기간·예산·목표를 묶는다. 광고 프로젝트는 캠페인에 속한다.

| 컬럼 | 타입 | NULL | 기본값 | 키 | 설명 |
|---|---|---|---|---|---|
| `id` | uuid |  |  | PK | 기본 키(UUID). 애플리케이션이 생성한다. |
| `workspace_id` | uuid |  |  | FK → workspaces | 이 행이 속한 워크스페이스(테넌트). 모든 조회는 이 값으로 범위를 제한하며, 다른 테이블을 가리키는 FK도 (workspace_id, id) 복합 키라서 다른 워크스페이스의 행을 참조할 수 없다. |
| `name` | text |  |  |  | 캠페인 이름. |
| `purpose` | Purpose |  |  |  | 캠페인의 콘텐츠 목적. OWN_PRODUCT / AFFILIATE / CLIENT_AD. 소속 프로젝트의 목적과 같아야 한다. |
| `starts_at` | timestamptz | O |  |  | 캠페인 시작 시각. |
| `ends_at` | timestamptz | O |  |  | 캠페인 종료 시각. 시작보다 빠를 수 없다. |
| `budget_krw` | integer |  |  |  | 캠페인 전체 예산(원). 0 이상. |
| `goal` | OptimizationGoal |  |  |  | 최적화 목표. RETENTION / REACH / CLICKS / CONVERSIONS / CLIENT_APPROVAL. |
| `status` | CampaignStatus |  | `'DRAFT'` |  | 진행 상태. DRAFT / ACTIVE / PAUSED / ENDED. ACTIVE가 아니면 새 광고를 실행할 수 없다. |
| `created_at` | timestamptz |  | `CURRENT_TIMESTAMP` |  | 행이 처음 저장된 시각(UTC). |
| `product_version_id` | uuid |  |  | FK → product_versions | 광고 대상 제품 버전(product_versions.id). |
| `brand_version_id` | uuid |  |  | FK → brand_versions | 적용할 브랜드 가이드 버전(brand_versions.id). |
| `client_id` | uuid | O |  | FK → clients | 고객사 캠페인인 경우 그 고객사(clients.id). |

- **CHECK**: `campaigns_budget_nonneg` — `((budget_krw >= 0))` · `campaigns_date_range` — `(((starts_at IS NULL) OR (ends_at IS NULL) OR (starts_at <= ends_at)))`

### ad_creatives

**미사용(예약)** · 커머스·캠페인

캠페인 안의 광고 소재 한 개(콘셉트·변형 단위). 같은 캠페인에서 여러 변형을 만들어 비교할 때 계보를 추적한다.

| 컬럼 | 타입 | NULL | 기본값 | 키 | 설명 |
|---|---|---|---|---|---|
| `id` | uuid |  |  | PK | 기본 키(UUID). 애플리케이션이 생성한다. |
| `workspace_id` | uuid |  |  | FK → workspaces | 이 행이 속한 워크스페이스(테넌트). 모든 조회는 이 값으로 범위를 제한하며, 다른 테이블을 가리키는 FK도 (workspace_id, id) 복합 키라서 다른 워크스페이스의 행을 참조할 수 없다. |
| `concept` | text |  |  |  | 소재의 콘셉트 설명. |
| `variant_no` | integer |  |  | UQ | 같은 콘셉트 안에서의 변형 번호. |
| `created_at` | timestamptz |  | `CURRENT_TIMESTAMP` |  | 행이 처음 저장된 시각(UTC). |
| `campaign_id` | uuid |  |  | FK → campaigns, UQ | 소속 캠페인(campaigns.id). |
| `project_id` | uuid |  |  | FK → projects, UQ | 이 소재를 만든 프로젝트(projects.id). |
| `parent_creative_id` | uuid | O |  | FK → ad_creatives | 이 소재가 파생된 원본 소재(ad_creatives.id). |
| `approved_render_id` | uuid | O |  | FK → renders | 최종 승인된 렌더(renders.id). |

- **유일 제약**: (`campaign_id`, `project_id`, `variant_no`)

### experiment_assignments

**미사용(예약)** · 커머스·캠페인

소재 비교 실험에서 어떤 소재를 어느 플랫폼·집단·기간에 배정했는지에 대한 기록.

| 컬럼 | 타입 | NULL | 기본값 | 키 | 설명 |
|---|---|---|---|---|---|
| `id` | uuid |  |  | PK | 기본 키(UUID). 애플리케이션이 생성한다. |
| `workspace_id` | uuid |  |  | FK → workspaces | 이 행이 속한 워크스페이스(테넌트). 모든 조회는 이 값으로 범위를 제한하며, 다른 테이블을 가리키는 FK도 (workspace_id, id) 복합 키라서 다른 워크스페이스의 행을 참조할 수 없다. |
| `experiment_id` | text |  |  | UQ | 실험 식별자. |
| `platform` | Platform |  |  | UQ | 실험을 진행한 플랫폼. YOUTUBE / INSTAGRAM. |
| `cohort` | text |  |  |  | 배정된 집단 이름. |
| `window_start` | timestamptz | O |  |  | 노출 기간 시작. |
| `window_end` | timestamptz | O |  |  | 노출 기간 종료. |
| `assignment_type` | text |  |  |  | 배정 방식(무작위, 순차 등). |
| `created_at` | timestamptz |  | `CURRENT_TIMESTAMP` |  | 행이 처음 저장된 시각(UTC). |
| `creative_id` | uuid |  |  | FK → ad_creatives, UQ | 배정된 소재(ad_creatives.id). |

- **유일 제약**: (`experiment_id`, `creative_id`, `platform`)

### click_events

**미사용(예약)** · 커머스·캠페인

목적지 링크 클릭 한 건. 동의 범위 안에서만 수집한다.

| 컬럼 | 타입 | NULL | 기본값 | 키 | 설명 |
|---|---|---|---|---|---|
| `id` | uuid |  |  | PK | 기본 키(UUID). 애플리케이션이 생성한다. |
| `workspace_id` | uuid |  |  | FK → workspaces, UQ | 이 행이 속한 워크스페이스(테넌트). 모든 조회는 이 값으로 범위를 제한하며, 다른 테이블을 가리키는 FK도 (workspace_id, id) 복합 키라서 다른 워크스페이스의 행을 참조할 수 없다. |
| `event_id` | text |  |  | UQ | 수집 시스템이 부여한 이벤트 ID. 중복 수신을 걸러낸다. |
| `occurred_at` | timestamptz |  |  |  | 클릭이 발생한 시각. |
| `attribution_method` | text |  |  |  | 클릭을 소재에 귀속시킨 방법. |
| `consent_scope` | text |  |  |  | 이 데이터를 수집·사용할 수 있는 동의 범위. |
| `created_at` | timestamptz |  | `CURRENT_TIMESTAMP` |  | 행이 처음 저장된 시각(UTC). |
| `destination_id` | uuid |  |  | FK → destinations | 클릭된 목적지(destinations.id). |
| `creative_id` | uuid | O |  | FK → ad_creatives | 클릭을 유도한 소재(ad_creatives.id). |
| `landing_page_id` | uuid | O |  |  | 클릭이 일어난 랜딩 페이지. |
| `src_platform` | text | O |  |  | 랜딩 URL의 src 파라미터로 추정한 유입 플랫폼(yt / ig / tt / ot). IP·쿠키는 저장하지 않는다. |
| `tracking_link_id` | uuid | O |  | FK → tracking_links | 클릭이 일어난 추적 링크(영상×플랫폼×상품). 랜딩 이외 경로면 NULL. |

- **유일 제약**: (`workspace_id`, `event_id`)

### commerce_report_imports

**미사용(예약)** · 커머스·캠페인

커머스 플랫폼의 수익 보고서 파일을 가져온 이력. 같은 파일을 두 번 반영하지 않도록 파일 해시를 남긴다.

| 컬럼 | 타입 | NULL | 기본값 | 키 | 설명 |
|---|---|---|---|---|---|
| `id` | uuid |  |  | PK | 기본 키(UUID). 애플리케이션이 생성한다. |
| `workspace_id` | uuid |  |  | FK → workspaces | 이 행이 속한 워크스페이스(테넌트). 모든 조회는 이 값으로 범위를 제한하며, 다른 테이블을 가리키는 FK도 (workspace_id, id) 복합 키라서 다른 워크스페이스의 행을 참조할 수 없다. |
| `period_start` | timestamptz |  |  |  | 보고서 대상 기간의 시작. |
| `period_end` | timestamptz |  |  |  | 보고서 대상 기간의 끝. 시작보다 빠를 수 없다. |
| `file_hash` | text |  |  | UQ | 보고서 파일의 해시. |
| `schema_version` | text |  |  |  | 보고서 형식 버전. |
| `status` | ImportStatus |  | `'DRY_RUN'` |  | 가져오기 상태. DRY_RUN(검증만) / COMMITTED(반영 완료) / REJECTED(거부). |
| `imported_at` | timestamptz |  | `CURRENT_TIMESTAMP` |  | 가져온 시각. |
| `created_at` | timestamptz |  | `CURRENT_TIMESTAMP` |  | 행이 처음 저장된 시각(UTC). |
| `account_id` | uuid |  |  | FK → commerce_accounts, UQ | 보고서의 출처 계정(commerce_accounts.id). |
| `imported_by_id` | uuid | O |  | FK → users | 가져오기를 실행한 사용자(users.id). |

- **유일 제약**: (`account_id`, `file_hash`)
- **CHECK**: `report_period_range` — `((period_start <= period_end))`

### revenue_events

**미사용(예약)** · 커머스·캠페인

판매·수수료·취소 등 수익 이벤트 한 건. 추가만 가능하며(수정·삭제는 DB 트리거로 차단) 정정은 revision을 올린 새 행으로 남긴다.

| 컬럼 | 타입 | NULL | 기본값 | 키 | 설명 |
|---|---|---|---|---|---|
| `id` | uuid |  |  | PK | 기본 키(UUID). 애플리케이션이 생성한다. |
| `workspace_id` | uuid |  |  | FK → workspaces | 이 행이 속한 워크스페이스(테넌트). 모든 조회는 이 값으로 범위를 제한하며, 다른 테이블을 가리키는 FK도 (workspace_id, id) 복합 키라서 다른 워크스페이스의 행을 참조할 수 없다. |
| `external_event_id` | text |  |  | UQ | 플랫폼이 부여한 이벤트 ID. |
| `revision` | integer |  |  | UQ | 같은 이벤트의 정정 차수. 환불·취소 등으로 정정할 때마다 올린 새 행을 추가한다. |
| `type` | text |  |  |  | 이벤트 종류(판매, 수수료, 취소 등). |
| `amount_minor` | bigint |  |  |  | 통화 최소 단위 금액. |
| `currency` | text |  |  |  | 통화 코드. |
| `event_date` | timestamptz |  |  |  | 이벤트가 발생한 날짜. |
| `status` | RevenueStatus |  |  |  | 확정 상태. PENDING(미확정) / CONFIRMED(확정) / REVERSED(취소됨). |
| `provenance` | jsonb |  |  |  | 이 값이 어디서 왔는지(보고서 파일, 행 번호 등). |
| `created_at` | timestamptz |  | `CURRENT_TIMESTAMP` |  | 행이 처음 저장된 시각(UTC). |
| `account_id` | uuid |  |  | FK → commerce_accounts, UQ | 출처 커머스 계정(commerce_accounts.id). |
| `campaign_id` | uuid | O |  | FK → campaigns | 귀속된 캠페인(campaigns.id). |
| `creative_id` | uuid | O |  | FK → ad_creatives | 귀속된 소재(ad_creatives.id). |
| `report_import_id` | uuid | O |  | FK → commerce_report_imports | 이 행을 만든 보고서 가져오기(commerce_report_imports.id). |
| `attribution_level` | AttributionLevel |  | `'CAMPAIGN'` |  | 귀속 수준. TRACKING_LINK(영상×플랫폼) / CAMPAIGN / ACCOUNT. 영상별 귀속이 불가능하면 CAMPAIGN 이하로만 집계한다. |
| `tracking_link_id` | uuid | O |  | FK → tracking_links | 서브ID로 귀속된 추적 링크. 서브ID가 없으면 NULL. |

- **유일 제약**: (`account_id`, `external_event_id`, `revision`)
- **트리거**: `revenue_events_append_only` — UPDATE/DELETE를 거부한다

### series

**미사용(예약)** · 프로젝트·생성

엔터테인먼트 콘텐츠의 시리즈. 여러 편에 걸쳐 세계관과 스타일을 일관되게 유지하기 위한 설정집이다.

| 컬럼 | 타입 | NULL | 기본값 | 키 | 설명 |
|---|---|---|---|---|---|
| `id` | uuid |  |  | PK | 기본 키(UUID). 애플리케이션이 생성한다. |
| `workspace_id` | uuid |  |  | FK → workspaces | 이 행이 속한 워크스페이스(테넌트). 모든 조회는 이 값으로 범위를 제한하며, 다른 테이블을 가리키는 FK도 (workspace_id, id) 복합 키라서 다른 워크스페이스의 행을 참조할 수 없다. |
| `name` | text |  |  |  | 시리즈 이름. |
| `style_version` | text |  |  |  | 적용 중인 스타일 가이드 버전. |
| `bible_json` | jsonb |  |  |  | 세계관, 등장인물 관계, 금지 사항 등 설정집. |
| `created_at` | timestamptz |  | `CURRENT_TIMESTAMP` |  | 행이 처음 저장된 시각(UTC). |

### characters

**미사용(예약)** · 프로젝트·생성

재사용하는 캐릭터의 설정(외형·성격·목소리). 버전을 올려 변경 이력을 남긴다.

| 컬럼 | 타입 | NULL | 기본값 | 키 | 설명 |
|---|---|---|---|---|---|
| `id` | uuid |  |  | PK | 기본 키(UUID). 애플리케이션이 생성한다. |
| `workspace_id` | uuid |  |  | FK → workspaces, UQ | 이 행이 속한 워크스페이스(테넌트). 모든 조회는 이 값으로 범위를 제한하며, 다른 테이블을 가리키는 FK도 (workspace_id, id) 복합 키라서 다른 워크스페이스의 행을 참조할 수 없다. |
| `name` | text |  |  | UQ | 캐릭터 이름. |
| `version` | integer |  |  | UQ | 캐릭터 설정의 버전 번호. |
| `profile_json` | jsonb |  |  |  | 외형, 성격, 말투 등 설정. |
| `voice_ref` | text | O |  |  | 목소리(TTS 음성) 참조. |
| `created_at` | timestamptz |  | `CURRENT_TIMESTAMP` |  | 행이 처음 저장된 시각(UTC). |
| `series_id` | uuid | O |  | FK → series | 소속 시리즈(series.id). |
| `rights_id` | uuid | O |  | FK → rights_records | 캐릭터(실존 인물 포함) 사용 권리 기록(rights_records.id). |

- **유일 제약**: (`workspace_id`, `name`, `version`)

### projects

**사용 중** · 프로젝트·생성

영상 한 편을 만드는 작업. 요청 내용, 현재 상태, 실행 계획과 중간 산출물이 모두 여기에 있다. 시스템의 중심 테이블이다.

| 컬럼 | 타입 | NULL | 기본값 | 키 | 설명 |
|---|---|---|---|---|---|
| `id` | uuid |  |  | PK | 기본 키(UUID). 애플리케이션이 생성한다. |
| `workspace_id` | uuid |  |  | FK → workspaces | 이 행이 속한 워크스페이스(테넌트). 모든 조회는 이 값으로 범위를 제한하며, 다른 테이블을 가리키는 FK도 (workspace_id, id) 복합 키라서 다른 워크스페이스의 행을 참조할 수 없다. |
| `schema_version` | text |  | `'2.0'` |  | 요청 계약의 버전(2.0 또는 2.1). |
| `purpose` | Purpose |  |  |  | 콘텐츠 목적. ENTERTAINMENT / OWN_PRODUCT / AFFILIATE / CLIENT_AD. 형식·스타일과 독립된 축이다. |
| `format` | Format |  |  |  | 제작 형식. DANCE, MINIATURE, PRODUCT_SHOWCASE, UGC, DRAMA 등. 목적·스타일과 독립된 축이다. |
| `style` | Style |  |  |  | 시각적 스타일. REALISTIC / ANIMATION_3D / ANIMATION_2D / CINEMATIC / MIXED. |
| `execution_mode` | ExecutionMode |  |  |  | AI 실행 위치 정책. LOCAL_ONLY(로컬만) / CLOUD_ONLY(클라우드만) / HYBRID(로컬 우선, 클라우드는 허용+관리자 승인이 있을 때만). |
| `optimization_goal` | OptimizationGoal |  |  |  | 최적화 목표. 엔터테인먼트는 RETENTION 또는 REACH만 가능하다. |
| `duration_sec` | integer |  |  |  | 완성 영상 길이(초). 5~60. |
| `aspect_ratio` | text |  | `'9:16'` |  | 화면 비율. 현재 9:16만 허용한다. |
| `language` | text |  |  |  | 대사·자막 언어(예: ko-KR). |
| `max_cost_krw` | integer |  |  |  | 이 프로젝트가 쓸 수 있는 비용 한도(원). 예약+정산 합계가 이 값을 넘는 호출은 실행되지 않는다. |
| `allow_cloud_fallback` | boolean |  | `false` |  | HYBRID에서 클라우드 모델 사용을 요청자가 허용했는지 여부. HYBRID가 아니면 항상 false. true여도 관리자 승인(EXTERNAL_FALLBACK)이 따로 필요하다. |
| `auto_publish` | boolean |  | `false` |  | 자동 발행 여부. 항상 false여야 한다(CHECK). 발행은 반드시 사람의 승인을 거친 별도 요청으로만 한다. |
| `variant_count` | integer |  | `1` |  | 만들 변형 수. 1~10. 현재 런타임은 1만 지원한다. |
| `config_json` | jsonb |  |  |  | 프로젝트 생성 시 받은 요청 원문 전체(project.schema.json 형식). 생성 후 바뀌지 않는다. 입력 에셋·제품·음원 ID 등은 이 안에 있다. |
| `snapshot_json` | jsonb | O |  |  | 실행 시작 시 고정한 참조 데이터 사본(권리, 제품 버전, 변형, claim, 목적지, 가격 등). 이후 원본이 바뀌어도 이 프로젝트가 무엇을 근거로 했는지 알 수 있다. |
| `snapshot_hash` | text | O |  |  | snapshot_json의 SHA-256. 승인 시점 이후 근거 데이터가 바뀌었는지 비교하는 데 쓴다. |
| `state` | ProjectState |  | `'DRAFT'` |  | 프로젝트 상태. DRAFT → VALIDATING → READY → GENERATING → QUALITY_CHECK → RENDERING → FINAL_QA → AD_COMPLIANCE → REVIEW_REQUIRED → APPROVED → SCHEDULED → PUBLISHING → PUBLISHED 순으로 진행하며, BLOCKED_* / FAILED / SUBMIT_UNKNOWN 등에서 멈춘다. |
| `state_reason` | text | O |  |  | 현재 상태에 이르게 된 이유 코드들을 '; '로 이은 문자열(검색용). 원본 배열은 runtime_json.stateReasons에 있다. |
| `version` | integer |  | `1` |  | 낙관적 잠금 버전. 프로젝트가 바뀔 때마다 올라가며, 읽었을 때의 값과 다르면 쓰기가 거부된다(409). |
| `updated_at` | timestamptz |  |  |  | 행이 마지막으로 수정된 시각(UTC). ORM이 자동으로 갱신한다. |
| `created_at` | timestamptz |  | `CURRENT_TIMESTAMP` |  | 행이 처음 저장된 시각(UTC). |
| `campaign_id` | uuid | O |  | FK → campaigns | 광고 프로젝트가 속한 캠페인(campaigns.id). 엔터테인먼트면 NULL. |
| `client_id` | uuid | O |  | FK → clients | 고객사 광고인 경우 그 고객사(clients.id). 아직 런타임이 채우지 않는다. |
| `series_id` | uuid | O |  | FK → series | 시리즈물인 경우 그 시리즈(series.id). 아직 런타임이 채우지 않는다. |
| `approved_render_id` | uuid | O |  | FK → renders | 현재 유효하게 승인된 렌더(renders.id). 승인이 철회되면 NULL로 돌아간다. |
| `created_by_id` | uuid | O |  | FK → users | 프로젝트를 만든 사용자(users.id). |
| `runtime_json` | jsonb | O |  |  | 전용 컬럼이 없는 실행 상태 전체: 실행 계획(DAG 노드별 상태), 스토리보드, 씬별 산출물과 QA 결과, 자막 문구, 표시 문구, 광고 심사 결과, 모델 선택 감사 기록, 현재 렌더 ID. |
| `lease_owner` | text | O |  |  | 지금 이 프로젝트를 처리 중인 워커의 임시 토큰. NULL이면 아무도 처리하고 있지 않다. 같은 프로젝트를 두 워커가 동시에 진행하지 못하게 한다. |
| `lease_expires_at` | timestamptz | O |  |  | 실행 점유(lease)가 만료되는 시각. 워커가 죽어도 이 시각이 지나면 다른 워커가 이어받는다. lease_owner와 항상 함께 NULL이거나 함께 값이 있다. |
| `archived_at` | timestamptz | O |  |  | 보관 처리 시각. 보관된 영상은 기본 목록에서 숨긴다. |
| `automation_rule_id` | uuid | O |  |  | 이 영상을 만든 자동화 규칙. 수동 시작이면 NULL. |
| `concept_draft_id` | uuid | O |  |  | 이 영상이 된 시안(concept_drafts). 시안 없이 만든 영상은 NULL. |
| `external_json` | jsonb | O |  |  | 외부 영상 메타(썸네일 URL, 원래 게시 시각, 메모). EXTERNAL에서만 쓴다. |
| `origin` | ProjectOrigin |  | `'SYSTEM'` |  | SYSTEM(이 플랫폼에서 만든 영상) / EXTERNAL(외부에서 만든 영상의 기록). EXTERNAL은 상태가 PUBLISHED로 고정되고 렌더·승인·발행 경로가 없다(CHECK). |
| `title` | text | O |  |  | 라이브러리에 보이는 영상 제목. 비어 있으면 스토리보드 제목이나 주제를 쓴다. |

- **CHECK**: `projects_aspect_ratio` — `((aspect_ratio = '9:16'))` · `projects_duration_range` — `(((duration_sec >= 5) AND (duration_sec <= 60)))` · `projects_entertainment_goal` — `(((purpose <> 'ENTERTAINMENT') OR (optimization_goal = ANY (ARRAY['RETENTION', 'REACH']))))` · `projects_external_published_chk` — `(((origin <> 'EXTERNAL') OR (state = 'PUBLISHED')))` · `projects_fallback_only_hybrid` — `(((execution_mode = 'HYBRID') OR (allow_cloud_fallback = false)))` · `projects_lease_pair` — `(((lease_owner IS NULL) = (lease_expires_at IS NULL)))` · `projects_max_cost_nonneg` — `((max_cost_krw >= 0))` · `projects_no_auto_publish` — `((auto_publish = false))` · `projects_variant_count_range` — `(((variant_count >= 1) AND (variant_count <= 10)))` · `projects_version_positive` — `((version >= 1))`

### scenes

**미사용(예약)** · 프로젝트·생성

스토리보드의 씬 한 개를 행으로 정규화한 테이블. 현재는 씬 정보가 projects.runtime_json 안에 들어 있어 이 테이블은 비어 있다.

| 컬럼 | 타입 | NULL | 기본값 | 키 | 설명 |
|---|---|---|---|---|---|
| `id` | uuid |  |  | PK | 기본 키(UUID). 애플리케이션이 생성한다. |
| `workspace_id` | uuid |  |  | FK → workspaces | 이 행이 속한 워크스페이스(테넌트). 모든 조회는 이 값으로 범위를 제한하며, 다른 테이블을 가리키는 FK도 (workspace_id, id) 복합 키라서 다른 워크스페이스의 행을 참조할 수 없다. |
| `script_version` | integer |  |  | UQ | 스토리보드(대본)의 버전. |
| `position` | integer |  |  | UQ | 영상 안에서의 순서(0부터). |
| `scene_key` | text |  |  | UQ | 스토리보드 안의 씬 식별자(s1, s2 …). |
| `start_ms` | integer |  |  |  | 씬 시작 시점(밀리초). |
| `duration_ms` | integer |  |  |  | 씬 길이(밀리초). 1,000~10,000. |
| `scene_purpose` | text |  |  |  | 씬의 역할(HOOK, PROBLEM, DEMO, PRODUCT_REVEAL, CTA 등). |
| `render_strategy` | text |  |  |  | 씬 제작 방식(GENERATIVE = AI 생성, LOCKED_COMPOSITE = 제품 원본 고정 합성 등). |
| `spec_json` | jsonb |  |  |  | 씬의 상세 지시(프롬프트, 대사, 자막 등). |
| `reference_assets` | jsonb |  |  |  | 씬이 참조하는 에셋 목록. |
| `state` | text |  | `'PENDING'` |  | 씬 진행 상태. 기본값 PENDING. |
| `created_at` | timestamptz |  | `CURRENT_TIMESTAMP` |  | 행이 처음 저장된 시각(UTC). |
| `project_id` | uuid |  |  | FK → projects, UQ | 소속 프로젝트(projects.id). |

- **유일 제약**: (`project_id`, `script_version`, `position`) · (`project_id`, `script_version`, `scene_key`)
- **CHECK**: `scenes_time_range` — `(((start_ms >= 0) AND ((duration_ms >= 1000) AND (duration_ms <= 10000)) AND ("position" >= 0)))`

### generation_jobs

**사용 중** · 프로젝트·생성

AI에게 맡긴 "논리적 요청" 한 건(예: 씬 s2의 영상 생성). 같은 요청은 logical_key가 같아서 재실행·재배달이 일어나도 한 번만 수행된다.

| 컬럼 | 타입 | NULL | 기본값 | 키 | 설명 |
|---|---|---|---|---|---|
| `id` | uuid |  |  | PK | 기본 키(UUID). 애플리케이션이 생성한다. |
| `workspace_id` | uuid |  |  | FK → workspaces, UQ | 이 행이 속한 워크스페이스(테넌트). 모든 조회는 이 값으로 범위를 제한하며, 다른 테이블을 가리키는 FK도 (workspace_id, id) 복합 키라서 다른 워크스페이스의 행을 참조할 수 없다. |
| `node_key` | text |  |  |  | 이 요청을 만든 실행 계획(DAG)의 노드 이름(storyboard, generate, motion, audio, scene_qa 등). |
| `capability` | Capability |  |  |  | 필요한 AI 기능. SCRIPT, IMAGE_GENERATE, IMAGE_TO_VIDEO, MOTION_TRANSFER, TTS, QUALITY_CHECK 등. 이 기능으로 Model Registry에서 모델을 고른다. |
| `state` | JobState |  | `'QUEUED'` |  | 요청 상태. QUEUED(아직 성공한 시도 없음) / SUCCEEDED / FAILED. 나머지 값은 예약되어 있다. |
| `logical_key` | text |  |  | UQ | 요청의 멱등 키. 프로젝트·씬·기능·입력 해시·재생성 차수로 만든 해시이며 워크스페이스 안에서 유일하다. |
| `input_hash` | text |  |  |  | 입력(에셋, 프롬프트, 길이, 옵션)의 해시. |
| `updated_at` | timestamptz |  |  |  | 행이 마지막으로 수정된 시각(UTC). ORM이 자동으로 갱신한다. |
| `created_at` | timestamptz |  | `CURRENT_TIMESTAMP` |  | 행이 처음 저장된 시각(UTC). |
| `project_id` | uuid |  |  | FK → projects | 소속 프로젝트(projects.id). |
| `scene_id` | uuid | O |  | FK → scenes | 정규화된 씬(scenes.id). scenes 테이블을 아직 쓰지 않아 항상 NULL이다. |
| `scene_key` | text | O |  |  | 스토리보드 안의 씬 식별자(s1, s2 …). 씬과 무관한 요청(대본 생성 등)은 NULL. |
| `artifact_json` | jsonb | O |  |  | 성공한 결과물: 파일 위치(uri), 해시, 길이, 사용한 모델 키, 텍스트 결과. 같은 요청이 다시 오면 호출 없이 이 값을 돌려준다. |

- **유일 제약**: (`workspace_id`, `logical_key`)

### generation_attempts

**사용 중** · 프로젝트·생성

논리적 요청을 실제 모델에 한 번 호출한 기록. 실패해서 다른 모델로 넘어가거나 재시도하면 같은 job 아래에 행이 늘어난다. 호출 전에 먼저 저장하므로 프로세스가 죽어도 "호출했을 수 있음"이 남는다.

| 컬럼 | 타입 | NULL | 기본값 | 키 | 설명 |
|---|---|---|---|---|---|
| `id` | uuid |  |  | PK | 기본 키(UUID). 애플리케이션이 생성한다. |
| `workspace_id` | uuid |  |  | FK → workspaces | 이 행이 속한 워크스페이스(테넌트). 모든 조회는 이 값으로 범위를 제한하며, 다른 테이블을 가리키는 FK도 (workspace_id, id) 복합 키라서 다른 워크스페이스의 행을 참조할 수 없다. |
| `attempt_no` | integer |  |  | UQ | 같은 요청 안에서의 시도 순번(1부터). |
| `provider` | text |  |  |  | 호출한 Provider Adapter의 키. |
| `model_key` | text |  |  |  | 호출한 모델의 Model Registry 키. |
| `model_version` | text | O |  |  | 호출 당시의 모델 버전. 아직 런타임이 채우지 않는다. |
| `workflow_hash` | text | O |  |  | 로컬 워크플로(예: ComfyUI 그래프)의 해시. 아직 런타임이 채우지 않는다. |
| `execution_location` | ExecutionLocation |  |  |  | 실행 위치. LOCAL(로컬 GPU) / CLOUD(외부 API). |
| `external_id` | text | O |  |  | 공급자가 돌려준 작업 ID. 접수가 확인되기 전에는 NULL. |
| `state` | AttemptState |  | `'QUEUED'` |  | 시도 상태. SUBMITTING(제출 중) → RUNNING(접수됨) → SUCCEEDED / FAILED. SUBMIT_UNKNOWN은 접수 여부를 알 수 없어 사람이 확인해야 하는 상태, NOT_ACCEPTED는 확인 결과 접수되지 않은 것으로 정리된 상태. |
| `error_code` | text | O |  |  | 실패 이유. TRANSIENT:로 시작하면 일시 오류, INTERRUPTED_IN_FLIGHT는 호출 도중 프로세스가 중단된 경우. |
| `error_detail` | jsonb | O |  |  | 공급자가 돌려준 오류 상세. 아직 런타임이 채우지 않는다. |
| `submitted_at` | timestamptz | O |  |  | 제출을 시작한 시각. |
| `completed_at` | timestamptz | O |  |  | 성공·실패·미접수로 종료된 시각. 진행 중이면 NULL. |
| `created_at` | timestamptz |  | `CURRENT_TIMESTAMP` |  | 행이 처음 저장된 시각(UTC). |
| `job_id` | uuid |  |  | FK → generation_jobs, UQ | 소속 논리적 요청(generation_jobs.id). |
| `output_asset_id` | uuid | O |  | FK → assets | 결과물을 에셋으로 등록했을 때 그 에셋(assets.id). 아직 런타임이 채우지 않는다. |
| `reserved_krw` | integer |  | `0` |  | 이 호출을 위해 예산에서 미리 잡아 둔 금액(원). 미접수로 정리될 때 이 금액만큼 예약을 푼다. |

- **유일 제약**: (`job_id`, `attempt_no`)
- **CHECK**: `attempts_no_positive` — `((attempt_no >= 1))` · `generation_attempts_reserved_nonneg` — `((reserved_krw >= 0))`

### cost_ledger

**사용 중** · 프로젝트·생성

비용 원장. 추가만 가능하다(수정·삭제는 DB 트리거로 차단). 프로젝트가 쓴 금액 = RESERVE 합 − RELEASE 합 + SETTLE 합이며, 이 값이 projects.max_cost_krw를 넘는 예약은 거부된다.

| 컬럼 | 타입 | NULL | 기본값 | 키 | 설명 |
|---|---|---|---|---|---|
| `id` | uuid |  |  | PK | 기본 키(UUID). 애플리케이션이 생성한다. |
| `workspace_id` | uuid |  |  | FK → workspaces | 이 행이 속한 워크스페이스(테넌트). 모든 조회는 이 값으로 범위를 제한하며, 다른 테이블을 가리키는 FK도 (workspace_id, id) 복합 키라서 다른 워크스페이스의 행을 참조할 수 없다. |
| `type` | LedgerType |  |  |  | 기록 종류. RESERVE(호출 전 예상액 예약) / SETTLE(실제 청구액 확정) / RELEASE(예약 해제). |
| `amount_krw` | integer |  |  |  | 금액(원). 0 이상. 부호는 type이 결정한다. |
| `provider_amount_micro_usd` | bigint | O |  |  | 공급자가 청구한 금액(100만분의 1 USD). SETTLE에만 있다. |
| `currency` | text |  | `'KRW'` |  | amount_krw의 통화. 항상 KRW. |
| `fx_snapshot` | jsonb | O |  |  | 환산에 쓴 환율 정보({usdKrw}). 현재는 설계서의 고정 환율 1,450원이다. |
| `price_version` | text | O |  |  | 금액 계산에 쓴 Model Registry 가격표 버전. 아직 런타임이 채우지 않는다. |
| `event_key` | text |  |  | UQ | 멱등 키. reserve:/settle:/release: 뒤에 시도 ID가 붙는다. 전체에서 유일해서 같은 이벤트가 두 번 기록되지 않는다. |
| `note` | text | O |  |  | 사람이 남기는 메모. |
| `created_at` | timestamptz |  | `CURRENT_TIMESTAMP` |  | 행이 처음 저장된 시각(UTC). |
| `project_id` | uuid |  |  | FK → projects | 비용이 발생한 프로젝트(projects.id). |
| `attempt_id` | uuid | O |  | FK → generation_attempts | 비용이 발생한 모델 호출(generation_attempts.id). |

- **유일 제약**: (`event_key`)
- **CHECK**: `cost_ledger_amount_nonneg` — `(((amount_krw >= 0) AND ((provider_amount_micro_usd IS NULL) OR (provider_amount_micro_usd >= 0))))`
- **트리거**: `cost_ledger_append_only` — UPDATE/DELETE를 거부한다

### quality_reports

**미사용(예약)** · 프로젝트·생성

씬·에셋·렌더에 대한 품질 검사 결과를 행으로 정규화한 테이블. 현재는 QA 결과가 projects.runtime_json 안에 들어 있어 이 테이블은 비어 있다.

| 컬럼 | 타입 | NULL | 기본값 | 키 | 설명 |
|---|---|---|---|---|---|
| `id` | uuid |  |  | PK | 기본 키(UUID). 애플리케이션이 생성한다. |
| `workspace_id` | uuid |  |  | FK → workspaces | 이 행이 속한 워크스페이스(테넌트). 모든 조회는 이 값으로 범위를 제한하며, 다른 테이블을 가리키는 FK도 (workspace_id, id) 복합 키라서 다른 워크스페이스의 행을 참조할 수 없다. |
| `kind` | text |  |  |  | 검사 종류(기술 검사, 모션 평가, 광고 평가 등). |
| `checks_json` | jsonb |  |  |  | 검사 항목별 결과. |
| `hard_fail_codes` | text[] | O |  |  | 하나라도 있으면 점수와 무관하게 불합격인 치명 항목 코드 목록. |
| `ai_score` | integer | O |  |  | AI 평가 점수(0~100). |
| `human_score` | integer | O |  |  | 사람이 매긴 점수(0~100). |
| `passed` | boolean |  |  |  | 최종 합격 여부. |
| `created_at` | timestamptz |  | `CURRENT_TIMESTAMP` |  | 행이 처음 저장된 시각(UTC). |
| `project_id` | uuid |  |  | FK → projects | 대상 프로젝트(projects.id). |
| `scene_id` | uuid | O |  | FK → scenes | 대상 씬(scenes.id). |
| `asset_id` | uuid | O |  | FK → assets | 대상 에셋(assets.id). |
| `render_id` | uuid | O |  | FK → renders | 대상 렌더(renders.id). |
| `reviewer_id` | uuid | O |  | FK → users | 검사한 사용자(users.id). |

### renders

**사용 중** · 프로젝트·생성

편집을 마친 완성 영상의 한 버전. 씬을 다시 생성하면 새 버전 행이 추가되고 기존 행은 그대로 남는다.

| 컬럼 | 타입 | NULL | 기본값 | 키 | 설명 |
|---|---|---|---|---|---|
| `id` | uuid |  |  | PK | 기본 키(UUID). 애플리케이션이 생성한다. |
| `workspace_id` | uuid |  |  | FK → workspaces | 이 행이 속한 워크스페이스(테넌트). 모든 조회는 이 값으로 범위를 제한하며, 다른 테이블을 가리키는 FK도 (workspace_id, id) 복합 키라서 다른 워크스페이스의 행을 참조할 수 없다. |
| `version` | integer |  |  | UQ | 프로젝트 안에서 1부터 올라가는 렌더 버전. |
| `edit_spec_hash` | text |  |  |  | 편집 지시서(클립 순서, 자막, 표시 문구, CTA)의 해시. 승인 바인딩에 들어간다. |
| `manifest_json` | jsonb |  |  |  | 편집 지시서(editSpec)와 출력 정보(output: 파일 위치, 해시, 해상도·fps·길이 측정값). |
| `manifest_hash` | text |  |  |  | 매니페스트의 해시. 현재는 edit_spec_hash와 같은 값이다. |
| `output_sha256` | text | O |  |  | 완성 영상 파일의 SHA-256. 승인은 이 해시에 묶이므로 파일이 바뀌면 승인이 무효가 된다. |
| `created_at` | timestamptz |  | `CURRENT_TIMESTAMP` |  | 행이 처음 저장된 시각(UTC). |
| `project_id` | uuid |  |  | FK → projects, UQ | 소속 프로젝트(projects.id). |
| `output_asset_id` | uuid | O |  | FK → assets | 완성 영상을 에셋으로 등록했을 때 그 에셋(assets.id). 아직 런타임이 채우지 않는다. |
| `cause` | RenderCause |  | `'INITIAL'` |  | 이 버전이 생긴 원인. INITIAL(최초) / AUTO_REGEN(자동 QA 재생성) / HUMAN_FEEDBACK(사람 장면 피드백) / CAPTION(캡션 변경). |
| `parent_render_id` | uuid | O |  |  | 바로 이전 버전 렌더. 최초 렌더는 NULL. |

- **유일 제약**: (`project_id`, `version`)
- **CHECK**: `renders_version_positive` — `((version >= 1))`

### ad_compliance_reports

**미사용(예약)** · 검수·승인·발행

광고 심사 결과(제품 일관성, 문구, 표시 의무)를 행으로 정규화한 테이블. 현재는 심사 결과가 projects.runtime_json 안에 들어 있어 이 테이블은 비어 있다.

| 컬럼 | 타입 | NULL | 기본값 | 키 | 설명 |
|---|---|---|---|---|---|
| `id` | uuid |  |  | PK | 기본 키(UUID). 애플리케이션이 생성한다. |
| `workspace_id` | uuid |  |  | FK → workspaces | 이 행이 속한 워크스페이스(테넌트). 모든 조회는 이 값으로 범위를 제한하며, 다른 테이블을 가리키는 FK도 (workspace_id, id) 복합 키라서 다른 워크스페이스의 행을 참조할 수 없다. |
| `policy_version` | text |  |  |  | 심사에 적용한 정책 버전. |
| `product_qa` | jsonb |  |  |  | 제품 일관성 검사 결과(원본 해시 일치, 재생성 여부 등). |
| `claims_qa` | jsonb |  |  |  | 문구 검사 결과(승인된 claim 범위 준수 여부). |
| `disclosure_qa` | jsonb |  |  |  | 표시 의무 검사 결과(AI 생성 표시, 광고 표시 등). |
| `hard_fail_codes` | text[] | O |  |  | 치명 항목 코드 목록(PRODUCT_HASH_MISMATCH, DISCLOSURE_MISSING 등). |
| `score` | integer | O |  |  | 심사 점수(0~100). |
| `passed` | boolean |  |  |  | 합격 여부. |
| `created_at` | timestamptz |  | `CURRENT_TIMESTAMP` |  | 행이 처음 저장된 시각(UTC). |
| `render_id` | uuid |  |  | FK → renders | 심사 대상 렌더(renders.id). |
| `review_id` | uuid | O |  | FK → quality_reports | 연결된 고객 검수(client_reviews.id). |
| `reviewer_id` | uuid | O |  | FK → users | 사람이 재검토한 경우 그 사용자(users.id). |

### client_reviews

**미사용(예약)** · 검수·승인·발행

고객사 검수 담당자가 소재에 대해 내린 결정과 수정 요청의 이력.

| 컬럼 | 타입 | NULL | 기본값 | 키 | 설명 |
|---|---|---|---|---|---|
| `id` | uuid |  |  | PK | 기본 키(UUID). 애플리케이션이 생성한다. |
| `workspace_id` | uuid |  |  | FK → workspaces | 이 행이 속한 워크스페이스(테넌트). 모든 조회는 이 값으로 범위를 제한하며, 다른 테이블을 가리키는 FK도 (workspace_id, id) 복합 키라서 다른 워크스페이스의 행을 참조할 수 없다. |
| `revision_no` | integer |  |  | UQ | 같은 소재에 대한 검수 차수. |
| `decision` | ReviewDecision |  |  |  | 결정. APPROVED / CHANGES_REQUESTED / REJECTED. |
| `feedback` | text | O |  |  | 수정 요청이나 의견. |
| `approved_hash` | text | O |  |  | 승인한 경우, 승인 대상 내용의 해시. |
| `created_at` | timestamptz |  | `CURRENT_TIMESTAMP` |  | 행이 처음 저장된 시각(UTC). |
| `creative_id` | uuid |  |  | FK → ad_creatives, UQ | 검수 대상 소재(ad_creatives.id). |
| `render_id` | uuid |  |  | FK → renders | 검수 대상 렌더(renders.id). |
| `actor_id` | uuid |  |  | FK → users | 검수한 사용자(users.id). |

- **유일 제약**: (`creative_id`, `revision_no`)

### approvals

**사용 중** · 검수·승인·발행

완성 영상에 대한 사람의 검수 승인. 영상 파일, 편집 지시서, 자막 문구, CTA 목적지, 게시 채널, 근거 데이터 스냅샷, 표시 문구, 정책 버전을 하나의 해시로 묶어 승인하므로, 그중 하나라도 바뀌면 승인이 무효가 된다. 행은 수정하지 않고 철회만 한다.

| 컬럼 | 타입 | NULL | 기본값 | 키 | 설명 |
|---|---|---|---|---|---|
| `id` | uuid |  |  | PK | 기본 키(UUID). 애플리케이션이 생성한다. |
| `workspace_id` | uuid |  |  | FK → workspaces | 이 행이 속한 워크스페이스(테넌트). 모든 조회는 이 값으로 범위를 제한하며, 다른 테이블을 가리키는 FK도 (workspace_id, id) 복합 키라서 다른 워크스페이스의 행을 참조할 수 없다. |
| `kind` | ApprovalKind |  |  |  | 승인 주체. ADMIN(내부 운영자) / CLIENT(고객사 — client_id 필수). |
| `binding_hash` | text |  |  |  | 승인이 묶인 대상의 해시. 발행 직전에 현재 데이터로 다시 계산해 이 값과 다르면 발행을 거부하고 승인을 철회한다. |
| `binding_json` | jsonb |  |  |  | 바인딩에 포함된 식별 정보: {projectId, channelIds}. |
| `rights_snapshot_hash` | text | O |  |  | 승인 시점의 권리 스냅샷 해시. 아직 런타임이 채우지 않는다. |
| `approved_at` | timestamptz |  | `CURRENT_TIMESTAMP` |  | 승인한 시각. |
| `revoked_at` | timestamptz | O |  |  | 승인이 철회된 시각. NULL이면 유효하다. |
| `revoke_reason` | text | O |  |  | 철회 이유. CAPTION_CHANGED(자막 수정) / SCENE_REGENERATED(씬 재생성) / BOUND_DATA_CHANGED(근거 데이터 변경) / PREFLIGHT_FAILED(발행 전 점검 실패). |
| `created_at` | timestamptz |  | `CURRENT_TIMESTAMP` |  | 행이 처음 저장된 시각(UTC). |
| `render_id` | uuid |  |  | FK → renders | 승인 대상 렌더(renders.id). |
| `reviewer_id` | uuid |  |  | FK → users | 승인한 사용자(users.id). |
| `client_id` | uuid | O |  | FK → clients | 고객사 승인인 경우 그 고객사(clients.id). |

- **CHECK**: `approvals_client_kind` — `(((kind <> 'CLIENT') OR (client_id IS NOT NULL)))` · `approvals_revoke_after_approve` — `(((revoked_at IS NULL) OR (revoked_at >= approved_at)))`

### admin_authorizations

**사용 중** · 검수·승인·발행

관리자(OWNER)의 명시적 허가. 유료 API 호출, 로컬에서 클라우드로의 전환, SNS 공개 발행은 이 테이블에 유효한 행이 있어야만 실행된다.

| 컬럼 | 타입 | NULL | 기본값 | 키 | 설명 |
|---|---|---|---|---|---|
| `id` | uuid |  |  | PK | 기본 키(UUID). 애플리케이션이 생성한다. |
| `workspace_id` | uuid |  |  | FK → workspaces | 이 행이 속한 워크스페이스(테넌트). 모든 조회는 이 값으로 범위를 제한하며, 다른 테이블을 가리키는 FK도 (workspace_id, id) 복합 키라서 다른 워크스페이스의 행을 참조할 수 없다. |
| `kind` | AuthorizationKind |  |  |  | 허가 종류. PAID_API_CALL(유료 모델 호출) / EXTERNAL_FALLBACK(HYBRID에서 클라우드 사용) / PUBLIC_PUBLISH(SNS 공개 발행). |
| `max_amount_krw` | integer | O |  |  | PAID_API_CALL에서 허가한 누적 한도(원). 이 종류에는 필수이며 예상 비용이 한도를 넘으면 호출하지 않는다. |
| `scope_json` | jsonb |  |  |  | 허가 범위. PUBLIC_PUBLISH는 {bindingHash}로 특정 승인에만 묶인다. |
| `reason` | text | O |  |  | 허가 사유 메모. |
| `approved_at` | timestamptz |  | `CURRENT_TIMESTAMP` |  | 허가한 시각. |
| `expires_at` | timestamptz | O |  |  | 허가 만료 시각. NULL이면 만료 없음. |
| `revoked_at` | timestamptz | O |  |  | 허가가 철회된 시각. 승인이 철회되면 그 승인에 묶인 PUBLIC_PUBLISH 허가도 함께 철회된다. |
| `created_at` | timestamptz |  | `CURRENT_TIMESTAMP` |  | 행이 처음 저장된 시각(UTC). |
| `project_id` | uuid |  |  | FK → projects | 허가 대상 프로젝트(projects.id). 허가는 프로젝트 단위다. |
| `approved_by_id` | uuid |  |  | FK → users | 허가한 관리자(users.id). OWNER 역할만 가능하다. |

- **CHECK**: `admin_auth_amount_nonneg` — `(((max_amount_krw IS NULL) OR (max_amount_krw >= 0)))` · `admin_auth_paid_has_cap` — `(((kind <> 'PAID_API_CALL') OR (max_amount_krw IS NOT NULL)))`

### channels

**읽기 전용** · 검수·승인·발행

영상을 올릴 SNS 채널(계정).

| 컬럼 | 타입 | NULL | 기본값 | 키 | 설명 |
|---|---|---|---|---|---|
| `id` | uuid |  |  | PK | 기본 키(UUID). 애플리케이션이 생성한다. |
| `workspace_id` | uuid |  |  | FK → workspaces, UQ | 이 행이 속한 워크스페이스(테넌트). 모든 조회는 이 값으로 범위를 제한하며, 다른 테이블을 가리키는 FK도 (workspace_id, id) 복합 키라서 다른 워크스페이스의 행을 참조할 수 없다. |
| `platform` | Platform |  |  | UQ | 플랫폼. YOUTUBE(런타임 이름 YOUTUBE_SHORTS) / INSTAGRAM(런타임 이름 INSTAGRAM_REELS) / TIKTOK / OTHER(수동 게시 플랫폼). |
| `external_channel_id` | text |  |  | UQ | 플랫폼에서의 채널 ID. (워크스페이스, 플랫폼) 안에서 유일하다. |
| `display_name` | text | O |  |  | 화면에 표시하는 채널 이름. |
| `credential_ref` | text | O |  |  | 게시 권한 토큰이 저장된 비밀 저장소의 참조 이름. 비밀 값 자체는 DB에 넣지 않는다. |
| `enabled` | boolean |  | `false` |  | 게시 대상으로 쓸 수 있는지 여부. 기본값 false. |
| `created_at` | timestamptz |  | `CURRENT_TIMESTAMP` |  | 행이 처음 저장된 시각(UTC). |
| `last_published_at` | timestamptz | O |  |  | 마지막으로 게시에 성공한 시각. |
| `profile_link_verified_at` | timestamptz | O |  |  | 사람이 실기기에서 프로필 링크 칸을 확인한 시각. |
| `profile_url` | text | O |  |  | 채널 프로필 주소(수동 플랫폼 표시용). |
| `publish_mode` | PublishMode |  | `'API'` |  | API(YouTube·Instagram 공식 API 게시) / MANUAL(TikTok 등 사용자가 직접 올리고 링크만 등록). MANUAL 채널은 API 게시 대상이 될 수 없다. |
| `scopes` | text[] | O | `ARRAY[]` |  | OAuth로 부여된 권한 범위 목록. |
| `status` | text |  | `'DISCONNECTED'` |  | 연결 상태(DISCONNECTED / CONNECTED / EXPIRING / EXPIRED / INSUFFICIENT_SCOPE / MANUAL). 화면 표시용. |
| `test_upload_verified_at` | timestamptz | O |  |  | 비공개 테스트 업로드가 검증된 시각. 이 값이 없으면 API 예약 게시를 켜지 않는다. |
| `token_expires_at` | timestamptz | O |  |  | 게시 토큰 만료 시각. 만료 임박 알림에 쓴다. |
| `link_policy_json` | jsonb | O |  |  | 플랫폼 외부 링크 정책 확인 체크리스트(항목별 확인 여부·시각·메모). 사람이 확인한 기록이다. |

- **유일 제약**: (`workspace_id`, `platform`, `external_channel_id`)

### publish_jobs

**사용 중** · 검수·승인·발행

승인된 영상을 한 채널에 올리는 작업 한 건. 유효한 승인과 관리자 PUBLIC_PUBLISH 허가가 모두 있어야 행이 생긴다. 현재는 실제 SNS 연동이 없어 테스트용 Mock 게시에서만 만들어진다.

| 컬럼 | 타입 | NULL | 기본값 | 키 | 설명 |
|---|---|---|---|---|---|
| `id` | uuid |  |  | PK | 기본 키(UUID). 애플리케이션이 생성한다. |
| `workspace_id` | uuid |  |  | FK → workspaces | 이 행이 속한 워크스페이스(테넌트). 모든 조회는 이 값으로 범위를 제한하며, 다른 테이블을 가리키는 FK도 (workspace_id, id) 복합 키라서 다른 워크스페이스의 행을 참조할 수 없다. |
| `schedule_utc` | timestamptz | O |  |  | 예약 게시 시각(UTC). 즉시 게시면 NULL. |
| `schedule_local` | text | O |  |  | 사용자가 입력한 현지 시각 표기. |
| `state` | PublishState |  | `'PENDING'` |  | 게시 상태. PENDING / PUBLISHED / FAILED / PUBLISH_UNKNOWN(게시 여부 불명 — 사람이 확인) 등. |
| `external_post_id` | text | O |  |  | 플랫폼이 돌려준 게시물 ID. PUBLISHED면 반드시 있다. |
| `idempotency_key` | text |  |  | UQ | 멱등 키(영상 해시 + 채널). 전체에서 유일해서 같은 영상을 같은 채널에 두 번 올리지 않는다. |
| `binding_hash` | text |  |  |  | 게시 근거가 된 승인의 바인딩 해시. |
| `frozen_json` | jsonb |  |  |  | 게시 시점에 고정한 정보: {projectId, error(실패 사유)}. |
| `published_at` | timestamptz | O |  |  | 게시가 성공한 시각. |
| `updated_at` | timestamptz |  |  |  | 행이 마지막으로 수정된 시각(UTC). ORM이 자동으로 갱신한다. |
| `created_at` | timestamptz |  | `CURRENT_TIMESTAMP` |  | 행이 처음 저장된 시각(UTC). |
| `render_id` | uuid |  |  | FK → renders | 올린 렌더(renders.id). |
| `channel_id` | uuid |  |  | FK → channels | 올린 채널(channels.id). |
| `approval_id` | uuid |  |  | FK → approvals | 근거가 된 검수 승인(approvals.id). 필수. |
| `authorization_id` | uuid |  |  | FK → admin_authorizations | 근거가 된 관리자 발행 허가(admin_authorizations.id). 필수. |
| `destination_id` | uuid | O |  | FK → destinations | 게시물에 연결한 CTA 목적지(destinations.id). |

- **유일 제약**: (`idempotency_key`)
- **CHECK**: `publish_published_has_post_id` — `(((state <> 'PUBLISHED') OR ((external_post_id IS NOT NULL) AND (published_at IS NOT NULL))))`

### analytics_snapshots

**미사용(예약)** · 검수·승인·발행

게시물의 성과 지표를 특정 시점에 수집한 기록.

| 컬럼 | 타입 | NULL | 기본값 | 키 | 설명 |
|---|---|---|---|---|---|
| `id` | uuid |  |  | PK | 기본 키(UUID). 애플리케이션이 생성한다. |
| `workspace_id` | uuid |  |  | FK → workspaces | 이 행이 속한 워크스페이스(테넌트). 모든 조회는 이 값으로 범위를 제한하며, 다른 테이블을 가리키는 FK도 (workspace_id, id) 복합 키라서 다른 워크스페이스의 행을 참조할 수 없다. |
| `sampled_at` | timestamptz |  |  | UQ | 지표를 수집한 시각. |
| `metrics_json` | jsonb |  |  |  | 조회수, 시청 지속 시간, 클릭 수 등 지표. |
| `created_at` | timestamptz |  | `CURRENT_TIMESTAMP` |  | 행이 처음 저장된 시각(UTC). |
| `publish_job_id` | uuid | O |  | FK → publish_jobs, UQ | 대상 게시 작업(publish_jobs.id). 수동·외부 게시물의 성과는 NULL이고 post_id를 쓴다. |
| `post_id` | uuid | O |  | FK → posts, UQ | 성과가 속한 게시물(posts). 수동·외부 게시물은 publish_job 없이 이 값만 있다. |
| `source` | MetricSource |  | `'API'` |  | 수집 방법. API(플랫폼 API) / MANUAL(사람이 입력). |

- **유일 제약**: (`post_id`, `sampled_at`) · (`publish_job_id`, `sampled_at`)

### model_registry

**미사용(예약)** · 시스템·감사

AI 모델 등록부를 DB에 적재하기 위한 테이블. 현재 런타임은 model-registry.example.json 파일을 읽으며 이 테이블은 비어 있다(P1-QUOTE). 워크스페이스에 속하지 않는 전역 테이블이다.

| 컬럼 | 타입 | NULL | 기본값 | 키 | 설명 |
|---|---|---|---|---|---|
| `id` | uuid |  |  | PK | 기본 키(UUID). 애플리케이션이 생성한다. |
| `key` | text |  |  | UQ | 모델의 고유 키. 코드와 기록은 실제 모델명이 아니라 이 키로 모델을 가리킨다. |
| `provider` | text |  |  |  | 이 모델을 호출하는 Provider Adapter의 키. |
| `endpoint` | text | O |  |  | 호출 엔드포인트나 모델 식별자. |
| `version` | text | O |  |  | 모델 버전. |
| `display_name` | text | O |  |  | 화면에 표시하는 모델 이름. |
| `execution_location` | ExecutionLocation |  |  |  | 실행 위치. LOCAL / CLOUD. |
| `enabled` | boolean |  | `false` |  | 사용 가능 여부. false면 선택 대상에서 제외된다. |
| `capabilities_json` | jsonb |  |  |  | 모델이 지원하는 기능과 입력 제한. |
| `rate_json` | jsonb |  |  |  | 가격 정보(단위, 단가, 통화). |
| `price_version` | text | O |  |  | 가격표 버전. 오래된 가격은 유료 호출에 쓰지 않는다. |
| `requires_smoke_test` | boolean |  | `true` |  | 실제 호출 전에 스모크 테스트가 필요한지 여부. |
| `requires_license_review` | boolean |  | `true` |  | 사용 전에 라이선스 검토가 필요한지 여부. |
| `verified_account_access` | boolean |  | `false` |  | 계정으로 실제 접근이 가능한지 확인했는지 여부. |
| `benchmark_passed` | boolean |  | `false` |  | 품질 벤치마크를 통과했는지 여부. |
| `checked_at` | timestamptz | O |  |  | 가격과 접근 가능 여부를 마지막으로 확인한 시각. |
| `created_at` | timestamptz |  | `CURRENT_TIMESTAMP` |  | 행이 처음 저장된 시각(UTC). |
| `updated_at` | timestamptz |  |  |  | 행이 마지막으로 수정된 시각(UTC). ORM이 자동으로 갱신한다. |

- **유일 제약**: (`key`)

### webhook_events

**미사용(예약)** · 시스템·감사

공급자가 보낸 웹훅 수신 기록. 같은 웹훅이 두 번 와도 한 번만 처리하기 위한 테이블이다(P1-POLL). 전역 테이블이다.

| 컬럼 | 타입 | NULL | 기본값 | 키 | 설명 |
|---|---|---|---|---|---|
| `id` | uuid |  |  | PK | 기본 키(UUID). 애플리케이션이 생성한다. |
| `provider` | text |  |  |  | 웹훅을 보낸 공급자. |
| `event_key` | text |  |  | UQ | 공급자가 부여한 이벤트 식별자. 중복 수신을 걸러낸다. |
| `payload_hash` | text |  |  |  | 본문 해시. 내용 변조와 재전송을 구분한다. |
| `received_at` | timestamptz |  | `CURRENT_TIMESTAMP` |  | 수신한 시각. |
| `processed_at` | timestamptz | O |  |  | 처리를 마친 시각. NULL이면 미처리. |

- **유일 제약**: (`event_key`)

### idempotency_keys

**사용 중** · 시스템·감사

API 요청의 Idempotency-Key 기록. 같은 키로 같은 요청이 다시 오면 새로 실행하지 않고 이전 결과를 돌려준다.

| 컬럼 | 타입 | NULL | 기본값 | 키 | 설명 |
|---|---|---|---|---|---|
| `id` | uuid |  |  | PK | 기본 키(UUID). 애플리케이션이 생성한다. |
| `workspace_id` | uuid |  |  | FK → workspaces, UQ | 이 행이 속한 워크스페이스(테넌트). 모든 조회는 이 값으로 범위를 제한하며, 다른 테이블을 가리키는 FK도 (workspace_id, id) 복합 키라서 다른 워크스페이스의 행을 참조할 수 없다. |
| `route` | text |  |  | UQ | 요청 경로(예: POST /v1/projects/{id}/run). 프로젝트별로 구분되므로 한 키가 다른 프로젝트와 섞이지 않는다. |
| `key` | text |  |  | UQ | 클라이언트가 보낸 Idempotency-Key 값. (워크스페이스, 경로) 안에서 유일하다. |
| `request_hash` | text |  |  |  | 요청 식별 값. 현재는 프로젝트 ID를 넣는다. |
| `response_json` | jsonb | O |  |  | 처음 요청에 돌려준 응답. |
| `expires_at` | timestamptz | O |  |  | 키 보관 기한. 아직 런타임이 채우지 않는다. |
| `created_at` | timestamptz |  | `CURRENT_TIMESTAMP` |  | 행이 처음 저장된 시각(UTC). |

- **유일 제약**: (`workspace_id`, `route`, `key`)

### outbox_events

**사용 중** · 시스템·감사

트랜잭션 아웃박스. "다음 노드를 실행하라"는 메시지를 상태 변경과 같은 트랜잭션에 저장한 뒤 큐(BullMQ)로 전달한다. 프로세스가 전달 전에 죽어도 메시지가 사라지지 않는다.

| 컬럼 | 타입 | NULL | 기본값 | 키 | 설명 |
|---|---|---|---|---|---|
| `id` | uuid |  |  | PK | 기본 키(UUID). 큐 작업 ID로도 쓰여서 같은 메시지가 두 번 큐에 들어가지 않는다. |
| `workspace_id` | uuid |  |  | FK → workspaces | 이 행이 속한 워크스페이스(테넌트). 모든 조회는 이 값으로 범위를 제한하며, 다른 테이블을 가리키는 FK도 (workspace_id, id) 복합 키라서 다른 워크스페이스의 행을 참조할 수 없다. |
| `topic` | text |  |  |  | 메시지 종류. 현재는 project.advance(프로젝트의 다음 DAG 노드 실행) 하나다. |
| `payload` | jsonb |  |  |  | 메시지 내용: {projectId}. |
| `attempts` | integer |  | `0` |  | 큐로 전달을 시도한 횟수. |
| `published_at` | timestamptz | O |  |  | 큐로 전달한 시각. NULL이면 아직 전달 전이다. |
| `created_at` | timestamptz |  | `CURRENT_TIMESTAMP` |  | 행이 처음 저장된 시각(UTC). |

### audit_events

**사용 중** · 시스템·감사

감사 로그. 추가만 가능하다(수정·삭제는 DB 트리거로 차단). 누가 무엇을 했는지와 시스템의 상태 전이, 접근 거부를 모두 남긴다.

| 컬럼 | 타입 | NULL | 기본값 | 키 | 설명 |
|---|---|---|---|---|---|
| `id` | uuid |  |  | PK | 기본 키(UUID). 애플리케이션이 생성한다. |
| `workspace_id` | uuid |  |  | FK → workspaces | 이 행이 속한 워크스페이스(테넌트). 모든 조회는 이 값으로 범위를 제한하며, 다른 테이블을 가리키는 FK도 (workspace_id, id) 복합 키라서 다른 워크스페이스의 행을 참조할 수 없다. |
| `actor_id` | uuid | O |  |  | 행위자(users.id 값). 시스템이 한 일이면 NULL. FK는 걸려 있지 않다. |
| `action` | text |  |  |  | 행위 이름. project.create, project.run, project.state.<상태>, render.approve, authorization.grant.<종류>, publish.result, access.denied 등. |
| `entity_type` | text |  |  |  | 대상의 종류. 현재는 항상 project. |
| `entity_id` | text |  |  |  | 대상의 ID(문자열). |
| `event_time` | timestamptz |  | `CURRENT_TIMESTAMP` |  | 행위가 일어난 시각. |
| `correlation_id` | text | O |  |  | 한 요청에서 나온 로그를 묶는 추적 ID. 아직 런타임이 채우지 않는다. |
| `sanitized_data` | jsonb |  |  |  | 부가 정보(이전 상태, 사유, 승인 ID 등). 비밀 값과 개인정보는 넣지 않는다. |
| `created_at` | timestamptz |  | `CURRENT_TIMESTAMP` |  | 행이 처음 저장된 시각(UTC). |

- **트리거**: `audit_events_append_only` — UPDATE/DELETE를 거부한다

### user_sessions

**사용 중** · 플랫폼 웹

로그인 세션. 토큰 원문은 저장하지 않고 SHA-256 해시만 둔다. 만료 시각은 요청마다 연장된다.

| 컬럼 | 타입 | NULL | 기본값 | 키 | 설명 |
|---|---|---|---|---|---|
| `id` | uuid |  |  | PK | 기본 키(UUID). 애플리케이션이 생성한다. |
| `token_hash` | text |  |  | UQ | 세션 토큰의 SHA-256. 쿠키·Bearer 토큰을 해시해 찾는다. |
| `user_id` | uuid |  |  | FK → users | 세션 사용자. |
| `workspace_id` | uuid |  |  | FK → workspaces | 이 행이 속한 워크스페이스(테넌트). 모든 조회는 이 값으로 범위를 제한하며, 다른 테이블을 가리키는 FK도 (workspace_id, id) 복합 키라서 다른 워크스페이스의 행을 참조할 수 없다. |
| `created_at` | timestamptz |  | `CURRENT_TIMESTAMP` |  | 행이 처음 저장된 시각(UTC). |
| `expires_at` | timestamptz |  |  |  | 세션 만료 시각(UTC). 지나면 로그인 화면으로 돌아간다. |

- **유일 제약**: (`token_hash`)

### client_review_links

**사용 중** · 플랫폼 웹

고객 검수 링크. 토큰은 발급 응답에 한 번만 보이고 여기에는 해시만 남는다. 한 렌더에 묶이며 재렌더되면 새 링크가 필요하다(후속 범위: 고객사 광고).

| 컬럼 | 타입 | NULL | 기본값 | 키 | 설명 |
|---|---|---|---|---|---|
| `id` | uuid |  |  | PK | 기본 키(UUID). 애플리케이션이 생성한다. |
| `workspace_id` | uuid |  |  | FK → workspaces | 이 행이 속한 워크스페이스(테넌트). 모든 조회는 이 값으로 범위를 제한하며, 다른 테이블을 가리키는 FK도 (workspace_id, id) 복합 키라서 다른 워크스페이스의 행을 참조할 수 없다. |
| `project_id` | uuid |  |  | FK → projects | 검수 대상 영상. |
| `render_id` | uuid |  |  | FK → renders | 링크가 묶인 렌더 버전. |
| `token_hash` | text |  |  | UQ | 링크 토큰의 SHA-256. |
| `client_label` | text |  |  |  | 링크를 받은 고객 표시 이름. |
| `created_by` | text |  |  |  | 링크를 발급한 내부 사용자 ID. |
| `created_at` | timestamptz |  | `CURRENT_TIMESTAMP` |  | 행이 처음 저장된 시각(UTC). |
| `expires_at` | timestamptz |  |  |  | 링크 만료 시각. |
| `revoked_at` | timestamptz | O |  |  | 링크 폐기 시각. |

- **유일 제약**: (`token_hash`)

### client_review_decisions

**사용 중** · 플랫폼 웹

고객 검수 링크로 들어온 고객 결정. 내부 관리자 승인과 독립이다.

| 컬럼 | 타입 | NULL | 기본값 | 키 | 설명 |
|---|---|---|---|---|---|
| `id` | uuid |  |  | PK | 기본 키(UUID). 애플리케이션이 생성한다. |
| `workspace_id` | uuid |  |  | FK → workspaces | 이 행이 속한 워크스페이스(테넌트). 모든 조회는 이 값으로 범위를 제한하며, 다른 테이블을 가리키는 FK도 (workspace_id, id) 복합 키라서 다른 워크스페이스의 행을 참조할 수 없다. |
| `project_id` | uuid |  |  |  | 영상. |
| `render_id` | uuid |  |  |  | 결정 대상 렌더. |
| `link_id` | uuid |  |  | FK → client_review_links | 결정이 들어온 검수 링크. |
| `revision_no` | integer |  |  |  | 같은 렌더에 대한 몇 번째 결정인지. |
| `decision` | ReviewDecision |  |  |  | APPROVED / CHANGES_REQUESTED. |
| `reviewer_name` | text |  |  |  | 고객이 입력한 이름. |
| `feedback` | text |  |  |  | 수정 요청 내용. |
| `binding_hash` | text |  |  |  | 결정 시점의 승인 바인딩 해시. |
| `approval_id` | uuid | O |  |  | APPROVED일 때 함께 기록된 CLIENT 승인. |
| `created_at` | timestamptz |  | `CURRENT_TIMESTAMP` |  | 행이 처음 저장된 시각(UTC). |

### posts

**사용 중** · 플랫폼 웹

게시물. 한 버전(렌더)이 한 플랫폼 계정에 올라간 결과. API 게시, 승인된 버전의 수동 게시(MANUAL_SYSTEM), 외부 게시물 기록(EXTERNAL)을 함께 다룬다.

| 컬럼 | 타입 | NULL | 기본값 | 키 | 설명 |
|---|---|---|---|---|---|
| `id` | uuid |  |  | PK | 기본 키(UUID). 애플리케이션이 생성한다. |
| `workspace_id` | uuid |  |  | FK → workspaces, UQ | 이 행이 속한 워크스페이스(테넌트). 모든 조회는 이 값으로 범위를 제한하며, 다른 테이블을 가리키는 FK도 (workspace_id, id) 복합 키라서 다른 워크스페이스의 행을 참조할 수 없다. |
| `project_id` | uuid |  |  | FK → projects | 영상. |
| `render_id` | uuid | O |  | FK → renders | 올린 버전. EXTERNAL이면 NULL, 그 외에는 필수(CHECK). |
| `channel_id` | uuid | O |  | FK → channels | 게시 채널. 수동 플랫폼은 MANUAL 채널. |
| `platform` | Platform |  |  | UQ | YOUTUBE / INSTAGRAM / TIKTOK / OTHER. |
| `kind` | PostKind |  |  |  | API / MANUAL_SYSTEM / EXTERNAL. |
| `publish_job_id` | uuid | O |  | UQ | API 게시의 게시 작업(1:1). |
| `approval_id` | uuid | O |  |  | 이 게시를 허용한 승인. API·MANUAL_SYSTEM은 필수(CHECK). |
| `url` | text | O |  | UQ | 게시물 주소. 시스템은 이 주소를 크롤링하지 않는다. |
| `external_post_id` | text | O |  | UQ | 플랫폼의 게시물 ID. |
| `state` | PostState |  |  |  | 게시물 상태(예약·게시 중·게시됨·실패·불명·확인 중·취소·차단·수동 대기·내림). |
| `state_reason` | text | O |  |  | 상태 사유(예: 승인 무효화로 취소). |
| `scheduled_at_utc` | timestamptz | O |  |  | 예약 시각(UTC). 승인 바인딩에 들어가지 않으므로 바꿔도 재승인이 필요 없다. |
| `schedule_local` | text | O |  |  | 사용자가 고른 현지 시각 표기(KST). |
| `published_at` | timestamptz | O |  |  | 게시 완료 시각. |
| `removed_at` | timestamptz | O |  |  | 사용자가 게시물을 내린 기록 시각. |
| `registered_by` | text |  |  |  | 예약·등록한 사용자 ID. |
| `created_at` | timestamptz |  | `CURRENT_TIMESTAMP` |  | 행이 처음 저장된 시각(UTC). |
| `updated_at` | timestamptz |  |  |  | 행이 마지막으로 수정된 시각(UTC). ORM이 자동으로 갱신한다. |

- **유일 제약**: (`publish_job_id`) · (`workspace_id`, `platform`, `external_post_id`) · (`workspace_id`, `url`)
- **CHECK**: `posts_approval_chk` — `(((kind = 'EXTERNAL') OR (approval_id IS NOT NULL)))` · `posts_external_render_chk` — `(((kind <> 'EXTERNAL') OR (render_id IS NULL)))` · `posts_published_link_chk` — `(((state <> 'PUBLISHED') OR (url IS NOT NULL) OR (external_post_id IS NOT NULL)))` · `posts_system_render_chk` — `(((kind = 'EXTERNAL') OR (render_id IS NOT NULL)))`

### concept_drafts

**사용 중** · 플랫폼 웹

영상화 전 시안. 3종이 한 묶음(group_id)이며 그중 1개만 영상(프로젝트)이 된다. 시안은 variant가 아니다.

| 컬럼 | 타입 | NULL | 기본값 | 키 | 설명 |
|---|---|---|---|---|---|
| `id` | uuid |  |  | PK | 기본 키(UUID). 애플리케이션이 생성한다. |
| `workspace_id` | uuid |  |  | FK → workspaces | 이 행이 속한 워크스페이스(테넌트). 모든 조회는 이 값으로 범위를 제한하며, 다른 테이블을 가리키는 FK도 (workspace_id, id) 복합 키라서 다른 워크스페이스의 행을 참조할 수 없다. |
| `group_id` | uuid |  |  | UQ | 3종 묶음 ID. |
| `position` | integer |  |  | UQ | 묶음 안의 순서(1~3). |
| `purpose` | Purpose |  |  |  | 목적. |
| `format` | Format |  |  |  | 형식. |
| `style` | Style |  |  |  | 스타일. |
| `campaign_id` | uuid | O |  |  | 광고면 캠페인. |
| `product_version_id` | uuid | O |  |  | 광고면 상품 버전. |
| `automation_rule_id` | uuid | O |  |  | 자동화 규칙이 만든 시안이면 그 규칙. |
| `request_json` | jsonb |  |  |  | 선택 시 만들 프로젝트 요청 초안(예산·길이·실행 위치 포함). |
| `script_json` | jsonb |  |  |  | 시안 대본(훅, 장면 목록, 장면별 길이, 제품 노출 장면, 사용 claim). |
| `keyframe_asset_id` | uuid | O |  |  | 시안 키프레임 이미지(선택, 기본 생성 안 함). |
| `estimate_json` | jsonb |  |  |  | 예상 비용·시간. |
| `model_ref` | text |  |  |  | 시안을 만든 모델(로컬 LLM 또는 mock). |
| `state` | ConceptState |  | `'DRAFT'` |  | DRAFT / SELECTED / ARCHIVED. 묶음당 SELECTED 최대 1(부분 unique). |
| `selected_project_id` | uuid | O |  |  | 선택되어 만들어진 프로젝트. |
| `created_by` | text |  |  |  | 시안 생성 요청자(사용자 ID 또는 automation:<rule>). |
| `created_at` | timestamptz |  | `CURRENT_TIMESTAMP` |  | 행이 처음 저장된 시각(UTC). |
| `updated_at` | timestamptz |  |  |  | 행이 마지막으로 수정된 시각(UTC). ORM이 자동으로 갱신한다. |

- **유일 제약**: (`group_id`, `position`) · (`group_id`)

### claim_candidates

**사용 중** · 플랫폼 웹

주장 후보. 상세페이지 등에서 복사한 문구를 문장 단위로 저장한 untrusted 데이터이며, 증빙과 함께 사람이 승인해야 product_claims가 된다. 후보는 생성 입력에 쓰이지 않는다.

| 컬럼 | 타입 | NULL | 기본값 | 키 | 설명 |
|---|---|---|---|---|---|
| `id` | uuid |  |  | PK | 기본 키(UUID). 애플리케이션이 생성한다. |
| `workspace_id` | uuid |  |  | FK → workspaces | 이 행이 속한 워크스페이스(테넌트). 모든 조회는 이 값으로 범위를 제한하며, 다른 테이블을 가리키는 FK도 (workspace_id, id) 복합 키라서 다른 워크스페이스의 행을 참조할 수 없다. |
| `product_version_id` | uuid |  |  |  | 상품 버전. |
| `variant_id` | uuid | O |  |  | 적용 SKU(선택). |
| `text` | text |  |  |  | 후보 문장 원문. |
| `source` | ClaimCandidateSource |  |  |  | PROVIDER_PAGE_COPY(상세페이지 복사) / USER(사용자 입력) / PROVIDER_API. |
| `untrusted` | boolean |  | `true` |  | 외부 출처 여부. 기본 true. |
| `risk_tags` | text[] | O | `ARRAY[]` |  | 고위험 분류(호환성·방수·효과·내구성·최저가·할인 등). |
| `state` | ClaimCandidateState |  | `'CANDIDATE'` |  | CANDIDATE / PROMOTED / DISMISSED. |
| `promoted_claim_id` | uuid | O |  |  | 승인되어 만들어진 claim. |
| `created_by` | text |  |  |  | 등록한 사용자 ID. |
| `created_at` | timestamptz |  | `CURRENT_TIMESTAMP` |  | 행이 처음 저장된 시각(UTC). |
| `updated_at` | timestamptz |  |  |  | 행이 마지막으로 수정된 시각(UTC). ORM이 자동으로 갱신한다. |

- **CHECK**: `claim_candidates_promoted_chk` — `(((state <> 'PROMOTED') OR (promoted_claim_id IS NOT NULL)))`

### automation_rules

**사용 중** · 플랫폼 웹

시리즈·자동화 규칙. 시안 생성과 승인된 영상의 예약 슬롯 배정만 자동이며, 시안 선택·최종 승인·유료 호출 허가는 사람만 한다.

| 컬럼 | 타입 | NULL | 기본값 | 키 | 설명 |
|---|---|---|---|---|---|
| `id` | uuid |  |  | PK | 기본 키(UUID). 애플리케이션이 생성한다. |
| `workspace_id` | uuid |  |  | FK → workspaces | 이 행이 속한 워크스페이스(테넌트). 모든 조회는 이 값으로 범위를 제한하며, 다른 테이블을 가리키는 FK도 (workspace_id, id) 복합 키라서 다른 워크스페이스의 행을 참조할 수 없다. |
| `name` | text |  |  |  | 규칙 이름. |
| `series_id` | uuid | O |  |  | 시리즈. |
| `purpose` | Purpose |  |  |  | 목적(지원 조합만). |
| `format` | Format |  |  |  | 형식(지원 조합만). |
| `style` | Style |  |  |  | 스타일. |
| `execution_mode` | ExecutionMode |  |  |  | 실행 위치. 기본 LOCAL_ONLY. |
| `request_json` | jsonb |  |  |  | 시안·프로젝트 요청 기본값. |
| `schedule_json` | jsonb |  |  |  | 기획 주기(요일·시각, KST). |
| `daily_cap` | integer |  | `1` |  | 일일 생성 상한(1~10). |
| `monthly_cap` | integer |  | `30` |  | 월 생성 상한. |
| `per_video_budget_krw` | integer |  | `0` |  | 편당 예산 상한(원). |
| `publish_slots_json` | jsonb |  |  |  | 플랫폼별 예약 슬롯 시각. |
| `channel_ids` | text[] | O | `ARRAY[]` |  | 예약 대상 채널. |
| `state` | RuleState |  | `'ACTIVE'` |  | ACTIVE / PAUSED. |
| `version` | integer |  | `1` |  | 규칙 수정 버전. |
| `last_run_at` | timestamptz | O |  |  | 마지막 실행 시각. |
| `created_by` | text |  |  |  | 만든 사용자 ID. |
| `created_at` | timestamptz |  | `CURRENT_TIMESTAMP` |  | 행이 처음 저장된 시각(UTC). |
| `updated_at` | timestamptz |  |  |  | 행이 마지막으로 수정된 시각(UTC). ORM이 자동으로 갱신한다. |

- **CHECK**: `automation_rules_caps_chk` — `((((daily_cap >= 1) AND (daily_cap <= 10)) AND (monthly_cap >= daily_cap) AND (per_video_budget_krw >= 0)))`

### notifications

**사용 중** · 플랫폼 웹

알림 센터 항목. dedupe_key로 같은 사건의 중복 알림을 막는다.

| 컬럼 | 타입 | NULL | 기본값 | 키 | 설명 |
|---|---|---|---|---|---|
| `id` | uuid |  |  | PK | 기본 키(UUID). 애플리케이션이 생성한다. |
| `workspace_id` | uuid |  |  | FK → workspaces, UQ | 이 행이 속한 워크스페이스(테넌트). 모든 조회는 이 값으로 범위를 제한하며, 다른 테이블을 가리키는 FK도 (workspace_id, id) 복합 키라서 다른 워크스페이스의 행을 참조할 수 없다. |
| `kind` | text |  |  |  | 알림 종류(REVIEW_REQUIRED, CONCEPTS_READY, FAILED, BLOCKED, PRICE_CHANGED, RIGHTS_EXPIRING, CLAIM_EXPIRING, TOKEN_EXPIRING, BUDGET, AUTHORIZATION_REQUIRED, POST_CANCELED 등). |
| `severity` | text |  |  |  | info / warning / danger. |
| `entity_type` | text |  |  |  | 대상 종류(project, post, product, channel 등). |
| `entity_id` | text |  |  |  | 대상 ID. |
| `title` | text |  |  |  | 제목. |
| `body` | text |  |  |  | 본문. |
| `href` | text | O |  |  | 이동할 화면 경로. |
| `dedupe_key` | text |  |  | UQ | 중복 제거 키. 워크스페이스 안에서 유일하다. |
| `read_at` | timestamptz | O |  |  | 읽은 시각. |
| `created_at` | timestamptz |  | `CURRENT_TIMESTAMP` |  | 행이 처음 저장된 시각(UTC). |

- **유일 제약**: (`workspace_id`, `dedupe_key`)

### notification_settings

**사용 중** · 플랫폼 웹

알림 종류별 켜기/끄기. 실패·권리 만료·토큰 만료는 끌 수 없다(앱 검증).

| 컬럼 | 타입 | NULL | 기본값 | 키 | 설명 |
|---|---|---|---|---|---|
| `id` | uuid |  |  | PK | 기본 키(UUID). 애플리케이션이 생성한다. |
| `workspace_id` | uuid |  |  | FK → workspaces, UQ | 이 행이 속한 워크스페이스(테넌트). 모든 조회는 이 값으로 범위를 제한하며, 다른 테이블을 가리키는 FK도 (workspace_id, id) 복합 키라서 다른 워크스페이스의 행을 참조할 수 없다. |
| `kind` | text |  |  | UQ | 알림 종류. |
| `enabled` | boolean |  | `true` |  | 켜짐 여부. |
| `updated_at` | timestamptz |  |  |  | 행이 마지막으로 수정된 시각(UTC). ORM이 자동으로 갱신한다. |
| `created_at` | timestamptz |  | `CURRENT_TIMESTAMP` |  | 행이 처음 저장된 시각(UTC). |

- **유일 제약**: (`workspace_id`, `kind`)

### scene_feedback

**사용 중** · 플랫폼 웹

사람 장면 피드백(HF-01~11). 원문·작성자·대상 장면·정책 결과는 불변이고 결과 필드만 갱신된다(트리거).

| 컬럼 | 타입 | NULL | 기본값 | 키 | 설명 |
|---|---|---|---|---|---|
| `id` | uuid |  |  | PK | 기본 키(UUID). 애플리케이션이 생성한다. |
| `workspace_id` | uuid |  |  | FK → workspaces | 이 행이 속한 워크스페이스(테넌트). 모든 조회는 이 값으로 범위를 제한하며, 다른 테이블을 가리키는 FK도 (workspace_id, id) 복합 키라서 다른 워크스페이스의 행을 참조할 수 없다. |
| `project_id` | uuid |  |  | FK → projects | 영상. |
| `scene_id` | text |  |  |  | 대상 장면 ID. |
| `base_render_id` | uuid |  |  |  | 피드백 시점의 렌더. |
| `author_id` | text |  |  |  | 입력한 사람(OWNER/OPERATOR). |
| `text` | text |  |  |  | 피드백 원문(1~300자). |
| `policy_result_json` | jsonb |  |  |  | 정책 검사 결과(통과 또는 HF 거부 코드). |
| `estimate_krw` | integer | O |  |  | 미리보기 예상 비용(원). |
| `estimate_sec` | integer | O |  |  | 미리보기 예상 시간(초). |
| `preview_token_hash` | text | O |  |  | 미리보기 토큰의 해시. 토큰은 프로젝트 버전·렌더에 묶이고 10분 뒤 만료된다. |
| `attempt_id` | uuid | O |  |  | 재생성 attempt. |
| `result_render_id` | uuid | O |  |  | 재생성 결과 렌더. |
| `actual_cost_krw` | integer | O |  |  | 실제 비용(원). |
| `invalidated_approval_id` | uuid | O |  |  | 이 피드백으로 폐기된 승인. |
| `state` | SceneFeedbackState |  |  |  | REJECTED_BY_POLICY / QUEUED / DONE / FAILED. |
| `created_at` | timestamptz |  | `CURRENT_TIMESTAMP` |  | 행이 처음 저장된 시각(UTC). |
| `updated_at` | timestamptz |  |  |  | 행이 마지막으로 수정된 시각(UTC). ORM이 자동으로 갱신한다. |

- **CHECK**: `scene_feedback_text_len_chk` — `(((char_length(text) >= 1) AND (char_length(text) <= 300)))`
- **트리거**: `scene_feedback_immutable`, `scene_feedback_no_delete` — UPDATE/DELETE를 거부한다

### tracking_links

**사용 중** · 플랫폼 웹

추적 링크. 영상×플랫폼×노출 위치×제휴 링크마다 하나이며 subId로 영상별 클릭·구매·수수료를 귀속한다(D1 확정).

| 컬럼 | 타입 | NULL | 기본값 | 키 | 설명 |
|---|---|---|---|---|---|
| `id` | uuid |  |  | PK | 기본 키(UUID). 애플리케이션이 생성한다. |
| `workspace_id` | uuid |  |  | FK → workspaces, UQ | 이 행이 속한 워크스페이스(테넌트). 모든 조회는 이 값으로 범위를 제한하며, 다른 테이블을 가리키는 FK도 (workspace_id, id) 복합 키라서 다른 워크스페이스의 행을 참조할 수 없다. |
| `project_id` | uuid |  |  | FK → projects, UQ | 영상. |
| `platform` | Platform |  |  | UQ | 플랫폼. |
| `affiliate_link_id` | uuid | O |  | UQ | 공식 제휴 링크. |
| `destination_id` | uuid | O |  |  | CTA 목적지. |
| `campaign_id` | uuid | O |  |  | 캠페인. |
| `sub_id` | text | O |  | UQ | 파트너스 subId(`{yt\|ig\|tt\|ot}_{영상 8자}_{위치}`, 영문·숫자·밑줄만, 짧게). 딥링크 생성과 리포트가 subId 단위로 분리 집계된다(D1 확정). |
| `official_url` | text |  |  |  | 이용자가 이동할 공식 링크. |
| `status` | TrackingLinkStatus |  | `'ACTIVE'` |  | ACTIVE / EXPIRED / DISABLED / SOLD_OUT. |
| `issued_at` | timestamptz |  |  |  | 발급 시각. |
| `approval_id` | uuid | O |  |  | 발급 근거가 된 승인. |
| `created_at` | timestamptz |  | `CURRENT_TIMESTAMP` |  | 행이 처음 저장된 시각(UTC). |
| `updated_at` | timestamptz |  |  |  | 행이 마지막으로 수정된 시각(UTC). ORM이 자동으로 갱신한다. |
| `placement` | text |  | `'profile'` | UQ | 노출 위치(profile / desc / landing / pinned 등). 영상×플랫폼×위치마다 subId가 하나다. |

- **유일 제약**: (`workspace_id`, `project_id`, `platform`, `placement`, `affiliate_link_id`) · (`workspace_id`, `sub_id`)

### landing_pages

**사용 중** · 플랫폼 웹

프로필 링크용 랜딩 페이지. 랜딩 도메인을 파트너스 활동 페이지로 등록하고 확인 시각을 기록하기 전에는 공개되지 않는다(D2 조건부 허용).

| 컬럼 | 타입 | NULL | 기본값 | 키 | 설명 |
|---|---|---|---|---|---|
| `id` | uuid |  |  | PK | 기본 키(UUID). 애플리케이션이 생성한다. |
| `workspace_id` | uuid |  |  | FK → workspaces | 이 행이 속한 워크스페이스(테넌트). 모든 조회는 이 값으로 범위를 제한하며, 다른 테이블을 가리키는 FK도 (workspace_id, id) 복합 키라서 다른 워크스페이스의 행을 참조할 수 없다. |
| `handle` | text |  |  | UQ | 공개 주소의 핸들(`/l/{handle}`). |
| `title` | text |  |  |  | 페이지 제목. |
| `destination_id` | uuid | O |  |  | 이 랜딩을 가리키는 목적지(kind=LANDING). |
| `disclosure_template_version` | text |  |  |  | 제휴 고지 문구 템플릿 버전. |
| `published_version` | integer |  | `0` |  | 카드 집합 변경마다 올라가는 공개 버전. |
| `verified_at` | timestamptz | O |  |  | 사람이 실기기에서 확인한 시각. |
| `created_at` | timestamptz |  | `CURRENT_TIMESTAMP` |  | 행이 처음 저장된 시각(UTC). |
| `updated_at` | timestamptz |  |  |  | 행이 마지막으로 수정된 시각(UTC). ORM이 자동으로 갱신한다. |

- **유일 제약**: (`handle`)

### landing_items

**사용 중** · 플랫폼 웹

랜딩 페이지의 상품 카드.

| 컬럼 | 타입 | NULL | 기본값 | 키 | 설명 |
|---|---|---|---|---|---|
| `id` | uuid |  |  | PK | 기본 키(UUID). 애플리케이션이 생성한다. |
| `workspace_id` | uuid |  |  | FK → workspaces | 이 행이 속한 워크스페이스(테넌트). 모든 조회는 이 값으로 범위를 제한하며, 다른 테이블을 가리키는 FK도 (workspace_id, id) 복합 키라서 다른 워크스페이스의 행을 참조할 수 없다. |
| `landing_page_id` | uuid |  |  | FK → landing_pages, UQ | 랜딩 페이지. |
| `tracking_link_id` | uuid |  |  | FK → tracking_links, UQ | 카드가 가리키는 추적 링크. |
| `position` | integer |  |  |  | 표시 순서. |
| `visible` | boolean |  | `true` |  | 표시 여부. |
| `hidden_reason` | text | O |  |  | 숨긴 사유(품절·만료·운영자 숨김). |
| `created_at` | timestamptz |  | `CURRENT_TIMESTAMP` |  | 행이 처음 저장된 시각(UTC). |
| `updated_at` | timestamptz |  |  |  | 행이 마지막으로 수정된 시각(UTC). ORM이 자동으로 갱신한다. |

- **유일 제약**: (`landing_page_id`, `tracking_link_id`)

### platform_settings

**사용 중** · 플랫폼 웹

워크스페이스별 기능 설정(파트너스 API·영상별 귀속·랜딩 공개·게시 어댑터 등). 계정 확인 전에는 꺼져 있다.

| 컬럼 | 타입 | NULL | 기본값 | 키 | 설명 |
|---|---|---|---|---|---|
| `id` | uuid |  |  | PK | 기본 키(UUID). 애플리케이션이 생성한다. |
| `workspace_id` | uuid |  |  | FK → workspaces, UQ | 이 행이 속한 워크스페이스(테넌트). 모든 조회는 이 값으로 범위를 제한하며, 다른 테이블을 가리키는 FK도 (workspace_id, id) 복합 키라서 다른 워크스페이스의 행을 참조할 수 없다. |
| `flags_json` | jsonb |  |  |  | 기능 플래그 묶음. |
| `created_at` | timestamptz |  | `CURRENT_TIMESTAMP` |  | 행이 처음 저장된 시각(UTC). |
| `updated_at` | timestamptz |  |  |  | 행이 마지막으로 수정된 시각(UTC). ORM이 자동으로 갱신한다. |

- **유일 제약**: (`workspace_id`)

### trend_runs

**사용 중** · 트렌드 주제 발굴

트렌드 수집 1회의 기록. 호출별 할당량 사용량(units)과 게이트 결과 개수를 남긴다. 같은 태평양 시간 날짜의 합으로 일일 예산(2,024 units)을 지킨다.

| 컬럼 | 타입 | NULL | 기본값 | 키 | 설명 |
|---|---|---|---|---|---|
| `id` | uuid |  |  | PK |  |
| `workspace_id` | uuid |  |  | FK → workspaces |  |
| `source_key` | text |  |  |  |  |
| `trigger` | text |  |  |  |  |
| `state` | TrendRunState |  | `'RUNNING'` |  |  |
| `policy_version` | text |  |  |  |  |
| `quota_day` | text |  |  |  |  |
| `units_spent` | integer |  | `0` |  |  |
| `calls_json` | jsonb |  |  |  |  |
| `counts_json` | jsonb |  |  |  |  |
| `error_code` | text | O |  |  |  |
| `started_at` | timestamptz |  |  |  |  |
| `finished_at` | timestamptz | O |  |  |  |
| `created_at` | timestamptz |  | `CURRENT_TIMESTAMP` |  |  |
| `updated_at` | timestamptz |  |  |  |  |

### trend_observations

**사용 중** · 트렌드 주제 발굴

소스에서 본 관측 1건(YouTube 영상, 위키 문서 또는 Google Trends 검색어). 위키 `PAGEVIEWS`는 UTC 날짜, RSS `APPROX_SEARCHES`와 YouTube `VIEWS`는 KST 시 버킷으로 구분한다. 값과 출처를 함께 기록하고, 관측은 30일 뒤 삭제한다(ADR-0014).

| 컬럼 | 타입 | NULL | 기본값 | 키 | 설명 |
|---|---|---|---|---|---|
| `id` | uuid |  |  | PK |  |
| `workspace_id` | uuid |  |  | FK → workspaces, UQ |  |
| `run_id` | uuid | O |  |  |  |
| `source_key` | text |  |  | UQ |  |
| `external_key` | text |  |  | UQ |  |
| `region` | text |  |  |  |  |
| `language` | text | O |  |  |  |
| `signal` | integer | O |  |  |  |
| `signal_unit` | text |  |  |  |  |
| `observed_bucket` | text |  |  | UQ |  |
| `observed_at` | timestamptz |  |  |  |  |
| `evidence_json` | jsonb |  |  |  |  |
| `payload_hash` | text |  |  |  |  |
| `created_at` | timestamptz |  | `CURRENT_TIMESTAMP` |  |  |

- **유일 제약**: (`workspace_id`, `source_key`, `external_key`, `observed_bucket`)

### topic_candidates

**사용 중** · 트렌드 주제 발굴

주제 후보(클러스터 1개, KST 날짜별 1행). 게이트 상태·사유 코드·점수·근거 링크를 가진다. 미승인 후보는 기본 48시간, Google RSS만 발견한 후보는 검색 관심 시작부터 24시간 뒤 EXPIRED.

| 컬럼 | 타입 | NULL | 기본값 | 키 | 설명 |
|---|---|---|---|---|---|
| `id` | uuid |  |  | PK |  |
| `workspace_id` | uuid |  |  | FK → workspaces, UQ |  |
| `day` | text |  |  | UQ |  |
| `cluster_key` | text |  |  | UQ |  |
| `label` | text |  |  |  |  |
| `keywords` | text[] | O |  |  |  |
| `category` | TopicCategory | O |  |  |  |
| `path` | TopicPath | O |  |  |  |
| `gate_state` | TopicGateState |  |  |  |  |
| `gate_codes` | text[] | O |  |  |  |
| `policy_version` | text |  |  |  |  |
| `first_seen_at` | timestamptz |  |  |  |  |
| `last_seen_at` | timestamptz |  |  |  |  |
| `signal_strength` | double precision | O |  |  |  |
| `velocity` | double precision | O |  |  |  |
| `source_keys` | text[] | O |  |  |  |
| `score` | double precision | O |  |  |  |
| `score_json` | jsonb |  |  |  |  |
| `evidence_json` | jsonb |  |  |  |  |
| `validation_json` | jsonb | O |  |  |  |
| `forbidden_terms` | text[] | O |  |  |  |
| `state` | TopicCandidateState |  | `'NEW'` |  |  |
| `expires_at` | timestamptz |  |  |  |  |
| `version` | integer |  | `1` |  |  |
| `created_at` | timestamptz |  | `CURRENT_TIMESTAMP` |  |  |
| `updated_at` | timestamptz |  |  |  |  |

- **유일 제약**: (`workspace_id`, `cluster_key`, `day`)

### topic_candidate_members

**사용 중** · 트렌드 주제 발굴

후보를 이루는 관측(근거 추적). 관측이 30일 뒤 삭제되면 observation_id만 비고 영상 ID는 남는다.

| 컬럼 | 타입 | NULL | 기본값 | 키 | 설명 |
|---|---|---|---|---|---|
| `id` | uuid |  |  | PK |  |
| `workspace_id` | uuid |  |  | FK → workspaces |  |
| `candidate_id` | uuid |  |  | FK → topic_candidates, UQ |  |
| `observation_id` | uuid | O |  | FK → trend_observations |  |
| `external_key` | text |  |  | UQ |  |
| `created_at` | timestamptz |  | `CURRENT_TIMESTAMP` |  |  |

- **유일 제약**: (`candidate_id`, `external_key`)

### topic_angles

**사용 중** · 트렌드 주제 발굴

후보의 각도(로컬 모델이 고정 스키마로 채움, 후보당 최대 3개). 게이트 2에 걸린 각도는 REJECTED_BY_CHECK와 코드만 의미가 있다.

| 컬럼 | 타입 | NULL | 기본값 | 키 | 설명 |
|---|---|---|---|---|---|
| `id` | uuid |  |  | PK |  |
| `workspace_id` | uuid |  |  | FK → workspaces |  |
| `candidate_id` | uuid |  |  | FK → topic_candidates, UQ |  |
| `position` | integer |  |  | UQ |  |
| `format` | text |  |  |  |  |
| `duration_sec` | integer |  |  |  |  |
| `title` | text |  |  |  |  |
| `hook` | text |  |  |  |  |
| `beats_json` | jsonb |  |  |  |  |
| `shortability` | text | O |  |  |  |
| `forbidden_terms` | text[] | O |  |  |  |
| `check_codes` | text[] | O |  |  |  |
| `model_ref` | text |  |  |  |  |
| `state` | TopicAngleState |  | `'DRAFT'` |  |  |
| `created_at` | timestamptz |  | `CURRENT_TIMESTAMP` |  |  |
| `updated_at` | timestamptz |  |  |  |  |

- **유일 제약**: (`candidate_id`, `position`)

### topic_decisions

**사용 중** · 트렌드 주제 발굴

주제에 대한 사람의 결정(승인·제외·차단·카테고리 지정). 불변: 트리거가 UPDATE·DELETE를 거부한다.

| 컬럼 | 타입 | NULL | 기본값 | 키 | 설명 |
|---|---|---|---|---|---|
| `id` | uuid |  |  | PK |  |
| `workspace_id` | uuid |  |  | FK → workspaces |  |
| `candidate_id` | uuid |  |  | FK → topic_candidates |  |
| `angle_id` | uuid | O |  |  |  |
| `actor_id` | text |  |  |  |  |
| `action` | TopicDecisionAction |  |  |  |  |
| `reason_code` | text | O |  |  |  |
| `note` | text | O |  |  |  |
| `policy_version` | text |  |  |  |  |
| `created_at` | timestamptz |  | `CURRENT_TIMESTAMP` |  |  |

- **트리거**: `topic_decisions_no_delete`, `topic_decisions_no_update` — UPDATE/DELETE를 거부한다

### topic_blocklist

**사용 중** · 트렌드 주제 발굴

워크스페이스 차단 목록. 게이트 1·2가 읽는다.

| 컬럼 | 타입 | NULL | 기본값 | 키 | 설명 |
|---|---|---|---|---|---|
| `id` | uuid |  |  | PK |  |
| `workspace_id` | uuid |  |  | FK → workspaces, UQ |  |
| `kind` | TopicBlockKind |  |  | UQ |  |
| `value` | text |  |  | UQ |  |
| `reason` | text | O |  |  |  |
| `created_by` | text |  |  |  |  |
| `created_at` | timestamptz |  | `CURRENT_TIMESTAMP` |  |  |

- **유일 제약**: (`workspace_id`, `kind`, `value`)

### topic_briefs

**사용 중** · 트렌드 주제 발굴

승인 시 고정한 대본 브리프(topic-brief/v1)와 설명형 형식(NARRATED_EXPLAINER)으로의 인계 기록. 후보당 1개. 브리프 본문·해시는 트리거로 고정되고 인계 필드만 바뀐다.

| 컬럼 | 타입 | NULL | 기본값 | 키 | 설명 |
|---|---|---|---|---|---|
| `id` | uuid |  |  | PK |  |
| `workspace_id` | uuid |  |  | FK → workspaces |  |
| `candidate_id` | uuid |  |  | FK → topic_candidates, UQ |  |
| `angle_id` | uuid |  |  |  |  |
| `decision_id` | uuid |  |  |  |  |
| `schema` | text |  |  |  |  |
| `brief_json` | jsonb |  |  |  |  |
| `brief_hash` | text |  |  |  |  |
| `consumer` | text |  |  |  |  |
| `handoff_state` | TopicHandoffState |  |  |  |  |
| `project_id` | uuid | O |  |  |  |
| `consumed_at` | timestamptz | O |  |  |  |
| `automation_issue` | text | O |  |  | 출처 및 대본 자동 준비가 보류된 사유 코드. |
| `created_at` | timestamptz |  | `CURRENT_TIMESTAMP` |  |  |
| `updated_at` | timestamptz |  |  |  |  |

- **유일 제약**: (`candidate_id`)
- **트리거**: `topic_briefs_frozen`, `topic_briefs_no_delete` — 승인 본문·해시 갱신과 브리프 삭제를 거부한다

## 5. Enum

| Enum | 값 | 설명 |
|---|---|---|
| `ApprovalKind` | `ADMIN` `CLIENT` | 검수 승인의 주체. ADMIN(내부) / CLIENT(고객사). |
| `AssetOrigin` | `OWN_PHOTO` `LICENSED` `PROVIDER_REFERENCE` | 상품 이미지 출처. PROVIDER_REFERENCE는 생성·합성 입력으로 쓸 수 없다. |
| `AttemptState` | `QUEUED` `RUNNING` `SUCCEEDED` `FAILED` `UNKNOWN` `CANCELED` `SUBMIT_UNKNOWN` `SUBMITTING` `NOT_ACCEPTED` | 모델 호출 한 번의 상태. SUBMIT_UNKNOWN은 자동으로 재제출하지 않는다. |
| `AttributionLevel` | `TRACKING_LINK` `CAMPAIGN` `ACCOUNT` | 수익 귀속 수준. |
| `AuthorizationKind` | `PAID_API_CALL` `EXTERNAL_FALLBACK` `PUBLIC_PUBLISH` | 관리자 허가의 종류. PAID_API_CALL / EXTERNAL_FALLBACK / PUBLIC_PUBLISH. |
| `CampaignStatus` | `DRAFT` `ACTIVE` `PAUSED` `ENDED` | 캠페인 진행 상태. |
| `Capability` | `MOTION_TRANSFER` `CHARACTER_REPLACE` `IMAGE_TO_VIDEO` `IMAGE_GENERATE` `IMAGE_EDIT` `SCRIPT` `TTS` `STT` `QUALITY_CHECK` `PERFORMANCE_TRANSFER` `AUDIO_DRIVEN_LIPSYNC` `VIDEO_EDIT` | AI 기능의 종류. Provider Adapter와 Model Registry가 이 값으로 모델을 연결한다. |
| `ClaimCandidateSource` | `PROVIDER_PAGE_COPY` `USER` `PROVIDER_API` | 주장 후보의 출처. |
| `ClaimCandidateState` | `CANDIDATE` `PROMOTED` `DISMISSED` | 주장 후보의 상태. |
| `ClaimStatus` | `PENDING` `APPROVED` `REJECTED` `EXPIRED` | 광고 문구(claim)의 검토 상태. |
| `ConceptState` | `DRAFT` `SELECTED` `ARCHIVED` | 시안 상태. |
| `DestinationKind` | `PROFILE` `LANDING` `SHOP_TAG` `CLIENT_HANDOFF` `DESCRIPTION_URL` | CTA 목적지의 종류. DESCRIPTION_URL은 클릭할 수 없어 사용이 거부된다. |
| `ExecutionLocation` | `LOCAL` `CLOUD` | 모델 실행 위치. LOCAL(로컬 GPU) / CLOUD(외부 API). |
| `ExecutionMode` | `LOCAL_ONLY` `CLOUD_ONLY` `HYBRID` | AI 실행 위치 정책. LOCAL_ONLY / CLOUD_ONLY / HYBRID. |
| `Format` | `DRAMA` `COMEDY` `DANCE` `UGC` `MINIATURE` `PRODUCT_SHOWCASE` `SITCOM` `WHAT_IF` | 제작 형식. 목적·스타일과 독립적으로 고른다. 현재 실행 가능한 조합은 OWN_PRODUCT×PRODUCT_SHOWCASE, OWN_PRODUCT×MINIATURE, ENTERTAINMENT×DANCE, ENTERTAINMENT×WHAT_IF(설명형 `NARRATED_EXPLAINER`, `input.topicBrief` 필수)다. |
| `ImportStatus` | `DRY_RUN` `COMMITTED` `REJECTED` | 수익 보고서 가져오기의 상태. |
| `InfoSource` | `PARTNERS_API` `MANUAL` | 상품 정보 출처. PARTNERS_API / MANUAL. 스크래핑은 없다. |
| `JobState` | `QUEUED` `RUNNING` `SUCCEEDED` `FAILED` `CANCELED` `BLOCKED` `SKIPPED` | 논리적 생성 요청의 상태. 런타임은 QUEUED / SUCCEEDED / FAILED만 쓴다. |
| `LedgerType` | `RESERVE` `SETTLE` `RELEASE` | 비용 원장 기록 종류. RESERVE(예약) / SETTLE(확정) / RELEASE(해제). |
| `MetricSource` | `API` `MANUAL` | 성과 수집 방법. |
| `OptimizationGoal` | `RETENTION` `REACH` `CLICKS` `CONVERSIONS` `CLIENT_APPROVAL` | 콘텐츠 최적화 목표. |
| `Platform` | `YOUTUBE` `INSTAGRAM` `TIKTOK` `OTHER` | 게시 플랫폼. 런타임에서는 YOUTUBE_SHORTS / INSTAGRAM_REELS라는 이름을 쓴다. TIKTOK·OTHER는 수동 게시(링크 등록) 전용이다. |
| `PostKind` | `API` `MANUAL_SYSTEM` `EXTERNAL` | 게시물 종류. API / MANUAL_SYSTEM / EXTERNAL. |
| `PostState` | `SCHEDULED` `PUBLISHING` `PUBLISHED` `FAILED` `PUBLISH_UNKNOWN` `RECONCILING` `CANCELED` `BLOCKED` `MANUAL_PENDING` `REMOVED` | 게시물 상태. |
| `ProductCategory` | `GENERAL` `COSMETIC` `FOOD` `HEALTH` `OTHER_RESTRICTED` | 제품 분류. GENERAL 외에는 자동 제작에서 제외된다. |
| `ProductRenderMode` | `LOCKED_COMPOSITE` `REAL_FOOTAGE` `APPROVED_GENERATIVE` `THREE_D` `STATIC_MOTION` | 제품을 화면에 넣는 방식(LOCKED_COMPOSITE, STATIC_MOTION 등). 현재 어떤 컬럼도 이 타입을 쓰지 않으며 값은 projects.config_json 안에 문자열로 들어 있다. |
| `ProductSource` | `OWN` `CLIENT` `AFFILIATE` | 제품의 출처. OWN / CLIENT / AFFILIATE. |
| `ProjectOrigin` | `SYSTEM` `EXTERNAL` | 영상의 출처. SYSTEM(이 플랫폼에서 제작) / EXTERNAL(외부 제작 영상의 기록). |
| `ProjectState` | `DRAFT` `VALIDATING` `READY` `GENERATING` `QUALITY_CHECK` `RENDERING` `FINAL_QA` `AD_COMPLIANCE` `REVIEW_REQUIRED` `APPROVED` `SCHEDULED` `PUBLISHING` `PUBLISHED` `PARTIALLY_PUBLISHED` `BLOCKED_RIGHTS` `BLOCKED_POLICY` `BLOCKED_BUDGET` `BLOCKED_CLAIM` `BLOCKED_OFFER` `BLOCKED_DESTINATION` `BLOCKED_UNSUPPORTED` `FAILED` `CANCEL_REQUESTED` `CANCELED` `SUBMIT_UNKNOWN` `PUBLISH_UNKNOWN` `RECONCILING` | 프로젝트 상태 기계의 상태. BLOCKED_*는 원인을 고치면 다시 실행할 수 있고, SUBMIT_UNKNOWN·PUBLISH_UNKNOWN은 사람이 외부 결과를 확인해야 풀린다. |
| `PublishMode` | `API` `MANUAL` | 채널 게시 방식. API / MANUAL. |
| `PublishState` | `PENDING` `SCHEDULED` `PUBLISHING` `PUBLISHED` `FAILED` `PUBLISH_UNKNOWN` `RECONCILING` `CANCELED` | 게시 작업의 상태. |
| `Purpose` | `ENTERTAINMENT` `OWN_PRODUCT` `AFFILIATE` `CLIENT_AD` | 콘텐츠 목적. ENTERTAINMENT(엔터테인먼트) / OWN_PRODUCT(자사 제품 광고) / AFFILIATE(제휴 판매) / CLIENT_AD(고객사 광고). |
| `RenderCause` | `INITIAL` `AUTO_REGEN` `HUMAN_FEEDBACK` `CAPTION` | 렌더 버전이 생긴 원인. |
| `RevenueStatus` | `PENDING` `CONFIRMED` `REVERSED` | 수익 이벤트의 확정 상태. |
| `ReviewDecision` | `APPROVED` `CHANGES_REQUESTED` `REJECTED` | 고객 검수의 결정. |
| `RightsStatus` | `APPROVED` `PENDING` `REJECTED` `EXPIRED` | 권리 기록의 검토 상태. |
| `Role` | `OWNER` `OPERATOR` `CLIENT_REVIEWER` `VIEWER` | 워크스페이스 안에서의 역할. OWNER만 관리자 허가를 낼 수 있다. |
| `RuleState` | `ACTIVE` `PAUSED` | 자동화 규칙 상태. |
| `SceneFeedbackState` | `REJECTED_BY_POLICY` `QUEUED` `DONE` `FAILED` | 장면 피드백 처리 상태. |
| `StockStatus` | `IN_STOCK` `OUT_OF_STOCK` `UNKNOWN` | 판매 조건의 재고 상태. |
| `Style` | `REALISTIC` `ANIMATION_3D` `ANIMATION_2D` `CINEMATIC` `MIXED` | 시각적 스타일. |
| `TopicAngleState` | `DRAFT` `SELECTED` `REJECTED_BY_CHECK` |  |
| `TopicBlockKind` | `TERM` `CATEGORY` |  |
| `TopicCandidateState` | `NEW` `ANGLES_PENDING` `READY` `APPROVED` `DISMISSED` `EXPIRED` |  |
| `TopicCategory` | `HISTORY` `SCIENCE` `NATURE_ANIMAL` `LANGUAGE` `SEASON_CULTURE` `MYTH_FOLKLORE` `HERITAGE_PLACE` `FOOD` `TECH_EXPLAINER` `SPORTS_SCIENCE` |  |
| `TopicDecisionAction` | `APPROVE` `DISMISS` `BLOCK` `CLASSIFY` |  |
| `TopicGateState` | `PASS` `ABSTRACT_ONLY` `HOLD` `REJECTED` `NOISE` |  |
| `TopicHandoffState` | `WAITING_FORMAT` `READY_FOR_FORMAT` `CONSUMED` |  |
| `TopicPath` | `DIRECT` `ABSTRACTED` |  |
| `TrackingLinkStatus` | `ACTIVE` `EXPIRED` `DISABLED` `SOLD_OUT` | 추적 링크 상태. |
| `TrendRunState` | `RUNNING` `SUCCEEDED` `PARTIAL` `FAILED` |  |
