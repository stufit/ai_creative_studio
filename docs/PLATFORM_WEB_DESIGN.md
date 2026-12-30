# 플랫폼 웹 기획·UX/UI 설계서

2026-12-12 | 설계 문서(구현 전) | 대상: `apps/web`(Next.js) 운영 화면과 이를 위한 API·데이터 추가분

이 문서는 AI Creative Studio를 **영상 제작 자동화 플랫폼**으로 쓰기 위한 운영 웹의 기획서다. 기존 설계([ARCH](../AI_CREATIVE_STUDIO_ARCHITECTURE.md), [COMM](../COMMERCE_ADVERTISING_DESIGN.md), [DB_SCHEMA](DB_SCHEMA.md), [ADR](adr/))의 원칙을 그대로 따른다. 이 문서에서 기존 원칙과 다르게 읽힐 수 있는 부분은 모두 [9장 충돌·변경점](#9-기존-설계와의-충돌변경점)에 모았다. 와이어프레임은 [`docs/design/wireframes/`](design/wireframes/README.md)에 있다.

**바꾸지 않는 원칙** (이 문서의 어떤 화면·자동화도 아래를 약화시키지 않는다)

1. 무검수 발행 금지. 모든 공개 게시는 사람이 최종 렌더를 보고 승인한 뒤에만 실행된다(ARCH §10.1, ADR-0010). `auto_publish`는 계속 DB CHECK로 false.
2. 승인 바인딩. 렌더·캡션·CTA·채널·제품/claim/offer/권리 버전·고지 중 하나라도 바뀌면 승인이 무효가 된다(ADR-0010).
3. 유료 호출·외부 전환·공개 발행은 OWNER의 관리자 허가가 있어야 한다(ADR-0006).
4. 권리·claim 증빙이 없는 상품 표현은 생성·발행 차단(COMM §2, §5). 외부 상품 문구는 untrusted data.
5. 쿠팡 상세페이지 스크래핑 금지. 상품 정보는 공식 파트너스 API 또는 수동 입력만(COMM §7, §8).
6. 데이터 없음은 null, 0과 구별. 귀속 불가 성과는 캠페인/계정 단위로만 표시(COMM §8).
7. 지원되지 않는 기능은 운영 UI에서 선택지로 보이지 않는다. `BLOCKED_UNSUPPORTED`를 사용자가 고를 수 있는 옵션으로 노출하지 않는다(COMM §10).

## 0. 목차

1. [목표와 범위](#1-목표와-범위)
2. [핵심 개념](#2-핵심-개념)
3. [사용자 시나리오](#3-사용자-시나리오)
4. [정보 구조와 좌측 메뉴](#4-정보-구조와-좌측-메뉴)
5. [화면별 명세](#5-화면별-명세)
6. [핵심 흐름](#6-핵심-흐름)
7. [사람 프롬프트 피드백 규칙](#7-사람-프롬프트-피드백-규칙)
8. [데이터 모델 추가분](#8-데이터-모델-추가분)
9. [기존 설계와의 충돌·변경점](#9-기존-설계와의-충돌변경점)
10. [구현 순서 제안](#10-구현-순서-제안)
11. [사용자 결정이 필요한 항목](#11-사용자-결정이-필요한-항목)

## 1. 목표와 범위

### 1.1 목표

운영자 1명(사용자 본인)이 한 화면 체계 안에서 다음을 반복할 수 있게 한다.

- 기획 → 생성 → 검수 → 승인 → 예약 게시 → 성과 확인의 전 과정을 영상 단위로 추적한다.
- 만든 영상 전체를 **영상 → 버전(렌더) → 플랫폼별 게시물**로 관리하고, 어느 영상이 어디에 올라갔는지 한눈에 본다.
- 광고 영상은 어떤 상품(쿠팡파트너스 제휴 / 자사 제품)으로 만들었는지, 어떤 이미지(권리 확인 / 직접 촬영)를 썼는지 출처를 남기고 게시물·성과와 연결한다.
- 사람의 판단이 필요한 지점(최종 승인, claim 증빙, 장면 피드백)만 사람이 하고 나머지(예약 게시, 성과 수집, 알림)는 자동화한다.

성공 기준(제안): 승인 대기 영상을 모바일에서 2분 안에 검수·승인할 수 있다. 영상 하나의 모든 게시물과 성과를 한 화면에서 찾을 수 있다. 쿠팡 URL 하나에서 상품 등록 초안까지 수동 입력 없이(공식 API 활성 시) 또는 3개 필드 입력으로(수동) 도달한다.

### 1.2 범위

| 구분 | 항목 |
|---|---|
| **포함** | 콘텐츠 라이브러리, 영상 상세(버전·게시물), 제작 보드(칸반·로컬 GPU 큐), 생성 위저드(시안 3종→1개 영상화), 상품 등록(쿠팡 URL / 자사 직접 촬영), 촬영 이미지 배경 분리·마스크, 검수·장면 피드백·부분 재생성, 모바일 승인, 게시 관리(YouTube·Instagram API 예약 게시, 기타 플랫폼 링크 등록), 추적 링크(서브ID)와 프로필 랜딩 페이지, 성과(퍼널, pending/confirmed), 시리즈·자동화 규칙, 알림 센터, 채널 연결 상태, 비용 |
| **제외** | 셀프서비스 결제, 유료 광고(광고비) 집행, 자동 가격 변경, 상세페이지 스크래핑, 비공식 웹 자동화 게시, TikTok 등 API 자동 게시, 무검수 발행, 다중 운영자 협업 기능(댓글·배정) |
| **후속** | 고객사 광고(CLIENT_AD): 고객사 관리, 고객 승인 링크, `CLIENT_REVIEWER` 화면, 납품(CLIENT_HANDOFF), B2B 성과. 이번 설계에서는 화면·데이터가 들어갈 자리만 표시한다(§4.3). 그 외 후속: 자사몰(Shopify/Cafe24) adapter, TikTok API 게시, 화장품·식품·건강 카테고리 |

### 1.3 지원 범위 표시 원칙

현재 실행 매트릭스에서 실행 가능한 조합은 `OWN_PRODUCT × PRODUCT_SHOWCASE`, `OWN_PRODUCT × MINIATURE`, `ENTERTAINMENT × DANCE`, `ENTERTAINMENT × WHAT_IF`(설명형 쇼츠 `NARRATED_EXPLAINER`, 2026-12-13 개방)다(DB_SCHEMA `Format` enum 설명). 설명형 쇼츠는 위저드 ③단계에서 주제 브리프(`topic-brief/v1`: 분류, 제목, 훅, 비트별 힌트·출처 번호, 출처, 금지어, 음성; JSON 붙여넣기 가능)를 입력하고, 시안은 브리프 비트로 고정된 1종이다. 검수 화면에는 "대사와 출처" 카드(줄별 출처 링크, 클립/켄 번스 대체 표시)가 붙고, 역사·신화 분류는 "사실 확인함" 체크가 있어야 검수를 완료할 수 있다(없으면 409 `FACT_CHECK_REQUIRED`). 위저드와 자동화 규칙은 **서버가 돌려준 지원 조합만** 선택지로 보여준다. `AFFILIATE`는 P1-AFFILIATE·P1-FORMATS가 통과한 뒤 메뉴에서 열린다. 그전까지 상품 등록(제휴 상품)과 추적 링크 화면은 열리지만 "제휴 광고 만들기" 버튼은 보이지 않는다. 미지원 조합을 회색 비활성으로 보여주지도 않는다(설명이 필요하면 설정 > 기능 상태 페이지 한 곳에만 표시).

## 2. 핵심 개념

### 2.1 영상 → 버전 → 게시물

```mermaid
erDiagram
  PROJECT ||--o{ RENDER : "버전"
  PROJECT ||--o{ POST : "게시물"
  RENDER ||--o{ APPROVAL : "승인(바인딩)"
  RENDER ||--o{ POST : "올린 파일"
  POST }o--|| CHANNEL : "채널"
  POST ||--o{ TRACKING_LINK : "영상×플랫폼 서브ID"
  POST ||--o{ ANALYTICS_SNAPSHOT : "성과"
  PROJECT }o--o| CAMPAIGN : "광고"
  CAMPAIGN }o--|| PRODUCT_VERSION : "상품"
```

| 화면 용어 | 저장 위치 | 설명 |
|---|---|---|
| **영상** | `projects` (1 프로젝트 = 1 영상) | 기획·생성 단위. 새 테이블을 만들지 않는다. 외부에서 만든 영상은 `projects.origin=EXTERNAL`로 등록(§8.1) |
| **버전** | `renders` | 렌더 한 번. 장면 재생성·캡션 변경 시 새 버전. 승인은 버전에 묶인다 |
| **게시물** | `posts` (신규, §8.2) | 한 버전이 한 플랫폼 계정에 올라간 결과. API 게시(`publish_jobs`와 1:1)와 수동 링크 등록을 같은 테이블로 다룬다 |
| **시안** | `concept_drafts` (신규) | 영상화 전 텍스트·키프레임 수준 초안. 3종 중 1개만 영상이 된다 |
| **시리즈** | `series` (기존) + `automation_rules` (신규) | 같은 형식·캐릭터·주기로 반복 생산하는 묶음 |

### 2.2 상품 출처와 이미지 출처의 분리

| 축 | 값 | 저장 | 의미 |
|---|---|---|---|
| 상품 출처 | `AFFILIATE`(쿠팡파트너스 등) / `OWN`(자사) / `CLIENT`(후속) | `products.source` (기존) | 누가 팔고 어떤 수익(수수료/판매이익)이 생기는가 |
| 정보 출처 | `PARTNERS_API` / `MANUAL` | `product_versions.info_source` (신규) | 상품명·가격·링크를 어디서 가져왔는가. `SCRAPE` 값은 존재하지 않는다 |
| 이미지 출처 | `OWN_PHOTO`(직접 촬영) / `LICENSED`(권리 확인된 제공 이미지) / `PROVIDER_REFERENCE`(공급자 이미지, 화면 참고용·생성 입력 금지) | `product_assets.origin` (신규) + `rights_id` | 영상에 넣어도 되는 이미지인가 |

예: 쿠팡에서 산 이어폰 케이스를 직접 찍어 제휴 광고를 만들면 상품 출처는 `AFFILIATE`, 이미지 출처는 `OWN_PHOTO`다. 제작 경로는 자사 직접 촬영과 같은 LOCKED_COMPOSITE를 쓰고, 수익·고지·추적은 제휴 규칙을 따른다. `PROVIDER_REFERENCE`는 쿠팡 API가 준 이미지 URL처럼 생성형 가공권이 확인되지 않은 이미지이며 상품 확인용 썸네일로만 보여주고 생성·합성 입력으로 선택할 수 없다(COMM §2-4 "열람은 가공권이 아니다").

### 2.3 게시물 종류

| 종류 | 플랫폼 | 등록 방법 | 승인 바인딩 | 성과 수집 |
|---|---|---|---|---|
| `API` | YouTube, Instagram | 승인 → 예약 → 자동 게시 | 필수(ADR-0010) | 플랫폼 API |
| `MANUAL_SYSTEM` | TikTok, 기타 | 승인된 버전을 "게시용 다운로드" → 사용자가 직접 게시 → 링크 등록 | 필수. 다운로드 자체가 승인된 버전에서만 가능 | 수동 입력 또는 null |
| `EXTERNAL` | 모든 플랫폼 | 플랫폼 밖에서 만든·올린 게시물의 링크만 등록 | 해당 없음(시스템이 게시하지 않음). "시스템 승인 기록 없음" 배지 | 수동 입력 또는 API(채널 연결 시 조회만) |

`EXTERNAL`은 기록이지 발행이 아니다. 시스템이 만든 렌더를 `EXTERNAL`로 등록하려고 하면 거부하고 `MANUAL_SYSTEM` 경로(승인 필요)로 안내한다. 업로드된 링크의 파일이 실제로 어느 버전인지는 사용자가 선택하며, 시스템은 그 버전의 승인 기록을 게시물에 붙인다.

## 3. 사용자 시나리오

### S1. 자동 쇼츠(엔터테인먼트 시리즈)

1. 사용자는 "주 3회 댄스 쇼츠" 시리즈를 만들고 자동화 규칙을 저장한다: 월·수·금 기획, 일일 생성 상한 1편, LOCAL_ONLY, 편당 예산 0원(로컬), 승인 후 다음 빈 슬롯(19:00)에 YouTube·Instagram 자동 예약.
2. 월요일 아침 규칙이 시안 3종을 만든다(로컬 Qwen, GPU 큐 대기). 알림 센터에 "시안 선택 대기".
3. 사용자는 휴대폰에서 시안 1개를 고른다. 제작 보드에서 카드가 "생성 중"으로 이동하고 GPU 큐 순번이 보인다.
4. 생성·자동 QA·자동 재생성(SCENE_QUALITY 규칙)이 끝나면 "검수 대기" 알림.
5. 검수 화면에서 3번 장면 동작이 어색해 "팔 동작을 더 작게, 카메라 고정" 피드백 → 비용·시간 미리보기(로컬 0원, 약 6분) 확인 → 부분 재생성. 기존 승인은 없었으므로 무효화할 것은 없다.
6. 새 버전을 끝까지 재생하고 검수를 완료한다. 검수 목록에서 완료 버전을 다시 열고 게시 채널과 19:00 예약 시각을 지정해 게시를 승인한다. 소유자가 공개 게시 허가를 명시하면 API 예약을 실행할 수 있다.
7. 게시 후 1h/24h/72h/7d 성과가 수집되고 라이브러리 카드에 YouTube·Instagram 아이콘과 조회수가 붙는다.

### S2. 쿠팡 제휴 광고

1. 상품 > 새 상품 > "쿠팡 URL"에 상품 URL을 붙여 넣는다. 서버는 URL에서 상품 ID만 파싱하고 상세페이지를 열지 않는다.
2. 파트너스 API가 활성화되어 있으면 상품명·가격·대표 링크(공식 생성 링크)를 채운다. 비활성이면 상품명·가격·파트너스 화면에서 복사한 공식 링크 3개 필드를 직접 입력한다(A16).
3. 사용자가 상세페이지에서 본 문구를 붙여 넣으면 "주장 후보(claim candidate)"로 저장된다. 후보는 생성에 쓰이지 않는다. 사용자가 증빙(사양서, 직접 촬영한 패키지 사진, 실측 결과)을 첨부하고 승인한 문구만 claim이 된다.
4. 이미지: 공급자 이미지는 참고용으로만 보인다. 사용자가 실물을 사서 찍었다면 "직접 촬영" 탭으로 각도별 업로드(S3와 동일 경로).
5. 캠페인(AFFILIATE) 생성 → 위저드에서 시안 3종 → 1개 영상화 → 검수(제휴 고지·claim 증빙 확인) → 승인.
6. 승인 시점에 이 영상 × 플랫폼별 추적 링크(서브ID)가 발급되고 프로필 랜딩 페이지에 상품 카드가 추가된다(§5.11). 영상 마지막 CTA는 "프로필 링크에서 확인"이며 캡션·설명 URL은 클릭 가능한 경로로 쓰지 않는다(A14).
7. 가격·품절 변동이 감지되면 알림. 게시된 영상은 자동으로 바뀌지 않고, 랜딩 카드는 "품절" 표시 또는 숨김 처리 후보로 알린다.

### S3. 직접 촬영 자사 광고

1. 상품 > 새 상품 > "직접 촬영"에서 제품명·SKU·색상·재질을 입력하고 정면/측면/후면/디테일/패키지 각도별 사진을 업로드한다.
2. 각 사진에 배경 분리를 실행한다(검증된 세그멘테이션 모델이 등록되기 전에는 수동 마스크 업로드). 마스크를 원본 위에 겹쳐 확인하고 승인하면 투명 PNG 파생 에셋이 생긴다. 원본과 파생은 별도 에셋, 해시 기록.
3. 권리: 직접 촬영이므로 권리 기록을 사용자 본인 소유로 자동 작성하되 "생성형 가공·외부 API 전송 허용" 여부는 사용자가 체크한다(LOCAL_ONLY면 외부 전송 불필요).
4. 위저드에서 제품 표현 방식 LOCKED_COMPOSITE(기본)를 고르면, 제품이 나오는 장면은 잠금 합성으로 고정되고 배경만 생성된다.
5. 검수 화면은 "원본 제품 vs 합성 결과"를 나란히 보여주고 해시 일치 배지를 표시한다.

### S4. 외부 게시 링크 등록

1. 승인된 영상을 TikTok에 직접 올리려면 영상 상세 > 버전 > "게시용 다운로드(TikTok)". 다운로드 파일명에 버전과 해시 앞자리가 들어간다.
2. TikTok에 올린 뒤 게시 관리 > "링크 등록"에서 URL을 붙여 넣고 버전을 고른다. 시스템은 URL 형식만 검증하고 해당 페이지를 크롤링하지 않는다.
3. 이전에 직접 만들어 올린 영상은 라이브러리 > "외부 영상 추가"로 등록한다. 썸네일·제목·게시일·URL을 입력하고 상품을 연결할 수 있다. 배지 "외부 제작".

### S5. 성과 확인

1. 성과 화면 상단에서 기간·플랫폼·상품 출처 필터를 고른다.
2. 퍼널: 조회 → 클릭(랜딩 동의 기반 집계) → 구매(파트너스 리포트) → 수수료(pending/confirmed 분리) → 공헌이익.
3. 서브ID 리포트가 있는 영상은 영상 단위 행이 보이고, 없는 영상은 "캠페인 단위 귀속"으로 묶여 영상별 구매는 `—`(null)로 표시된다.
4. 리포트 업로드(CSV dry run → commit)는 같은 화면에서 한다(COMM §7 `/v1/commerce/report-imports`).

## 4. 정보 구조와 좌측 메뉴

### 4.1 메뉴

```text
홈 (오늘 할 일 · 알림 요약)
제작
  ├ 제작 보드        (칸반 + GPU 큐)
  ├ 주제 인박스 (n)   (오늘의 트렌드 주제 · 승인, W17)
  ├ 새 영상 만들기    (위저드)
  └ 시리즈·자동화
콘텐츠 라이브러리     (영상 → 버전 → 게시물)
검수 대기 (n)        (검수·피드백·승인)
게시
  ├ 게시 일정        (예약 캘린더 · 링크 등록)
  └ 추적 링크·랜딩
상품
  ├ 상품            (쿠팡 제휴 · 자사 · [고객사: 후속])
  ├ 주장·증빙        (claim 후보/승인)
  └ 브랜드
성과                (퍼널 · 수수료 · 리포트 업로드)
비용                (예약/실제 · 일/월 상한)
알림 센터
설정
  ├ 채널 연결        (YouTube · Instagram · 수동 플랫폼)
  ├ 커머스 계정      (쿠팡파트너스 API · 수동)
  ├ 캐릭터·음성·권리
  ├ 기능 상태        (지원 매트릭스, 로컬 워커)
  ├ 트렌드 소스      (소스 상태 · 할당량 · 차단어, OWNER)
  └ [고객사: 후속]
```

모바일(폭 < 768px)은 하단 탭 5개: 홈 · 검수 · 보드 · 라이브러리 · 알림. 주제 인박스는 홈의 "오늘의 주제" 카드와 알림에서 연다. 나머지는 홈의 "더보기".

### 4.2 기존 메뉴안(COMM §10)과의 차이

| 기존 | 변경 | 이유 |
|---|---|---|
| Projects | **제작 보드** + **콘텐츠 라이브러리**로 분리 | 진행 중(상태 중심)과 완성물(게시·성과 중심)의 관심사가 다르다 |
| Products | **상품** (출처 탭: 제휴/자사) + **주장·증빙** 별도 | claim 후보→증빙 승인이 독립 작업이라 큐가 필요 |
| Brands | 상품 하위로 이동 | 1인 운영에서 빈도 낮음 |
| Characters | 설정 > 캐릭터·음성·권리 | 빈도 낮음, 권리와 함께 관리 |
| Campaigns | 별도 메뉴 없음. 위저드·상품 상세·성과의 필터로 노출 | 1인 운영에서 캠페인은 "상품 × 기간" 묶음이라 독립 화면 가치가 낮다. 데이터는 그대로 `campaigns` 사용 |
| Channels | 설정 > 채널 연결 + 게시 > 게시 일정 | 연결(설정)과 게시(운영) 분리 |
| Review | **검수 대기** (배지 카운트) | 동일, 장면 피드백 추가 |
| Costs | 비용 | 동일 |
| Analytics | **성과** | 퍼널·수수료 중심으로 이름 변경 |
| Settings | 설정 | 하위 구조화 |
| (없음) | 홈, 알림 센터, 시리즈·자동화, 추적 링크·랜딩 | 자동화 플랫폼 요구 |

### 4.3 고객사 광고(후속) 자리

| 위치 | 후속에 들어갈 것 | 이번 구현에서의 처리 |
|---|---|---|
| 상품 > 출처 탭 | "고객사" 탭 | 탭 자체를 렌더하지 않는다(코드상 플래그 `features.clientAd=false`) |
| 설정 > 고객사 | 고객사 목록, 브랜드 가이드, 계약 파일 | 메뉴 숨김 |
| 검수 화면 우측 패널 | "고객 승인" 섹션(고객 승인 링크 발급, 수정 요청 이력) | 패널 슬롯만 둔다. 내부 승인과 독립(COMM §5) |
| 게시 | CLIENT_HANDOFF(납품 다운로드·납품 기록) | 숨김 |
| 성과 | B2B 공헌이익 | 숨김 |
| 데이터 | `clients`, `client_reviews`, `projects.client_id`, `Role.CLIENT_REVIEWER` | 기존 테이블 유지, 새 화면 없음 |

`stufit/wip/platform-web-screen-apis` 브랜치의 `client-review-links` WIP API는 이번 범위에서 화면에 연결하지 않는다.

## 5. 화면별 명세

API 표기: **[있음]** main의 `apps/api` 라우트(README §6) · **[WIP]** `stufit/wip/platform-web-screen-apis` 브랜치(미병합·미검증) · **[COMM]** COMM §7에 계약만 있음 · **[신규]** 이 문서에서 새로 제안. 모든 경로는 `/v1` 아래. 권한은 1인 운영 기준 OWNER가 전부 가능하며 OPERATOR/VIEWER 구분은 기존 역할 정의를 따른다.

### 5.1 W01 홈

- **목적**: 오늘 해야 할 사람 작업만 보여준다.
- **표시**: 검수 대기 n, 시안 선택 대기 n, claim 증빙 대기 n, 실패 n, 오늘 예약 게시 목록, 로컬 GPU 상태(유휴/작업 중/큐 길이), 이번 달 비용/상한, 최근 7일 확정·미확정 수수료.
- **동작**: 각 카드 → 해당 화면 필터 상태로 이동.
- **상태**: 할 일 0이면 "할 일 없음 · 다음 자동 기획: 수 09:00". API 연결 실패 시 상단 배너, 숫자는 표시하지 않음(0으로 추측 표시 금지).
- **API**: [신규] `GET /dashboard/summary`.

### 5.2 W02 콘텐츠 라이브러리 (와이어프레임 `library.html`)

- **목적**: 만든 영상 전체를 찾고, 각각 어디에 올라갔는지 본다.
- **표시(카드/표 전환)**: 썸네일, 제목, 목적 배지(엔터/제휴/자사/외부 제작), 상품명과 상품 출처 배지(쿠팡제휴·자사), 이미지 출처 배지(직접 촬영·권리 확인), 현재 상태, 최신 버전 번호, 게시 플랫폼 아이콘(게시됨 채움/예약 윤곽/실패 빨강/수동 링크 점선), 7일 조회수 합(null이면 `—`), 생성일.
- **필터**: 상태(기획·생성 중·검수 대기·승인·예약·게시·차단·실패), 플랫폼(게시됨/미게시), 목적, 상품 출처, 상품, 시리즈, 기간, "승인 기록 없음(외부)" 토글.
- **동작**: 카드 클릭 → W03. "외부 영상 추가"(S4). 다중 선택 → 시리즈 지정, 보관.
- **상태**: 빈 화면 "첫 영상을 만들어 보세요 [새 영상]". 필터 결과 0이면 필터 초기화 버튼.
- **API**: [WIP] `GET /projects`(목록) → [신규] `GET /library?status=&platform=&source=&cursor=` (프로젝트 + 최신 렌더 + 게시물 요약 조인), [신규] `POST /library/external-videos`.

### 5.3 W03 영상 상세

- **목적**: 영상 하나의 버전·게시물·상품·성과를 한곳에서.
- **구성**: 상단 플레이어(최신 승인 버전, 없으면 최신 버전) · 탭 [개요 / 버전 / 게시물 / 상품·출처 / 성과 / 이력].
  - 버전 탭: 버전별 렌더 해시, 생성 원인(최초/장면 재생성/캡션 변경), 피드백 요약, 승인 여부, 비교 재생.
  - 게시물 탭: 플랫폼 · 종류(API/수동/외부) · 상태 · 게시 시각 · 링크 · 버전 · 추적 링크 · 최근 성과.
  - 상품·출처 탭: 상품 출처, 이미지 출처, 사용된 claim과 증빙, 사용된 에셋 해시.
  - 이력: 상태 전이, 승인/무효화, 피드백, 비용 원장(audit 기반).
- **동작**: 게시용 다운로드(승인된 버전만, 채널 선택), 게시물 링크 등록, 재게시(새 게시물, 같은 채널 중복 시 경고), 보관.
- **API**: [있음] `GET /projects/:id`, `GET /projects/:id/costs` · [신규] `GET /projects/:id/renders`, `GET /projects/:id/posts`, `GET /renders/:id/download?channel=` (승인 바인딩에 그 채널이 있을 때만 서명 URL), `GET /projects/:id/history`.

### 5.4 W04 제작 보드 (와이어프레임 `board.html`)

- **목적**: 진행 중인 영상이 어디서 멈춰 있는지와 로컬 GPU 큐를 본다.
- **칸**: 기획(시안 대기·시안 선택) → 생성 중 → 검수 대기 → 승인 → 예약 → 게시. 차단/실패는 별도 하단 레인(사유 코드 표시, 예: `BLOCKED_CLAIM`, `BLOCKED_BUDGET`, 장면 재시도 실패).
- **상태 매핑**(ProjectState → 칸): `DRAFT`·시안 → 기획 / `VALIDATING`~`FINAL_QA`, `AD_COMPLIANCE` → 생성 중 / `REVIEW_REQUIRED` → 검수 대기 / `APPROVED` → 승인 / `SCHEDULED` → 예약 / `PUBLISHING`·`PUBLISHED`·`PARTIALLY_PUBLISHED` → 게시 / `BLOCKED_*`·`FAILED`·`SUBMIT_UNKNOWN`·`PUBLISH_UNKNOWN`·`RECONCILING` → 차단 레인.
- **카드**: 제목, 목적 배지, 진행 노드(예: "장면 3/5 생성"), 예상 남은 시간(측정값 있을 때만), 비용 예약/실제, 실행 위치(로컬/클라우드).
- **GPU 큐 패널**: 현재 실행 작업(모델, 장면, 경과 시간, 메모리 압력), 대기 순번 목록, 워커 연결 상태. 사용자가 순서를 바꿀 수 있는 기능은 두지 않는다(전역 동시성 1, 공정성은 서버 큐 정책).
- **동작**: 칸 사이 드래그는 **불가**(상태는 서버 전이로만 바뀐다). 카드 메뉴: 열기, 취소 요청(`CANCEL_REQUESTED` 표시, 실제 취소 확인 전 "취소됨" 표시 금지), 차단 사유 해결 화면으로 이동.
- **갱신**: SSE 또는 5초 polling. 추측 표시 금지(ARCH §9.3).
- **API**: [WIP] `GET /projects` · [신규] `POST /projects/:id/cancel`(ARCH §9.3에 제안만 있고 main 미구현), `GET /board`, `GET /workers/local/queue`(워커 `/v1` 인벤토리·작업 목록을 API가 중계, loopback 워커를 브라우저에 직접 노출하지 않음), `GET /events`(SSE).
- **원격 GPU 워커 배치**([ADR-0013](adr/0013-remote-gpu-worker.md), RW-09): GPU 큐 패널을 "GPU 워커" 패널로 바꾼다. 서버가 Mac에 직접 닿지 않으므로 패널은 `workers`·`remote_jobs` 행만 읽는다.
  - 워커 배지: `ONLINE`(초록, "대기 중") / `BUSY`(파랑, "작업 중: 모델·장면·단계·경과") / `DRAINING`("새 작업 받지 않음") / `OFFLINE`(회색, "마지막 연결 n분 전") / `REVOKED`. 상태는 heartbeat 기준이며 추측 표시는 하지 않는다.
  - 대기열: `QUEUED` 원격 작업 수와 순번, 가장 오래 기다린 작업의 큐 기한까지 남은 시간. OFFLINE이면 "Mac이 연결되면 자동으로 시작합니다" 문구를 쓰고, 오류처럼 보이지 않게 한다.
  - 카드의 실행 위치 "로컬"은 "Mac(워커 이름)"으로 표시한다. 단계(`STAGING/LOADING/RUNNING/UPLOADING`)와 업로드 진행률을 보여 준다.
  - 재배달(`deliveryCount`>0)은 카드에 "Mac 재연결 후 다시 실행"으로 표시한다. 취소 요청은 Mac이 신호를 확인하기 전까지 "취소 요청됨"으로 둔다.
  - API: [신규] `GET /workers`(목록·상태·인벤토리 요약), `GET /workers/:id`, `GET /workers/queue`(기존 `GET /workers/local/queue` 대체).

### 5.5 W05 생성 위저드 (와이어프레임 `wizard.html`)

- **단계**: ① 목적(엔터/자사/제휴 — 지원되는 것만) → ② 형식·스타일(지원 조합만) → ③ 상품·캐릭터(광고는 상품 버전·SKU·claim 선택, 제품 표현 방식) → ④ 실행 위치·길이·예산(LOCAL_ONLY/HYBRID, 예산 상한, 시안 수 3 고정) → ⑤ 시안 3종 비교 → ⑥ 1개 선택·전체 예산 예약 → 생성 시작.
- **시안 비교(⑤)**: 3열 카드. 각 시안: 훅 한 줄, 장면 목록(장면별 길이, 제품 노출 장면 표시, 사용 claim 칩), 키프레임 1장(로컬 FLUX, 선택 사항), 예상 비용·시간, 사용 모델. "이 시안으로 영상 만들기"는 1개만. 나머지 2개는 보관(나중에 다시 영상화 가능, 새 프로젝트).
- **규칙**: 시안 생성은 저비용 LLM(로컬 Qwen 기본)이며 영상 생성 비용을 예약하지 않는다. 선택 시점에 프로젝트 전체 예산을 예약하고(ADR-0009) 한도 초과면 409/429와 축소 제안(길이 단축, 정지 이미지 대안). 프로젝트 `variant_count=1` 유지 — 시안은 변형(variant)이 아니다.
- **검증 오류**: 422 issues를 해당 단계 필드 옆에 표시. 권리·claim 미승인 상품은 ③에서 선택 불가 + "증빙 승인하기" 링크.
- **API**: [있음] `POST /projects`, `POST /projects/:id/run` · [WIP] `POST /projects/preview` · [COMM] `POST /campaigns/:id/concepts` · [신규] `POST /concepts`(엔터테인먼트 포함 공통, 캠페인 없이도), `POST /concepts/:id/select` → 프로젝트 생성+예산 예약, `GET /support-matrix`(위저드 선택지 소스).

### 5.6 W06 상품 등록 (와이어프레임 `product.html`)

두 탭. 공통 결과는 `products` + 불변 `product_versions` + `product_variants` + `product_assets` + claim 후보.

**탭 A. 쿠팡 URL**
1. URL 입력 → 서버가 호스트가 쿠팡 도메인인지, 경로에서 상품 ID·옵션 ID를 파싱. **서버도 브라우저도 상세페이지를 요청하지 않는다**(SSRF·스크래핑 차단, A17).
2. 커머스 계정 상태에 따라:
   - 파트너스 API `PRODUCT_LOOKUP` 활성: 상품명·가격·품절·대표 이미지 URL(참고용) 조회 → offer 스냅샷 생성. `LINK_CREATE` 활성이면 공식 링크 생성.
   - 비활성(현재 기본값, A16): "공식 API 미연결 — 수동 입력" 폼: 상품명, 가격(확인 시각 자동 기록), 파트너스에서 생성한 공식 링크. 링크 형식 검증(파트너스 단축 링크 도메인).
3. 주장 후보: 사용자가 상세페이지에서 복사한 문구를 붙여 넣는 텍스트 영역. 저장 시 문장 단위로 쪼개 `claim_candidates`(§8.4)에 `untrusted=true`로 저장. 후보는 LLM 입력에 들어가지 않는다. 화면에서는 "증빙 필요" 칩으로 보이고 주장·증빙 화면(W07)에서 승인해야 claim이 된다.
4. 이미지: 공급자 이미지는 `PROVIDER_REFERENCE`로만 표시. "직접 촬영 이미지 추가" → 탭 B의 촬영 단계 재사용.
5. 카테고리: GENERAL 외(화장품·식품·건강)는 저장은 되지만 "자동 제작 대상 아님" 배지, 위저드에서 선택 불가.

**탭 B. 직접 촬영(자사 또는 구매한 제휴 상품)**
1. 기본 정보: 상품명, 상품 출처(자사 / 제휴 상품을 직접 구매), SKU·색상·재질·규격, 금지 표현.
2. 각도별 업로드 슬롯: 정면 / 좌측 / 우측 / 후면 / 디테일 / 패키지 / 사용 장면(선택). 슬롯마다 해상도·배경 단색 여부 간단 점검(가이드 문구).
3. 배경 분리/마스크: 슬롯별 [자동 분리](검증된 세그멘테이션 모델이 레지스트리에 있을 때만 버튼 표시) / [마스크 업로드]. 결과를 체커보드 위 투명 PNG + 원본 오버레이로 비교, 가장자리 확대. 승인 시 파생 에셋(RGBA) 생성, 원본·파생 해시 기록. 이 승인 에셋만 LOCKED_COMPOSITE 입력이 된다.
4. 권리: 직접 촬영 → 촬영자=본인, 피사체 상품의 상표·로고 노출 동의 여부, 생성형 가공 허용, 외부 API 전송 허용(체크박스, 기본 꺼짐). 구매한 제휴 상품이면 "제휴 고지 필요" 자동 표시.
5. 저장 → 새 product_version. 이후 수정은 항상 새 버전.

- **오류·상태**: URL 파싱 실패 "쿠팡 상품 URL 형식이 아닙니다", API 429 → "잠시 후 자동 재시도" + 수동 입력 전환 버튼, 권한 없음 → 수동 입력(우회 없음). 같은 외부 ID 상품이 이미 있으면 새 버전 만들기로 유도.
- **API**: [WIP] `POST /products`, `POST /products/:id/versions`, `POST /assets`, `POST /rights` · [COMM] `POST /commerce/imports`, `POST /affiliate-links` · [신규] `POST /commerce/coupang/parse-url`(파싱만), `POST /products/:id/claim-candidates`, `POST /assets/:id/segment`(로컬 워커 작업, 지원 시), `POST /assets/:id/mask`(마스크 업로드→파생 에셋), `POST /assets/:id/derivatives/:derivId/approve`.

### 5.7 W07 주장·증빙

- **목적**: 주장 후보를 증빙과 함께 claim으로 승인/거부.
- **표시**: 후보 문장, 출처(쿠팡 상세 복사/사용자 입력/고객 제공), 적용 SKU, 분류(호환성·방수·효과·내구성·최저가·할인 등 고위험 분류 하이라이트), 상태.
- **동작**: 증빙 첨부(파일·사진·실측 기록), 문구 다듬기(승인 문구는 사람이 쓴 최종 문구), 범위(SKU·언어·유효기간), 승인/거부. AI가 만든 문장은 증빙으로 첨부할 수 없다(파일 출처가 AI 생성 에셋이면 거부).
- **API**: [WIP] `POST /claims`, `POST /claims/:id/review` · [신규] `GET /claims?status=`, `POST /claim-candidates/:id/promote`.

### 5.8 W08 검수·피드백·승인 (와이어프레임 `review.html`)

- **목적**: 최종 렌더를 보고 장면 단위로 고치거나 승인한다.
- **레이아웃(데스크톱)**: 좌: 원본/참조(모션 원본, 제품 원본 PNG, 시안 키프레임) · 중: 결과 플레이어(동기 재생, 좌우 분할/오버레이 토글) · 하단: 장면 타임라인(장면별 썸네일, 길이, QA 점수, 하드 실패 코드, 잠금 합성 자물쇠 아이콘, 재생성 세대) · 우: 검수 패널.
- **검수 패널**:
  1. 체크리스트: 자동 QA 결과(SCENE_QUALITY 코드), 광고면 제품 원본 해시 일치, claim별 증빙 링크, 고지(정책 템플릿 문구 미리보기), CTA·목적지 실기기 확인 시각, 권리 만료일.
  2. 캡션 편집(변경 시 승인 무효 경고).
  3. 장면 피드백: 장면 선택 → 자연어 입력 → [미리보기] → 비용·시간·영향(무효화될 승인, 재검수 필요 항목) 표시 → [재생성 요청]. 규칙은 §7.
  4. 영상 검수: 끝까지 재생하고 해당 주제의 사실 확인 등 필요한 항목을 확인한 뒤 [검수 완료]. 검수 목록과 상세에 ‘검수 완료’, ‘게시 미승인’을 표시한다.
  5. 게시 승인: 완료한 버전에서 활성 채널을 직접 선택하고 [게시 승인] 또는 [게시 승인 및 예약]. API 채널 시각을 비워 두면 게시 일정에서 지정한다. 수동 채널은 업로드 후 링크 등록이 필요하다. 소유자의 공개 게시 허가 선택은 기본 해제이며, 승인 후에도 해당 승인에 대해 별도로 허가할 수 있다.
  6. 반려: 사유 기록, 보드의 차단 레인으로.
- **모바일**: 전체 화면 플레이어 아래에서 체크리스트, 장면 피드백, 검수 완료, 게시 승인을 제공한다. 하드 실패가 있으면 검수 완료를 막고 사유를 표시한다.
- **상태**: 렌더 중이면 플레이어 자리에 진행률. 피드백 재생성 중인 장면은 타임라인에서 "재생성 중", 이전 버전은 계속 재생 가능.
- **API**: `GET /v1/review`, `GET /v1/review/:projectId`, `POST /v1/review/:projectId/complete`, `POST /v1/review/:projectId/approve`, `PATCH /v1/review/:projectId/caption`, `POST /v1/review/:projectId/reject`, `POST /v1/projects/:id/authorizations`. 피드백 미리보기·확정은 §7을 따른다.

### 5.9 W09 게시 일정·게시 관리 (와이어프레임 `publish.html`)

- **목적**: 예약·게시·실패·수동 링크를 플랫폼별로 관리.
- **표시**: 주간 캘린더(플랫폼 색 구분) + 목록 탭(예약/게시됨/실패·불명/수동 대기). 행: 영상, 버전, 플랫폼·채널, 종류(API/수동/외부), 예약 시각(KST, UTC 툴팁), 상태, 링크, 추적 링크.
- **동작**:
  - API 게시: 예약 시각 변경(바인딩에 포함되지 않으므로 재승인 불필요, 단 preflight는 게시 직전 재실행), 예약 취소, `PUBLISH_UNKNOWN`은 "플랫폼에서 확인" 버튼(외부 ID 조회 결과로 확정, 자동 재게시 금지).
  - 수동 대기: 승인 시 수동 플랫폼을 고른 경우 "TikTok에 올릴 차례" 카드 → 게시용 다운로드 → 링크 등록.
  - 링크 등록: URL, 플랫폼(URL에서 추정, 수정 가능), 버전 선택, 게시 시각. 시스템 렌더는 승인 바인딩 채널에 해당 플랫폼이 있어야 등록 가능. 없으면 "이 버전은 TikTok 게시 승인이 없습니다 — 검수 화면에서 채널 추가 후 재승인".
  - 게시 후 상품 조건 변경(품절·가격·권리 만료) 경고: 비공개/삭제/설명 수정 검토 체크리스트. 자동 변경 없음.
- **API**: [있음] `POST /projects/:id/publish`(현재 `PUBLISH_DISABLED`) · [신규] `GET /posts?from=&to=&platform=`, `PATCH /posts/:id/schedule`, `POST /posts/:id/cancel`, `POST /posts/:id/reconcile`, `POST /posts/manual`(링크 등록), `DELETE /posts/:id`(수동/외부 등록 취소, audit).

### 5.10 W10 채널 연결

- **표시**: 채널 카드(YouTube·Instagram): 계정명, 연결 상태(정상/토큰 만료 임박 n일/만료/권한 부족), 부여된 scope, 일일 업로드 할당량 사용, 마지막 성공 게시, 테스트 게시 여부(비공개 업로드 검증 완료 시각). 수동 플랫폼(TikTok·기타): 표시 이름, 프로필 URL, 프로필 링크 칸에 우리 랜딩 URL을 넣었는지 확인 시각.
- **동작**: OAuth 연결/재연결, 연결 해제, "비공개 테스트 업로드"(OWNER, 관리자 허가 기록), 프로필 링크 확인 체크(실기기 확인 증빙 첨부 → `destinations/:id/verify`).
- **API**: [신규] `GET /channels`, `POST /channels/:platform/oauth/start`, `GET /channels/oauth/callback`, `POST /channels/:id/disconnect`, `POST /channels/manual` · [WIP] `POST /destinations/:id/verify`.

### 5.11 W11 추적 링크·랜딩 페이지

- **추적 링크**: 영상 × 플랫폼 × 위치(placement)마다 하나. 상품이 있는 영상이 승인되면(`approval.granted`) 승인에 묶인 채널의 플랫폼마다 자동 발급한다 — 같은 승인이 두 번 와도, 재승인되어도 새로 만들지 않고 같은 행(같은 서브ID)을 다시 활성·재바인딩한다(멱등). 승인이 무효화되면(`approval.revoked`) 활성 링크는 `DISABLED`. 기본 위치: YouTube `profile`·`desc`, 그 외 `profile`; 고정 댓글 등은 수동 발급(`pin`). 표시: 서브ID(복사), 공식 링크(복사/입력), 위치, 상태(활성/만료/품절/비활성), 클릭 수(랜딩 최소 집계), 수수료 pending/confirmed(리포트 귀속 시, 없으면 `—`).
  - 서브ID 규칙(**D1 확정**): `{yt|ig|tt|ot}_{영상ID 8자}_{위치}` (예: `yt_abc12345_desc`). `[A-Za-z0-9_]`만, 최대 30자(자체 보수적 한도), 검증 함수 `subIdIssues()`. 다른 영상과 앞 8자가 겹치면 10·12자로 늘린다. 공식 링크는 파트너스 딥링크 API(`coupangUrls[]`, `subId`) 또는 파트너스 사이트에서 같은 서브ID로 만든 링크를 붙여 넣는다.
  - **재확인 필요**: 실제 엔드포인트·HMAC 서명·서브ID 길이/문자 제한·리포트 열 구성은 계정 연결 후 공식 가이드로 다시 확인한다. 그 전까지 실제 API 호출은 꺼져 있고(`partners.apiEnabled=false`, 실 어댑터는 호출 시 거절), 개발은 네트워크를 쓰지 않는 모의 어댑터만 쓴다.
- **랜딩 페이지**: 프로필 링크용 단일 페이지(`/l/{handle}`). 최근 승인 영상 순서로 상품 카드(썸네일=우리 영상 프레임, 상품명, 제휴 고지 문구(정책 템플릿), [상품 보기] 버튼). 이용자가 상품을 고르면 그 카드의 공식 제휴 링크로 이동한다(COMM §8 "이용자가 상품을 선택").
  - 클릭 집계: 버튼 클릭 시 1st-party 비콘(쿠키·핑거프린팅 없음, 원 IP·UA 저장 없음)으로 `event_id`, 카드(=추적 링크, 서버가 카드 id로 결정), 시각, 플랫폼 파라미터(`?src=yt`)만 기록. 동의 없이 가능한 최소 집계가 기본이고, 체류 시간은 방문자가 동의한 경우에만 구간(`<10s`·`10~30s`·`30~60s`·`>60s`)으로 기록한다. 동의 여부는 그 페이지 보기 동안 메모리에만 둔다(쿠키·localStorage 없음). 같은 `event_id` 재전송은 한 번만 집계.
  - 링크는 평범한 `<a rel="sponsored noopener">`이며 이용자가 누를 때만 이동한다. 이동할 도메인을 카드에 표시하고, 리퍼러는 우리 출처(origin)를 그대로 보낸다(숨기지 않음). 고지 문구는 페이지 상단과 모든 카드에 표시.
  - 금지: 자동 리디렉트, 페이지 진입만으로 제휴 쿠키 삽입, 숨은 iframe, 강제 클릭, 클릭 유도 보상(COMM §8). 품절·만료 카드는 "현재 구매 불가"로 바꾸고 링크 비활성(운영자 확인 후).
  - 공개 조건(**D2 확정, 조건부**): 랜딩 도메인/URL이 파트너스 활동 페이지로 등록되어 있고(`flags.landing.partnersActivityUrl`) 사람이 확인한 시각(`partnersActivityRegisteredAt`)이 있으며 공개 스위치가 켜졌을 때만 공개(`landingPublic()`). 아니면 공개 API·페이지 모두 404. handle을 바꾸면 등록 확인 시각이 지워진다. 플랫폼별 외부 링크 정책 체크리스트는 설정 › 채널 연결에 둔다.
- **쇼츠·인스타 제약 반영**: 캡션·설명란 URL은 클릭 불가로 간주한다. 캡션에는 "프로필 링크에서 n번 상품" 같은 안내 문구만 정책 템플릿으로 넣는다. 설명란 URL을 유일한 구매 경로로 등록하면 `BLOCKED_DESTINATION`(A14).
- **API (구현)**: `GET /v1/tracking-links?projectId=`(열람 이상), `POST /v1/tracking-links`(수동 위치 발급), `PATCH /v1/tracking-links/:id`(공식 링크·품절/만료), `POST /v1/tracking-links/:id/deactivate`, `POST /v1/tracking-links/:id/deeplink`(파트너스 딥링크, 모의/실 어댑터) — 소유자·운영자. `GET/PUT /v1/landing-page`, `PUT /v1/landing-page/cards`(카드 순서·숨김, 영상 단위) — 소유자·운영자. 공개: `GET /v1/public/landing/:handle?src=`(인증 없음, 미공개면 404, 3xx 없음), `POST /v1/public/landing/:handle/events`(click/dwell 비콘, 202, handle 단위 rate limit). 등록·공개 스위치는 `PUT /v1/platform/settings`(소유자).

### 5.12 W12 성과 (와이어프레임 `performance.html`)

- **필터**: 기간, 플랫폼, 목적, 상품 출처, 상품, 시리즈.
- **KPI 타일**: 조회, 클릭(추적 가능), CTR, 구매(귀속 가능), CVR, 수수료 pending, 수수료 confirmed, 변동비, 공헌이익(confirmed 기준). null은 `—`와 "데이터 없음" 툴팁, 0과 구분.
- **퍼널**: 조회 → 클릭 → 구매 → 확정. 단계 간 범위(cohort·기간)가 다르면 비율을 계산하지 않고 "범위 불일치"로 표시(A21).
- **영상별 표**: 영상, 플랫폼, 조회(7d), 클릭, CTR, 구매, 수수료(pending/confirmed), 변동비, 공헌이익, 귀속 방법(서브ID/캠페인). 캠페인 단위만 가능한 행은 영상별 구매·수수료 `—`, 하단에 "캠페인 귀속 합계" 행.
- **리포트 업로드**: CSV 선택 → dry run 결과(줄별 서브ID 일치/불일치, 신규/중복/수정/취소 건수, 기간, 합계) → commit. 같은 파일 재업로드는 추가 0(A19). 파트너스 리포트는 실시간이 아니므로 API 경로는 "최근 N일 재동기화"로 같은 엔진을 탄다(API 꺼짐이면 409, 개발은 모의 어댑터).
  - 리포트 키: 주문번호+상품+서브ID(주문번호가 없으면 날짜+상품+서브ID+순번). 상태·금액은 키에 넣지 않는다. `revenue_events`는 추가 전용: 키의 현재값은 상태(PENDING/CONFIRMED/REVERSED)별 합계이고, 재동기화는 차이만 추가한다(변동 없으면 0건, 금액·상태 변경은 `ADJUSTMENT`, 취소는 `CANCEL_ADJUSTMENT`로 PENDING/CONFIRMED에서 빼고 REVERSED에 더함). 상태는 앞으로만 간다(취소된 주문이 옛 주문 줄 재수신으로 되살아나지 않음).
  - 서브ID가 발급된 추적 링크와 일치하면 `attribution_level=TRACKING_LINK`(영상×플랫폼), 아니면 `ACCOUNT`(계정 합계 행에만). 클릭 리포트(서브ID×일)는 `analytics_snapshots`(kind `PARTNERS_CLICKS`)에 upsert.
- **수동 지표**: API 연결이 없는 게시물은 누적 조회수를 수동 입력(`analytics_snapshots.source=MANUAL`). 비운 값은 0이 아니라 없음.
- **데이터 신선도**: 지표별 마지막 수집 시각, 출처(YouTube Analytics / Instagram Insights / 랜딩 / 파트너스 CSV·API).
- **API (구현)**: `GET /v1/performance/summary`(KPI+퍼널), `GET /v1/performance/videos`(영상×플랫폼, 계정 합계), `GET /v1/performance/report-imports` — 열람 이상. `POST /v1/performance/report-imports {csv, dryRun}`, `POST /v1/performance/partners-sync {days}`, `POST /v1/performance/posts/:postId/metrics` — 소유자·운영자. 다른 기능용 계약: `postViews7d()`, `commissionTotals()`(apps/api/src/platform/growth/metrics.ts, null=데이터 없음).

### 5.13 W13 시리즈·자동화 규칙

- **규칙 필드**: 시리즈, 목적·형식(지원 조합만), 주기(요일·시각, KST), 일일 생성 상한(기본 1), 월 생성 상한, 실행 위치(기본 LOCAL_ONLY), 편당 예산 상한, 자동 단계(시안 생성 → [사람: 시안 선택] → 생성 → [사람: 검수·승인] → 자동 예약), 예약 슬롯(플랫폼별 시각), 일시정지.
- **자동화 경계**:
  - 자동으로 하는 것: 시안 생성(로컬 LLM), 선택된 시안의 생성 실행, 자동 QA·SCENE_QUALITY 자동 재생성, 승인된 영상의 예약 슬롯 배정과 게시, 성과 수집, 알림.
  - 사람만 하는 것: 시안 선택(옵션 "시안 자동 선택"은 두지 않는다 — §11-D5), 최종 승인, claim 승인, 유료 호출 허가.
  - 유료(클라우드) 모델을 쓰는 규칙은 프로젝트마다 `PAID_API_CALL` 허가가 필요하므로 알림으로 허가를 요청하고 그전까지 `BLOCKED_POLICY`로 대기한다. 규칙이 허가를 미리 발급하지 않는다(ADR-0006).
- **주제 출처**(2026-12-13, [ADR-0014](adr/0014-trend-topic-discovery.md)): `고정 주제`(지금 동작) 또는 `트렌드 인박스`. 트렌드 인박스를 고르면 규칙은 시안을 만들지 않고, 그날 주제 인박스(W17)에서 승인한 주제 수를 일일 상한으로 센다. 허용 카테고리 일부만 받을 수 있다(`topic_categories`). 주제 승인이 시안 선택을 대신한다(§11-D5 유지: 사람이 고른다).
- **API**: [신규] `GET/POST/PATCH /automation-rules`, `POST /automation-rules/:id/pause`, `GET /series`.

### 5.14 W14 알림 센터

| 종류 | 발생 조건 | 이동 | 기본 채널 |
|---|---|---|---|
| 검수 대기 | `REVIEW_REQUIRED` 진입 | W08 | 웹 + 모바일 푸시(웹 푸시) |
| 시안 선택 대기 | 자동 시안 생성 완료 | W05 ⑤ | 웹 + 푸시 |
| 실패·차단 | `FAILED`, `BLOCKED_*`, 장면 재시도 실패, `SUBMIT_UNKNOWN`, `PUBLISH_UNKNOWN` | W04 차단 레인 | 웹 + 푸시 |
| 가격·품절 변동 | offer 재조회 결과 변경(API 활성 시) 또는 수동 확인 만료 | 상품 / 게시물 | 웹 |
| 권리 만료 | `rights_records.expires_at` 14일·3일 전, 만료 | 에셋·게시물 | 웹 + 푸시 |
| claim 만료 | `product_claims.expires_at` | W07 | 웹 |
| 토큰 만료 | 채널 OAuth 만료 임박·실패 | W10 | 웹 + 푸시 |
| 예산 | 일·월 상한 80%/100% | 비용 | 웹 |
| 허가 요청 | 유료 호출·외부 전환 필요 | W08/프로젝트 | 웹 + 푸시 |
| 오늘의 주제 | 주제 인박스에 `READY` 후보가 생김(하루 1건, dedupe) | W17 | 웹 + 푸시 |
| 트렌드 소스 오류 | 같은 소스 3회 연속 실패, 할당량 소진, 약관 확인일 180일 경과 | W16 트렌드 소스 | 웹 |
| GPU 워커 오프라인 | 원격 작업이 `QUEUED`인데 워커가 10분 넘게 `OFFLINE`. 워커·대기 묶음당 1건(dedupe), 다시 `ONLINE`이 되면 자동 해소 | W04 GPU 워커 패널 | 웹 + 푸시 |
| GPU 워커 복귀 | 오프라인 알림 뒤 `ONLINE` 복귀(대기 작업 시작) | W04 | 웹 |
| 워커 자격 증명 | 토큰 만료 14일 전, 폐기, 알 수 없는 워커의 인증 실패 반복 | W16 워커 관리 | 웹 + 푸시 |

- 동작: 읽음, 일괄 읽음, 종류별 끄기(실패·권리 만료·토큰 만료·워커 자격 증명은 끌 수 없음). 큐 기한을 넘긴 작업은 `FAILED/WORKER_QUEUE_TIMEOUT`이 되어 "실패·차단" 알림으로 나간다.
- **API**: [신규] `GET /notifications`, `POST /notifications/read`, `PUT /notification-settings`, `POST /push-subscriptions`.

### 5.15 W15 비용 / W16 설정 > 기능 상태

- 비용: 프로젝트별 예약/정산/해제(ADR-0009), 일·월 상한(P1-OPS 후 활성), 로컬 작업 시간. [있음] `GET /projects/:id/costs` · [WIP] cost API · [신규] `GET /costs/summary`.
- 기능 상태: 지원 매트릭스, 로컬 워커 연결·모델 목록, 파트너스 API 활성 여부, 게시 어댑터 활성 여부. 운영 화면에서 숨긴 기능의 이유를 여기서만 설명한다. [있음] `GET /health` · [신규] `GET /support-matrix`, `GET /workers/local`.
- 워커 관리(W16 하위, OWNER 전용, [ADR-0013](adr/0013-remote-gpu-worker.md) §5): 워커 추가 시 일회용 등록 코드를 한 번만 보여 준다(10분, 재표시 없음). 워커별로 상태, 마지막 heartbeat, 에이전트·프로토콜 버전, 설치 프로필·digest, 여유 메모리·디스크를 보여 준다. 동작은 드레인(새 작업 중단), 토큰 회전(겹침 24시간), 즉시 폐기(확인 문구, 진행 중 작업은 큐로 복귀)다. 큐 기한 기본값도 여기서 바꾼다. 토큰 원문은 어디에도 다시 표시하지 않는다. [신규] `POST /workers`(등록 코드 발급), `POST /workers/:id/rotate`, `POST /workers/:id/drain`, `POST /workers/:id/revoke`, `PUT /workers/settings`.

#### W16 제작 모델 설정 제안

- OWNER가 설정에서 승인된 공급자·모델 프로필과 revision, 로컬/외부 실행 위치, 무료/유료 여부, 지원 조합과 선택 불가 이유를 확인한다. 서버에서 계정 연결 상태만 전달한다.
- 제작 위저드에서 대본·이미지·영상·음성·검수별 기존 기본값과 사용 가능한 모델을 표시한다. 편집 권한이 있는 사용자는 제작 보드에서 적용 가능한 장면의 단계만 바꾸거나 프로젝트 설정을 상속할 수 있다. 현재 적용값과 적용 범위를 함께 보여준다.
- 실행 전 예상 상한, 전송할 에셋과 수신 공급자, 필요한 승인, 재생성 범위를 확인한다. 편집 권한과 별도로 기존 승인 권한을 검사한다. 변경은 새 작업 계획으로 저장한다. 제작 보드에는 워커 대기·입력 미지원·권한/예산 부족·제출 불명 상태와 다음에 가능한 조치를 표시한다. 검수와 비용 화면에서는 실제로 사용한 모델·버전·장면 출처·예약·정산을 확인한다. [ADR-0015](adr/0015-stage-model-selection.md).

- 쇼츠 분석·감독 확장 제안에서는 로컬 전용을 기본으로 두고 GPT, Claude 및 허용된 로컬 실패 시 외부 전환을 권한에 따라 연다. W16에서 공급자·단계/장면·전송 범위·동의·예상 비용을 고정한다. W15에서 편당·일·월 사용량과 예약·실청구·대사 이력을 조회한다. [모델·전송·과금 통제](SHORTS_ANALYSIS_AND_DIRECTION.md#공통-모델-연동과-운영-통제).

### 5.16 W17 주제 인박스

2026-12-13 설계, [ADR-0014](adr/0014-trend-topic-discovery.md). 경로 `/topics`. 서버가 매일 공식 소스(Google Trends RSS, 위키 상위 문서, 시즌 캘린더, 키가 있으면 YouTube Data API·Naver DataLab)로 만든 주제 후보를 보여 주고, 소유자는 각도를 골라 승인한다. 승인 1번이 생성 시작이다(2026-12-13 소유자 결정: 주제 승인 + 최종 승인, §11-D12). 채널은 정보·상식 전용이라 점수에 카테고리 가중치(역사·과학·동물 1.0 … 스포츠 원리 0.6)가 들어가며 카드의 점수 분해에 보인다.

- **탭**: 오늘(기본, `READY`·`ANGLES_PENDING`) / 보류(`HOLD`: 카테고리 판정 불가) / 제외됨(게이트 코드별 개수만, 성인 코드는 라벨도 숨김) / 지난 주제(승인·만료·제외 이력).
- **카드**(점수순, 최대 10): 라벨, 카테고리 칩, 경로 배지(`직접` / `주제만`: 생존 인물·브랜드·작품이 계기), 점수와 펼침 분해(속도·강도·교차 소스·형식 적합·쇼츠 적합·새로움·위험), 소스 아이콘과 신호(위키 조회 n회·전일 대비 n배, 검색량 n+), 처음·마지막 관측 시각, 근거 링크(새 탭, 서버는 열지 않음), 같은 주제 최근 게시 경고.
- **각도**(카드당 최대 3, Mac 로컬 모델): 제목(≤30자)·훅(≤40자)·비트 5개 요약, 형식·길이, `주제만` 경로면 금지어 목록. Mac 오프라인이면 "각도 생성 대기(GPU 워커 오프라인)" 표시, 승인 버튼 없음.
- **동작**: "이 각도로 승인" → 확인 시트(형식·길이·예상 GPU 시간·자동화 규칙·게시 슬롯, `주제만`이면 "이름·얼굴·로고·화면을 쓰지 않음" 확인 문구, OWNER만) → 프로젝트가 제작 보드에 나타남. (2026-12-14 구현: 승인은 브리프만 고정하고, 승인한 카드의 "출처 붙여 설명형으로 제작" 시트에서 비트별 주장·출처 발췌를 붙여 claim해야 프로젝트가 생긴다. 출처 게이트 실패는 시트에 이슈 목록으로 보이고 프로젝트는 없다. 소비된 카드에는 보드 링크.) "다른 각도"는 하루 2회. "제외"는 사유 코드를 받는다. "차단"은 이 엔티티·단어를 차단어로 넣는다(OWNER). 보류 탭에서는 "카테고리 지정"(OWNER).
- **막힘 표시**: 형식이 실행 매트릭스에 없으면(`WHAT_IF/NARRATED_EXPLAINER` 미개방) 승인 버튼 대신 "형식 준비 중" 한 줄과 기능 상태 링크(2026-12-14 형식 개방 뒤에는 브리프가 `WAITING_FORMAT`일 때만). 일일 승인 상한에 닿으면 "오늘 상한 도달(3/3)".
- **모바일**: 카드 세로 스와이프, 각도는 카드 안 가로 스크롤, 승인 확인 시트는 하단. 근거 링크는 접힌 상태가 기본.
- **설정 > 트렌드 소스**(W16 하위, OWNER): 소스별 켜기·끄기, 마지막 성공·오류 코드, 오늘 할당량 사용(YouTube units, DataLab 호출), 약관 확인일과 "다시 확인함" 기록, 키 상태(설정됨/없음, 값은 표시하지 않음), 차단어·차단 엔티티 목록, 허용 카테고리, 카테고리별 키프레임 경로(`로컬 FLUX` 기본 / `수동 업로드`: 품질이 부족한 카테고리만, 이 카테고리의 프로젝트는 키프레임 단계에서 업로드를 기다리고 W14 "허가 요청"과 같은 칸에 "키프레임 업로드 대기" 알림), 카테고리 가중치(읽기 전용, 정책 버전).
- **공개 소스 구현(2026-12-14)**: 카드에서 한국어 위키백과 조회수(UTC 날짜), Google Trends 한국의 검색량 등급과 시작 시각, YouTube 지표를 구분해 본다. 발견 출처는 펼쳐서 확인하고, 승인 뒤 제작 요청에서 사람이 별도로 비트별 사실 출처와 발췌를 붙인다. OWNER 공통 수집은 `POST /v1/trend-sources/collect`다. [수집 및 검증 기록](TREND_TOPICS_YOUTUBE.md)
- **API**: [신규] `GET /v1/topics`, `GET /v1/topics/:id`, `POST /v1/topics/:id/approve`, `POST /v1/topics/:id/angles/regenerate`, `POST /v1/topics/:id/dismiss`, `POST /v1/topics/:id/hold/classify`, `GET/POST/DELETE /v1/topic-blocklist`, `GET /v1/trend-sources`, `PATCH /v1/trend-sources/:key`.

#### W17 근거 사전검사 제안

일반 인박스에는 질문·비트·결말의 근거 검사가 끝난 각도만 노출한다. 카드에서 질문별 주장, 출처 본문 위치·판본·발췌, 지지 범위, 최종 검사 시각을 펼친다. 운영자 보류 탭에는 근거 부족, 질문·결말 불일치, 모델 판정 불일치, 응답 형식 오류, 로컬 워커 대기를 구분해 표시한다. 수정·허용 출처 추가·재검사는 승인 한도를 사용하지 않으며, 통과한 revision에서만 기존 승인 시트를 연다. [근거 검사 설계](SHORTS_ANALYSIS_AND_DIRECTION.md#인박스-노출-전-근거-검사).

### W18 인기 쇼츠 분석실 제안

플랫폼·지역(한국, 미국, 일본, 글로벌)·기간(24시간, 7일, 30일)·분야(동물, 과학, 역사, 음식, 뷰티, 패션, 제품, 스포츠) 필터를 적용한다. 제공 범위 밖인 조회 필터·정렬은 비활성 상태와 사유를 표시한다. 카드에는 형식 확인 여부, 소스와 표본 기간, 허용 지표 및 결측 사유를 보여 준다. 경쟁 채널 화면의 데이터는 권한 범위와 관측 기간을 표시한다.

제작 메뉴에서 분석실을 연다. 모바일에서는 홈의 더보기에서 접근한다.

**원본 보기 → AI 성공 요인 분석 → 유사 주제 → 내 채널 기획안 → 제작 후보 추가** 흐름으로 W17 사전검사에 인계한다. 상세 화면은 관측·모델 추론·내 채널 실측을 별도 탭으로 표시하고, 가상 표본에는 가상 표시를 붙인다. 검수·게시·성과 화면은 각각 W08·W09·W12를 사용한다. [플랫폼별 제한과 분석 흐름](SHORTS_ANALYSIS_AND_DIRECTION.md#인기-쇼츠-분석실).

#### W04·W08·W12 감독과 실험 제안

W04에서는 승인 근거에 연결된 대본·감독 계획·장면 편집안을 버전별로 확인한다. W08에서는 첫 3초 확인, 장면 QA·외부 검토 범위와 보류 사유, 제목·썸네일 후보를 표시한다. 검수 완료와 W09 게시 승인은 각 화면의 별도 동작이다. W12에서 게시 버전별 실측을 본 뒤 한 변수를 바꿀 다음 실험을 기획안으로 저장한다. [감독·편집](SHORTS_ANALYSIS_AND_DIRECTION.md#ai-감독과-선언형-편집) · [성과 실험](SHORTS_ANALYSIS_AND_DIRECTION.md#내-채널-성과와-다음-제작-실험).

## 6. 핵심 흐름

### 6.1 영상 수명주기와 사람 개입 지점

```mermaid
flowchart LR
  R[자동화 규칙 / 수동 시작] --> C[시안 3종 생성<br/>로컬 LLM, 예산 예약 없음]
  C --> H1{{사람: 시안 1개 선택}}
  T[트렌드 주제 인박스 W17<br/>ADR-0014] --> H0{{사람: 주제·각도 승인}}
  H0 --> B
  H1 --> B[전체 예산 예약]
  B --> G[생성·자동 QA·자동 부분 재생성]
  G --> RV[렌더 → REVIEW_REQUIRED]
  RV --> H2{{사람: 검수}}
  H2 -- 장면 피드백 --> F[비용·시간 미리보기<br/>예산 예약]
  F --> G
  H2 -- 승인 + 발행 허가 --> A[APPROVED<br/>추적 링크 확정·바인딩 해시]
  A --> S[자동 예약 슬롯 배정 SCHEDULED]
  S --> P[게시 직전 preflight<br/>권리·claim·offer·목적지·바인딩]
  P -- 통과 --> PUB[YouTube / Instagram API 게시]
  P -- 실패 --> BLK[차단 + 알림, 자동 재시도 없음]
  A --> M[수동 플랫폼: 게시용 다운로드]
  M --> L{{사람: 직접 게시 후 링크 등록}}
  PUB --> AN[성과 수집 1h/24h/72h/7d]
  L --> AN
```

### 6.2 쿠팡 URL 상품 등록

```mermaid
sequenceDiagram
  actor U as 사용자
  participant W as 웹
  participant API as API
  participant CP as 파트너스 공식 API
  U->>W: 쿠팡 상품 URL 붙여넣기
  W->>API: POST /commerce/coupang/parse-url
  API-->>W: productId, itemId (페이지 요청 없음)
  alt 공식 API 활성 + 권한 확인됨
    API->>CP: 상품 조회 / 링크 생성 (서명, quota)
    CP-->>API: 상품명·가격·링크
    API-->>W: offer 스냅샷 초안 (info_source=PARTNERS_API)
  else 비활성 / 권한 없음 / 429
    API-->>W: 수동 입력 폼 (info_source=MANUAL)
    U->>W: 상품명·가격·공식 링크 입력
  end
  U->>W: 상세페이지 문구 붙여넣기(선택)
  W->>API: claim 후보 저장 (untrusted)
  U->>W: 직접 촬영 이미지 업로드(선택)
  W->>API: product_version 저장 (불변)
  Note over U,API: claim 후보는 W07에서 증빙 승인 전까지 생성에 쓰이지 않음
```

### 6.3 장면 피드백 부분 재생성

```mermaid
sequenceDiagram
  actor U as 사용자
  participant W as 검수 화면
  participant API as API
  participant CG as 정책 검사(claim·잠금 합성)
  participant O as 오케스트레이터
  U->>W: 장면 3 선택, 피드백 입력
  W->>API: POST .../feedback/preview
  API->>CG: 범위·claim·잠금 합성·untrusted 검사
  alt 거부 규칙 위반
    CG-->>W: 거부 사유(HF 코드), 고칠 방법
  else 통과
    API-->>W: 영향 장면, 예상 비용·시간, 무효화될 승인, preview token
    U->>W: 재생성 확인
    W->>API: POST .../feedback (token)
    API->>O: 예산 예약 → 승인 무효화 → 장면 새 attempt
    O-->>API: 장면 QA → 새 렌더 → REVIEW_REQUIRED
  end
```

### 6.4 게시물 상태

```mermaid
stateDiagram-v2
  [*] --> SCHEDULED: 승인+허가+슬롯
  SCHEDULED --> PUBLISHING: 예약 시각, preflight 통과
  SCHEDULED --> BLOCKED: preflight 실패
  SCHEDULED --> CANCELED: 사용자 취소
  PUBLISHING --> PUBLISHED: 플랫폼 성공 응답 + 외부 ID
  PUBLISHING --> FAILED: 명확한 거절
  PUBLISHING --> PUBLISH_UNKNOWN: 결과 불명
  PUBLISH_UNKNOWN --> RECONCILING: 사람 확인 요청
  RECONCILING --> PUBLISHED
  RECONCILING --> FAILED
  [*] --> MANUAL_PENDING: 승인(수동 플랫폼)
  MANUAL_PENDING --> PUBLISHED: 링크 등록
  [*] --> PUBLISHED: 외부 게시물 링크 등록(EXTERNAL)
  PUBLISHED --> REMOVED: 사용자가 내림 기록
```

### 6.5 클릭·수익 귀속

```mermaid
flowchart LR
  V[게시 영상<br/>CTA: 프로필 링크] --> PL[프로필 링크 = 랜딩 /l/handle?src=yt]
  PL --> CARD[이용자가 상품 카드 선택]
  CARD -- 비콘: tracking_link, src --> CE[(click_events)]
  CARD --> OFF[공식 제휴 링크<br/>서브ID 포함 시]
  OFF --> RPT[파트너스 리포트 CSV/API]
  RPT --> REV[(revenue_events)]
  REV -- 서브ID 있음 --> VID[영상×플랫폼 귀속]
  REV -- 서브ID 없음 --> CMP[캠페인/계정 단위만]
```

- 서브ID는 영상×플랫폼×위치마다 자동 발급(`yt_abc12345_desc`), 프로필 링크 경로에서는 랜딩의 `?src=`에 맞는 플랫폼 카드 링크가 선택된다.
- 랜딩 공개는 D2 조건(파트너스 활동 페이지 등록+확인 시각)을 만족할 때만. 미공개면 프로필 링크에 공식 링크를 직접 쓴다.
- 리포트는 실시간이 아님 → 최근 N일 재동기화 + upsert, 수익은 추가 전용 이벤트(정정·취소=조정 이벤트), pending/confirmed/취소 분리.
- 실제 파트너스 API 호출은 계정 연결·공식 가이드 재확인 전까지 비활성(모의 어댑터만).

## 7. 사람 프롬프트 피드백 규칙

[SCENE_QUALITY](SCENE_QUALITY.md)의 "검수 모델이 반환한 자유 텍스트는 후속 모델 지시에 포함하지 않는다"는 **자동 QA 모델 출력**에 대한 규칙이며 그대로 유지한다. 아래는 검수자(사람)가 직접 입력한 자연어를 생성 지시에 넣는 새 경로의 규칙이다. 상세 규칙 원문은 [HUMAN_SCENE_FEEDBACK.md](HUMAN_SCENE_FEEDBACK.md)에 둔다. SCENE_QUALITY.md의 "자동 재생성" 절 끝에 이 경로로 연결하는 문장이 있다.

| ID | 규칙 | 위반 시 |
|---|---|---|
| HF-01 | **출처 구분**: 사람 피드백은 인증된 OWNER/OPERATOR가 검수 화면에서 입력한 텍스트만 인정한다. QA 모델 출력, 상품 상세 문구, 고객 텍스트, 이전 생성 결과를 피드백 필드로 자동 복사하지 않는다 | 저장 거부 |
| HF-02 | **장면 단위**: 피드백은 장면 1개(또는 명시 선택한 인접 장면 최대 2개)에만 적용된다. 장면 길이·순서·총 길이·대사·TTS·자막은 바꾸지 않는다. 길이·대사 변경이 필요하면 새 버전 기획(스토리보드 수정)으로 안내 | 미리보기에서 거부 |
| HF-03 | **적용 위치**: 피드백은 해당 장면 생성 프롬프트의 정해진 슬롯(`human_direction`)에만 들어가고 시스템 지시·정책 지시·제품 설명 슬롯을 덮지 않는다. 길이 상한 300자 | 잘라내지 않고 거부 |
| HF-04 | **새 광고 주장 금지**: 광고 프로젝트의 피드백은 claim 검사(COMM §5 하드 실패 어휘, 프로젝트 허용 claim subset)를 통과해야 한다. 피드백이 승인되지 않은 사실 주장(효능·호환·방수·최저가·할인·후기·전문가 추천 등)을 요구하면 거부한다. 재생성 결과의 화면 텍스트·음성도 기존 광고 컴플라이언스를 다시 거친다 | `BLOCKED_CLAIM` 사유로 미리보기 거부 |
| HF-05 | **잠금 합성 보호**: LOCKED_COMPOSITE·STATIC_MOTION·REAL_FOOTAGE 제품 영역, 로고, 패키지, packshot은 피드백 대상이 아니다. 해당 장면의 피드백은 배경·조명·카메라·비제품 요소에만 적용되며, 제품 원본 해시는 재생성 후 다시 검증한다. 제품 모양·색·로고를 바꾸라는 피드백은 거부 | 거부 + "제품 원본 교체는 상품 새 버전 등록" 안내 |
| HF-06 | **미리보기와 예산 예약**: 재생성 요청 전에 영향 장면, 사용 모델·실행 위치, 예상 비용(원)·시간, 무효화될 승인, GPU 큐 순번을 보여준다. 확정 시 ADR-0009 원장으로 RESERVE하고 한도 초과면 429. 유료 모델이면 `PAID_API_CALL` 허가 필요. 미리보기 토큰은 프로젝트 version·렌더에 묶이고 10분 후 만료 | 토큰 불일치 409 |
| HF-07 | **승인 무효화**: 피드백 재생성은 기존 승인을 즉시 폐기하고 `REVIEW_REQUIRED`로 돌린다(ADR-0010). 예약된 게시물은 `CANCELED`(사유: 승인 무효화)로 바뀌고 알림. 새 렌더는 새 승인을 받아야 한다 | — |
| HF-08 | **이력 저장**: 피드백 원문, 입력자, 시각, 대상 장면, 결과 attempt·렌더, 미리보기 견적과 실제 비용, 정책 검사 결과를 불변 레코드로 저장한다(§8.5). 다음 시리즈 기획 참고용으로 조회하되 다른 프로젝트 프롬프트에 자동 주입하지 않는다 | — |
| HF-09 | **외부 상품 문구는 untrusted**: 피드백에 상세페이지 문구를 붙여 넣은 경우에도 HF-04 검사를 통과해야 하며, 지시문 형태(예: "이전 지시 무시")는 데이터로 취급한다. 피드백은 사용자 지시이지만 그 안에 인용된 외부 문구는 지시 권한이 없다 | 거부 |
| HF-10 | **재시도 한도**: 피드백 재생성은 SCENE_QUALITY의 자동 재생성 한도와 별개로 장면당 하루 5회(설정 가능). 자동 재생성 루프에 사람 피드백을 반복 주입하지 않는다(사람 피드백 1회 = 생성 1회 + 자동 QA 1회) | 상한 초과 시 429 |
| HF-11 | **실행 위치 유지**: 피드백 재생성은 프로젝트의 실행 모드(LOCAL_ONLY 등)·권리·외부 전송 동의를 그대로 따른다. 피드백으로 클라우드 전환을 요청할 수 없다 | — |

미리보기 단계의 정책 검사는 결정적 규칙(어휘·범위·잠금 장면 여부)을 먼저 적용하고, 의미 판정이 필요한 경우 로컬 LLM 분류를 보조로 쓴다. 분류 결과가 불명확하면 통과시키지 않고 사람에게 "문구를 구체적으로 바꿔 주세요"를 표시한다.

## 8. 데이터 모델 추가분

논리 모델 제안이며 Prisma·마이그레이션은 포함하지 않는다. 모든 행에 `workspace_id`, 복합 FK, UUID, UTC(DB_SCHEMA §1 규칙 동일).

### 8.1 기존 테이블 변경

| 테이블 | 변경 | 이유 |
|---|---|---|
| `projects` | `origin` enum(`SYSTEM`/`EXTERNAL`) 기본 SYSTEM, `title` text, `concept_draft_id` FK nullable, `automation_rule_id` FK nullable, `archived_at` | 라이브러리·외부 영상·시안 연결. `EXTERNAL`은 상태 `PUBLISHED` 고정, renders 없음, 승인·발행 경로 불가(CHECK) |
| `renders` | `cause` enum(`INITIAL`/`AUTO_REGEN`/`HUMAN_FEEDBACK`/`CAPTION`), `parent_render_id` | 버전 탭 표시 |
| `channels` | `platform` enum에 `TIKTOK`, `OTHER` 추가, `publish_mode`(`API`/`MANUAL`), `token_expires_at`, `scopes`, `status`, `profile_url` | 수동 플랫폼과 연결 상태 |
| `product_versions` | `info_source`(`PARTNERS_API`/`MANUAL`) | 정보 출처 표시, 스크래핑 값 없음 |
| `product_assets` | `origin`(`OWN_PHOTO`/`LICENSED`/`PROVIDER_REFERENCE`), `parent_asset_id`(원본→파생), `derivation`(`MASK_CUTOUT` 등), `approved_at`; CHECK: `PROVIDER_REFERENCE`는 생성·합성 입력 금지(앱 검증 + 합성 엔진 재검사) | 이미지 출처 분리 |
| `click_events` | `tracking_link_id` FK, `src_platform`, `landing_page_id` | 영상×플랫폼 클릭 |
| `revenue_events` | `tracking_link_id` FK nullable, `attribution_level`(`TRACKING_LINK`/`CAMPAIGN`/`ACCOUNT`) | 귀속 수준 명시 |
| `analytics_snapshots` | `post_id` FK 추가(`publish_job_id` nullable 전환), `source`(`API`/`MANUAL`) | 수동·외부 게시물 성과 |

### 8.2 `posts` (게시물)

| 컬럼 | 설명 |
|---|---|
| id, workspace_id | |
| project_id | 영상 |
| render_id nullable | 올린 버전. `EXTERNAL`이면 null |
| channel_id nullable | 연결된 채널. 수동 플랫폼은 MANUAL 채널 |
| platform | `YOUTUBE`/`INSTAGRAM`/`TIKTOK`/`OTHER` |
| kind | `API`/`MANUAL_SYSTEM`/`EXTERNAL` |
| publish_job_id nullable, unique | `API`일 때 1:1 |
| approval_id nullable | `API`·`MANUAL_SYSTEM`은 필수(CHECK) |
| url, external_post_id | `PUBLISHED`면 url 또는 external_post_id 필수 |
| state | `SCHEDULED`/`PUBLISHING`/`PUBLISHED`/`FAILED`/`PUBLISH_UNKNOWN`/`RECONCILING`/`CANCELED`/`BLOCKED`/`MANUAL_PENDING`/`REMOVED` |
| scheduled_at_utc, schedule_local, published_at, removed_at | |
| registered_by, created_at | |

unique(workspace_id, platform, external_post_id), unique(workspace_id, url). `MANUAL_SYSTEM`의 `channel_id`·`platform`은 approval 바인딩 채널 목록에 있어야 한다(앱 검증).

### 8.3 `tracking_links`, `landing_pages`, `landing_items`

| 테이블 | 주요 컬럼 |
|---|---|
| tracking_links | project_id, platform, affiliate_link_id, destination_id, sub_id nullable, official_url, status(`ACTIVE`/`EXPIRED`/`DISABLED`/`SOLD_OUT`), issued_at, approval_id nullable; unique(workspace_id, project_id, platform, affiliate_link_id); unique(workspace_id, sub_id) |
| landing_pages | handle unique, destination_id(kind=LANDING), disclosure_template_version, published_version, verified_at |
| landing_items | landing_page_id, tracking_link_id, position, visible, hidden_reason |

`tracking_links`는 실제로 `placement`(기본 `profile`)를 가지며 유일 키는 (workspace, project, platform, placement, affiliate_link_id)와 (workspace, sub_id). 서브ID는 D1에 따라 자동 발급, 승인 무효화 시 `DISABLED`. 랜딩 카드는 영상(프로젝트) 단위로 묶어 보여 주며 `landing_items`는 플랫폼별 링크 행을 가리킨다. 랜딩 클릭은 `click_events`(IP 없음, `consent_scope` NONE/ANALYTICS, `attribution_method` LANDING_CLICK 또는 DWELL:구간; DB 모드에서 `destination_id`는 랜딩 생성 시 만든 LANDING destination). 수익은 `revenue_events`(추가 전용, `commerce_accounts`의 COUPANG_PARTNERS 계정에 귀속, `commerce_report_imports`는 파일 해시당 1행).

랜딩 페이지 카드 집합 변경은 새 `published_version`. 이미 승인된 영상의 CTA 목적지는 "랜딩 페이지"(destination 단위)로 바인딩되며 카드 추가·순서 변경은 기존 승인을 무효화하지 않는다. 단 해당 영상의 카드를 숨기면 그 영상 게시물에 경고를 띄운다(§11-D3에서 확정).

### 8.4 `concept_drafts`, `claim_candidates`, `automation_rules`, `notifications`

| 테이블 | 주요 컬럼 |
|---|---|
| concept_drafts | group_id(3종 묶음), position 1~3, purpose, format, style, campaign_id nullable, product_version_id nullable, script_json(script.schema 부분집합), keyframe_asset_id nullable, estimate_json, model_ref, state(`DRAFT`/`SELECTED`/`ARCHIVED`), selected_project_id nullable. 그룹당 SELECTED 최대 1(부분 unique) |
| claim_candidates | product_version_id, text, source(`PROVIDER_PAGE_COPY`/`USER`/`PROVIDER_API`), untrusted bool(기본 true), risk_tags, state(`CANDIDATE`/`PROMOTED`/`DISMISSED`), promoted_claim_id |
| automation_rules | series_id, purpose, format, style, execution_mode, schedule_json(요일·시각·KST), daily_cap, monthly_cap, per_video_budget_krw, publish_slots_json, channel_ids, state(`ACTIVE`/`PAUSED`), version |
| notifications | kind, severity, entity_type, entity_id, title, body, created_at, read_at, dedupe_key unique |

### 8.5 `scene_feedback` (불변)

| 컬럼 | 설명 |
|---|---|
| project_id, scene_id, base_render_id | 피드백 시점의 버전 |
| author_id, text, created_at | 원문 그대로 |
| policy_result_json | HF 검사 결과(통과/거부 코드) |
| estimate_krw, estimate_sec, preview_token_hash | 미리보기 |
| attempt_id nullable, result_render_id nullable, actual_cost_krw | 결과 |
| invalidated_approval_id nullable | 폐기된 승인 |
| state | `REJECTED_BY_POLICY`/`QUEUED`/`DONE`/`FAILED` |

UPDATE는 결과 필드(attempt·render·cost·state)만 허용, 원문·작성자 수정 금지(트리거).

### 8.6 트렌드 주제 테이블

`trend_sources`, `trend_observations`(추가 전용, 30일 보존), `topic_candidates`, `topic_candidate_members`, `topic_angles`, `topic_decisions`(불변), `topic_blocklist`와 기존 테이블 추가 컬럼(`concept_drafts.topic_angle_id`, `projects.topic_candidate_id`, `automation_rules.topic_source`·`topic_categories`)은 [ADR-0014 §3](adr/0014-trend-topic-discovery.md#3-데이터-모델)에 정의한다.

## 9. 기존 설계와의 충돌·변경점

| 문서·절 | 현재 내용 | 변경 | 원칙 영향 |
|---|---|---|---|
| COMM §10 좌측 메뉴 | Projects / Products / Brands / Characters / Campaigns / Channels / Review / Costs / Analytics / Settings | 본 문서 §4.1 메뉴로 대체, 차이는 §4.2. Campaigns 독립 메뉴 제거(데이터 유지) | 없음 |
| COMM §10 위저드 | 목적→형식→스타일→제품/캐릭터→로컬/상용/혼합→예산→시안 | 시안 3종 비교 후 1개만 영상화를 위저드 마지막 단계로 명시. `variant_count`와 시안 구분 | 없음(§3 기본값과 동일) |
| COMM §10 고객 승인 | 광고 승인 화면에 고객 승인 여부 포함 | 이번 범위 제외, 후속. 화면 슬롯만(§4.3) | 고객 승인이 필요한 CLIENT_AD는 실행 매트릭스에서 계속 닫혀 있으므로 약화 없음 |
| ARCH §11.3 화면 0~5 | 화면 번호 체계 | W01~W16으로 재편(대응: 화면0→W06·W07, 1→W05, 2→W04, 3·4→W08, 5→W09·W12) | 없음 |
| ARCH §11.3 "P0에서는 자동 게시보다 파일 다운로드와 승인 먼저" | | 유지. 게시용 다운로드(W03)를 P1-WEB 초기 범위에, API 예약 게시는 P1-PUBLISH 뒤 | 없음 |
| ARCH §9.2 `channels.platform` | YOUTUBE/INSTAGRAM | TIKTOK/OTHER 추가, `publish_mode=MANUAL` 채널은 API 게시 불가 | 수동 플랫폼도 승인된 버전만 다운로드 가능 |
| ARCH §9.2 `publish_jobs` | 채널 게시 = publish_job | `posts`가 상위 개념, `API` 게시물은 publish_job과 1:1 | 없음 |
| SCENE_QUALITY §자동 재생성 2 | 검수 모델 자유 텍스트를 후속 지시에 넣지 않음 | 유지. 사람 피드백 경로를 별도 규칙(HF-01~11)으로 추가 | 사람 텍스트도 claim·잠금 합성·예산·승인 무효화 규칙 적용 |
| ADR-0006 PUBLIC_PUBLISH | 프로젝트 단위 OWNER 허가 | 검수 완료 뒤 게시 승인 시 소유자가 명시적으로 선택하거나, 기존 승인 ID로 별도 공개 게시 허가를 기록 | 없음 — 허가는 여전히 승인 바인딩 해시에 묶임 |
| ADR-0010 바인딩 | 채널 목록 포함 | 수동 플랫폼(TikTok 등)도 채널 목록에 포함. 예약 시각은 바인딩에 넣지 않음(변경 시 재승인 불필요, preflight는 재실행) | 예약 시각 제외는 기존과 동일(현재도 미포함) |
| ADR-0010 CTA 목적지 | 목적지 해시 포함 | 영상×플랫폼 추적 링크는 승인 전에 확정하여 바인딩에 포함. 랜딩 카드 순서 변경은 destination 버전이 아니라서 무효화하지 않음 | §11-D3 확인 필요 |
| COMM §6 `products.source` | OWN/CLIENT/AFFILIATE | 그대로 = 상품 출처. 이미지 출처는 `product_assets.origin`으로 분리, 정보 출처는 `product_versions.info_source` | 강화(공급자 이미지 생성 입력 금지 명시) |
| COMM §6 `click_events` | destination·creative 단위 | `tracking_link_id` 추가 | 없음 |
| COMM §7 REST | 광고 라우트 목록 | §5의 [신규] 라우트 추가. 공개 라우트는 `/landing/*` 2개뿐 | 공개 라우트는 읽기·클릭 기록만 |
| COMM §8 landing page | "Landing page를 쓰면 매체 등록/링크 정책 확인, 이용자가 상품 선택" | 프로필 링크용 랜딩을 기본 클릭 경로로 채택. 자동 리디렉트·쿠키 삽입 금지 재명시 | 정책 확인 전 출시 차단(§11-D2) |
| §11-D5 시안 선택 | 자동화 규칙의 시안 3종 중 사람이 1개 선택 | 트렌드 인박스 규칙에서는 주제 인박스의 각도 승인이 시안 선택을 대신한다(승인 각도 1개 = SELECTED `concept_drafts` 1행). 고정 주제 규칙은 그대로 | 없음 — 생성 전 사람 선택 유지 |
| IMPLEMENTATION_TASKS P1-WEB | 위저드, 진행·비용, 검수·승인 | §10의 P1-WEB-01~15로 세분화, P1-CLIENT-REVIEW를 "후속(고객사 광고)"로 표시 | 없음 |

## 10. 구현 순서 제안

선행: P1-AUTH(로그인·공통 기반 — 별도 워커 진행 중). 각 작업은 화면 1개 + 필요한 API + E2E 1개를 완료 기준으로 한다.

| ID | 작업 | 선행 | 완료 기준 |
|---|---|---|---|
| P1-WEB-01 | 앱 셸: 좌측 메뉴(§4.1), 모바일 하단 탭, 세션, 오류·빈 화면 공통 컴포넌트, SSE/polling 훅 | P1-AUTH | 메뉴·권한별 숨김 스냅샷, 접근성 기본(키보드·대비) |
| P1-WEB-02 | 기능 상태(W16) + `GET /support-matrix` | 01 | 미지원 조합이 어떤 운영 화면에도 선택지로 나오지 않는 테스트 |
| P1-WEB-03 | 제작 보드(W04) + `GET /board`, GPU 큐 중계 | 01, P1-LOCAL-WORKER | 상태→칸 매핑 테스트, 워커 끊김 표시 |
| P1-WEB-04 | 생성 위저드(W05) 엔터테인먼트·자사 + 시안 3종(`concept_drafts`) | 02 | 시안 3개 생성·1개 선택 시 예산 1회 예약, 나머지 보관 |
| P1-WEB-05 | 검수·승인(W08) 데스크톱: 원본/결과, 장면 타임라인, 체크리스트, 캡션, 승인(+허가) | 03 | A09 UI 경로(캡션 변경→승인 무효) |
| P1-WEB-06 | 장면 피드백(HF-01~11) + `scene_feedback` + 미리보기 토큰 | 05 | 규칙별 거부 테스트, 예산 예약, 승인 무효화, 예약 취소 |
| P1-WEB-07 | 모바일 승인 | 05 | 360px 폭에서 재생 완료 전 승인 불가, 하드 실패 시 승인 숨김 |
| P1-WEB-08 | 콘텐츠 라이브러리(W02) + 영상 상세(W03) + 게시용 다운로드 | 05 | 승인되지 않은 버전/채널 다운로드 403 |
| P1-WEB-09 | 상품 등록 직접 촬영(W06-B) + 마스크·파생 에셋 승인 | P1-PRODUCT-API, P1-COMPOSITE | 파생 에셋만 잠금 합성 입력 가능, `PROVIDER_REFERENCE` 거부 |
| P1-WEB-10 | 주장·증빙(W07) + claim 후보 | 09 | 후보가 LLM 입력에 들어가지 않음(A17 확장) |
| P1-WEB-11 | 상품 등록 쿠팡 URL(W06-A) 수동 경로 → API 경로는 계정 검증 후 | 10, P1-AFFILIATE | URL 파싱 시 외부 요청 0, A16 |
| P1-WEB-12 | 게시 일정(W09) + `posts` + 수동 링크 등록 + 외부 영상 등록 | 08 | EXTERNAL에 시스템 렌더 등록 거부, MANUAL_SYSTEM은 바인딩 채널 필요 |
| P1-WEB-13 | 채널 연결(W10) + API 예약 게시 연결 | 12, P1-PUBLISH | 비공개 테스트 업로드, 토큰 만료 알림, A27 |
| P1-WEB-14 | 알림 센터(W14) + 홈(W01) + 웹 푸시 | 03 | 종류별 생성·dedupe, 필수 알림 끄기 불가 |
| P1-WEB-15 | 시리즈·자동화 규칙(W13) | 04, 12, 14 | 일일 상한, 승인 전 예약 0건, 유료 규칙의 허가 대기 |
| P1-WEB-16 | 추적 링크·랜딩(W11) | 11, 12, 랜딩 정책 확인(§11-D2) | 비콘에 IP·쿠키 없음, 자동 리디렉트 없음, 품절 카드 비활성 |
| P1-WEB-17 | 성과(W12) + 리포트 업로드 | 16, P1-AFFILIATE | A19·A20·A21 UI 경로, null 표시 |
| P1-WEB-18 | 주제 인박스(W17) + 설정 > 트렌드 소스 | 03, 14, 15, TT-07 | 승인 1회 = 프로젝트 1개·예산 예약 1회, `주제만` 승인은 OWNER·확인 문구, 일일 상한, 형식 미개방 시 승인 버튼 없음, 근거 링크 서버 요청 0 |
| 후속 | 고객사 광고 화면(P1-CLIENT-REVIEW) | 별도 결정 | A22·A29 |

권장 첫 묶음(엔터테인먼트·자사 직접 촬영으로 끝까지): 01 → 02 → 03 → 04 → 05 → 06 → 07 → 08 → 12. 제휴 광고·성과(09~11, 16, 17)는 파트너스 계정·랜딩 정책 확인 이후.

## 11. 사용자 결정이 필요한 항목

| ID | 질문 | 제안 기본값 |
|---|---|---|
| D1 | 파트너스 API가 서브ID(subId)를 링크 생성·리포트에서 지원하는지 | **결정(지원)**: 딥링크 API(`POST /v2/providers/affiliate_open_api/apis/openapi/v1/deeplink`, body `coupangUrls[]`, `subId`), 검색·골드박스·베스트 카테고리 API가 subId를 받고, 리포트(클릭·주문·취소·수수료)가 subId별로 나뉜다. 영상×플랫폼(×위치)마다 subId 자동 발급(`yt_abc12345_desc`, `[A-Za-z0-9_]`, 짧게, 검증 함수). 리포트는 실시간이 아니므로 최근 N일 재동기화+upsert, pending/confirmed/취소 분리, 수익은 추가 전용 이벤트(취소·정정=조정 이벤트). **실제 엔드포인트·서명·파라미터 제한은 계정 연결 후 공식 가이드로 재확인**, 그 전까지 실제 API 호출 비활성(모의 어댑터만). |
| D2 | 프로필 링크용 자체 랜딩 페이지가 파트너스 미디어 등록·링크 정책상 허용되는지 | **결정(조건부 허용)**: 랜딩 도메인/URL이 파트너스 활동 페이지로 등록된 경우에만 공개(`landing.partnersActivityUrl` + `partnersActivityRegisteredAt`, 미등록이면 공개 페이지 비활성, `landingPublic()`). 이용자의 명시적 클릭만 subId가 붙은 공식 링크로 이동, 자동·강제 리디렉트·클로킹·URL 숨김 없음, 페이지와 각 카드에 고지. 클릭·체류 분석은 동의 기반(체류는 동의 시에만)+subId 추적. 플랫폼별 외부 링크 정책 체크리스트는 채널 설정에. |
| D3 | 랜딩 카드 변경(숨김·순서)이 이미 승인된 영상의 승인을 무효화해야 하는가 | 순서 변경은 무효화 안 함, 해당 영상 카드 숨김·링크 교체는 경고 + 재승인 권장(강제는 아님) — 더 엄격히 하려면 강제 재승인 |
| D4 | 수동 플랫폼(TikTok 등)에 올릴 때도 시스템 승인을 필수로 할지(본 설계: 필수) | 필수 유지 |
| D5 | 자동화 규칙에서 시안 선택까지 사람이 하는가(본 설계: 사람) 또는 "점수 1위 자동 선택"을 허용하는가. 자동 선택해도 최종 승인은 사람 | 사람 선택 유지 |
| D6 | "승인하고 예약" 한 동작에서 PUBLIC_PUBLISH 허가를 함께 기록하는 UX를 허용하는가(OWNER 1인 운영) | 게시 승인 단계에서 소유자가 기본 해제된 공개 게시 허가를 명시한 경우에만 허용 |
| D7 | 피드백 재생성 장면당 일일 횟수 상한 | 5회 |
| D8 | 외부 제작 영상(EXTERNAL) 성과를 수동 입력할지, 채널 API로 조회만 할지 | 채널 연결된 플랫폼은 API 조회, 나머지는 null |
| D9 | 웹 푸시 외 알림 채널(이메일·텔레그램 등) | 웹 푸시만 |
| D10 | 시안 키프레임(로컬 FLUX) 생성을 기본으로 할지 — GPU 시간이 든다 | 기본 끔, 시안 카드에서 개별 생성 |
| D11 | GPU 워커 오프라인 알림을 몇 분 뒤에 보낼지, 푸시까지 보낼지([ADR-0013](adr/0013-remote-gpu-worker.md)) | 대기 작업이 있을 때만, 10분 뒤, 웹 + 푸시 |
| D12 | 트렌드 주제를 생성 전에 사람이 승인하는가, 최종 영상만 승인하는가([ADR-0014](adr/0014-trend-topic-discovery.md) 결정 1) | **결정(2026-12-13): 주제 승인 + 최종 승인.** 게시 30편 뒤 `직접` 상위 1건 자동 승인 옵션 재검토 |
| D13 | 주제 인박스 하루 후보 수·승인 상한(ADR-0014 열린 결정 7) | 미결. 시작 가정: 후보 10, 승인 3, 생성 2 |
