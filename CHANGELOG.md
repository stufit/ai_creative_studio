# 트렌드 인박스 → 설명형 쇼츠 연결, 사실·문장·종 검사 (2026-12-14)

- 승인된 인박스 브리프를 `POST /v1/topic-briefs/:id/claim`으로 설명형(`ENTERTAINMENT/WHAT_IF/NARRATED_EXPLAINER`) 프로젝트로 만든다. 사람이 비트별 주장과 출처 원문 발췌를 붙이고, 결정적 출처 게이트(수·최상급·주인공 이름이 발췌에 있는지)를 통과하지 못하면 422 `FACT_SOURCES_INSUFFICIENT`로 아무것도 만들지 않는다. 웹 `/topics`에 "출처 붙여 설명형으로 제작" 시트를 추가했다. 자세한 내용은 [트렌드 주제 인박스](docs/TREND_TOPICS_YOUTUBE.md).
- 대본 전 주장 판정(`qwen35.9b.mlx.judge`, 온도 0, 열거값)이 각 주장을 발췌와 대조하고, SUPPORTED가 아니면 `BLOCKED_POLICY FACT_REVIEW_REQUIRED`로 사람 검토에 넘긴다. 채운 대사도 사실·문법 열거값으로 다시 보고 실패 비트만 고정 수정 문장으로 1회 재시도한다. 한국어 결정적 규칙(고유어 단위 앞 한자어 수, 받침과 조사, 어절 반복)을 더했다.
- 주인공 동물 `subject {ko, en}`를 그림 프롬프트에 넣고, 키프레임·클립을 Qwen 3.5 9B 비전으로 종 일치 검사(`SUBJECT_MISMATCH`)한다. 자세한 내용은 [장면 품질](docs/SCENE_QUALITY.md)의 "설명형 사실·문장·종 검사".
- 검수 화면에 줄별 주장·대사·문법·동물 확인 칩과 출처 발췌, 사실 게이트 체크리스트를 추가했다.
- 실기: 오늘의 인박스에서 고양이 각도를 승인하고 위키백과 발췌 5개로 claim해 3,931초 만에 REVIEW_REQUIRED, 검수 화면 재생까지 갔다. 호랑이(대사 판정 응답 형식)와 판다(힌트 음절 초과)는 매체 생성 전에 멈췄다. 하루 생성 상한은 시험 스택에서만 `ACS_TOPIC_DAILY_GENERATIONS`로 바꿀 수 있다(기본 2).
- 하루 생성 상한에서 키프레임·클립 작업 전에 실패하거나 막힌 claim은 빼고 센다(소유자 결정 2026-12-14).
- 설명형 문체·장면: 대사를 힌트 복사 대신 자기 말로 다시 쓰게 했다(`NARRATION_COPIES_HINT`, 출처 게이트 유지). 비트마다 엔진이 숏(구도·카메라 움직임)을 정하고 장소 없음·반복 숏을 소프트 코드로 1회 고친다. 훅 질문은 자막으로 한 번만 보이고, 숫자와 단위는 붙여 쓴다.
- 실기(상어, 새 격리 DB·포트, 분리 실행 스택): 4,068초 만에 REVIEW_REQUIRED, 모든 게이트 첫 통과. 9B 대사 판정은 넓어진 주장·어색한 표현을 못 잡는다(실제 줄 11개 측정 8/11, 엄격한 프롬프트도 같음). 이 부분은 사람 검수 몫으로 남긴다.

# 트렌드 주제 인박스: YouTube 첫 단계 (2026-12-14)

- ADR-0014의 가장 작은 조각을 YouTube Data API v3 단일 소스로 구현했다. 인기 차트(KR, 전체·카테고리 11개)와 search.list 검증, 결정적 클러스터, 게이트 1·2(`topic-gate/yt-1`), 점수(`topic-weights/1`), 로컬 Qwen 각도 생성을 붙였다. 할당량은 호출마다 세고 일일 2,024 units 예산 안에서 멈춘다. 자세한 내용은 [트렌드 주제 인박스](docs/TREND_TOPICS_YOUTUBE.md).
- 테이블: `trend_runs`, `trend_observations`, `topic_candidates`, `topic_candidate_members`, `topic_angles`, `topic_decisions`(불변 트리거), `topic_blocklist`, `topic_briefs`(본문·해시 고정 트리거). API는 `/v1/topics`, `/v1/topic-briefs`, `/v1/trend-sources`, 웹은 `/topics`(W17) 주제 인박스다.
- 승인하면 `topic-brief/v1` 브리프를 고정하고 NARRATED_EXPLAINER 인계 기록을 `WAITING_FORMAT`으로 남긴다. 형식이 develop에 없어 claim은 `FORMAT_NOT_READY`를 돌려주며, 여기서 멈춘다.
- 워커에 매일 수집 BullMQ 반복 작업을 추가했다. 기본은 꺼져 있고 `ACS_TREND_COLLECT=on`과 `ACS_TREND_COLLECT_CRON`으로 켠다.
- 실제 실행 결과: 영상 600개, 클러스터 353개에서 쓸 만한 후보 21개(DIRECT 8개)가 나왔고 거의 전부 동물 주제였다. YouTube만으로는 카테고리 다양성이 부족하다.

# 설명형 쇼츠 개방 (2026-12-13)

- 실행 매트릭스에 `ENTERTAINMENT × WHAT_IF`(변형 `NARRATED_EXPLAINER`)를 연다(소유자 결정 2026-12-13, ADR-0014 결정 5, TT-09). 입력은 주제 브리프 `topic-brief/v1`(`project.input.topicBrief`, WHAT_IF에서 필수·그 외 금지, `project.schema.json` 추가형 변경)이다. 20–30초(기본 25초): 훅 질문 0–2초, 비트 4–7개, 결론, CTA "매일 상식, 팔로우하고 받아 보세요!".
- 대본은 Qwen 3.5 9B가 비트별 내레이션·그림 설명 두 칸만 채운다. 음절 상한, 주제 게이트, 브리프 금지어, 실패 비트만 고정 수정 문장으로 1회 재시도. 출처는 프롬프트에 들어가지 않고 검수 화면에만 나온다.
- 그림은 비트마다 로컬 FLUX 키프레임(704×1280, 일러스트, 제품·실존 인물·로고 없음) → LTX Q8 클립. 결정적 검사 `applevision.scenecheck`(새 프로필·런너, `parameters.forbiddenText` 추가)로 `FOREIGN_TEXT`·`MOTION_DISCONTINUITY`를 본다. 실패 클립은 프로젝트당 한 묶음 재생성 뒤에도 실패하면 키프레임 켄 번스로 대체하고 그 사실을 기록·표시한다.
- 음성 Supertonic 3 F4(속도 1.3) + Whisper CER 검사, 테이크 길이로 재배분. BGM·효과음·단어 자막·AI 생성 고지.
- 웹: 위저드 ③단계 브리프 편집기(JSON 붙여넣기), 시안 1종 고정. 검수 화면 "대사와 출처" 카드, 역사·신화 분류는 "사실 확인함" 없이 승인 불가(409 `FACT_CHECK_REQUIRED`).
- 아직 없음: 카테고리별 수동 Flow 키프레임 업로드(`keyframeSource`), 브리프 저장·ID 참조(TT-10), 트렌드 인박스 연결. ADR-0014의 "정지 키프레임 기본, LTX 1샷 이하" 초안과 달리 비트마다 LTX를 쓰고 실패 시에만 켄 번스로 대체한다(작업 지시).

# 트렌드 주제 발굴 설계 (2026-12-13)

- 소유자 결정 반영(2026-12-13): 주제 승인 + 최종 승인(게시 30편 뒤 자동 승인 재검토), `ENTERTAINMENT × WHAT_IF(NARRATED_EXPLAINER)` 개방(키프레임 기본 로컬 FLUX, 품질 부족 카테고리만 수동 Flow 업로드, 구현은 TT-09), 정보·상식 전용 채널과 카테고리 가중치 `topic-weights/1`. 키 발급(YouTube·Naver)·Trends API 알파 신청은 소유자 작업, 허용 카테고리·하루 수량·제외 소스는 권장값을 시작 가정으로 둔 열린 결정이다.
- [ADR-0014](docs/adr/0014-trend-topic-discovery.md)(제안): 데일리 쇼츠의 주제를 공식 소스에서 자동으로 고른다. 서버가 Google Trends RSS(KR)·위키 상위 문서·Wikidata·시즌 캘린더로 수집하고, 허용 카테고리 기본 안전·권리 게이트(참사·정치·일반인·사생활·의료·금융·미성년자·성인·영상/음원 재사용·명예훼손 거부, 실존 인물·브랜드는 이름 없는 일반 주제만)와 점수(속도·강도·교차 소스·형식 적합·쇼츠 적합·새로움·위험)를 거쳐 주제 인박스에 올린다. 각도 생성은 Mac 로컬 Qwen 원격 작업(`TOPIC_ANGLE`)이며 외부 기사 텍스트를 모델에 넣지 않는다.
- 소유자는 주제 인박스(W17)에서 각도를 승인하고 최종 영상을 승인한다. 승인된 주제는 `topic-brief/v1`로 고정되어 대본 단계에 들어간다. 트렌드 주제를 만들 형식으로 `ENTERTAINMENT × WHAT_IF`의 내레이션 설명형을 새로 제안했다(미개방).
- YouTube Data API·Naver DataLab은 검증 소스(무료 키 필요), X·Reddit·Instagram 해시태그·언론사 RSS는 제외. 키 없는 공식 엔드포인트로 2026-12-13 표본을 만들어 ADR에 요약했다(가져온 데이터는 커밋하지 않음). ARCH §18, 플랫폼 웹 §5.16·D12·D13, 작업 TT-01~TT-14를 추가했다. 코드 변경은 없다.

# 원격 GPU 워커 설계 (2026-12-13)

- [ADR-0013](docs/adr/0013-remote-gpu-worker.md)(제안): 웹·API·DB·큐·게시는 소유자 Oracle Cloud 서버에서, 모델 추론과 FFmpeg 렌더는 소유자 Mac에서 돌린다. Mac은 인바운드 포트 없이 아웃바운드 HTTPS로 작업을 lease한다(PostgreSQL `remote_jobs`, lease 60초, renew 20초, fencing, 멱등 키, 15분 재회수). Tailscale·WireGuard로 현재 HTTP 어댑터를 재사용하는 안은 임시 시연용으로만 남겼다.
- 산출물은 Oracle Object Storage의 산출물별 사전 서명 PUT/GET으로 주고받고, sha256을 Mac과 서버 양쪽에서 검증한다. 승인은 서버가 검증한 렌더 해시에 묶인다. 보존·lifecycle, 백업, 서버 크기, 이행 단계(R0~R5)와 작업 RW-01~RW-14를 추가했다. 코드 변경은 없다.

# v2.1 설계 개편 (2026-12-12)

- 광고·커머스와 엔터테인먼트의 동시 MVP를 유지하면서 일반 영상 LTX Distilled MLX, 모션 전이·교체 Wan Animate, 음성 Qwen3-TTS MLX를 우선 검증 대상으로 지정했다.
- 모델별 실행 backend, 원본/실행 capability, 라이선스, 대체 조건, 공개 요금 근거를 등록했다. M1 Max 실측 및 운영 승인 전까지 후보는 비활성이다.
- Native Worker HTTP·ID/상태·취소·에셋·단일 GPU 슬롯, 장면별 정책 및 광고 A2V/립싱크 DAG 설계를 추가했다. 기존 Mock이 읽는 프로젝트 예제/API·레지스트리·DAG 호환 형식은 계속 지원한다.
- M1 Max 설치·벤치마크·라이선스 게이트 및 20/30/40초 원가와 월 30/60/100/300편 용량 비교를 추가했다.

# v2.1 변경 사항 (2026-12-11)

- `project.schema.json`: `schemaVersion`은 `2.0`과 `2.1` 모두 허용(추가형 변경, 기존 2.0 요청은 그대로 유효).
- 완성 콘텐츠 길이 `durationSec` 5~60초(기존 20~40초). `script.schema.json`의 `durationMs`도 5,000~60,000. 장면당 1~10초, 최대 10장면은 유지.
- `input.audioAssetId` 추가: 허락된 음원 자산. 프로젝트 생성 시 소유권, 실행 시 권리 게이트를 거치고 승인 바인딩에 포함된다. 없으면 무음. 원본 안무 영상의 음원은 계속 제거.
- `input.productRenderMode`에 `STATIC_MOTION` 추가: 실제 제품 사진에 패닝·줌·크롭만 적용, 생성형 화면 없음.
- HYBRID 해석 확정: 클라우드 사용은 사유와 무관하게 외부 전환이며 `allowCloudFallback=true`와 관리자 승인이 필요.
- 개발 DB 기준 버전 PostgreSQL 17.
- 3~5초 벤치마크 클립은 프로젝트 계약이 아닌 별도 경로로 둔다(미구현, P1-BENCH).

# v2.0 변경 사항

- 프로젝트 목적, 제작 형식, 시각 스타일, 목표 및 실행 환경을 독립 계약으로 분리. 광고와 엔터테인먼트 동시 MVP.
- 상품·브랜드·SKU·claim·권리·캠페인·고객·구매 경로·정산 도메인 추가.
- 로컬/상용/혼합 광고 제작, 실제 제품 원본 보존 합성, UGC 가상인물/제휴 고지, 제품 정확도 하드 실패 도입.
- 제휴 공식 API 접근 미검증 시 수동 등록/정산 import를 지원하는 Commerce Adapter 설계. Shorts 클릭 경로 및 정책 확인.
- 8주 병렬 목표, 광고와 댄스 vertical slice부터 구현. 무인 자동 발행/광고비 집행 제외.
- v1.1 모델 및 가격 스냅샷 유지, 레지스트리 버전 갱신(모든 모델 disabled); 새로운 모델 성능이나 가격을 검증했다는 의미 아님.
- 프로젝트/대본 스키마 변경은 breaking change. 기존 데이터 변환 방향 제시, migration 코드는 미작성.
- 별도 광고 벤치마크/인수 계획, 정적 검증 스크립트 및 예시 추가.
