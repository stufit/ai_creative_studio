# 트렌드 주제 인박스

[ADR-0014](adr/0014-trend-topic-discovery.md)(PR #6)의 구현 기록이다. YouTube 단일 소스의 첫 실측은 아래에 보존했다.

후속 [인기 쇼츠 분석실과 근거 사전검사](SHORTS_ANALYSIS_AND_DIRECTION.md)는 이 수집 경로를 입력으로 참조한다. 분석실 기획안은 기존 인박스 안전·권리 게이트를 타며, 질문별 근거 사전검사는 제안 상태다. 아래 차트·할당량 수치는 당시의 수집 설정과 실측 기록이다.

## 한국어 위키백과·Google Trends 한국 추가 (2026-12-14)

- 공통 수집은 워커의 BullMQ 일일 작업, `scripts/trend-collect.mts`, OWNER 전용 `POST /v1/trend-sources/collect`에서 실행한다. `ACS_TREND_COLLECT=on`이 스케줄을 켜고 기본 시각은 09:45 KST다. YouTube 키가 없으면 공개 소스 두 개만 수집한다. 이전 `POST /v1/trend-sources/youtube/collect`는 YouTube 단독 수집이다. 각 제공자의 호출 결과·건수·오류 코드는 `trend_runs`와 `GET /v1/trend-sources`에 따로 기록한다.
- **한국어 위키백과**는 Wikimedia Pageviews의 `top/ko.wikipedia/all-access`를 식별 가능한 User-Agent로 순차 호출한다. 조회수는 전 세계에서 발생한 한국어 위키백과 문서 조회다(`GLOBAL`, `ko`, `PAGEVIEWS`). UTC 기준 전일(D−1)과 그 전날(D−2)을 비교한다. D−1 응답이 404 또는 빈 데이터이면 D−2를 저장하고 `DATA_DELAYED`와 속도 미확인을 표시한다. 별도 30분 재시도 큐는 아직 없다. 직전 순위에 없는 문서는 직전 표본이 1,000건일 때만 최저 조회수로 변화율 하한을 구한다. 더 짧은 응답에서는 속도를 비워 둔다. 비문서 네임스페이스, 동음이의 표지를 가진 문서, 대문·방송사·포털 등 고정 잡음 목록을 제외한다. [Wikimedia Pageviews](https://doc.wikimedia.org/generated-data-platform/aqs/analytics-api/reference/page-views.html) · [접근 정책과 CC0](https://doc.wikimedia.org/generated-data-platform/aqs/analytics-api/documentation/access-policy.html)
- **Google Trends 한국**은 Trending Now의 `geo=KR` RSS를 쓴다. 검색어와 시작 시각, `ht:approx_traffic`의 버킷 하한(`APPROX_SEARCHES`), 관련 기사 제목·HTTPS 링크를 최대 3개 저장한다. 검색어는 언어 미지정이며, 피드가 반환한 타임존으로 시각을 읽는다. 시작한 지 24시간 이상 지난 항목과 미래 날짜는 제외하고, 같은 검색어는 최근 항목으로 묶는다. 같은 시작 시각의 이전 시 버킷과 비교할 수 있을 때만 등급 변화를 계산한다. RSS 단독 후보는 시작 시각부터 24시간까지 유효하다. RSS 전용 SLA와 고정 스키마 계약은 확인되지 않았다. [Google Trends Trending Now 도움말](https://support.google.com/trends/answer/3076011?hl=ko)
- 공개 소스 관측은 위키 UTC 날짜와 RSS KST 시 버킷별로 중복 저장하지 않는다. 세 제공자 모두 API 호스트·HTTPS 제한, 리디렉트 거부, 20초 제한, 10MiB 응답 상한을 적용한다. XML DTD는 거부한다. 서버는 위키 문서 본문과 RSS 기사를 열지 않는다. 관측과 후보 근거는 30일, 표시용 제목·채널명과 RSS 기사 목록은 7일 보존한다.
- 공개 소스끼리는 전체 제목의 NFKC·대소문자·공백/밑줄 정규화가 같을 때 병합한다. YouTube와는 공개 제목이 단일 단어이고 기존 단일 키워드 클러스터와 정확히 같을 때 연결한다. 문서 괄호 구분을 보존한다. 병합한 후보에는 서로 다른 발견 소스가 두 개 이상일 때 교차 소스 점수 1을 주고 관측을 연결한다. Wikidata·유사도 기반 병합은 후속이다.
- `topic-weights/1`의 가중치를 적용한다. YouTube는 기존 조회수·시간당 조회수 변환을 쓰고, 위키는 `log10(1+조회수)/4.5`, RSS는 `log10(1+10×검색량 하한)/4.5`로 각각 변환한다. 공개 소스 속도는 `log2(전회 대비 배율)/3`이다. 항목마다 0~1로 제한한 값 중 가장 큰 값을 사용하고, 원본 단위를 각각 저장한다. 결측은 null이다.
- `topic-gate/multi-1`은 기존 거부 어휘·차단 목록·허용 카테고리를 쓰고, 공개 제목에서 이름·작품·동음이의 구분을 해소할 수 없으면 보류한다. 소스별 게이트를 통과한 강한 신호가 다른 소스의 거부 판정을 덮을 수 없다. 로컬 각도의 게이트 2, 사람의 승인, 하루 승인 3건과 생성 2건 상한을 적용한다.
- 웹 카드의 **발견 출처**에서 제공자·원본 단위·관련 링크를 확인한다. 승인 시 발견 URL은 `discoverySources`에 고정한다. 제작 요청은 사람이 별도로 입력한 문서·기사와 비트별 발췌를 검증하고, 트렌드 지표 페이지 URL은 사실 발췌 출처로 거부한다. 위키 문서 자체나 관련 기사도 발췌 입력과 검증을 거쳐야 한다.

### 공개 소스 실측

2026-12-14 22:21 KST, PostgreSQL `55468`, API `44768`, 웹 `32768`의 별도 시험 스택에서 OWNER 공통 수집을 실행했다. 위키 12월 13일 UTC 차트는 988개 항목을 반환했고 20개를 제외했다. 전일 비교용 12월 12일 UTC 차트도 200 응답을 받았으며 996건이어서 순위권 밖 문서의 속도는 비워 뒀다. 같은 시험 스택의 별도 워크스페이스에서 키 없이 CLI를 실행했을 때도 위키 968건·RSS 10건·통과 11건을 확인했다.

| 발견 소스 | 저장 관측 | 통과 | 보류 | 거부 | 잡음 |
| --- | ---: | ---: | ---: | ---: | ---: |
| 한국어 위키백과 | 968 | 11 | 805 | 135 | 17 |
| Google Trends 한국 | 10 | 0 | 8 | 2 | 0 |

- 상위 카드는 신라(42.8), 고구려(42.1), 고려(40.7), 영어(37.5), 백제(36.7), 한글(36.2), 이순신(36.1), 크리스마스(35.5), 동지(33.3), 조선(33.0)이었다. 브라우저에서 `오늘`의 신라 카드 위키 링크·일별 조회(424회), `보류`의 토스트 카드 Google 검색량 등급(200+)·Google 링크·기사 링크 3개를 펼쳐 확인했다. Google의 도심·토스트는 동물 밖 관심 신호이며 이 실행에서는 보류였다.
- 합성 응답으로 세 출처 중복 병합, 단위별 점수, 만료·비문서 처리, 피드 형식 오류, 위키 지연, 키 없음, 부분 장애, 기존 YouTube·승인·발췌 흐름을 검증했다. 공개 소스 실측에는 YouTube 키를 넣지 않았고, 각도 생성과 영상 렌더는 실행 범위에서 제외했다. 실응답·DB·브라우저 기록은 시험 스택에서만 사용했다.

## YouTube 단일 소스 초기 구현

### 흐름

1. **수집** (`apps/api/src/platform/topics/youtube.ts`, `collect.ts`)
   - `videos.list chart=mostPopular regionCode=KR`: 전체 차트 1회와 카테고리 차트 11개(1, 2, 15, 17, 20, 22, 23, 24, 25, 26, 28), 차트당 최대 50개. 19·27은 KR에서 404라 뺐다.
   - 후보 검증: `search.list`(publishedAfter 7일, 짧은 길이 필터, 조회수순, safeSearch strict, 25건) 다음에 `videos.list`로 통계를 가져온다.
   - 제목, 채널, 카테고리, 조회수, 게시 시각, 시간당 조회수(속도 대용치)를 KST 시 버킷별 `trend_observations`에 저장한다.
   - 호출 전에 예산을 확인하고, 실패한 호출도 단위를 센다. 실행마다 `trend_runs.units_spent`와 `calls_json`에 남긴다.
   - 일일 예산은 2,024 units이고 태평양 시간 날짜 기준이다. 검증 검색은 실행당 최대 15회(1,500 units)다.
   - 호스트는 허용 목록, 리디렉트 거부, 20초 타임아웃, 10MB 상한을 둔다. API 키는 오류와 로그에 들어가지 않는다.
2. **정규화·클러스터** (`cluster.ts`)
   - 결정적 방식이다. 제목만 쓰고, NFKC 소문자로 바꾸고, 자모·괄호·해시를 지우고, 조사를 떼고, 동의어를 정규화한다.
   - 키워드는 채널 2곳 이상에 나와야 남는다. 허용 카테고리 단어는 예외다. 전체 영상의 15%를 넘는 키워드는 버린다.
   - Jaccard ≥ 0.5 또는 포함도 ≥ 0.67이면 클러스터를 합친다. 클러스터 키는 키워드 해시다.
3. **게이트 1** (`gates.ts`, `policy.ts` `topic-gate/yt-1`)
   - 기본은 허용 목록이다. 거부 어휘 9개 코드와 차트 기반 코드(음악·게임 차트는 COPYRIGHTED_MEDIA 확정, 인물·블로그 차트는 REAL_PERSON, 뉴스는 NEWS_SOURCE)를 본다.
   - 추상화 어휘(작품·인물·브랜드), 차단 목록, 카테고리 판정도 본다. 카테고리는 라벨 키워드가 허용 어휘와 맞아야만 정한다.
   - 결과는 PASS(DIRECT), ABSTRACT_ONLY(ABSTRACTED), HOLD(UNCLASSIFIED), REJECTED, NOISE 가운데 하나다.
   - 허용 단어가 아닌 키워드와 구성 영상의 채널명은 금지어가 된다.
4. **점수** (`score.ts`, `topic-weights/1`)
   - `100×(0.25 속도 + 0.15 강도 + 0.10 교차소스 + 0.20 형식적합 + 0.20 쇼츠적합 + 0.10 신선도) − 40×위험`
   - 소스가 하나라서 교차소스는 0이다. 형식적합은 소유자가 정한 카테고리 가중치다. 모르는 값은 0으로 채우지 않고 비워 둔다.
5. **각도** (`angles.ts`)
   - 로컬 Qwen3.5 9B(MLX 러너, 네트워크 차단)를 쓴다. 입력은 구조화된 필드(라벨 키워드, 카테고리, 금지어)뿐이다. 채널명이나 검수 모델 자유 텍스트는 넣지 않는다.
   - 출력은 고정 JSON 스키마를 엄격하게 파싱한다. 제목, 훅, 비트 힌트 5개, 쇼츠 적합 enum이다. 비트의 목적은 형식 골격이 정한다.
   - 각도는 게이트 2(거부 어휘, 금지어, 차단 목록)를 거친다. 실패하면 REJECTED_BY_CHECK가 되고 코드만 남는다.
   - 병합 제안은 아직 모델에 맡기지 않았다(후속 작업).
6. **인박스와 결정** (`topics.service.ts`, `topics.controller.ts`, 웹 `/topics`)
   - 오늘 후보 10개를 근거 링크, 카테고리, 점수 내역, 경로 배지(DIRECT / 주제만), 각도와 함께 보여 준다.
   - 탭: 오늘 / 보류 / 거부(사유 코드별 개수) / 지난 후보.
   - 승인·제외·차단 결정은 `topic_decisions`에 남고, 트리거가 UPDATE·DELETE를 막는다. 제외는 사유 코드가 필요하다. 차단은 OWNER만 할 수 있다.
   - ABSTRACTED 승인은 OWNER와 `confirmAbstract`가 있어야 한다. 하루 승인 3건 상한이 있다. HOLD 후보는 OWNER가 카테고리를 지정해 풀 수 있다.
7. **브리프와 인계** (`brief.ts`)
   - 승인하면 `topic-brief/v1` 브리프를 `topic_briefs`에 고정한다. 내용은 각도, 훅, 비트, 금지어, 근거 링크, 사실 확인 필요 여부, AI 고지이고 sha256 해시를 함께 저장한다.
   - 소비자는 `ENTERTAINMENT/WHAT_IF/NARRATED_EXPLAINER`이다.

## 인계: 승인 → 출처 → 설명형 프로젝트 (2026-12-14, feat-narrated-explainer 병합)

아래 수동 claim은 초기 구현이자 현재의 수동 경로다. 로컬 모델이 설정된 자동 준비는 다음 절을 참고한다.

- 승인된 브리프는 `handoff_state = READY_FOR_FORMAT`로 저장된다(형식이 열려 있으면. 아니면 이전처럼 `WAITING_FORMAT`).
- `POST /v1/topic-briefs/:id/claim`(OPERATORS)이 입구다(`apps/api/src/platform/topics/claim.ts`). 본문은 제목, 훅 질문, 주인공 동물 `{ko, en}`, 비트 6–9개, 출처 `{url, title, excerpt}`다. 인박스 브리프의 각도·금지어·분류는 그대로 쓰고, 사람이 각 비트의 주장과 그 주장을 담은 출처 원문 발췌를 붙인다. YouTube 영상 링크는 사실 출처로 쓰지 않는다.
- 하루 생성 상한은 기본 2편이다(시험 스택만 `ACS_TOPIC_DAILY_GENERATIONS`로 바꾼다). 오늘(KST) 소비된 브리프를 세는데, 프로젝트가 키프레임·클립 작업(`IMAGE_GENERATE`, `IMAGE_EDIT`, `IMAGE_TO_VIDEO`, `MOTION_TRANSFER`)을 하나도 시작하지 않고 `FAILED`나 `BLOCKED_*`로 멈췄으면 세지 않는다(소유자 결정 2026-12-14, `countsTowardCap`). 대본·판정·TTS·STT만 돈 실패는 매체 생성이 아니다. 진행 중이거나 취소된 프로젝트, 그림·클립 작업에 들어간 프로젝트, 읽을 수 없는 프로젝트는 센다. 막힌 프로젝트를 재개해 매체까지 가면 다음 claim부터 다시 센다.
- claim은 하루 생성 상한, 계약 스키마와 설명형 브리프 검사(`briefIssues`, 결정적 출처 게이트 포함)를 한 번에 돌리고, 문제가 하나라도 있으면 422 `FACT_SOURCES_INSUFFICIENT`(또는 `BRIEF_INVALID`)와 이슈 목록을 돌려준다. 이때 프로젝트를 만들지 않고 브리프는 `READY_FOR_FORMAT`에 남는다.
- 통과하면 `ENTERTAINMENT/WHAT_IF/ANIMATION_2D/LOCAL_ONLY` 프로젝트를 만들고 시안을 고른 뒤 브리프를 `CONSUMED`와 `project_id`로 표시한다. 브리프에는 `inboxBriefId`·`inboxBriefHash`가 들어간다.
- 엔진은 대본 전에 주장 판정 모델로 각 주장이 발췌에 있는지 다시 본다. SUPPORTED가 아니면 `BLOCKED_POLICY FACT_REVIEW_REQUIRED`로 멈춘다. 자세한 검사는 [장면 품질](SCENE_QUALITY.md)의 "설명형 사실·문장·종 검사"다.
- 웹 `/topics`: 승인한 카드에 "출처 붙여 설명형으로 제작" 버튼(시트, JSON 붙여넣기 가능), 소비된 카드에는 제작 보드 링크.

### 승인 후 출처·대본 자동 준비 (2026-12-15)

- Mac API에 기존 `ACS_TOPIC_ANGLE_PYTHON`과 `ACS_TOPIC_ANGLE_MODEL_DIR`을 설정하면 `POST /v1/topics/:id/approve`가 승인·브리프 해시를 커밋하고 자동 준비를 호출한다. `ACS_TOPIC_AUTO_SCRIPT=off` 또는 mock 환경에서는 수동 claim을 사용한다. 로컬 생성은 기존 네트워크 차단 러너와 호스트 GPU 잠금을 쓴다. 승인 응답은 준비 결과까지 기다리며, 준비 중 프로세스가 중단되거나 보류되면 `POST /v1/topic-briefs/:id/prepare`로 재시도할 수 있다.
- 첫 버전은 승인한 DIRECT 주제 라벨과 정규화 후 제목이 일치하는 한국어 위키백과 문서 서두를 [MediaWiki Action API](https://www.mediawiki.org/wiki/API:Get_the_contents_of_a_page/en)로 읽는다. 발견 링크는 조회에 사용하지 않는다. 조회에는 고정 HTTPS 호스트, 공용 시간·응답 크기 제한, 리디렉션 거부와 [Wikimedia User-Agent 정책](https://www.mediawiki.org/wiki/Wikimedia_APIs/Access_policy)을 적용한다. 동음이의·리디렉션·주제 불일치·응답 오류·발췌 부족은 보류한다. ABSTRACTED는 승인된 일반 주제에 출처를 직접 붙이는 경로로 간다.
- 로컬 모델은 승인 질문의 이유나 과정과 관찰할 결과를 연결하는 결말을 먼저 고르고, 그 결말을 설명하는 앞 요점 네 개를 고른다. 각 요점은 원문 문장 번호를 최대 두 개 참조한다. 서버는 발췌를 원문에서 확인해 제공자·문서 제목·고정 판본 URL·판 번호·조회 시각을 저장한다. 프로젝트를 만들기 전에 승인 각도에 맞는지와 각 요점이 지정한 발췌로 뒷받침되는지를 별도의 열거형 판정으로 확인한다. 오류 유형에 따른 고정 지시와 동일한 발췌로 한 번 더 제안한다. 단위 표기, 인용 누락, 인용에 없는 숫자나 주장을 구분하고 결말의 단위 오류와 인용 부족을 함께 판정할 수 있으면 두 지시를 같이 보낸다. 대사를 고치거나 발췌 번호를 채워 넣는 처리는 하지 않는다. 실패가 남으면 인박스에 보류하고, 통과하면 엔진에서 주장·대사·전개와 20~30초 스토리보드를 검증한다.
- 자동 준비와 수동 claim은 워크스페이스 단위 PostgreSQL 잠금에서 하루 한도와 브리프 소비를 확인한다. 프로젝트·선택 시안·실행 키·outbox·브리프 소비를 함께 커밋하며 승인 해시와 매체 전 실패 예외를 적용한다. 준비가 보류되면 인박스의 사유 코드 옆에서 수동 claim으로 복구할 수 있다. 프로젝트 단계에서 멈추면 제작 보드에서 원인을 확인하고 수동 브리프 작성 경로를 쓸 수 있다.
- 격리 DB·포트에서 웹 승인만 검증하려면 `scripts/explainer-flow.mjs --auto --inbox <라벨> --angle <각도>`를 사용한다. 출처 누락은 `--hold SOURCES_INSUFFICIENT`로 확인한다. 일반 제작 워커가 없는 격리 스택에서 `node --import tsx scripts/topic-script-check.mts <projectId>`에 로컬 SCRIPT 프로필을 연결하면 기존 DAG의 스토리보드까지 실행하고 출처와 판정 JSON을 출력한다. 진단에서는 오디오·영상 작업을 실행하지 않는다.

### 초기 스케줄

- 워커 `apps/worker/src/trend-job.ts`: BullMQ 큐 `acs-trend-collect`, 반복 작업 `trend-collect-daily`.
- 기본은 꺼져 있다. `ACS_TREND_COLLECT=on`일 때만 등록하고, 꺼져 있으면 기존 스케줄을 지운다.
- 주기는 `ACS_TREND_COLLECT_CRON`으로 바꾼다. 기본값 `45 9 * * *`이고 Asia/Seoul 기준이다. 대상은 `ACS_TREND_WORKSPACE_IDS`로 정한다.
- 키는 `ACS_YOUTUBE_TREND_API_KEY`에서 읽는다. 각도 생성은 `ACS_TOPIC_ANGLE_PYTHON`과 `ACS_TOPIC_ANGLE_MODEL_DIR`이 있을 때만 붙는다.
- 수동 실행: `scripts/trend-collect.mts --workspace <id> [--angles] [--max-validations N] [--report <저장소 밖 경로>]`, 또는 웹의 OWNER 전용 `POST /v1/trend-sources/youtube/collect`.
- 보존 기간: 관측과 후보 근거는 30일 뒤 삭제하고, 제목·채널명은 7일 뒤 지운다.

### YouTube 단독 실측 (2026-12-14 KST, 태평양 날짜 2026-12-13)

사용한 할당량은 1,553 units로 예산 2,024 안이다.

| 실행 | units |
| --- | --- |
| 키 확인 | 8 |
| 수집만 한 실행(튜닝 전) | 15 |
| 전체 실행(검증 검색 15회) | 1,530 |

전체 실행은 영상 600개, 클러스터 353개를 만들었다.

| 게이트 결과 | 개수 |
| --- | --- |
| REJECTED | 304 |
| HOLD | 28 |
| PASS | 8 |
| ABSTRACT_ONLY | 13 |

사용할 수 있는 후보는 21개다(직접 8개).

거부 사유 코드별 개수는 다음과 같다. 후보 하나에 코드가 여러 개 붙을 수 있다.

| 코드 | 개수 |
| --- | --- |
| COPYRIGHTED_MEDIA | 218 |
| REAL_PERSON | 88 |
| UNCLASSIFIED (HOLD) | 28 |
| NEWS_SOURCE | 23 |
| LIVE_EVENT_FOOTAGE | 10 |
| POLITICS_ELECTION | 10 |
| REAL_PERSON_PRIVATE_LIFE | 8 |
| BRAND_IP | 7 |
| DEFAMATION_RISK | 6 |
| TRAGEDY_DISASTER | 5 |
| MEDICAL_CLAIM | 1 |

상위 10개는 다음과 같다. 각도는 로컬 Qwen이 만들었고 10개에 138초가 걸렸다.

| # | 라벨 | 점수 | 경로 | 첫 각도 |
| --- | --- | --- | --- | --- |
| 1 | 고양이 | 86.9 | DIRECT | 고양이, 이렇게 숨 쉬나요? |
| 2 | 동물 | 86.2 | DIRECT | 생존을 위해 자르는 귀와 꼬리 (사실관계 의심) |
| 3 | 호랑이 | 83.7 | DIRECT | 호랑이, 사실은 귀신인가? |
| 4 | 나무 · 판다 | 83.3 | DIRECT | 판다의 검은 눈 패드는 왜? |
| 5 | 상어 | 82.9 | DIRECT | 상어가 정말로 육식을 하는가? |
| 6 | 물고기 | 76.4 | ABSTRACTED | 물고기는 잠을 잘까? |
| 7 | 펭귄 | 76.3 | ABSTRACTED | 펭귄, 왜 귀엽지? |
| 8 | 컴퓨터 | 71.8 | DIRECT | 컴퓨터는 생각할까? |
| 9 | 새끼 | 66.7 | DIRECT | (각도 JSON 실패, ANGLES_PENDING) |
| 10 | 강아지 | 66.6 | DIRECT | (각도 JSON 실패, ANGLES_PENDING) |

각도 하나는 게이트 2에서 TRAGEDY_DISASTER로 걸렸다.

### YouTube만으로 얻을 수 있는 것

- 하루 쓸 만한 후보는 약 20개이고, 그중 바로 쓸 수 있는 DIRECT는 8개 안팎이다. 하루 인박스 10개는 채우지만 다양성이 없다. 거의 전부 동물(NATURE_ANIMAL)이다.
- 2025-07 이후 KR 전체 인기 차트는 음악과 게임이 대부분이다. 이번 실행에서도 50개 중 47개였고 게이트 1에서 거의 다 거부된다.
- HISTORY, SCIENCE, LANGUAGE, HERITAGE_PLACE 같은 정보 카테고리는 인기 차트에 거의 나오지 않는다. 인물·방송 클립이 대부분이다.
- 각도 품질은 보통이고 사실이 틀린 것도 있다. 사람의 사실 확인이 꼭 필요하다.

## ADR-0014 초기 작업 상태 (YouTube 단독 실측 시점)

번호는 [IMPLEMENTATION_TASKS](IMPLEMENTATION_TASKS.md#트렌드-주제-발굴-2026-12-13-adr-0014)의 TT 표를 따른다.

| 작업 | 상태 | 비고 |
| --- | --- | --- |
| TT-01 데이터 모델 | 부분 | `trend_sources` 대신 `trend_runs`를 쓴다. `concept_drafts`·`projects` FK는 아직 없다. |
| TT-02~04 다른 소스 | 안 함 | YouTube만 한다. |
| TT-05 게이트 | 부분 | 어휘와 차트 기반이다. 엔티티 검사가 없어 인물 이름은 차트·어휘로만 거른다. 정책 버전 재판정 없음. |
| TT-06 클러스터·점수 | 부분 | 결정적 클러스터만 있다. 교차소스는 0이고, 전날 대비 속도·novelty는 없다. |
| TT-07 각도 생성 | 부분 | 인라인 로컬 러너를 쓴다. `remote_jobs` TOPIC_ANGLE이 아니다. |
| TT-08 검증 어댑터 | 부분 | YouTube만. Naver DataLab 없음. |
| TT-09 설명형 형식 | 완료(로컬) | claim이 출처 게이트를 거쳐 설명형 프로젝트를 만든다. 수동 업로드 경로는 없다. |
| TT-10 브리프 | 완료(로컬) | claim에서 프로젝트를 만들고 브리프 ID·해시를 프로젝트 브리프에 남긴다. |
| TT-11 승인 API | 부분 | 승인(브리프 고정)과 claim(프로젝트 생성)으로 나뉜다. 48시간 만료는 없다. |
| TT-13 인박스 웹 | 부분 | 설정 화면, 정책 재판정 버튼, 알림은 없다. |
| TT-14 사실 확인 | 완료(로컬) | 검수 화면 "사실 확인" 체크, 없으면 409. |
| 스케줄(TT 표 밖) | 부분 | BullMQ 반복 작업이 기본으로 꺼져 있다. 실제 Redis에서는 돌려 보지 않았다. |

## 후속 작업

- 시즌 캘린더와 Naver DataLab 검증 소스를 검토한다.
- 인물·작품 판정을 위한 엔티티 게이트(Wikidata)를 만든다.
- 정책 버전이 바뀌면 READY 후보를 다시 판정한다. 모델 병합 제안도 붙인다.
- YouTube 검증은 게시 후 시간당 조회수 대용치를 쓰므로 실제 조회 변화율은 후속이다.
- 각도 품질을 높이고 사실 확인 흐름을 만든다. 카테고리 가중치와 차단 목록 설정 화면을 만든다.
- 운영 설정은 `ACS_STORE=prisma`, `ACS_TREND_COLLECT=on`, 워크스페이스 ID를 사용한다. YouTube 키는 선택이다.
