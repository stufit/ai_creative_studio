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
