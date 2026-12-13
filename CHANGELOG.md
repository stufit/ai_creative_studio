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
