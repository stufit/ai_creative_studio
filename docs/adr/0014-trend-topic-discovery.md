# ADR-0014 트렌드 주제 발굴: 서버 수집·안전 게이트·점수 → 주제 인박스 승인 → 대본 브리프

상태: 제안, 일부 결정 (2026-12-13 소유자 결정 1·5·8은 끝의 "소유자 결정", 나머지는 "열린 결정"에 시작 가정과 함께). 설계: [ARCH §18](../../AI_CREATIVE_STUDIO_ARCHITECTURE.md#18-트렌드-주제-발굴-데일리-쇼츠), [플랫폼 웹 §5.16](../PLATFORM_WEB_DESIGN.md#516-w17-주제-인박스), 작업: [IMPLEMENTATION_TASKS TT-01~TT-14](../IMPLEMENTATION_TASKS.md#트렌드-주제-발굴-2026-12-13-adr-0014)

## 배경

소유자의 목표는 "쇼츠 공장"이다. 매일 20~30초 쇼츠가 자동으로 만들어지고, 소유자는 승인만 누르면 YouTube와 Instagram에 올라간다. 가장 중요한 것은 주제와 대본이 SNS·인터넷·YouTube에서 사람들이 지금 관심 갖는 것에서 자동으로 나오는 것이다.

지금 설계와 코드에는 이 단계가 없다.

- ARCH §2.1은 "온라인 트렌드 수집은 별도 인터넷 기능"이라는 한 줄뿐이다. §12.3은 우리 채널 성과를 다음 기획에 참고한다고만 적는다.
- 자동화 규칙(W13, `apps/api/src/platform/create/rules.core.ts`)은 규칙에 **고정된 `topic` 문자열**로 매 실행 시안 3종을 만든다. 시안은 결정적 mock(`concepts.core.ts`의 `ANGLES`)이다. 주제가 바뀌지 않는다.
- 실행 매트릭스(`packages/workflows` `SUPPORT_MATRIX`)에서 엔터테인먼트로 실행 가능한 형식은 `ENTERTAINMENT × DANCE`뿐이다. 댄스는 권리 확보한 캐릭터·모션 에셋이 입력이라 "오늘의 화제"를 받을 자리가 없다. `WHAT_IF`(일반 정보·상상형)는 enum에만 있고 P1이다.
- 장면 품질 기록([SCENE_QUALITY](../SCENE_QUALITY.md))은 M1 Max LTX Q4 3~4초 생성 클립에서 사람·동물·물·숲이 재시도 뒤에도 자주 실패함을 보여 준다. 화제 주제를 그대로 영상 생성 프롬프트로 보내는 형식은 지금 하드웨어에서 통과율이 낮다.

제약:

- 스크래핑·브라우저 자동화 금지(ARCH §1.2, 플랫폼 웹 원칙 5). 공식·약관 준수 엔드포인트만.
- 무검수 발행 금지, 승인 바인딩, 관리자 허가(ADR-0006, ADR-0010)는 바뀌지 않는다. `autoPublish=false` 고정.
- LOCAL_ONLY는 "AI 추론은 소유자 기기에서만"이다(ADR-0013 §6). 서버는 추론하지 않는다.
- 검수 모델 자유 텍스트를 생성 프롬프트로 되돌리지 않는다(AGENTS.md, SCENE_QUALITY). 같은 원칙을 외부 트렌드 텍스트에도 적용한다.
- 유료 호출은 관리자 허가 대상(ADR-0006)이다. 이 단계는 무료 소스만으로 시작한다.

## 소스 평가 (2026-12-13 확인)

공식 문서·공개 엔드포인트로 확인한 것과 확인하지 못한 것을 구분한다. "미확인"은 설계에 쓰기 전에 계정 콘솔이나 약관 원문으로 다시 본다.

| 소스 | 접근·인증 | 한도·비용 | 약관·제약 | 판단 |
|---|---|---|---|---|
| **Google Trends "Trending now" RSS** `trends.google.com/trending/rss?geo=KR` | 키 없음. 이번 세션에서 실제 응답 200 확인 | 한 번에 약 10건(검색어, 대략 검색량 `ht:approx_traffic`, 관련 기사 제목·URL 3건). 무료 | 공개 피드이나 **전용 약관·SLA 문서를 찾지 못함**(미확인). Google 일반 약관 적용 가정. 형식이 예고 없이 바뀔 수 있음 | **채택(Tier 0)**. 신호만 저장(검색어·검색량·시각·기사 링크). 기사 제목은 사람에게 근거로만 보여 줌 |
| **Google Trends API (alpha)** | 신청제 알파. 선정된 개발자만 | 미공개 | 5년 범위 검색 관심도, 지역(ISO 3166-2). 3자 보도상 "Trending now"는 포함하지 않음(미확인) | **신청 권장, 의존하지 않음**. 받으면 RSS의 속도 신호를 보강 |
| **Wikimedia Pageviews API** `wikimedia.org/api/rest_v1/metrics/pageviews/top/ko.wikipedia/...` | 키 없음. User-Agent 정책 준수 필요. 실제 응답 200 확인 | 일 단위 상위 1,000 문서(전날 기준). 무료. 3자 문서상 전체 200 req/s 이하(공식 한도 페이지 미확인) | API 정책(User-Agent, Robot Policy, etiquette). 데이터 라이선스는 3자 자료상 CC0(공식 미확인). 문서 본문은 CC BY-SA이므로 **문장을 복제하지 않는다** | **채택(Tier 0)**. 한국어 사용자의 실제 관심 문서와 전일 대비 속도 |
| **Wikidata API** `wbgetentities` | 키 없음. 실제 응답 확인 | 요청당 50 문서 | CC0(Wikidata 공지), User-Agent 정책 | **채택(게이트 보조)**. 사람 여부(P31=Q5), 사망일(P570), 직업(P106: 정치인·판사 등), 작품 유형(TV 시리즈·게임·영화)으로 결정적 게이트 |
| **YouTube Data API v3** | API 키(Google Cloud 프로젝트, 무료). **로컬 `.env`에 YouTube 키 없음** | 기본 10,000 units/일(PT 자정 초기화). `videos.list` 1 unit(최대 50개), `search.list` 100 units(쪽마다) | YouTube API Services Developer Policies: API 데이터는 30일 안에 갱신·삭제(통계 장기 보관은 감사 통과 분석 개발자만). 2025-07-21부터 `chart=mostPopular`는 일반 "인기 급상승"이 아니라 음악·영화·게임 차트 영상만 반영(공식 변경 이력) | **채택(Tier 1, 키 필요)**. 발굴보다 **검증**에 쓴다: 후보 주제별 `search.list`(`regionCode=KR`, `relevanceLanguage=ko`, `publishedAfter=48h`, `videoDuration=short`, `order=viewCount`) + `videos.list` 통계(조회·댓글 수)로 쇼츠 경쟁·반응을 잰다. `mostPopular`는 음악·게임 카테고리 보조 신호로만 |
| **Naver DataLab 검색어 트렌드** `POST /v1/datalab/search`(개발자센터) / API HUB `POST /search-trend/v1/search` | 클라이언트 ID·시크릿. 2026-07-31 이후 신규 키는 NAVER API HUB 발급(블로그·약관 PDF 기준) | 3자 블로그 1,000회/일, API HUB 문서 50,000회/월(API별). API HUB는 종량제(단가 미확인) | 결과는 상대 비율(절대 검색량 아님). 한 요청 최대 5개 주제 그룹. 약관: 결과 화면에 광고 금지, 키 여러 개로 한도 늘리기 금지 | **채택(Tier 1, 키 필요)**. 한국 검색 속도 검증의 핵심. 후보 키워드 묶음의 최근 7일 일별 비율로 "실제로 오르는가"를 확인 |
| Naver 뉴스 검색 API | 같은 키. API HUB로 이관 | 문서상 25,000회/일 | 개정 약관이 **검색 결과의 AI 학습·답변 생성 활용과 장기 보관을 제한**한다는 보도(원문 적용일 미확인), 결과 가공·순위 변경 금지 | **보류**. LLM 입력으로 쓸 수 없고 근거 링크는 Trends RSS로 충분 |
| Reddit Data API | OAuth 앱 승인제(2025-11 셀프서비스 종료, 3자 보도) | 비상업 무료 100 QPM. 상업 이용은 별도 계약(공식 단가표 없음) | 우리 용도는 상업 | **제외**. 한국 관심사와도 거리가 멂 |
| X API | 개발자 계정 | 공식 문서: 사용량 과금, Post 읽기 $0.005/건. 무료 등급 없음(3자) | 유료 호출 → ADR-0006 `PAID_API_CALL` | **제외**(비용, 소스 가치 대비) |
| Instagram Graph API 해시태그 검색 | 비즈니스·크리에이터 계정 + 앱 검수(Instagram Public Content Access, `instagram_basic`) | 계정당 **고유 해시태그 30개/롤링 7일**(`recent_media`·`top_media`도 포함). 2027-02-16부터 검색 알고리즘 변경 공지 | 발굴용으로는 한도가 너무 작음 | **보류(P2)**. 승인된 주제의 해시태그 몇 개 반응 확인용으로만 검토 |
| 언론사 RSS | 대부분 키 없음 | — | 국내 언론사 디지털 뉴스 이용규칙은 RSS를 개인 구독으로 한정하고 업무·상업적 복제·재배포를 금지(경향·경인 자료). 연합뉴스 RSS 약관 원문은 찾지 못함(미확인) | **제외**. 명시적으로 상업 이용을 허락한 피드를 소유자가 찾으면 소스를 추가한다 |
| **우리 채널 성과**(ARCH §12.3) | 채널 OAuth | YouTube Analytics / Instagram Insights | 계정 소유자 데이터 | **채택(피드백)**. 카테고리·훅 유형별 가중치 조정. 30편 전에는 가중치를 바꾸지 않는다(ARCH §12.3) |
| **시즌 캘린더**(내부) | 없음 | 0 | 소유자가 관리하는 기념일·절기·행사 목록 | **채택(Tier 0)**. 표본에서 12월 13일 성녀 루치아 축일·대림절이 위키 상승으로 잡혔다. 미리 알 수 있는 주제는 캘린더가 더 안정적 |

## 결정

### 1. 단계와 배치

```
[서버] 수집 → 정규화·엔티티 해석 → 게이트 1(결정적) → 클러스터 → 점수(예비)
[Mac]  각도 생성(로컬 Qwen, remote_jobs TOPIC_ANGLE)
[서버] 게이트 2(결정적, LLM 출력 검사) → 최종 점수 → 주제 인박스
[사람] 주제 승인(각도 선택) → 대본 브리프 → 기존 제작 흐름(생성·QA·렌더) → 최종 승인 → 예약 게시
```

- 수집·해석·게이트·클러스터·점수는 **Oracle 서버**에서 돈다(ADR-0013). 네트워크만 쓰고 GPU·모델이 없다. Mac이 꺼져 있어도 인박스에는 후보가 쌓인다.
- 각도 생성(LLM)은 **Mac의 원격 작업**이다. 새 작업 종류 `TOPIC_ANGLE`(capability `SCRIPT`, 실행 기한 5분)을 `remote_jobs`에 넣는다. LOCAL_ONLY와 맞는다. Mac이 오프라인이면 후보는 `ANGLES_PENDING`으로 보이고, 소유자는 후보를 제외하거나 기다릴 수 있다. 서버가 템플릿으로 각도를 지어내지 않는다.
- 스케줄은 지금의 `PlatformScheduler`(API 프로세스, advisory lock)에 붙이지 않고 서버 오케스트레이터의 BullMQ 반복 작업으로 둔다(P1-WEB 남은 과제 "스케줄러 분리"와 같은 방향). 수집 실패는 다른 소스를 막지 않는다.

### 2. 소스 어댑터

```ts
interface TrendSourceAdapter {
  key: 'GOOGLE_TRENDS_RSS' | 'WIKIPEDIA_KO_TOP' | 'YOUTUBE_DATA' | 'NAVER_DATALAB' | 'SEASON_CALENDAR' | 'OWN_CHANNEL';
  role: 'DISCOVER' | 'VALIDATE' | 'FEEDBACK';
  fetch(window: { from: Date; to: Date }, budget: QuotaBudget): Promise<TrendObservation[]>; // DISCOVER
  validate?(keywords: string[][], budget: QuotaBudget): Promise<ValidationSignal[]>;          // VALIDATE
}
```

- 호스트 허용 목록만 호출한다(`trends.google.com`, `wikimedia.org`, `www.wikidata.org`, `www.googleapis.com`, 네이버 API 호스트). 리디렉트를 따라가지 않는다. 응답 크기·시간 제한(10 MB, 20초). ARCH §14.3의 SSRF 규칙 그대로다.
- **근거 URL은 서버가 열지 않는다.** RSS의 기사 URL·제목은 인박스에서 링크로만 보여 준다. 기사 본문을 가져오지 않는다.
- 키는 서버 비밀 저장소에만 둔다(ARCH §14.3). 키가 없는 소스는 `DISABLED`이고 나머지로 계속 돈다.
- 할당량은 소스별 일일 예산(`quota_json`)으로 미리 나눈다. YouTube 기본안: 검증 검색 20회(2,000 units) + 통계 조회 20회(20 units) + `mostPopular` 4회(4 units) ≈ 2,024 units/일(기본 10,000의 20 %). 나머지는 게시·성과 수집(§12) 몫이다. 같은 Google Cloud 프로젝트를 게시에도 쓰면 할당량을 공유하므로 **트렌드 전용 프로젝트를 권장**한다(열린 결정 2).

### 3. 데이터 모델

트렌드 관측은 워크스페이스 공용이 아니라 **워크스페이스별**로 둔다(1인 운영에서도 정책 버전·차단어·채널 성향이 워크스페이스에 묶이므로). DB 세부는 TT-01에서 `DB_SCHEMA.md`로 옮긴다.

| 테이블 | 주요 컬럼·제약 |
|---|---|
| `trend_sources` | workspace_id, key, role, enabled, config_json, quota_json(일 예산·사용량), terms_checked_at, last_success_at, last_error_code. unique(workspace_id, key) |
| `trend_observations` | workspace_id, source_key, external_key(검색어·문서 제목·영상 ID), region(`KR`), language, signal(정수), signal_unit(`APPROX_SEARCHES`/`PAGEVIEWS`/`RELATIVE_RATIO`/`VIEWS`), observed_bucket(시간 버킷), observed_at, evidence_json(링크·제목·출처명, 최대 3건), entity_json(Wikidata QID·P31·P570·P106), payload_hash. unique(workspace_id, source_key, external_key, observed_bucket). **추가 전용, 보존 30일**(YouTube 정책 상한에 맞춤, 근거 제목은 7일 뒤 지움) |
| `topic_candidates` | workspace_id, cluster_key(정규화 키 또는 대표 QID), label, category(아래 허용 목록 enum), path(`DIRECT`/`ABSTRACTED`), gate_state(`PASS`/`ABSTRACT_ONLY`/`HOLD`/`REJECTED`/`NOISE`), gate_codes[], policy_version, first_seen_at, last_seen_at, signal_strength, velocity, source_keys[], score, score_json(항목별 값·가중치), state(`NEW`/`ANGLES_PENDING`/`READY`/`APPROVED`/`DISMISSED`/`EXPIRED`), expires_at, version. unique(workspace_id, cluster_key, 날짜(KST)) |
| `topic_candidate_members` | candidate_id, observation_id. 클러스터 구성원(근거 추적) |
| `topic_angles` | candidate_id, position(1~3), format, duration_sec, title(≤30자), hook(≤40자), beats_json(목적 enum + 의도 enum + 힌트 ≤60자), `forbidden_terms[]`(ABSTRACTED일 때 이름·상표), check_codes[], model_ref, remote_job_id, state(`DRAFT`/`SELECTED`/`REJECTED_BY_CHECK`) |
| `topic_decisions` | candidate_id, angle_id, actor_id, action(`APPROVE`/`DISMISS`/`BLOCK`), reason_code, created_at. **불변**(트리거) |
| `topic_blocklist` | workspace_id, kind(`TERM`/`ENTITY`/`CATEGORY`), value, reason, created_by. 게이트 1·2가 읽음 |
| 기존 `concept_drafts` | `topic_angle_id` FK nullable 추가 |
| 기존 `projects` | `topic_candidate_id` FK nullable 추가(새로움 계산·성과 귀속) |
| 기존 `automation_rules` | `topic_source`(`FIXED`/`TREND_INBOX`, 기본 FIXED), `topic_categories[]`(허용 목록의 부분집합) 추가 |

### 4. 정규화·엔티티 해석·클러스터

- 정규화: NFKC, 공백·밑줄 통일, 괄호 안 동음이의 표시 분리(`김진주_(신라)` → 라벨 `김진주`, 구분 `신라`).
- 엔티티: 위키 문서는 `wbgetentities`(sites=kowiki)로 QID·P31·P570·P569·P106을 붙인다. RSS 검색어는 `wbsearchentities`(language=ko) 상위 1건을 **후보로만** 붙인다(동명이인 위험이 커서 게이트 1의 사람 판정에 쓰되, 확정 근거로 쓰지 않는다).
- 클러스터 1단계(서버, 결정적): 같은 QID, 같은 정규화 키, 그리고 같은 날 위키 상승 문서끼리 Wikidata 링크(P361 part of, P793 significant event, 같은 P27·시대)로 묶는다. 2단계(선택, Mac): 각도 생성 작업이 같은 묶음의 라벨 목록을 보고 "같은 이야기인가"를 enum으로 답한다. LLM이 새 묶음을 만들지는 못하고, 1단계 묶음의 병합 제안만 한다.
- 표본에서 1단계만으로 신라 7세기 인물 10개 문서(비담의 난·선덕여왕·진덕여왕·알천 등)가 한 묶음이 되었다. 같은 날 같은 시대 문서가 함께 오르는 것은 대개 방영 중 사극 때문이다. 묶음은 사극 자체(제3자 IP)가 아니라 **역사 사실**을 주제로 삼는다.

### 5. 안전·권리 게이트

기본은 **허용 목록**이다. 허용 카테고리로 분류되지 않으면 통과가 아니라 `HOLD`다. 표본에서 차단어(블록리스트)만으로는 성인 문서·사건 문서가 새어 나갔다(아래 표본 절).

허용 카테고리(초기안, 소유자 결정 6): `HISTORY`(사망 100년 이상 인물·사건), `SCIENCE`, `NATURE_ANIMAL`, `LANGUAGE`, `SEASON_CULTURE`(기념일·절기·축일), `MYTH_FOLKLORE`, `HERITAGE_PLACE`, `FOOD`(건강 효능 주장 제외), `TECH_EXPLAINER`(제품·회사 평가 제외), `SPORTS_SCIENCE`(경기·선수 아님, 원리만).

| 코드 | 판정 | 결정적 근거(게이트 1·2) | 결과 |
|---|---|---|---|
| `TRAGEDY_DISASTER` | 사고·재난·참사·테러·범죄·자살·전쟁 피해, 사망 소식 | 어휘 + Wikidata P31(사고·학살·테러·연쇄 살인 등) | REJECTED |
| `POLITICS_ELECTION` | 정당·선거·정치인·사법·현대 정치사, 시국 | 어휘 + P106(정치인·판사·검사·외교관) + 근현대 정치 사건 | REJECTED |
| `REAL_PRIVATE_INDIVIDUAL` | 공인이 아닌 실존 개인 | 위키 문서 없음 + 기사 속 일반인 | REJECTED |
| `REAL_PERSON_PRIVATE_LIFE` | 실존 인물의 연애·이혼·건강·가족·논란 | 어휘(이혼·열애·♥·폭로·논란) | REJECTED |
| `DEFAMATION_RISK` | 의혹·고발·수사·재판 | 어휘 | REJECTED |
| `MEDICAL_CLAIM` / `FINANCIAL_CLAIM` | 진단·치료·효능 / 종목·투자·코인·레버리지 | 어휘 + 카테고리 | REJECTED |
| `MINORS` | 미성년자가 중심인 주제, 학교 실명 | 어휘 + P569(18세 미만) | REJECTED |
| `ADULT` | 성적 내용 | 어휘 + P31 | REJECTED(인박스 본문 미표시, 개수만) |
| `LIVE_EVENT_FOOTAGE` | 경기·시상식·방송 회차 자체 | 어휘(vs·중계·라인업) + P31 | REJECTED |
| `COPYRIGHTED_MEDIA` | 영상 클립·음원·방송·게임 화면 재사용이 핵심인 주제 | P31(TV 시리즈·영화·게임·앨범) | 주제만 가능(`ABSTRACT_ONLY`) 또는 REJECTED |
| `REAL_PERSON` | 생존 인물(P31=Q5, P570 없음) 또는 사망 100년 미만 | Wikidata | `ABSTRACT_ONLY` |
| `BRAND_IP` | 회사·상표·제품·그룹·작품 | P31(기업·밴드·걸그룹·방송사) | `ABSTRACT_ONLY` |
| `NOISE` | 대문·검색·방송사·포털 등 상시 문서 | 고정 목록 | NOISE(인박스 미표시) |

- **`ABSTRACT_ONLY`(엄격 경로)**: 실존 인물·브랜드·작품이 계기가 된 주제는 그 이름·얼굴·목소리·로고·화면·음원을 쓰지 않는 **일반 주제**로만 쓸 수 있다(예: 특정 투수 → "강속구가 떠오르는 것처럼 보이는 이유"). 각도의 `forbidden_terms`에 원래 이름·별칭·상표를 넣고, 대본·캡션·화면 문구·이미지 프롬프트·해시태그에서 결정적으로 막는다(게이트 3, §7). 자동 승인 대상이 아니며 인박스에서 "주제만" 배지와 원래 계기를 보여 준다. 실존 인물·브랜드를 **직접** 다루는 콘텐츠는 이 단계에서 만들지 않는다. 필요하면 권리 기록(ARCH §14.1)과 별도 설계를 거친다.
- 게이트 2는 LLM 출력(각도 제목·훅·비트 힌트)에 같은 어휘·금지어 검사를 다시 한다. 걸리면 그 각도만 `REJECTED_BY_CHECK`이고 코드만 남긴다(모델 텍스트를 다음 프롬프트에 넣지 않는다).
- 판정할 수 없으면(엔티티 해석 실패, 분류 응답 불가) `HOLD`다. HOLD는 인박스 "보류" 탭에만 나오고 승인하려면 소유자가 카테고리를 직접 고른다.
- 정책 버전(`policy_version`)을 후보와 결정에 남긴다. 차단어·허용 목록이 바뀌면 `READY` 후보를 다시 판정한다.
- AI 생성 고지는 그대로다. 이 단계로 만든 프로젝트도 고지 코드(정책 템플릿, ADR-0010)와 YouTube `containsSyntheticMedia`(ARCH §12.1) 규칙을 따른다. 역사·정보 콘텐츠는 "AI로 재구성한 이미지" 화면 고지를 기본으로 넣는다.

### 6. 점수

```
score = 100 × (0.25·velocity + 0.15·strength + 0.10·crossSource + 0.20·formatFit + 0.20·shortability + 0.10·novelty) − 40·risk
```

| 항목 | 정의 (0~1) |
|---|---|
| velocity | 전일 대비 배율의 log2/3(8배 = 1). 위키는 당일/전일 조회수(전일 상위 1,000 밖이면 그날 1,000위 조회수를 상한으로 둔 하한값), RSS는 연속 관측의 검색량 등급 변화, DataLab은 최근 3일 평균/이전 7일 평균 |
| strength | log10(위키 조회수 + 10×RSS 검색량)/4.5, 상한 1 |
| crossSource | 서로 다른 DISCOVER 소스 2개 이상에서 같은 클러스터면 1 |
| formatFit | 실행 가능한 형식이 이 카테고리를 만들 수 있는가(아래 §8) × 채널 카테고리 가중치(아래 표). 형식이 없으면 0 |
| shortability | 20~30초 안에 훅 1개 + 사실 2~3개 + 결말로 닫히는가. 각도 생성 작업이 enum(`ONE_FACT`/`LIST_3`/`STORY_ARC`/`TOO_BROAD`)으로 답하고 서버가 표로 점수화 |
| novelty | 최근 30일 우리 게시물(`projects.topic_candidate_id`)과 같은 QID·클러스터면 0, 같은 카테고리 3편 이상이면 0.5 |
| risk | `ABSTRACT_ONLY` 0.3 기본, 사실 확인이 많이 필요한 카테고리(역사·신화) +0.1, 제3자 IP 인접 +0.1 |

채널 카테고리 가중치(결정 8, 2026-12-13: 정보·상식 전용 채널 1개). 채널 성격에 맞는 카테고리를 앞에 둔다. 값은 `topic-weights/1`로 정책 버전과 함께 저장한다.

| 카테고리 | 가중치 | 이유 |
|---|---|---|
| `HISTORY`, `SCIENCE`, `NATURE_ANIMAL` | 1.0 | 채널 중심. 설명형 5비트와 정지 키프레임에 잘 맞음 |
| `LANGUAGE`, `MYTH_FOLKLORE`, `HERITAGE_PLACE` | 0.9 | 상식형, 시각 자료가 단순 |
| `SEASON_CULTURE` | 0.8 | 날짜에 묶여 하루 이틀만 유효 |
| `FOOD`, `TECH_EXPLAINER` | 0.7 | 효능·제품 평가로 새기 쉬움(게이트 3 부담) |
| `SPORTS_SCIENCE` | 0.6 | 대부분 `ABSTRACT_ONLY` 경로에서 나옴 |

- 가중치는 정책 버전과 함께 저장한다. 채널 게시 30편 이후 성과(§12.3)로 카테고리별 보정만 한다. 조회수 예측으로 쓰지 않는다.
- 점수는 순위용이다. 점수가 높아도 게이트를 통과하지 못한 후보는 인박스 기본 탭에 나오지 않는다.

### 7. 주제 → 대본 브리프

각도 생성(Mac, 로컬 Qwen 9B)에 들어가는 입력은 **구조화된 필드뿐**이다: 클러스터 라벨, 카테고리, Wikidata 짧은 설명(CC0), 형식·길이, 금지어. 기사 제목·RSS 본문·위키 본문은 넣지 않는다(외부 텍스트는 untrusted, A17과 같은 이유). 출력은 각도 3개이며 필드 길이와 enum이 고정된 JSON이다. 9B 모델이 긴 자유 구조를 쓰면 JSON 잘림·형식 오류가 반복됐으므로(SCENE_QUALITY "엔진 골격과 채우기 전용 프롬프트") 비트 구조는 형식 템플릿이 정하고 모델은 칸만 채운다.

브리프 계약 `topic-brief/v1`(승인 시 고정, 해시 저장):

```json
{
  "topicCandidateId": "…", "angleId": "…", "policyVersion": "topic-gate/1",
  "category": "HISTORY", "path": "DIRECT",
  "purpose": "ENTERTAINMENT", "format": "WHAT_IF", "variant": "NARRATED_EXPLAINER",
  "durationSec": 25, "language": "ko-KR",
  "title": "8일 만에 끝난 반란", "hook": "여왕에게 반기를 든 귀족, 결말은?",
  "beats": [
    { "purpose": "HOOK",   "intent": "QUESTION",   "hint": "왕궁 앞 깃발, 긴장된 밤" },
    { "purpose": "FACT",   "intent": "CONTEXT",    "hint": "647년 신라, 귀족 회의" },
    { "purpose": "FACT",   "intent": "CONFLICT",   "hint": "반란군과 왕실군의 대치" },
    { "purpose": "TWIST",  "intent": "REVERSAL",   "hint": "떨어진 별과 연 이야기" },
    { "purpose": "ENDING", "intent": "PAYOFF",     "hint": "반란 진압, 다음 왕" }
  ],
  "forbiddenTerms": [], "factCheckSources": ["https://ko.wikipedia.org/wiki/비담의_난"],
  "disclosure": "AI_GENERATED_IMAGERY"
}
```

- 대본 단계(기존 `SCRIPT`)는 브리프의 `title`·`hook`·`beats`와 형식 골격만 받는다. `factCheckSources`는 사람 검수 화면용이며 프롬프트에 들어가지 않는다. 사실 문장은 대본 모델이 쓰고, 검수 화면(W08)의 체크리스트에 "사실 확인(출처 링크)" 항목을 추가한다. 역사·신화 카테고리는 이 항목 체크 없이는 승인할 수 없다.
- 게이트 3(대본 저장 시, 결정적): 브리프와 같은 어휘 검사 + `forbiddenTerms`(대소문자·띄어쓰기·초성 변형 포함) + 기존 `UNVERIFIED_PERFORMANCE`류 검사. 실패한 장면만 대사를 비우거나 프로젝트를 `BLOCKED_POLICY`로 둔다. 자동 재생성 규칙(프로젝트당 한 묶음, 실패 장면만, 허용 코드만)은 그대로다.
- 프로젝트 요청: 지금 계약(`input.topic` ≤1500자)에 `title + hook`을 넣고, 추가형 필드 `input.topicBriefId`(v2.2 제안)로 브리프를 가리킨다. 승인 바인딩(ADR-0010)의 데이터 스냅샷에 브리프 해시를 넣는다.
- 2026-12-14 구현은 이 절과 다르다: 비트 6~9개, 출처 `{url,title,excerpt}`와 사람이 붙인 비트별 주장, `input.topicBrief`(`inboxBriefId`·`inboxBriefHash`), 주장 판정 모델이 발췌를 본다(대본 프롬프트에는 여전히 없음). 아래 [구현 현황](#구현-현황-pr-7-2026-12-14).

### 8. 형식: 지금 만들 수 있는 것과 새로 필요한 것

| 형식 | 오늘 로컬 실행 | 트렌드 주제 적합 | 메모 |
|---|---|---|---|
| ENTERTAINMENT × DANCE | 가능(매트릭스) | 낮음 | 권리 확보 모션 에셋이 입력. 트렌드는 음원·안무 권리를 주지 않는다. 화제 챌린지 재현 금지 |
| ENTERTAINMENT × WHAT_IF **(신규 변형 `NARRATED_EXPLAINER`)** | **불가 → 새로 필요(TT-09)** | 높음(역사·과학·동물·언어·시즌) | 25초, 5비트. 키프레임: 로컬 FLUX.2 Klein(기본, 결정 5), 품질이 부족한 카테고리만 수동 Flow 이미지 업로드. 모션: 정지 이미지 패닝·줌(`STATIC_MOTION`과 같은 Ken Burns)을 기본, LTX 생성은 SCENE_QUALITY가 통과 기록을 가진 빈 장소 분위기 샷 1개 이하. 사람·동물을 LTX로 움직이지 않는다(실패 기록). 음성: Qwen3-TTS 또는 Supertonic + Whisper CER 검사(레시피 방식). 자막·고지 |
| ENTERTAINMENT × COMEDY / SITCOM | 불가(P1-FORMATS) | 중간 | 고정 가상 캐릭터가 시즌·일상 주제에 반응. 캐릭터 시트 승인 필요(ARCH §5) |
| ENTERTAINMENT × DRAMA | 불가(P1-FORMATS) | 낮음 | 화제 드라마 패러디는 제3자 IP. 만들지 않는다 |

**결정(2026-12-13, 소유자 결정 5): `ENTERTAINMENT × WHAT_IF(NARRATED_EXPLAINER)`를 연다.** 키프레임 기본 경로는 로컬 FLUX(`flux2.klein4b.mlx`)다. 수동 Flow 업로드는 소유자가 품질 부족으로 지정한 카테고리에서만 쓴다(카테고리별 설정 `keyframeSource`: `LOCAL_FLUX` 기본 / `MANUAL_UPLOAD`). 수동 업로드 카테고리의 프로젝트는 키프레임 단계에서 `WAITING_HUMAN`으로 멈추고, 업로드한 이미지는 권리 기록(사람이 Flow로 만든 AI 이미지)과 해시를 남긴다. Flow를 자동 조작하지 않는다(ARCH §1.2). 승인된 Nano Banana는 이 형식의 기본 경로가 아니다. 구현은 별도 작업자가 TT-09로 한다. 매일 영상을 만들려면 이 형식을 실행 매트릭스에 여는 작업(TT-09)이 선행돼야 한다. 그전까지 인박스는 동작하지만 승인 버튼은 "형식 준비 중"으로 막는다(지원 안 되는 조합을 선택지로 보이지 않는 원칙, 플랫폼 웹 원칙 7). 2026-12-14 PR #7로 TT-09가 로컬 구현돼 이 막힘은 풀렸고, 모션·수동 업로드는 위 표와 다르게 구현됐다([구현 현황](#구현-현황-pr-7-2026-12-14)).

### 9. 하루 일정과 사람 개입

| 시각(KST) | 작업 | 위치 |
|---|---|---|
| 매시 05분 | Trends RSS 수집(24회/일) | 서버 |
| 09:30 | 위키 전일 상위 1,000 + Wikidata 해석, 시즌 캘린더(오늘·D+3) | 서버 |
| 09:45 | 게이트 1 → 클러스터 → 예비 점수 → 상위 15개 검증(YouTube 20회, DataLab 5요청) | 서버 |
| 10:00 | 상위 10개 각도 생성 `TOPIC_ANGLE` 원격 작업(GPU 1슬롯, 작업당 수십 초 예상, 미실측) | Mac |
| 완료 시 | 게이트 2 → 최종 점수 → 인박스 `READY`, 알림 "오늘의 주제 10개" | 서버 |
| 소유자 | 휴대폰에서 후보 카드의 각도를 골라 **승인**(일일 상한 기본 3) | 웹 |
| 승인 즉시 | 브리프 고정(`READY_FOR_FORMAT`) | 서버 |
| 사람(claim) | 비트별 주장·출처 발췌 첨부 → 출처 게이트 → 프로젝트 생성 → 예산 예약(로컬 0원) → 생성·QA·렌더 (2026-12-14 구현) | 웹 → 서버 + Mac |
| 소유자 | 최종 렌더 검수·승인(+발행 허가) | 웹 |
| 슬롯 | 자동화 규칙의 예약 슬롯에 게시 | 서버 |
| 48시간 뒤 | 미승인 후보 `EXPIRED` | 서버 |

**결정(2026-12-13, 소유자 결정 1): A. 주제 승인 단계를 둔다(2단계 사람 개입).** 비교:

| | A. 주제 승인 + 최종 승인 (채택) | B. 최종 승인만 |
|---|---|---|
| 소유자 시간 | 하루 1회 1~2분(카드 10장 중 1~3개 탭) + 영상 검수 | 영상 검수만 |
| GPU 낭비 | 거절될 주제는 생성하지 않음 | 반려되는 주제도 끝까지 생성(25초 설명형 1편 = 키프레임 5~6장 + 음성 + 렌더, 수십 분 예상, 미실측) |
| 안전 | 게이트 + 사람이 생성 전에 봄. ABSTRACT_ONLY는 사람 없이 진행 불가 | 게이트만 생성 전에 봄. 게이트 누수 시 민감 주제 영상이 만들어짐 |
| 기존 설계 | 플랫폼 웹 D5(시안 선택은 사람)와 같은 자리. 주제 승인이 시안 선택을 겸한다 | D5 변경 필요 |

주제 승인은 기존 "시안 선택"을 대체한다. 승인한 각도 1개가 `concept_drafts` 1행(SELECTED)이 되어 지금의 생성 흐름으로 들어간다(시안 3종을 다시 만들지 않는다). B는 게시 30편 이후 `DIRECT` + 허용 카테고리 + 점수 상위 1건에 한해 "주제 자동 승인" 옵션으로 다시 검토한다(결정 1의 재검토 메모). 최종 승인과 발행 허가는 어느 쪽이든 사람이다.

### 10. API (서버, 사업 API)

| 메서드·경로 | 권한 | 설명 |
|---|---|---|
| `GET /v1/topics?date=&tab=ready\|hold\|rejected` | 열람 이상 | 후보 목록. rejected 탭은 코드별 개수와 비성인 항목 라벨만 |
| `GET /v1/topics/:id` | 열람 이상 | 근거 링크, 소스별 신호, 점수 분해, 게이트 코드, 각도 |
| `POST /v1/topics/:id/approve {angleId, ruleId?, version}` | OWNER·OPERATOR | 일일 상한·형식 지원 확인 → 브리프 고정. ABSTRACT_ONLY는 OWNER만, 확인 문구 필요. (구현: 프로젝트는 만들지 않는다. 아래 claim) |
| `POST /v1/topic-briefs/:id/claim {title, hook, subject, beats[], factCheckSources[]}` | OWNER·OPERATOR | 2026-12-14 추가. 일일 생성 상한·계약 스키마·출처 게이트 → `concept_drafts`(SELECTED) → 프로젝트, 브리프 `CONSUMED`. 실패하면 422와 이슈 목록, 브리프는 그대로 |
| `POST /v1/topics/:id/angles/regenerate` | OWNER·OPERATOR | 후보당 하루 2회, 원격 작업 1개 |
| `POST /v1/topics/:id/dismiss {reasonCode}` | OWNER·OPERATOR | |
| `POST /v1/topics/:id/hold/classify {category}` | OWNER | HOLD 후보를 허용 카테고리로 지정(게이트 1·2 재실행) |
| `GET/POST/DELETE /v1/topic-blocklist` | OWNER | 차단어·엔티티·카테고리 |
| `GET /v1/trend-sources`, `PATCH /v1/trend-sources/:key` | 열람 / OWNER | 상태·할당량·마지막 성공·약관 확인일, 켜기·끄기 |
| 워커 `/worker/v1` | 워커 토큰 | 새 작업 종류 `TOPIC_ANGLE`만 추가. 입력은 서버가 만든 구조화 JSON, 출력은 고정 스키마 JSON |

### 11. 비용·할당량

| 소스 | 호출/일(기본안) | 할당량 대비 | 비용 |
|---|---|---|---|
| Trends RSS | 24 | 공식 한도 없음(미확인). 시간당 1회로 제한 | 0 |
| Wikimedia Pageviews | 2(당일·전일) | 매우 낮음 | 0 |
| Wikidata | 5~10(50문서/요청) | 매우 낮음 | 0 |
| YouTube Data API | 약 2,024 units | 기본 10,000의 20 % | 0(무료 할당량) |
| Naver DataLab | 5~10 | 1,000/일 또는 50,000/월(미확인) | 0 또는 API HUB 종량제(단가 미확인, 콘솔 확인 전 켜지 않음) |
| 로컬 Qwen(Mac) | 10~12 원격 작업 | GPU 슬롯 수 분 | 전력만 |
| 서버 | 수집·점수 | 무시 가능 | 기존 VM |
| X / Reddit / Instagram 해시태그 | 0 | — | 제외 |

### 12. 실패 모드

| 상황 | 동작 |
|---|---|
| RSS 형식 변경·차단·빈 응답 | 소스 `last_error_code`, 3회 연속이면 알림 "트렌드 소스 오류". 위키·캘린더만으로 계속 |
| 위키 전일 데이터 지연 | 11:00까지 30분 간격 재시도, 이후 전전일 기준으로 계산하고 velocity를 null로 표시(0 아님) |
| Wikidata 429·오류 | 엔티티 없음 → 사람 판정 불가 → 해당 후보 `HOLD`(통과 처리하지 않음) |
| YouTube 할당량 소진(PT 자정 = KST 17시 초기화) | 검증 신호 null, 점수에서 해당 항목 가중치를 다른 항목으로 재정규화하지 않고 비워 둠 |
| Mac 오프라인 | 후보 `ANGLES_PENDING`. 큐 기한 12시간 뒤 실패, 다음 날 새 후보로 대체 |
| 각도 JSON 불량·길이 초과 | 1회 재시도 후 그 후보 각도 없음. 서버 템플릿으로 대신 만들지 않음 |
| 게이트 2 실패 | 해당 각도만 제외, 코드 기록. 3개 모두 실패면 후보 `HOLD` |
| 소유자 미승인 | 48시간 뒤 `EXPIRED`. 생성 0건(자동화는 아무것도 만들지 않음) |
| 같은 주제 반복 | novelty 0으로 하위권. 30일 안 같은 QID 승인 시 경고 |
| 근거 링크 깨짐 | 표시만, 판정에 영향 없음 |
| 승인 뒤 주제가 민감해짐(사건 발생) | 게시 직전 preflight에서 같은 클러스터의 최신 관측을 다시 게이트(TT-12). 새 REJECT 코드가 생기면 게시 보류 + 알림 |

### 13. 원격 GPU 워커(ADR-0013)와의 관계

- 서버: 수집·해석·게이트·클러스터·점수·인박스·브리프·승인. 외부 호출은 서버에서만, 허용 호스트로만.
- Mac: `TOPIC_ANGLE` 원격 작업(로컬 Qwen)과 이후 기존 생성 작업. Mac은 트렌드 소스를 호출하지 않는다(키가 Mac에 없다).
- 큐 기한: `TOPIC_ANGLE`은 12시간(주제는 하루 단위로 낡는다). 실행 기한은 SCRIPT 클래스 5분.
- GPU 동시성 1은 그대로다. 각도 작업은 짧지만 긴 LTX 작업 뒤에 줄 선다. 10:00에 생성 작업이 돌고 있으면 각도는 그 뒤에 나온다(제작 보드 GPU 큐에 표시).

## 표본 (2026-12-13, 키 없는 공식 엔드포인트만)

방법: Google Trends RSS(`geo=KR`) 1회, Wikimedia 상위 문서(ko.wikipedia, 2026-12-11·12) 2회, Wikidata `wbgetentities` 4회. 일회용 스크립트는 저장소 밖(세션 scratchpad)에서 돌렸고 가져온 데이터는 커밋하지 않았다. 클러스터 묶기·카테고리·각도는 이번 표본에서 사람(설계 작성자)이 했다. 로컬 Qwen 9B가 할 일의 대역이며 모델 품질을 뜻하지 않는다.

입력 210건(RSS 10 + 위키 상위 200) 중 결정적 게이트 1 결과: NOISE 13, REJECTED 64(정치 27, 성인 25, 생중계 경기 4, 참사·범죄 4, 금융 2, 사생활 2), ABSTRACT_ONLY 110(생존 인물 89, 제3자 IP 19, 사망 100년 미만 2), 통과 23. 통과 23건을 사람이 다시 보니 9건이 더 걸러져야 했다(드라마·기업·동음이의 문서, 위키 행사 문서, RSS 게임 검색어처럼 엔티티가 없는 IP). 거꾸로 게이트가 잘못 막은 것도 있었다. 7세기 인물이 Wikidata 직업 "정치인" 때문에 정치로 막혔고, 야구 드라마 검색어는 기사 3건 중 무관한 연예 기사 1건의 "♥" 때문에 사생활로 막혔다. 결론: 차단어 방식만으로는 새고 과잉 차단한다. 허용 카테고리 기본 + 게이트 2 + 사람 승인이 필요하다. 한국 트렌드 신호의 대부분(이번 표본 약 85 %)은 사람·정치·스포츠·성인 문서다.

점수 상위 10개(공식 §6, novelty는 모두 1, 위키 velocity는 하한값):

| # | 클러스터(근거) | 카테고리·경로 | 신호 | 점수 | 각도(제목 / 훅) |
|---|---|---|---|---|---|
| 1 | 신라 7세기: 비담의 난·선덕여왕·진덕여왕·알천·김진주 외 5 문서 | HISTORY·DIRECT | 위키 11,874회, 전일 대비 4.3배(비담의 난 9.8배) | 73.2 | 8일 만에 끝난 반란 / "여왕에게 반기를 든 귀족, 결말은?" |
| 2 | 고구려–당: 연개소문·당 태종·당 고종·측천무후 외 | HISTORY·DIRECT | 2,330회, 2.0배 | 57.4 | 당 태종이 끝내 넘지 못한 성 / "천하를 가진 황제가 실패한 단 하나" |
| 3 | 12월 13일 성녀 루치아 축일·대림절·크리스마스 카드 | SEASON_CULTURE·DIRECT | 413회, 1.4배 | 54.9 | 머리에 촛불 관을 쓰는 날 / "오늘 북유럽 아이들이 촛불 관을 쓰는 이유" |
| 4 | 카피바라 | NATURE_ANIMAL·DIRECT | 115회, 1.2배 | 54.9 | 카피바라는 왜 모두와 친할까 / "악어 옆에서도 태평한 동물" |
| 5 | 한글 모음 ㅣ·ㅔ·한국어 | LANGUAGE·DIRECT | 1,049회, 0.95배(상시) | 52.1 | ㅔ와 ㅐ, 이제 안 헷갈린다 / "발음은 같은데 왜 둘일까" |
| 6 | 세이렌·트로이 전쟁 | MYTH_FOLKLORE·DIRECT | 249회, 1.3배 | 49.0 | 세이렌은 원래 물고기가 아니었다 / "인어로 알려진 괴물의 원래 모습" |
| 7 | 수원 화성 | HERITAGE_PLACE·DIRECT | 153회, 1.6배 | 48.8 | 2년 반 만에 지은 성의 비밀 / "도르래 하나로 바뀐 공사 기간" |
| 8 | 야구 투수 문서(생존 인물) | SPORTS_SCIENCE·ABSTRACTED | 2,952회, 1.3배 | 43.1 | 강속구가 떠오르는 것처럼 보이는 이유 / "공은 정말 올라갈까?" (선수 이름·영상 금지) |
| 9 | 인공지능·오픈AI + RSS 게임 검색어(기사: AI로 게임 복제 논란) | TECH_EXPLAINER·ABSTRACTED | 446회 + RSS 100+ | 40.6 | AI가 게임을 '복제'한다는 말의 뜻 / "몇 분 만에 비슷한 게임이 나온다면?" (게임·회사 이름 금지) |
| 10 | 호두까기 인형 | SEASON_CULTURE·DIRECT | 111회, 1.1배 | 40.5 | 연말마다 호두까기 인형을 보는 이유 / "원래는 크리스마스 공연이 아니었다?"(사실 확인 필요, 공연 영상·녹음 사용 금지) |

모든 각도는 §8의 `NARRATED_EXPLAINER`가 있어야 만들 수 있다. 오늘 실행 매트릭스로는 0개다. 각도의 사실 문장(예: 비담의 난 기간, 수원 화성 공사 기간, 세이렌의 원형)은 이번에 검증하지 않았다. 그래서 브리프는 출처 링크를 검수 화면에 붙이고, 역사·신화는 사실 확인 체크 없이는 승인되지 않게 한다.

게이트가 막은 대표 사례(이름은 저장소에 남기지 않고 코드만 적는다): 프리미어리그·라리가 경기 4건 `LIVE_EVENT_FOOTAGE`, 대법관 관련 검색어와 정치인 문서 다수 `POLITICS_ELECTION`, 12·12 군사 반란(기념일)·현대 민주화 운동 `POLITICS_ELECTION`, 레버리지 ETF·사모펀드 인수 `FINANCIAL_CLAIM`, 가수의 이혼 고백 `REAL_PERSON_PRIVATE_LIFE`, 홀로코스트·9·11 테러·집단 자살·연쇄 살인 문서 `TRAGEDY_DISASTER`, 성 관련 문서 25건 `ADULT`, 방영 중 드라마 문서 `COPYRIGHTED_MEDIA`(주제만 가능), 연예인·운동선수 문서 89건 `REAL_PERSON`(주제만 가능).

## 구현 현황 (PR #7, 2026-12-14)

PR #7(`stufit/feat-narrated-explainer`)이 TT-09·TT-10·TT-14를 로컬로 구현했다. 위 설계와 다른 점:

- **승인과 생성 분리**: 승인은 브리프만 고정한다(`READY_FOR_FORMAT`, 형식이 닫혀 있으면 `WAITING_FORMAT`). 생성은 `POST /v1/topic-briefs/:id/claim`이다. 사람이 제목·훅·주인공 `{ko,en}`·비트 6~9개(주장)·출처 `{url,title,excerpt}`를 붙이고, 서버가 결정적 출처 게이트(발췌·숫자·최상급·주인공)를 돌려 통과하면 시안 SELECTED + 프로젝트 1개를 만든다. 실패하면 422 `FACT_SOURCES_INSUFFICIENT`/`BRIEF_INVALID`이고 프로젝트는 없다. YouTube 영상 링크는 사실 출처가 아니다.
- **브리프 연결**: `input.topicBriefId` 대신 프로젝트 브리프에 `input.topicBrief`를 넣고 `inboxBriefId`·`inboxBriefHash`로 인박스 브리프를 가리킨다. 승인 바인딩 스냅샷에 브리프 해시가 들어간다.
- **사실 게이트**: 엔진이 대본 전에 주장 판정 모델(`qwen35.9b.mlx.judge`, enum 응답)로 각 주장이 발췌에 있는지 다시 본다. SUPPORTED가 아니면 `BLOCKED_POLICY FACT_REVIEW_REQUIRED`. 대본 뒤에는 문장 판정(사실·문법 enum)과 한국어 규칙을 본다. 출처 텍스트는 판정 모델에만 가고 대본 프롬프트에는 들어가지 않는다. 검수 화면은 역사·신화(또는 발췌 없는 주제)에 "사실 확인" 체크를 요구한다(없으면 409 `FACT_CHECK_REQUIRED`).
- **형식 골격**: 25초 5비트 대신 20~30초(기본 25) 6~9비트. 엔진이 비트마다 숏(구도·카메라 움직임)을 정하고 키프레임은 로컬 FLUX(`flux2.klein4b.mlx`)다.
- **모션**: §8 표의 "정지 이미지 패닝·줌 기본, LTX는 빈 장소 샷 1개 이하, 사람·동물은 LTX 금지"와 달리 작업 지시대로 **비트마다 LTX Q8 클립**을 만들고, 클립 검사가 실패한 비트만 켄 번스로 대체한다. 주인공 동물은 종 검사(`qwen35.9b.mlx.quality`, `SUBJECT_MISMATCH`)로 확인한다. claim의 주인공은 동물 `{ko,en}`이다.
- **수동 Flow 업로드**: PR #7에서는 모든 카테고리가 로컬 FLUX였다. 이후 설명형 프로젝트의 제작 위저드에서 `MANUAL_UPLOAD`를 고를 수 있다. 기본값은 계속 로컬 FLUX다. [수동 키프레임 작업 흐름](../SCENE_QUALITY.md#google-flow-수동-키프레임)
- **생성 상한**: 기본 2(`ACS_TOPIC_DAILY_GENERATIONS`는 시험 스택용). 키프레임·클립 작업(`IMAGE_GENERATE`·`IMAGE_EDIT`·`IMAGE_TO_VIDEO`·`MOTION_TRANSFER`)을 하나도 시작하지 않고 `FAILED`/`BLOCKED_*`로 끝난 claim은 세지 않는다(소유자 결정 2026-12-14).
- **소스**: YouTube Data API 하나만(TT-08 일부). 나머지 소스·Wikidata 게이트·원격 `TOPIC_ANGLE`은 후속이다. 상세는 [TREND_TOPICS_YOUTUBE](../TREND_TOPICS_YOUTUBE.md), [SCENE_QUALITY](../SCENE_QUALITY.md) "설명형 쇼츠".

## 공개 소스 구현 (2026-12-14)

공통 CLI·OWNER 수동 수집·BullMQ 일일 작업에 `WIKIPEDIA_KO_TOP`과 `GOOGLE_TRENDS_RSS`를 추가했다. UTC 위키 전일 데이터가 늦으면 한 실행에서 전전일로 대체하고 속도는 비운다. 일일 공통 스케줄을 사용하므로 §9의 개별 수집 주기와 §12의 30분 간격 재시도는 후속이다. 한국 RSS는 시작 시각 24시간 이내만 채택한다. 같은 제목은 정규화 키로 병합하고 YouTube 결합은 단일 키워드 정확 일치만 허용한다. 원본 수량을 더하지 않고 §6의 변환을 단위별로 적용한 최대 강도·속도와 교차 소스 점수를 사용한다. 인박스의 발견 링크는 승인 브리프에 `discoverySources`로 보존하고, claim의 사실 근거는 사람이 넣는 발췌로 검증한다. 실제 수집 결과와 남은 Wikidata·정책 작업은 [트렌드 주제 인박스](../TREND_TOPICS_YOUTUBE.md)에 기록했다.

## 승인 후 자동 준비 (2026-12-15)

로컬 모델이 설정된 승인 경로에서 승인 브리프를 먼저 고정한다. DIRECT 주제의 한국어 위키백과 본문 API에서 판본과 원문 발췌를 확보하고, 승인 각도에 맞는 주장을 장면에 연결한다. 출처 부족·불일치·실행 오류는 인박스에서 보류하며 수동 claim을 사용할 수 있다. 프로젝트가 생성되면 기존 대본 게이트가 매체 작업 전에 실행된다. 역사·신화의 사실 확인과 사람의 최종 렌더 승인·발행 허가는 계속 적용한다. [운영과 대본 진단](../TREND_TOPICS_YOUTUBE.md#승인-후-출처대본-자동-준비-2026-12-15)

## 결과

- 소유자는 매일 아침 휴대폰으로 오늘의 주제 10개를 보고 1~3개를 누른다. 그 뒤는 지금의 생성·검수·승인·예약 흐름이다.
- 무료·키 없는 소스(Trends RSS, 위키, Wikidata, 캘린더)만으로 인박스가 동작한다. 무료 키 2개(YouTube Data API, Naver DataLab)를 만들면 검증 신호가 붙는다. 유료 소스는 없다.
- 외부 트렌드 텍스트는 사람 화면의 근거로만 쓰이고 모델 프롬프트에 들어가지 않는다. 모델 입력은 라벨·카테고리·CC0 설명·형식뿐이다.
- 실제 매일 생산은 새 형식(`WHAT_IF/NARRATED_EXPLAINER`)에 달려 있다. 그전까지 이 단계는 주제 기록·학습 데이터만 만든다. (2026-12-14: 형식이 로컬 구현돼 승인 → claim → 영상까지 실기 2편이 돌았다. 다만 claim마다 사람이 출처 발췌를 붙여야 한다.)
- 위험: Trends RSS가 문서화되지 않은 피드라는 점, 위키 신호가 인물·사극에 치우친다는 점(주제 다양성은 캘린더와 YouTube 검증으로 보완), 로컬 9B의 역사 사실 오류(사람 사실 확인으로 막음), 게이트 누수·과잉 차단(허용 목록 기본 + 사람 승인).

## 소유자 결정 (2026-12-13)

1. **주제 승인 단계: A(주제 승인 + 최종 승인).** 주제 인박스의 각도 승인이 시안 선택을 대신하고, 최종 렌더 승인과 발행 허가는 그대로 사람이 한다. 게시 30편 뒤 `DIRECT` + 허용 카테고리 + 점수 상위 1건의 "주제 자동 승인" 옵션을 다시 검토한다(그때까지 자동 승인 없음).
5. **새 형식 `ENTERTAINMENT × WHAT_IF(NARRATED_EXPLAINER)`를 연다.** 키프레임 기본은 로컬 FLUX, 수동 Flow 업로드는 품질이 부족한 카테고리에서만(§8). 구현은 별도 작업자(TT-09).
8. **채널: 정보·상식 전용 채널 1개.** 카테고리 가중치는 §6 표(`topic-weights/1`)를 쓴다.

## 열린 결정 (소유자)

답이 오기 전까지 괄호 안의 권장값을 시작 가정으로 설계·구현한다.

2. **YouTube Data API 키 (소유자 작업)**: 트렌드 전용 Google Cloud 프로젝트를 만들고 YouTube Data API v3를 켠 뒤 API 키(HTTP 리퍼러가 아니라 서버 IP 제한)를 발급한다. 무료. 시작 가정: 키 없음 → `YOUTUBE_DATA` 소스 `DISABLED`, 검증 신호 null.
3. **Naver DataLab 키 (소유자 작업)**: NAVER API HUB에서 애플리케이션 등록 → 데이터랩(검색어 트렌드) 선택 → 클라이언트 ID·시크릿. 콘솔에서 한도·단가·약관을 확인한 뒤 켠다. 시작 가정: 키 없음 → `NAVER_DATALAB` `DISABLED`. 종량제 단가가 0이 아니면 켜기 전에 다시 묻는다.
4. **Google Trends API 알파 신청 (소유자 작업)**: 무료, 선정 보장 없음. 시작 가정: 신청 전, RSS만 사용.
6. **허용 카테고리와 ABSTRACTED 경로**: 시작 가정: §5의 초기 목록을 쓰고, 실존 인물·브랜드·작품에서 나온 "주제만" 경로는 OWNER 승인일 때만 허용.
7. **하루 수량**: 시작 가정: 인박스 10개, 승인 상한 3, 생성 상한 2. Mac 실측 뒤 조정. (소유자 결정 2026-12-14: 키프레임·클립 작업을 하나도 시작하지 않고 실패·막힘으로 끝난 claim은 생성 상한에 세지 않는다.)
9. **제외 소스**: 시작 가정: X, Reddit, Instagram 해시태그, 언론사 RSS 제외 유지.
