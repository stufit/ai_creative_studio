# AI Creative Studio — 콘텐츠 및 광고 제작 자동화 기술 설계서

**v2.0 | 2026-12-11 | 개발·기술 검증용**  
**대상 환경:** MacBook Pro M1 Max / 통합 메모리 64GB / SSD 2TB  
**목표:** 20~40초 세로형 콘텐츠를 제작하고, 검수 후 YouTube Shorts 및 Instagram Reels로 발행하는 자체 AI 콘텐츠·커머스 광고 제작 플랫폼.

> 핵심 결정: 로컬은 실험·저비용 제작, 상용 API는 품질 기준 및 생산 운영에 사용한다. 두 방식을 분리된 제품으로 만들지 않고 동일한 작업 계약(Provider Adapter)과 데이터 모델을 공유한다. 본 문서는 구현 설계이며, 모델 설치·생성·유료 API 호출을 실제 수행한 결과는 아니다. 가격은 공개 문서 확인값 또는 명시적 가정이며 계약·지역·시점에 따라 변한다.

> v1.1 변경 요약: Nano Banana 3, GPT-6.2 Sol/Astra, GPT Image 2.6, Kling 4.0/Flash, Wan 3.0, Gemini Omni 1.2 Flash, Seedance 2.5/Flash, Eleven v4 Turbo, Qwen4, FLUX.2 Klein 및 FLUX 3 실험 후보를 검토·등록했다. 최신 모델을 무조건 기본으로 쓰지 않는다. 변경 상세와 가격표는 `MODEL_REVIEW_2026-12-11.md`, `model-pricing.csv` 참조. 모든 실행 후보는 smoke test 전 disabled.

> v2.0 결정: 광고/커머스와 엔터테인먼트를 동일 MVP에 포함한다. 기존 모델 가격/로컬 지침은 v1.1 스냅샷으로 보존한다(이번 개편에서 전 모델 재검색하지 않음). 광고 세부 구현은 `COMMERCE_ADVERTISING_DESIGN.md`, 계약 및 검증은 README 참조. 기존 v1.1 `engine` 요청은 v2 계약과 호환되지 않는다.

> v2.1 결정(2026-12-11): 계약상 완성 콘텐츠 길이는 5~60초로 넓힌다(20~40초는 기본 제작 목표로 유지). 프로젝트 입력에 음원 자산 `audioAssetId`와 제품 표현 `STATIC_MOTION`을 추가한다. HYBRID의 클라우드 사용은 모두 관리자 승인 대상이다. 모델 비교용 3~5초 벤치마크 클립은 프로젝트가 아닌 별도 경로로 실행한다. 상세는 `CHANGELOG.md`.

## 0. 목차

1. 제품 범위와 핵심 기술 선택
2. 전체 아키텍처와 실행 모드
3. 로컬 설치 및 모델 구성
4. 로컬 모션 전이 워크플로
5. 로컬 드라마·시트콤 워크플로
6. 상용 API 기반 설계 및 등록 모델
7. 상용 모션 전이 및 스토리 제작 워크플로
8. 공통 데이터 계약 및 Provider Adapter
9. NestJS 모듈·저장소·DB 설계
10. 큐, 상태 머신, 재시도, 비용 제한
11. 영상 편집·품질 검사·관리자 승인
12. SNS 업로드 및 성과 수집
13. 비용 모델·벤치마크·합격 기준
14. 보안·권리·상용 라이선스
15. MVP 로드맵·완료 기준·운영 체크리스트
16. 공식 문서 및 확인 사항
17. 광고·커머스 설계 연결 및 이행

## 1. 제품 범위와 핵심 기술 선택

### 1.1 제품 요구사항

- **동시 MVP**: 자사 제품·고객사 광고, 쿠팡 제휴 광고, 1인 모션 및 드라마. 광고가 사업 검증 중심이며 공통 엔진을 공유한다. UGC와 미니어처도 첫 릴리스의 제한된 템플릿으로 포함한다.
- 목적(purpose): ENTERTAINMENT / OWN_PRODUCT / AFFILIATE / CLIENT_AD. 방식(format): DRAMA / COMEDY / DANCE / UGC / MINIATURE / PRODUCT_SHOWCASE / SITCOM / WHAT_IF. 스타일, 언어, 실행 모드, 목표는 독립. 지원 조합은 워크플로 컴파일러가 검증하며 미구현 조합은 명시적 BLOCKED_UNSUPPORTED.
- MVP 제품 입력: 제품 버전, SKU 옵션, 브랜드 버전, 실제 이미지, 권리, 검증 문구, 캠페인, 구매 경로. 제휴는 offer snapshot과 공식 링크, 고객 광고는 client ID 추가. 모션은 허락된 안무·캐릭터 참조 필수.
- 출력: 20~40초 9:16 MP4(1080×1920, 30fps H.264/AAC), 자막, 캡션, 썸네일, 비용 및 QA 리포트, 광고 고지, 구매 경로, immutable render manifest. 생성 해상도와 출력 해상도는 별개.
- 초기 구현 순서: 공유 인프라와 함께 자사 제품 광고/고객 광고 및 댄스 두 vertical slice를 병렬 구현. 쿠팡 계정 권한이 지연되어도 수동 상품·링크 등록과 CSV 리포트로 개발하되 실제 사용 권리가 없는 소재는 차단.
- 초기 비목표: 자동 광고비 집행, 무검수 발행, 고객 결제/셀프서비스 SaaS, 대규모 군무, 가짜 사용 후기, 무단 유명인 합성, 전체 상품 자동 수집. 멀티테넌트 키와 고객 승인 기록은 처음부터 포함.
- 첫 검증 제품 후보: 사용자가 보유한 가죽 이어폰 케이스. 실제 호환 기종/재질/재고는 증빙 확인 전 광고 문구에 쓰지 않는다. 별도 엔터테인먼트 채널 및 광고 채널은 실험 운영한다.

| MVP 제작 방식 | 지원 범위 | 우선순위 |
|---|---|---|
| PRODUCT_SHOWCASE / COMEDY / MINIATURE | 실제 제품 고정 합성 + 가상 배경/스토리 | P0 |
| DANCE | 허락된 1인 동작, 전이/교체 | P0 |
| UGC | 가상 진행자의 제품 소개, 실제 후기 금지 | P0 제한형 |
| DRAMA / SITCOM | 고정 캐릭터, 짧은 반전 | P0 제한형 |
| WHAT_IF | 일반 정보/상상형 | P1 |

광고 목적과 영상 방식은 1:1로 매핑하지 않는다. 예를 들어 CLIENT_AD × DANCE도 입력/권리/모델 검증을 통과하면 지원 가능하나 초기 자동화가 미완성인 조합은 차단한다.

### 1.2 도구 역할 구분

| 도구 | 실제 역할 | 선택 |
|---|---|---|
| Google Flow | 수동 연출·영상 제작 UI. 여러 모델을 제공하는 스튜디오 | 품질 레퍼런스 실험용 |
| Google Veo / Gemini Omni | Google 영상 생성 모델 계열 | 계정에서 지원되는 API만 연동 |
| Kling | 상용 영상 모델 및 웹 제작 서비스. Motion Control은 안무 전이 후보 | API 기준 모델 |
| ComfyUI | 노드 그래프 기반 이미지·영상 추론 서버 | 로컬 및 향후 GPU Worker |
| Ollama / MLX | Apple Silicon에서 로컬 LLM 등 실행 | 초기 Ollama, 최적화 시 MLX |
| n8n | 스케줄·HTTP·업무 흐름 자동화 | 선택, 내부 검증용 |
| NestJS + BullMQ | 제품 상태·작업·비용·권한·재처리 통제 | 핵심 |
| FFmpeg / Remotion | 기술적 영상 처리 / 템플릿 편집 | FFmpeg 필수, Remotion 선택 |

Google Flow 구독 크레딧과 Google API 과금·접근 권한은 별개로 취급한다. Flow를 Playwright로 자동 클릭하거나 모델 정책을 우회하는 방식은 제품 경로에서 제외한다. Google Developer API의 Veo 접근과 종료 여부는 최신 모델 목록·deprecation·실제 계정 호출로 검증한다. Google Cloud의 `gemini-omni-1.2-flash` 및 공개 토큰 요금이 확인되었다. Google Cloud Veo 3.1의 수명주기 문서는 2027-05-04 이후 종료 가능성을 명시한다. Developer API/Cloud/Flow의 모델 목록은 동일하지 않으므로 분리된 adapter와 계정 검증을 유지한다. [S9–S11, S27, S29, S34]

## 2. 전체 아키텍처와 실행 모드

```mermaid
flowchart TD
  UI[Next.js 관리자 UI] --> API[NestJS API]
  API --> E[Entertainment Domain]
  API --> CO[Commerce Domain / Products / Campaigns]
  E --> O
  CO --> O
  API --> DB[(PostgreSQL)]
  API --> O[Orchestrator / Outbox]
  O --> Q[(Redis / BullMQ)]
  Q --> L[Local Worker]
  Q --> C[Cloud API Worker]
  L --> OL[Ollama / MLX]
  L --> CF[ComfyUI / Metal]
  L --> AU[Local TTS]
  C --> FA[fal.ai / Kling / Wan]
  C --> GM[Gemini / OpenAI]
  C --> EL[ElevenLabs]
  L --> AS[(Artifact Store)]
  C --> AS
  AS --> R[Render Worker / FFmpeg]
  R --> V[QA / Rights / Claims / Disclosure Gate]
  V --> H[Human Approval]
  H --> P[Publish Worker]
  P --> Y[YouTube API]
  P --> I[Instagram API]
  Y --> A[Analytics]
  I --> A
  A --> DB
  CO --> CP[Commerce Adapter / Manual / Affiliate]
  CP --> A
```

### 2.1 실행 정책

| 모드 | 기획·이미지·영상·음성 | 특징 |
|---|---|---|
| LOCAL_ONLY | 로컬 모델만 | 외부 AI API 호출 금지. 미지원이면 BLOCKED 상태 |
| CLOUD_ONLY | 상용 AI API | 편집·큐·DB는 로컬 또는 서버. AI 추론 자체만 외부 |
| HYBRID | 로컬 우선 라우팅 | 클라우드 사용은 사유(로컬 실패, 로컬 모델 부재)와 무관하게 모두 외부 전환이며 `allowCloudFallback=true`와 관리자 승인이 있어야 한다 |

LOCAL_ONLY도 SNS 게시·온라인 트렌드 수집은 별도 인터넷 기능이다. 완전 오프라인 검증 시 해당 기능은 비활성화한다. 자동 외부 전환은 사용자 명시 승인(예산 및 개인정보 전송)을 받은 작업에서만 허용한다. 클라우드 모드에서도 원본 권리와 공급자 정책을 통과하지 못하면 생성하지 않는다.

### 2.2 배포 토폴로지

개발: macOS 네이티브 ComfyUI, Ollama, Python 오디오, FFmpeg. NestJS/Next.js는 네이티브 또는 Docker, DB·Redis는 Docker. Docker Desktop Linux 컨테이너에서 Apple GPU가 네이티브 Metal처럼 사용된다고 가정하지 않는다. 호스트에서 실행하는 서비스는 기본 loopback 바인딩; 컨테이너에서 연결 필요 시 제한된 호스트 접근 경로를 별도 설정하고 방화벽을 적용한다.

운영: API·DB·큐·객체 저장소를 상시 서버에 배포하고, GPU Worker만 분리한다. Mac의 절전·재부팅·외부 인터넷 상태에 실제 고객 작업이 종속되지 않게 한다. 향후 NVIDIA GPU Worker는 동일 API 계약으로 추가한다.

## 3. 로컬 설치 및 모델 구성

### 3.1 장비 제약과 설치 전 체크

64GB는 CPU/GPU 공유 메모리이지 전용 64GB VRAM이 아니다. 큰 모델의 가중치뿐 아니라 활성화, VAE, 동영상 프레임, 텍스트 인코더, macOS 메모리도 필요하다. 14B 양자화가 가능해도 실시간/일일 대량 생산은 보장되지 않는다. PyTorch MPS가 지원하지 않는 연산과 FP8, CUDA 전용 custom node가 병목이 될 수 있다. 먼저 짧은 영상으로 측정하고 실패하면 축소하거나 다른 모델로 전환한다.

```bash
uname -m                        # arm64 확인
sw_vers
system_profiler SPHardwareDataType SPDisplaysDataType
sysctl -n hw.memsize
df -h ~
# 설치되어 있지 않은 경우에만 공식 Homebrew 설치 안내를 따른다.
brew install git ffmpeg jq python@3.12
ffmpeg -version
ffprobe -version
```

Node.js는 프로젝트에 맞는 지원 LTS를 고르고 `.nvmrc`와 lockfile로 고정한다. Python 버전은 현재 ComfyUI 및 custom node 호환 목록 확인 후 선택한다(3.12는 예시). 여유 디스크 목표 300~500GB는 보수적 계획값; 실제 모델 용량, 캐시, 원본 보관 기간에 맞춰 조정한다. `Activity Monitor`의 Memory Pressure, swap 및 CPU/GPU 가동 상태를 기록한다. 메모리 제한 해제 환경 변수를 무작정 사용하지 않는다.

### 3.2 ComfyUI 설치

**권장 A: 공식 macOS Apple Silicon 데스크톱 설치** — https://www.comfy.org/download 에서 현재 지원 버전 설치, UI에 접속하여 기본 워크플로 확인. 개발 통합을 위해 실제 서버 포트·데이터 경로를 설정 화면에서 확인한다.

**대안 B: Git 기반 개발 설치** (공식 README의 최신 요구사항 우선) [S1]

```bash
mkdir -p ~/ai-shortform-runtime && cd ~/ai-shortform-runtime
git clone https://github.com/Comfy-Org/ComfyUI.git
cd ComfyUI
python3.12 -m venv .venv
source .venv/bin/activate
python -m pip install --upgrade pip
python -m pip install torch torchvision torchaudio
python -m pip install -r requirements.txt
python -c "import torch; print(torch.__version__, torch.backends.mps.is_available())"
python main.py --listen 127.0.0.1 --port 8188
```

다른 터미널에서 `curl http://127.0.0.1:8188/system_stats`와 `curl http://127.0.0.1:8188/object_info`를 확인한다. MPS false이면 네이티브 arm64/PyTorch/macOS 환경부터 확인한다. 설치 성공 커밋과 `pip freeze`는 runtime lock에 저장하고 업데이트 전 스냅샷을 남긴다. 외부 custom node는 임의 코드 실행이 가능하므로 저장소·커밋·라이선스 검토 후 설치한다.

### 3.3 로컬 모델 선택 및 단계별 설치

| 역할 | 후보 | 설치 정책 |
|---|---|---|
| 기획·시나리오 | Ollama `qwen3.5:9b` (6.6~7.6GB), `qwen4` (35B-A3B 신규) | 9B로 먼저 검증, Qwen4를 품질 후보로 비교; Qwen3 14B는 기존 기준선 [S43–S45] |
| 기본 이미지 | FLUX.2 Klein 4B | P1, 생성·편집 겸용 Apache-2.0 후보. FLUX.1 Schnell fallback [S46–S47] |
| 최신 이미지 실험 | FLUX 3 Image Klein | 별도 라이선스 및 Mac 실행 확인 전 disabled [S48–S49] |
| 이미지 편집 | FLUX.2 Klein 4B / Qwen-Image-Edit 계열 | P1, 캐릭터 참조 편집 비교. Qwen 최신 이미지 서비스와 로컬 가중치는 구분 |
| 춤·인물 교체 | Wan2.2-Animate-14B | P0, 4~8bit 양자화 후보 |
| 최신 모션 대안 | Wan Animate 2 | P0 비교, 별도 워크플로·호환성 |
| 일반 I2V | Wan2.2 TI2V 5B | P1, 실제 Mac 호환 검증 |
| 한국어 TTS | Qwen3-TTS/MLX Audio 지원 모델 | P1, 음성·라이선스 검증 |
| STT | Whisper / mlx-whisper | P1, 자막 타임코드 |
| 비디오 QA | FFprobe + 포즈/프레임 검사 | P0, VLM은 P1 |

FLUX.2 Klein 4B 템플릿에서 text encoder·diffusion model·VAE를 다운로드한다. 9B는 별도 비상업 라이선스이므로 기본 사업 경로에서 제외한다. FLUX 3 Image Klein은 공개 가중치가 있으나 Kommunity License의 자격·금지 조건(연환산 총매출 500만 USD 미만 등의 조건)을 확인해야 한다. 해당 조건만으로 SaaS 제공 권한이 보장되지 않는다. FP8/NVFP4의 CUDA 벤치마크를 Mac에 적용하지 않는다. [S46–S49]

Wan Animate 2는 별도 모델로 입력 동영상에서 직접 움직임을 전이하는 공식 ComfyUI 템플릿이 존재한다. 포즈 전처리 없는 구조이므로 우선 비교 후보에 추가한다. 이전 2.2의 배경 유지 replacement 기능과 동일하다고 가정하지 않으며, Mac 실측과 권리·라이선스 검증 전에는 운영 기본값으로 선정하지 않는다. [S2–S5]

Wan2.2 Animate 공식 템플릿의 모델 배치 예시(파일명은 설치할 템플릿에서 재확인):

```text
ComfyUI/models/
  diffusion_models/   Wan2_2-Animate-14B_fp8_e4m3fn_scaled_KJ.safetensors
                      또는 wan2.2_animate_14B_bf16.safetensors
  loras/              lightx2v_I2V_14B_480p_cfg_step_distill_rank64_bf16.safetensors
  text_encoders/      umt5_xxl_fp8_e4m3fn_scaled.safetensors
  clip_vision/        clip_vision_h.safetensors
  vae/                wan_2.1_vae.safetensors
```

주의: 공식 가이드의 CLIP 폴더 표기가 `clip_visions`인 경우도 있으나 설치본의 실제 모델 검색 경로(`/models`, `/object_info`, UI 드롭다운)를 우선한다. BF16/FP8 두 가지를 동시에 다운로드할 필요는 없다. FP8이 Apple MPS에서 직접 실행된다는 보장은 없으므로 오류 시 GGUF(Q4 계열) 또는 지원되는 dtype의 템플릿을 사용한다. GGUF는 제3자 변환 가중치와 GGUF 로더가 필요하고 공식 FP8 그래프를 파일명만 바꿔 실행할 수 없다. 공식 템플릿의 KJNodes 및 controlnet_aux, 모델 파일 다운로드 링크는 [S2] 참고. [S6]은 GGUF 실험 후보이며 상업 사용 전 변환 모델까지 출처·해시·라이선스 확인.

### 3.4 Ollama 설치 및 구조화 출력

공식 macOS 앱 https://ollama.com/download/mac 설치 후:

```bash
ollama pull qwen3.5:9b
# 신규 비교 후보: Ollama 업데이트 및 여유 메모리 확인 후
# ollama pull qwen4
ollama list
ollama run qwen3.5:9b '30초 한국어 코미디 소재 3개'
curl http://127.0.0.1:11434/api/chat -H 'Content-Type: application/json' -d '{
  "model":"qwen3.5:9b","stream":false,"keep_alive":0,
  "format":{"type":"object","properties":{"title":{"type":"string"}},"required":["title"]},
  "messages":[{"role":"user","content":"30초 코미디 제목 한 개를 JSON으로 출력"}]
}'
ollama stop qwen3.5:9b
```

실제 script JSON은 Zod로 검증한다. LLM 작업 후 `keep_alive:0` 또는 stop으로 모델 해제를 유도하고, 다음 GPU 작업에서 메모리 압력을 확인한다. Qwen4를 비롯한 대형 모델, 영상 모델, 이미지 모델을 동시에 띄우지 않는다. 최초 num_ctx 4096~8192 범위로 실험하고 digest 및 메모리 압력을 기록한다. [S7]

### 3.5 오디오 및 보조 인프라

```bash
# 프로젝트와 독립적인 네이티브 venv 예시
python3.12 -m venv ~/ai-shortform-runtime/audio-venv
source ~/ai-shortform-runtime/audio-venv/bin/activate
python -m pip install --upgrade pip
python -m pip install mlx-whisper
# TTS는 mlx-audio의 현재 지원 모델/설치 지침에 따라 추가한다.
```

한국어 TTS는 숫자·고유명사·받침·감탄사 20문장을 실제 청취해 선택한다. 모델은 배우 음성을 허락 없이 복제하지 않는다. 동물/코미디 자체 음색 또는 상업 이용 가능한 기본 보이스 사용. STT의 세부 옵션과 TTS 서버 구현은 패키지 버전 고정 후 작성한다.

Postgres/Redis의 로컬 개발 예시는 동봉 `compose.dev.yaml` 참조. PostgreSQL은 17(`postgres:17`), Redis는 7.4를 기준 버전으로 사용한다. `docker compose -f compose.dev.yaml up -d`; DB 비밀번호를 로컬에서 별도 설정하고 외부 노출 금지. ComfyUI/Ollama를 인터넷에 직접 노출하지 않는다.

## 4. 로컬 모션 전이 워크플로 (P0 병렬)

### 4.1 입력 데이터

- `character.png`: 권리 확보된 가상 인물 또는 본인, 전신, 몸에 붙는 단순 의상, 가려짐 없는 포즈. 얼굴과 손이 충분히 보이게 한다.
- `reference.mp4`: 직접 촬영 또는 사용 허락된 1인 안무, 고정 카메라, 전신, 조명 일정, 배경 단순. 최초 2~3초.
- `rights.json`: 이미지·안무·영상·음원 권리 상태, 허용 플랫폼/상업 여부, 증빙 ID.
- `mode`: MOVE(캐릭터가 원본 동작을 따라함) / MIX(원본 영상 속 인물 교체). 모델별 지원 기능 검증.

### 4.2 전처리

```bash
# 첫 실험은 288×512, 16fps, 3초. 잘리지 않도록 비율 유지 및 패딩.
ffmpeg -i reference.mp4 -ss 0 -t 3 -an \
  -vf 'fps=16,scale=288:512:force_original_aspect_ratio=decrease,pad=288:512:(ow-iw)/2:(oh-ih)/2,setsar=1' \
  -c:v libx264 -pix_fmt yuv420p reference-test.mp4
ffprobe -v error -show_streams -show_format -of json reference-test.mp4
```

패딩이 포즈 추출을 방해하면 원본을 무리하게 크롭하지 말고 촬영 구도를 수정한다. Wan 템플릿의 프레임 수·크기 조건(예: 16의 배수, temporal stride)은 해당 노드에서 재확인한다. 원본 음원은 권리 확인 전 제거하며, 필요 시 별도 오디오 트랙을 허용된 음원으로 합성한다.

### 4.3 그래프 구성

```mermaid
flowchart TD
  I[LoadImage: target] --> W[WanAnimateToVideo]
  V[LoadVideo: source] --> P[DWPose / face pose]
  P --> W
  V --> M[Mask / background preprocessing]
  M --> W
  T[Prompt / UMT5 / CLIP Vision] --> W
  G[Model loader + optional acceleration LoRA] --> K[Sampler]
  W --> K
  K --> D[VAE Decode]
  D --> S[SaveVideo]
```

MOVE에서는 포즈/얼굴 및 레퍼런스 이미지 위주, MIX는 원본 영상과 마스크·배경을 이용한다. 공식 템플릿 이름과 실제 노드 연결을 먼저 UI로 확인한다. 모델마다 그래프가 달라 위 그림은 기능 흐름이지 import 가능한 ComfyUI JSON은 아니다. Wan Animate 2는 공식 별도 그래프에서 driving video를 직접 입력하므로 이 전처리를 강제하지 않는다.

### 4.4 첫 실험의 파라미터 매트릭스 (제안값, 미실측)

| 단계 | 길이/크기 | 스텝 | 조건 | 통과 기준 |
|---|---|---|---|---|
| L0 | 1~2초, 288×512 | 템플릿 기본 | 동일 인물 간단 제스처 | 정상 디코딩·MPS 동작 |
| L1 | 3초, 288×512 | 4-step LoRA 또는 기본 | 가상 인물 전신 안무 | OOM 없음·동작 유사 |
| L2 | 3~5초, 432×768 또는 480×848 | 검증한 설정 | 빠른 손동작/회전 | 사람 검수 통과 |
| L3 | 8~10초, 템플릿 지원 해상도 | 선정 설정 | 동일 안무, 다른 캐릭터 | 목표 품질·원가·속도 측정 |
| L4 | 20~40초, 분할 생성 | 선정 설정 | 음악 박자 기준 편집 | 연결부·얼굴 변화 검수 |

4-step은 LoRA에 맞춘 예시로 스텝·CFG·sampler 조합을 템플릿에서 유지한다. 노드가 요구하는 프레임 제약에 맞춰 duration과 frame count 조정. 고품질 기준값은 공식 템플릿 설정에서 비교한다. 초기 GPU 동시성 1, 최소 디스크 여유 80GB 경보, 지속적인 메모리 압력 빨강/비정상 종료 시 중단. 운영 성능 목표는 10초 완성본 p95 45분 이하(로컬 야간 실험)로 설정하되 실제 성능은 측정 전 알 수 없다.

20~40초 분할은 음악의 박자 또는 의도적 컷 경계를 이용한다. 고정 이미지와 동일 seed가 일관성을 보장하지 않으므로 이전 장면 마지막 프레임을 사용하는 기능이 지원되면 비교하고, 아니면 편집 컷으로 처리한다. 겹침 구간 0.25~0.5초는 QA로 연결을 판단하며 춤의 박자가 어긋나는 자동 디졸브는 피한다.

### 4.5 ComfyUI API 연동

UI에서 공식 그래프를 가져와 모델을 선택하고 성공 결과를 만든 후 API format으로 저장한다(버전별 메뉴 확인). 편집용 UI JSON과 실행용 API JSON을 별도 보관. Node ID를 추측하지 말고 export 결과로 manifest를 만든다.

```text
workflows/motion/wan22-move/v1.ui.json
workflows/motion/wan22-move/v1.api.json
workflows/motion/wan22-move/v1.manifest.json
```

manifest는 referenceImage, drivingVideo, seed, dimensions, length의 node ID/input name을 기록한다. 런타임 시작 시 `/object_info`와 대조하고 허용 필드만 변경한다. `/upload/image`는 이미지 업로드용; 동영상은 설치본의 지원 업로드 방식 확인 또는 Worker가 안전하게 관리하는 ComfyUI input 디렉토리에 복사한다.

```typescript
// 개념 예시: 실제 node ID는 export된 manifest로 치환한다.
const graph = structuredClone(apiGraph);
for (const [name, value] of Object.entries(validatedInputs)) {
  const field = manifest.bindings[name];
  if (!field || !graph[field.nodeId]?.inputs ||
      !(field.input in graph[field.nodeId].inputs)) throw Error('Invalid binding');
  graph[field.nodeId].inputs[field.input] = value;
}
const response = await fetch('http://127.0.0.1:8188/prompt', {
  method:'POST', headers:{'content-type':'application/json'},
  body:JSON.stringify({prompt:graph,client_id:jobId})
});
if (!response.ok) throw Error(`ComfyUI ${response.status}`);
const submitted = await response.json();
// submitted.prompt_id를 DB에 저장; /history/{id}와 /ws로 완료 확인
```

`POST /prompt`, `GET /history/{prompt_id}`, `/ws`, `/system_stats`, `/queue` 등은 공식 경로 [S8]. 결과 파일은 검증된 이름과 경로만 읽으며, 다른 작업을 중단할 수 있는 전역 interrupt는 작업 소유권을 확인하고 사용한다. 저장된 결과를 sha256으로 검증한 후 artifact store로 복사한다.

## 5. 로컬 드라마·시트콤 워크플로 (P0 제한형)

```mermaid
flowchart LR
  A[소재 입력] --> B[Ollama 기획/대본 JSON]
  B --> C[스토리보드·캐릭터 버전]
  C --> D[ComfyUI 이미지]
  C --> E[로컬 TTS / 실제 음성 길이]
  D --> F[Wan I2V: 장면 생성]
  E --> F
  F --> G[QA / 실패 장면만 재생성]
  G --> H[FFmpeg / Remotion 편집]
  H --> I[승인·업로드]
```

30초 예시: 가상 직장인 고양이의 첫 출근. 0~3초 훅, 3~8초 상황, 8~14초 상사, 14~20초 갈등, 20~27초 반전, 27~30초 엔딩. 각 장면은 개별 ID와 시간을 기록한다. 대사 길이를 먼저 실제 TTS로 측정하고 장면 시간에 맞게 대본을 수정한다. 단순 컷은 정지 이미지+카메라 모션을 사용하면 로컬 부하를 절감할 수 있다.

캐릭터 프로필은 이름, 외형, 전신/얼굴/옆면/표정 레퍼런스, 의상, 목소리, 세계관, 변경 금지 속성, 버전, 사용 권리 증빙으로 구성한다. 모델 프롬프트에 캐릭터 설명과 참조 이미지를 항상 함께 제공하며, 생성 결과가 다음 장면 참조로 사용되기 전 QA를 통과하도록 한다. 한 번 승인된 캐릭터 에셋은 immutable 버전으로 저장한다.

LLM 프롬프트 원칙: 시각적으로 가능한 행동 1개/장면, 짧은 대사, 원인과 결과 연결, 2~3초 내 맥락 이해, 첫·마지막 장면 연결은 선택. 동일한 소재나 문장을 매번 반복하지 않도록 기존 에피소드 요약과 사용한 주제 목록을 제공한다. 타사 캐릭터나 실존인물 모방을 자동으로 추천하지 않는다.

## 6. 상용 API 기반 설계 및 등록 모델

### 6.1 계정과 인증

| 역할 | 공급자 | 시작 방식 |
|---|---|---|
| 대본/기획 | OpenAI GPT-6.2 Sol / Google Cloud Gemini 3.5 Flash-Lite | API 프로젝트·결제, structured output 검증 |
| 이미지/캐릭터 | Google Cloud Nano Banana 3 / Nano Banana 2.1 / GPT Image 2.6 | Cloud 프로젝트, ADC/service account, global endpoint; Developer API 키와 분리 |
| 모션 전이 | fal.ai Kling V3 Standard/Pro | API key, Queue SDK |
| 원본 인물 교체 | fal.ai Wan2.2 Animate Replace | API schema·가격 확인 |
| 일반 장면 | Gemini Omni 1.2 Flash / Kling 4.0 Flash·4.0 / H3 Max / Wan 3.0 / Seedance 2.5 | 9:16, 길이, 레퍼런스 및 가격 비교 |
| 음성 | ElevenLabs v4 / v4 Turbo | API key, 상업 라이선스 요금제, 허용된 voice ID |
| 영상 검수 | Gemini 3.8 Flash / Gemini 4 Hydrogen | 처리 한도, 비용, 개인정보 조건 확인 |
| 저장 | S3 호환 객체 스토리지 | private bucket, signed URL, lifecycle |
| SNS | Google Cloud / Meta Developers | OAuth, scope, 계정별 권한 확인 |

초기 유료 계정은 fal.ai + LLM 1개만으로 시작(모션은 대본/TTS 생략 가능). P1에서 이미지·음성 공급자를 추가한다. 브라우저용 월 구독이 API 비용을 포함한다고 가정하지 않는다. 특정 모델명이 제품에 묶이지 않게 등록 테이블 및 기능 검사를 한다.

### 6.2 모델 카탈로그 및 라우팅 정책 (v1.1)

| 작업 | 추천 기본 후보 | 대체·비교 후보 | 선정 이유 |
|---|---|---|---|
| 기획/대본 | `gpt-6.2-sol` | `claude-sonnet-5-5`, `gemini-4-hydrogen`, `gemini-3.8-flash`, `gpt-6.2-astra`, `gemini-3.5-flash-lite` | Sol 표준 가격 및 structured output; Astra는 고난도 재작성 |
| 캐릭터/키프레임 | `gemini-nano-banana-3` (Google Cloud global) | `gemini-nano-banana-2.1`, GPT Image 2.6 Flare/Sunburst | NB3·2.1의 1K 발표 가격 동일. API 가용성과 품질은 비교 |
| 춤 전이 | `fal-ai/kling-video/v3/standard/motion-control` | V3 Pro, v2.6 Standard | 4.0 일반 영상과 Motion Control 기능 구분. 전용 V4 API 미확인 |
| 원본 인물 교체 | `fal-ai/wan/v2.2-14b/animate/replace` | Wan 로컬 MIX | 배경 유지 목적; 최신 Wan 3.0 I2V는 대체품 아님 |
| 일반 I2V | `gemini-omni-1.2-flash` / `kling/v4/flash/image-to-video` | H3 Max, Wan 3.0, Gen-4 Turbo | 해상도별 단가 및 연출 비교. 운영 기본은 실험 후 하나만 |
| 핵심 I2V | `kling/v4/image-to-video` | Seedance 2.5 Flash / 2.5 US | 비용 높은 모델은 핵심 씬에 한정 |
| 음성 | `eleven_v4_turbo` | `eleven_v4`, Flash v2.5 | Turbo 저비용, v4 감정 표현 비교 |
| 립싱크 | Runway `act_two` (연기 레퍼런스) | H3 Max Lip Sync (음성+이미지) | 서로 다른 입력 계약, P2 |
| 영상 QA | `gemini-3.8-flash` | `gemini-4-hydrogen`, 3.5 Flash, FFprobe | 영상 입력 기반; GPT-6.2 Sol은 영상 직접 입력 미지원 |
| 자막 | TTS alignment/로컬 Whisper | Gemini 3.5 Transcribe 등 | 한국어 타임코드와 정확도 우선; 신규 STT는 P2 |

모든 엔드포인트와 가격 근거는 `model-registry.example.json` 및 `MODEL_REVIEW_2026-12-11.md` 참고. 모델명은 API별로 별도 관리한다. 런타임 레지스트리는 가격 유효기간(기본 24시간), 모델 ID/버전, capability, 입력 제한, 가격 구성요소, 통화, 상업 이용 검토, QA 결과, account availability를 저장한다. 가격이 불명확하거나 충돌하면 유료 호출을 막고 새 quote를 요구한다. fallback 역시 같은 capability·권리·예산을 충족해야 한다. 최신 후보라도 테스트 전 enabled=false.

### 6.3 Nano Banana 3 통합 (Google Cloud 경로)

- 2026-12-08 공개 모델: `gemini-nano-banana-3`, `locations/global` 전용. 공식 개발 가이드 [S28]의 최신 인증·요청 구조를 사용. Google Cloud 프로젝트/결제, 최소 권한 IAM, ADC 또는 Workload Identity를 설정한다. `.env.example`에 프로젝트·location·model alias를 추가했다. Consumer Flow 구독 또는 일반 Gemini Developer API key만으로 접근 가능하다고 가정하지 않는다.
- 1K 기본 출력: 출시 발표의 이미지 출력 약 $0.034/장 (2.1 동일). 별도로 입력 텍스트·이미지·추론 등 토큰 요금 적용. 해상도·aspect ratio·레이어 옵션에 따라 비용 차이. 9:16 1K의 실제 output token 수를 기록. 캐릭터 원본 2K, 씬 프리뷰 1K, 최종 I2V 프레임 1K~2K부터 실험. 8K, RGBA, 마스크 등 기능은 계정·API schema에 명시된 옵션만 활성화한다.
- 첫 캐릭터 레퍼런스 시트를 사람이 승인하고 동일 버전/해시를 각 장면에 재사용. fallback NB2.1 또는 GPT Image 2.6으로 교체 시 스타일 불일치 QA를 적용한다. 새 모델로 바꾸더라도 기존 시리즈 에셋을 자동 재생성하지 않는다.
- 비용의 근거 및 Google Cloud와 Developer API 요금 분리는 [S25–S29] 참고. 모든 기능의 실제 동작 및 레이턴시는 미실측.

## 7. 상용 워크플로

### 7.1 상용 모션 전이

```mermaid
flowchart TD
  A[원본 안무/캐릭터 업로드] --> B[권리 및 입력 검증]
  B --> C[비용 추정 및 예산 예약]
  C --> D[FFmpeg 전처리]
  D --> E[임시 signed URL]
  E --> F[fal queue submit]
  F --> G[외부 request ID 저장]
  G --> H[Webhook / Poll / Reconcile]
  H --> I[출력 다운로드 및 검증]
  I --> J[QA]
  J -->|통과| K[편집 및 승인]
  J -->|실패, 예산 허용| C
  J -->|정책/권리 문제| X[차단]
```

Kling V3 Pro의 `character_orientation=video`는 최대 30초, `image`는 최대 10초로 공개 스키마에서 확인. full-body 레퍼런스는 video를 먼저 시험하고, 원본 음원 유지 기본값을 명시적으로 false로 설정한다. 40초는 분할한다. 전체 배경·카메라 유지가 중요하면 Wan Replace가 더 직접적인 후보이고 Kling Motion Control의 결과가 원본 배경과 동일하다고 가정하지 않는다. [S12–S14]

```typescript
import { fal } from '@fal-ai/client';
// FAL_KEY는 서버 환경변수/secret manager에서만 관리
const endpoint = 'fal-ai/kling-video/v3/pro/motion-control';
const { request_id } = await fal.queue.submit(endpoint, {
  input: {
    image_url: approvedCharacterUrl,
    video_url: approvedMotionUrl,
    character_orientation: 'video',
    keep_original_sound: false,
    enable_safety_checker: true,
    prompt: 'An expressive fictional character performing the reference choreography.'
  },
  webhookUrl: configuredWebhookUrl
});
// request_id를 저장; webhook은 알림으로 취급하고 결과는 서버에서 재확인
const result = await fal.queue.result(endpoint, {requestId: request_id});
// 결과 URL의 출처/크기/형식 검증 후 자체 스토리지로 이전
```

위 예시는 SDK 버전을 고정하고 실제 타입 및 webhook 필드와 결과 구조를 확인해야 한다. `result`는 완료 확인 뒤 호출한다. 최초 통신 장애로 request ID를 잃으면 중복 과금 가능성이 있으므로 즉시 재제출하지 않고 SUBMIT_UNKNOWN으로 기록, 공급자 상태/로그 및 운영자 확인 후 재개한다. 외부 서비스의 멱등성 보장은 계약에서 확인한 경우만 사용한다.

### 7.2 상용 드라마 제작

1. LLM structured output으로 대본/씬 JSON → schema와 길이 검증.
2. 승인된 캐릭터·배경 레퍼런스를 이미지 모델에 전달 → scene keyframe 생성.
3. TTS로 대사 파일 및 alignment 확보 → 실제 길이 계산, 장면 길이 조절.
4. I2V 모델 선택 → 각 장면 독립 작업, critical shot만 프리미엄 사용.
5. 장면 검수 → 실패 부분만 재생성, 같은 캐릭터 참조 사용.
6. FFmpeg/Remotion으로 음성·자막·음향 편집 → 최종 파일 QA.
7. 권리·정책 재검증 및 관리자 승인 → SNS 발행.

Google Flow는 이 단계에서 사람이 스타일/연출 테스트를 하는 선택 도구이며 제품 파이프라인은 공식 모델 API에 의존한다. Google Cloud Omni 1.2는 표준 영상 출력 토큰 가격이 공개되어 있다. 실제 계정 접근과 영상 입력 비용, 출력 duration/ratio를 검증한 뒤 등록한다. H3 Max의 종료된 프로모션 가격을 사용하지 않는다. ElevenLabs의 `/v1/text-to-speech/{voice_id}/with-timestamps`는 음성과 문자 단위 timing 생성에 활용할 수 있다. [S15]

### 7.3 n8n 기반 빠른 PoC 대안

Schedule Trigger 또는 Manual Trigger → HTTP Request(NestJS create project 또는 Ollama) → HTTP Request(ComfyUI/fal submit) → Wait → HTTP status → IF 완료/실패 → FFmpeg 호출용 내부 render API → 승인 링크 → publish API. 장기 대기·실패·중복 요청은 NestJS가 책임지며, n8n 실행 이력을 단일 데이터 원천으로 사용하지 않는다. 내부 제작 도구로는 적절하지만 외부 SaaS에 노출하거나 고객 워크플로를 구동할 경우 라이선스 별도 확인 필요. [S18]

## 8. 공통 데이터 계약 및 Provider Adapter

### 8.1 공통 프로젝트 생성 요청 예시

`project.schema.json` v2.1(2.0 요청 호환)이 유일한 신규 요청 계약이다. `project.examples.json`에 자사 광고, 제휴 UGC, 고객 댄스 광고, 엔터테인먼트 댄스/드라마 예시를 제공한다. 아래는 자사 광고 요청 예시(실제 승인 데이터가 아닌 fixture).

```json
{
  "schemaVersion": "2.0",
  "purpose": "OWN_PRODUCT",
  "format": "MINIATURE",
  "style": "CINEMATIC",
  "executionMode": "HYBRID",
  "durationSec": 30,
  "aspectRatio": "9:16",
  "language": "ko-KR",
  "maxCostKrw": 15000,
  "allowCloudFallback": false,
  "autoPublish": false,
  "optimizationGoal": "CONVERSIONS",
  "variantCount": 1,
  "input": {
    "topic": "가죽 이어폰 케이스의 미니어처 공방 (가상 연출)",
    "productId": "product_demo",
    "productVersionId": "pv_demo",
    "variantId": "brown_demo",
    "brandVersionId": "bv_demo",
    "campaignId": "camp_demo",
    "claimIds": [
      "claim_material_demo"
    ],
    "rightsRecordId": "rights_demo",
    "destinationId": "dest_demo",
    "productRenderMode": "LOCKED_COMPOSITE"
  }
}
```

API는 schema 검증 외에 ID 소유권/버전, 제품·캠페인 일치, 승인 claim, 권리와 외부 전송 동의, 구매 경로, 전체 variant 예산을 검증한다. `maxCostKrw`는 시안 전체의 상한이다. `autoPublish=false`는 고정이며 승인 후 별도의 예약 요청으로만 게시한다. LOCAL_ONLY는 클라우드 추론으로 전환하지 않는다. 장면 계약은 `script.schema.json`; 시간 합계, 중복 ID, claim 범위와 에셋 일치 여부는 애플리케이션에서 검증한다.

v1.1 변환: MOTION→ENTERTAINMENT/DANCE, STORY→ENTERTAINMENT/DRAMA; `input.operation`은 `motionOperation`으로 변경. 명시적 migration 시 스타일·언어·목표·시안 수를 채우고 사용자 검토 후 새 draft로 생성. 기존 승인/발행 ID는 보존하되 신규 생성 결과에 상속 금지.

### 8.2 Provider 인터페이스 (구현용 초안)

```typescript
type Capability = 'MOTION_TRANSFER' | 'CHARACTER_REPLACE' | 'IMAGE_TO_VIDEO' |
  'IMAGE_GENERATE' | 'IMAGE_EDIT' | 'SCRIPT' | 'TTS' | 'STT' | 'QUALITY_CHECK' |
  'PERFORMANCE_TRANSFER' | 'AUDIO_DRIVEN_LIPSYNC' | 'VIDEO_EDIT';
type TaskState = 'QUEUED' | 'RUNNING' | 'SUCCEEDED' | 'FAILED' | 'UNKNOWN' | 'CANCELED';
interface GenerateRequest {
  jobId: string; attemptId: string; workspaceId: string; capability: Capability;
  modelKey: string; inputAssetIds: string[]; prompt?: string;
  durationSec?: number; width?: number; height?: number; seed?: number;
  options: Record<string, unknown>;
}
interface ProviderTask { externalId: string; state: TaskState; }
interface GenerationProvider {
  key: string;
  capabilities(): Promise<Capability[]>;
  estimateCost(req: GenerateRequest): Promise<{ currency: string; upperBoundMinor: number }>;
  submit(req: GenerateRequest): Promise<ProviderTask>;
  status(task: ProviderTask): Promise<TaskState>;
  result(task: ProviderTask): Promise<{ artifacts: { uri: string; mime: string }[] }>;
  cancel?(task: ProviderTask): Promise<void>;
}
```

실제 금액은 currency + 정수 minor units로 저장하고, USD sub-cent 가격은 별도 micro-dollar 단위나 Decimal로 정확히 보관한다. 예산 예약은 KRW 변환값과 환율 스냅샷을 사용. `options`는 모델별 discriminated schema로 검증하며 외부 사용자에게 arbitrary graph/command 입력을 허용하지 않는다.

registry의 IMAGE_GENERATE_EDIT와 SCRIPT_QA는 각각 IMAGE_GENERATE/IMAGE_EDIT, SCRIPT/QUALITY_CHECK 후보로 명시 매핑하되 실제 기능 smoke test를 통과한 항목만 활성화한다. 가격 비교 파일의 복합 capability를 실행 요청에 그대로 전달하지 않는다.

라우터는 권리/정책 → 모드 → capability → 입력 제한 → 접근 가능 여부 → QA 검증 → 예상 원가/지연 순서로 후보를 걸러낸다. 동일 capability를 지원해도 결과가 동등하다는 가정 금지. 결정 이유, 제외된 후보와 모델 버전을 audit log에 기록한다.

## 9. NestJS 모듈·저장소·DB 설계

### 9.1 모노레포

```text
ai-creative-studio/
  apps/api/                 # NestJS REST + OAuth + admin
  apps/worker/              # BullMQ processors, orchestrator
  apps/web/                 # Next.js dashboard
  apps/audio-worker/        # optional Python / native Mac
  packages/commerce/        # product, campaign, affiliate, report adapters
  packages/compliance/      # claim, disclosure, product fidelity, release policy
  packages/contracts/       # Zod schemas, DTOs, domain types
  packages/providers/       # ComfyUI, Ollama, fal, Gemini, TTS
  packages/render/          # FFmpeg, Remotion compositions
  packages/workflows/       # versioned graph JSON and manifests
  packages/quality/         # media probe, QA rules and scoring
  infra/                    # docker, deployment, migrations
  docs/adr/                 # architecture decision records
  fixtures/                 # consented test assets, no third-party copyrighted clips
```

모듈: Auth, Workspaces, Assets, Rights, Characters, Series, Projects, Scenes, Models, Generation, Orchestration, Budget, Render, Quality, Approval, Publishing, Analytics, Audit. P0에 Products, ProductVersions, Brands, Claims, Campaigns, Clients, Commerce, Compliance, Conversion, Revenue도 포함한다. 단일 운영자 UI로 시작하지만 모든 데이터의 workspace 격리 및 고객 검수 기록은 필수다. Prisma는 migrations를 통한 schema version 고정. 대상 DB는 PostgreSQL 17.

### 9.2 데이터 모델

| 테이블 | 주요 필드 및 제약 |
|---|---|
| workspaces | id, owner_id, timezone, monthly_budget_krw |
| channels | workspace_id, platform, external_channel_id, credential_ref, enabled, unique(workspace_id,platform,external_channel_id) |
| series | workspace_id, style_version, bible_json |
| characters | workspace_id, series_id, version, profile_json, voice_ref, rights_id |
| assets | workspace_id, key, mime, sha256, bytes, duration_ms, width,height, provenance_json, rights_id |
| rights_records | workspace_id, subject_type, permission_status, allowed_platforms, commercial_allowed, evidence_key, expires_at, reviewer_id |
| projects | workspace_id, purpose, format, style, mode, config_json, state, max_cost_krw, version, approved_render_id |
| episodes/scenes | project_id, position, start_ms, duration_ms, script_version, reference_assets, unique(project_id,position) for scenes |
| model_registry | key, provider, endpoint, version, enabled, capabilities_json, rate_json, checked_at |
| generation_jobs | project_id, scene_id, capability, state, logical_key, input_hash, unique(workspace_id,logical_key) |
| generation_attempts | job_id, attempt_no, provider, external_id, state, model_version, workflow_hash, unique(job_id,attempt_no) |
| cost_ledger | workspace_id, project_id, attempt_id, type(RESERVE/SETTLE/RELEASE), amount, currency, fx_snapshot, event_key unique |
| quality_reports | asset_id, checks_json, human_score, passed, reviewer_id |
| renders | project_id, edit_spec_hash, output_asset_id, version |
| approvals | render_id, reviewer_id, rights_snapshot_hash, approved_at, revoked_at |
| publish_jobs | render_id, channel_id, schedule_utc, state, external_post_id, idempotency_key unique |
| analytics_snapshots | publish_job_id, sampled_at, metrics_json, unique(publish_job_id,sampled_at) |
| outbox_events | event_id, payload, published_at |
| audit_events | workspace_id, actor_id, action, entity_id, event_time, sanitized_data |

광고 추가 테이블·복합 FK·인덱스·불변 스냅샷 및 전환 정산은 `COMMERCE_ADVERTISING_DESIGN.md` 6~8절의 계약을 따른다.

DB is source of truth. Redis는 전달·캐시 용도. 파일에는 객체 키만 저장하고 큰 영상 바이트를 DB/Redis에 직접 넣지 않는다. 객체 키 예: `workspaces/{id}/projects/{id}/scenes/{id}/attempts/{id}/video.mp4`. 원본 보관 기간, 삭제 및 비용 정책을 프로젝트/워크스페이스별 설정한다.

### 9.3 REST 계약 (제안)

| Method | Route | 목적 |
|---|---|---|
| POST | /v1/assets/upload-intents | 임시 업로드 URL 및 자산 ID |
| POST | /v1/assets/:id/finalize | hash, mime, 권리 검증 |
| POST | /v1/projects | 프로젝트 생성, schema·권리·예산 검증 |
| POST | /v1/projects/:id/run | 실행 요청, Idempotency-Key |
| GET | /v1/projects/:id | 상태·비용·진행률·씬 |
| POST | /v1/scenes/:id/regenerate | 해당 장면만 새 attempt |
| POST | /v1/projects/:id/cancel | 취소 요청, 실제 취소 지원 여부 표시 |
| POST | /v1/renders/:id/approve | 승인한 렌더 hash 기록 |
| POST | /v1/publish-jobs | 채널/예약/승인 검사 |
| GET | /v1/projects/:id/costs | 예상·예약·실제 비용 |
| POST | /v1/webhooks/fal | signature/재생 방지 및 상태 동기화 |
| GET | /v1/models | enabled capability 및 제한 조회 |

광고/제품 API는 상세 설계 7절과 동일한 `/v1` namespace에 추가한다.

모든 요청은 workspace ownership 검사. 비동기 실행 요청 202 + job ID, 중복 요청은 같은 작업 반환. 409(권리/상태 충돌), 422(입력 제약), 429(예산/속도), 503(의존성 장애) 등을 정의한다. UI는 상태 조회 polling 또는 SSE를 사용하고, 취소나 업로드 완료를 추측해서 표시하지 않는다.

## 10. 큐, 상태 머신, 재시도, 비용 제한

### 10.1 상태 머신

```text
DRAFT -> VALIDATING -> READY -> GENERATING -> QUALITY_CHECK -> RENDERING
  -> AD_COMPLIANCE (광고만) -> REVIEW_REQUIRED -> APPROVED -> SCHEDULED -> PUBLISHING -> PUBLISHED
실패 분기: BLOCKED_RIGHTS | BLOCKED_POLICY | BLOCKED_BUDGET | BLOCKED_CLAIM | BLOCKED_OFFER | BLOCKED_DESTINATION | BLOCKED_UNSUPPORTED | FAILED
실행 중: CANCEL_REQUESTED -> CANCELED 또는 실제 완료 확인
불명확: SUBMIT_UNKNOWN / PUBLISH_UNKNOWN -> RECONCILING -> 결과 확정
```

씬/attempt는 독립 상태를 가지고 프로젝트 상태는 집계한다. 장면 재생성 후 승인된 파일 hash가 달라지면 기존 승인 무효화. `PUBLISHED`는 실제 플랫폼의 성공 응답을 확인했을 때만 기록한다. 두 플랫폼 중 하나만 성공했으면 프로젝트는 PARTIALLY_PUBLISHED로 표시한다.

### 10.2 BullMQ 설계

| 큐 | 로컬 동시성 | 상용 동시성 초기값(제안) |
|---|---:|---:|
| plan | GPU 공유 semaphore 1 | 2 |
| image / motion / video | 동일 GPU semaphore 1 | 2 |
| tts / stt | GPU 사용 시 동일 semaphore 1 | 2 |
| render | 1 | 1~2 |
| provider-poll | I/O 4 | I/O 8 |
| publish | 채널당 1 | 채널당 1 |
| analytics | 2 | 4 |
| commerce-sync / report-import | I/O 1 | 공급자 quota 기준 |
| compliance / composite | 1 | 1~2 |

큐별 concurrency=1만으로는 여러 큐의 GPU 동시 실행을 막지 못한다. 별도 `local-gpu` 단일 큐 또는 heartbeat·lease 기반 전역 GPU semaphore를 사용한다. GPU 작업 대기는 worker thread를 점유하지 않도록 설계. 공급자 quota와 실제 비용 측정 결과로 조정한다.

Job ID는 project/scene/capability/input hash의 안전한 해시로 생성. BullMQ의 job ID 문자 제한과 제거 정책을 고려하고, DB unique key를 최종 멱등성 방어로 사용한다. DB 트랜잭션과 queue enqueue 사이 누락을 transactional outbox로 복구. polling은 지수 backoff(예: 5→10→20→최대60초 + jitter) 적용. 외부 webhook은 이벤트 중복 가능하므로 event key unique 및 공급자 결과 조회로 확인한다.

### 10.3 오류 및 재시도

| 원인 | 자동 재시도 |
|---|---|
| 429 / 일시 네트워크 오류 | backoff, Retry-After, 최대 2회; 제출 수락 여부 모호하면 reconcile |
| 5xx | 일시 장애 분류 후 최대 2회 |
| 정책·권리 거절 / 400 schema | 없음, 수정 필요 |
| Mac OOM / unsupported op | 동일 설정 반복 금지, 모델/크기/프레임 축소 검토 |
| 품질 실패 | 장면 단위 1회, 예산에 여유 있을 때 |
| 외부 작업 ID 없는 제출 장애 | SUBMIT_UNKNOWN, 자동 중복 제출 금지 |
| 게시 결과 불명확 | PUBLISH_UNKNOWN, 외부 ID/세션 확인 전 재게시 금지 |

### 10.4 예산 예약 예시

프로젝트 상한 15,000원, 사용 4,000원, 예약 3,000원, 신규 예상 최대 6,000원이면 13,000원으로 허용. 동시 작업에서 상한을 초과하지 않도록 DB transaction/row lock으로 reserve. 완료 후 실제 청구를 settle하고 잔액 release; 실패 비용도 기록한다. 외부 과금 지연 시 예약 유지 및 reconcile. 일·월 상한도 동시에 검사. LOCAL_ONLY는 외부 사용료 0으로 기록하되 전력·가동 시간도 별도 메트릭으로 수집한다.

## 11. 영상 편집·품질 검사·관리자 승인

### 11.1 공통 렌더 계약

- 생성 원본을 보존하고, 모든 장면을 1080×1920, 30fps CFR, SAR 1, yuv420p로 정규화. 실제 필요에 따라 fit/pad 또는 승인된 크롭 선택.
- 장면 길이와 총 타임라인은 밀리초 단위 저장. 음성 먼저 길이 검증. 영상 프레임 양자화에 따른 허용 오차는 최종 파일 ±1 frame 목표.
- 자막은 안전 영역 UI 겹침을 플랫폼 실제 앱에서 확인. 한국어 폰트 라이선스 확인 및 FFmpeg 자막 필터 지원 점검. 원본 음원과 효과음의 출처를 메타데이터에 기록.
- 최종 파일의 영상 코덱 H.264, AAC 오디오 48kHz, MP4 faststart. 색상 및 오디오 클리핑 검사. -14 LUFS / -1 dBTP는 내부 출발 기준이지 플랫폼 공식 필수값은 아니다.

```bash
ffmpeg -i generated.mp4 -i licensed-audio.wav \
  -map 0:v:0 -map 1:a:0 \
  -vf 'scale=1080:1920:force_original_aspect_ratio=decrease,pad=1080:1920:(ow-iw)/2:(oh-ih)/2,setsar=1,fps=30' \
  -af 'loudnorm=I=-14:TP=-1:LRA=11,apad' \
  -c:v libx264 -preset medium -crf 20 -pix_fmt yuv420p \
  -c:a aac -ar 48000 -b:a 192k -shortest -movflags +faststart final.mp4
ffprobe -v error -show_format -show_streams -of json final.mp4
```

예시는 영상 길이를 기준으로 audio padding/trimming하는 단일 클립 렌더다. 다중 장면은 clip normalize→concat 또는 Remotion composition. 음악의 박자와 대사 길이 조정은 별도 edit spec이 필요하며 실제 운영에서는 2-pass loudnorm을 고려한다. concat demuxer는 코덱/속성이 동일한 경우만 사용. 생성 영상에 유해하거나 권리 없는 음성이 있으면 제거한다.

### 11.2 QA 단계

| 구분 | 지표/검사 | 판정 |
|---|---|---|
| 기술 | ffprobe, full decode, 9:16, 목표 길이, 검은 화면, freeze, 오디오 clipping | 오류면 하드 실패 |
| 동작 | 원본/결과 pose keypoint를 동일 시간축에서 정규화 비교, confidence 기록 | 가려진 관절 제외, 지표는 참고 |
| 캐릭터 | 일정 간격 프레임, 첫·마지막·회전 구간의 동일 인물/의상 | 사람 평가 병행 |
| 시간 | 음악 박자와 동작 onset, 음성·자막 정렬 | ±150ms는 초기 참고 목표 |
| 자연스러움 | 손·발, 얼굴 흔들림, 그림자, 신체 왜곡 | 중요 오류 있으면 실패 |
| 서사 | 훅, 갈등, 반전, 전달력, 반복 콘텐츠 여부 | 서사 방식 전용 |
| 권리 | 원본, 캐릭터, 음원, 라이선스, AI 표시 | 한 항목이라도 미확인 시 발행 차단 |

모션 100점 예시: 동작 유사도 30, 캐릭터 25, 손/신체 20, 시간 일관성 15, 시각적 재미 10. 각 항목 0~5 rubric을 가중 합산. 합격 목표 80점 이상 및 하드 실패 없음; 상용 기준 영상과 블라인드 비교. AI 점수만으로 품질/저작권/정책 준수를 확정하지 않는다. pose 검출 실패를 좋은 점수로 취급하지 않는다.

### 11.3 관리자 대시보드

화면 1: 목적·방식·스타일·모드·길이·시안 수·전체 예산 선택. 화면 0: 제품·브랜드·캠페인·claim·권리·구매 경로 등록. 광고에서는 제품 원본과 합성본 비교 및 고지 확인, 고객 승인/수정, 매출·수수료 대시보드를 추가한다. 화면 2: 실행 현황(씬, 모델, progress, 예상/실제 비용, 재생성). 화면 3: 원본과 결과 나란히 재생, 권리 증빙, QA 체크. 화면 4: 렌더 승인·예약·AI disclosure. 화면 5: 게시 성공/실패, 조회·완주 등 제공 가능한 통계. 장면 재생성이나 오디오 변경 시 승인 무효화. P0에서는 자동 게시보다 파일 다운로드와 승인 먼저 구현한다. 광고 승인 hash에는 영상/캡션/CTA/claim·제품·가격·권리 버전 및 채널이 포함된다.

## 12. SNS 업로드 및 성과 수집

### 12.1 YouTube Shorts

Google Cloud 프로젝트 생성 → YouTube Data API v3 활성화 → OAuth consent screen 및 클라이언트 등록 → 계정별 권한 동의 → refresh token 암호화 저장. 서버 환경의 경우 Web application OAuth callback 설정, 로컬 테스트 계정 및 리디렉션 URL 분리.

- 업로드 `videos.insert` (resumable upload 권장). `part=snippet,status`, 제목·설명·categoryId, `privacyStatus`, `selfDeclaredMadeForKids` 등 검증.
- Shorts 전용 업로드 endpoint는 따로 사용하지 않는다. 세로형 20~40초 영상으로 업로드하며 실제 Shorts 분류는 플랫폼에서 확인한다.
- realistic synthetic content인 경우 `status.containsSyntheticMedia=true` 등 현재 disclosure 요구를 따른다. 라벨만으로 권리 문제가 해결되는 것은 아니다.
- 예약은 private 상태, 이전 공개 이력이 없는 영상에 `status.publishAt`를 미래 RFC3339 UTC 시간으로 설정. DB에는 Asia/Seoul 입력과 UTC를 함께 저장.
- **최신 정책 반영:** 현재 공식 YouTube 문서는 미검증 API 프로젝트도 기본 할당량 내 public/unlisted 업로드가 가능하고 이를 위한 API compliance audit이 필수는 아니라고 안내한다. 이전의 private 제한을 기본 설계로 전제하지 않는다. 단 OAuth 검증·할당량 확대·계정 자체 제한은 별개이며 실제 계정에서 검증한다. [S16]
- 초기 발행은 private 또는 unlisted 테스트 → 업로드 ID 저장 → 처리 상태 확인 → 승인 후 공개. 업로드 세션 URI/결과 불명확 시 자동 재업로드 금지.

### 12.2 Instagram Reels

Meta Developer App 생성 → Instagram Login 또는 Facebook Login 기반 API 중 하나 선택 → professional(creator/business) 계정 연결. 선택 경로의 토큰·호스트·권한을 섞지 않는다. Instagram Login 경로의 권한 후보는 `instagram_business_basic`, `instagram_business_content_publish`이며 정확한 scope, access level, 앱 검수는 현재 문서와 app dashboard 확인. Facebook Login 경로는 연동 페이지 및 별도 scope 요구사항 확인.

```text
POST /{ig-user-id}/media
  media_type=REELS
  video_url={Meta가 접근 가능한 일시적 HTTPS URL}
  caption={승인된 캡션}
  -> creation_id 저장
GET /{creation_id}?fields=status_code,status
  -> FINISHED 확인 (ERROR/EXPIRED 처리)
POST /{ig-user-id}/media_publish
  creation_id={creation_id}
  -> media ID 저장
GET /{media_id}?fields=id,permalink,media_type
  -> 발행 결과 검증
```

호스트와 API 버전은 선택한 로그인 방식의 공식 문서에서 확인한다. signed URL은 Meta의 영상 다운로드·처리 동안 유효해야 하며 외부에서 접근 테스트를 수행한다. 실패·만료된 컨테이너는 상태를 확인 후 다시 생성한다. 예약은 자체 scheduler가 실행하고 실제 예약 시간 직전에 유효한 컨테이너를 준비한다. 플랫폼 측 공식 자동화만 허용; 비공식 웹 자동화로 권한 제한 우회 금지. AI 공개 필드/API 지원 여부를 버전별 확인하고, 미지원일 때는 사람이 앱에서 정책에 맞게 처리하는 승인 플로우를 둔다. [S17]

### 12.3 통계·기획 개선

YouTube Data/Analytics API와 Instagram Insights로 해당 계정에 실제 제공되는 조회수, 시청 시간, 평균 시청률, 좋아요, 공유, 댓글, 저장 등의 지표만 수집한다. 모든 지표가 양 플랫폼에서 동일 정의를 가지거나 항상 조회 가능하다고 가정하지 않는다. 1h/24h/72h/7d snapshot을 목표로 하되 quota, 플랫폼 지연에 따라 조정. 누락은 null로 두고 0으로 치환하지 않는다.

성과 비교 기준은 플랫폼·영상 길이·게시 후 경과 시간·형식별로 분리한다. 에피소드의 고유 아이디어, 훅 유형, 모델, 비용, 발행 시점, 승인 품질 점수를 결합해 다음 기획 후보에 참고한다. 조회수 예측은 내부 순위일 뿐이며 보장하지 않는다. 영상 30편 미만에는 유의미한 성공 요인을 단정하지 않는다.

광고 구매 경로·클릭 및 정산 지표는 광고 상세 설계 참조. Shorts 설명/댓글 URL은 클릭 불가이므로 클릭 가능한 경로를 발행 전에 실기기 검증한다.

## 13. 비용 모델·벤치마크·합격 기준

### 13.1 공개 요금 스냅샷 (2026-12-11 확인)

fal.ai Kling Motion Control 가격 [S12]. 계산용 환율 1USD=1,450원(실시간 환율 아님), 세금·저장·다른 API·실패 비용 제외.

| 모델 | USD/생성 초 | 10초 1회 | 30초 1회 | 30초 2회 |
|---|---:|---:|---:|---:|
| Kling 2.6 Standard | 0.070 | 1,015원 | 3,045원 | 6,090원 |
| Kling V3 Standard | 0.126 | 1,827원 | 5,481원 | 10,962원 |
| Kling V3 Pro | 0.168 | 2,436원 | 7,308원 | 14,616원 |

생성 30초는 해당 endpoint의 길이 제한을 만족하거나 분할하는 조건. 실제 생성 출력 길이와 청구 단위를 사용한다. 40초는 분할 필요. Wan Replace 가격은 [S14]에서 실행 시점 해상도·옵션별 재확인. 일반 I2V와 Google Cloud Omni 1.2는 아래 추가 비교표를 사용한다. 동일 해상도·오디오·입력 영상 조건을 맞춰 비교한다.


#### 13.1.1 일반 I2V 공개 요금 비교 (영상 출력만)

| 모델 / 해상도 | USD/초 | 30초 1회 | 30초 2회 |
|---|---:|---:|---:|
| H3 Max 768p | 0.08 | 3,480원 | 6,960원 |
| Runway Gen-4 Turbo | 0.05 | 2,175원 | 4,350원 |
| Omni 1.2 720p | 0.069504 | 3,023원 | 6,047원 |
| Kling 4 Flash 720p | 0.094 | 4,089원 | 8,178원 |
| Wan 3.0 720p | 0.1 | 4,350원 | 8,700원 |
| Kling 4 720p | 0.157 | 6,830원 | 13,659원 |
| Kling 4 1080p | 0.235 | 10,223원 | 20,445원 |
| Seedance 2.5 Flash 720p | 0.3024 | 13,154원 | 26,309원 |
| Seedance 2.5 US 720p | 0.473 | 20,576원 | 41,151원 |
| Seedance 2.5 US 1080p | 1.164 | 50,634원 | 101,268원 |

[S27, S34–S40, S52]. H3 Max 768p 현재 정상가 $0.08/초(이전 $0.02 프로모션 종료). Seedance는 해당 US/Flash endpoint의 근사 요금. Omni 1.2의 $0.069504/초는 720p 5,792토큰/초 × $12/100만 토큰으로 계산한 출력 비용이며 입력·추론·업스케일 별도. Omni 1.1 영상 출력 $17.50/100만 토큰 대비 약 31.4% 낮음(같은 토큰 수 조건). 실제 30초는 여러 장면/요청으로 분할될 수 있고 과금 최소 길이가 있으면 증가한다. 일반 I2V는 춤 전용 Motion Control의 대체로 계산하지 않는다.

#### 13.1.2 기획·이미지·음성 단가 비교

| 모델 | 요금 (USD) | 적용 |
|---|---|---|
| GPT-6.2 Sol | 입력 2 / 출력 10 / 100만 토큰 | 기본 대본 |
| GPT-6.2 Astra | 입력 8 / 출력 40 / 100만 토큰 | 중요 대본 비교 |
| Gemini 3.5 Flash-Lite | 입력 0.54 / 출력 4.50 / 100만 토큰 | Google Cloud 표준 global |
| Gemini 3.5 Flash | 입력 2.70 / 출력 16.20 / 100만 토큰 | Google Cloud 표준 global, 이전 QA |
| Gemini 3.8 Flash | 입력 0.75 / 출력 3.75 (12/31까지), 2027년 1.50 / 7.50 | Cloud global, QA 우선 |
| Gemini 4 Hydrogen | 입력 2.70 / 출력 13.50 | Cloud global 공개 표, 최신 영상 QA 비교 |
| Gemini 4 Neon | 입력 5.40 / 출력 27 | Cloud global, 고난도 비교 |
| Claude Sonnet 5.5 | 입력 2 / 출력 10 | Claude API, Sol과 대본 비교 |
| Claude Opus 5.5 / Fable 5.2 | 입력 4 / 출력 20, 입력 8 / 출력 40 | 고난도, 기본 비활성 |
| Claude Haiku 5.5 | 입력 0.10부터 / 출력 0.50부터 | 최저가, 실제 tier 견적 필요 |
| Nano Banana 3 및 2.1 | 약 0.034/1K 이미지 출력 | Cloud 발표; 입력 별도 |
| Nano Banana 2 | 이미지 출력 60/100만 토큰 | Cloud 표준 global; 장당 확정가 아님 |
| Nano Banana 2 Lite | 이미지 출력 30/100만 토큰 | Cloud 표준 global |
| GPT Image 2.6 Sunburst | 이미지 입력 8 / 출력 30 / 100만 토큰 | fal; 기타 토큰/옵션 별도 |
| Eleven v4 / v4 Turbo | 0.08 / 0.04 / 1,000자 | API 공개가 |
| Gemini 3.8 Flash TTS | 입력 0.50 / 오디오 출력 9 / 100만 토큰 (12/31까지); 2027년 1 / 18 | Developer API 별도, 10초 출력 0.00225 → 0.0045달러 |

[S25–S27, S30–S33, S41–S42, S56]. Gemini 3.8 Flash와 Gemini 4 Hydrogen의 Cloud ID·가격을 확인했다. QA는 3.8 Flash 우선, 4 Hydrogen 비교. 3.8의 2027년 정상가를 예산에 사용한다.

#### 13.1.3 30초 드라마 제작비 (예산 모델, 실제 견적 아님)

공통 가정: Sol 6,000 입력 + 2,000 출력 토큰($0.032), Nano Banana 3 1K 6장 출력($0.204), v4 Turbo 300자($0.012), 기타 이미지 입력/추론·영상 입력·QA·편집·스토리지 예비비 500원. 공통합계 = 약 860원. 30초 최종 영상, 저가 24초 + 고급 6초 등 실제 청구 초를 기준으로 계산.

| 시나리오 | 생성 구성 | 1회 + 공통비 | 영상 25% 추가 생성 가정 + 공통비 | 월 60편 (25% 추가 기준) |
|---|---|---:|---:|---:|
| 경제형 | Omni 1.2 720p 30초 | 3,883원 | 4,639원 | 278,340원 |
| 혼합형 | H3 Max 768p 24초 + Kling 4 720p 6초 | 5,010원 | 6,047원 | 362,820원 |
| 고급형 | Kling 4 1080p 30초 | 11,082원 | 13,638원 | 818,280원 |
| 프리미엄 | Seedance 2.5 US 720p 30초 | 21,435원 | 26,579원 | 1,594,740원 |

25%는 예상 추가 유료 생성량 가정이지 성공률 실측이 아니다. 이미지·음성·LLM 재시도, 세금, 고객 대응, 고정 인프라, 음원 라이선스, 고비용 영상 입력/참조는 예비비를 초과할 수 있다. 실제 결제 전 quote로 교체한다. 공개 요금 갱신 시점에 `priceVersion`과 실제 usage를 job에 남긴다. [S54] fal 가격 조회 및 estimate API를 사용할 수 있으나 예측과 실청구가 다를 수 있으므로 reconcile한다.

### 13.2 월간 운영비 예시

| 조건 | 월 30편 | 월 60편 | 월 90편 |
|---|---:|---:|---:|
| 로컬 전기료만: 3h × 80W × 250원/kWh | 1,800원 | 3,600원 | 5,400원 |
| 로컬 GPU 시간 (가정) | 90h | 180h | 270h |
| Kling V3 Standard 30s 1회 + 기타 500원 | 179,430원 | 358,860원 | 538,290원 |
| Kling V3 Pro 30s 2회 + 기타 500원 | 453,480원 | 906,960원 | 1,360,440원 |

로컬 전력·소요 시간·기타 비용은 미실측 가정. 고정 인프라, 운영 인건비, 감가상각, 마케팅, 음원 권리 비용 제외. API 원가 = 실제 유료 생성 초 × 모델별 단가 + LLM/이미지/TTS/검수 + 저장·트래픽 + 렌더. 최종 사용 영상만이 아니라 실패·버린 생성분도 포함한다. 하루 8시간만 Mac을 생성에 쓸 수 있다면 월 240시간으로 월 90편 가정은 불가능하다. 고정비 추가 예산(제안): 월 5~15만원; 필요시 GPU 임대 가격과 실제 작업 시간을 곱해 비교.

### 13.3 벤치마크 실험 설계

- 동일한 원본·동일 캐릭터·동일 길이·평가 기준. 로컬 Wan2.2 MOVE/MIX와 Wan Animate 2, 상용 Kling V3 Standard/Pro, Wan Replace를 기능별로 비교한다. MOVE와 MIX는 목표 배경이 다르므로 별도 그룹으로 기록한다.
- 테스트 클립: A 느린 팔 제스처, B 빠른 손/발, C 몸통 회전, D 부분 가려짐, E 밝은 조명 변화. 처음에는 A/B만 실행. 모델별 seed 2개 이상을 확보하되 API에서 seed를 제공하지 않으면 attempt 차이로 기록.
- 기록: 모델 버전, 가중치 해시/워크플로 해시, 입력 해시, 해상도/FPS, 생성 길이, steps/quantization/seed, 시작/완료 시각, peak memory pressure, swap, 성공 여부, 사람 점수, QA 실패 유형, 실제 청구.
- 비교 지표: success rate, p50/p95 latency, 승인된 완성본 1편당 비용(총 시도 비용÷승인 수), 1초당 생성 시간, 80점 이상 비율. 작은 표본의 p95는 참고용이며 20개 이상 확보해 재평가한다.
- 품질을 평가할 수 없는 실패는 평균 점수에서 숨기지 말고 별도 성공률에 포함한다. 비용 기준은 동일 평가 조건의 통과 영상끼리 비교.

초기 예산: 10초 × (V3 Standard + V3 Pro) × 5클립 × 2회 = $29.40 ≈ 42,630원. 기타 상용 모델·이미지 비용을 포함한 PoC 예산 상한 100,000원(제안). 실제 호출 전 예상 청구 확인. 로컬은 2~3초부터 측정해 성공한 조합에만 더 긴 실험을 허용한다. 동봉 `benchmark_template.csv`에 결과를 누적한다.

병렬 P0 광고/스토리 비교: Qwen3.5 9B vs Qwen4(한국어 대본 JSON 10개), FLUX.2 4B vs FLUX 3(권리·Mac 호환 통과 후) vs Nano Banana 3/2.1/GPT Image 2.6(캐릭터 3개 × 3구도), Omni 1.2 / H3 Max / Kling 4 Flash / Kling 4 (같은 5초 씬 3개 × 2회), Eleven v4 Turbo/v4 (동일 한국어 대사 10개). 평가 기준: 대본 스키마 통과율·재미, 이미지 동일성·수정 성공률, 영상 모션·왜곡·오디오, TTS 발음·감정·정렬. 모션 PoC 10만원과 별도 광고/스토리 비교 예산은 10만원 상한 제안; Seedance 고가 실험은 별도 승인.

### 13.4 Go/No-Go 기준 (초기 제안)

| 항목 | 로컬 후보 유지 | 상용 운영 후보 유지 |
|---|---|---|
| 기술 | 10초 단일 작업 완료, OOM/시스템 중단 없음 | API 성공률 90% 이상 (충분한 반복 실험) |
| 품질 | QA 80점 이상 비율 70% 이상 | QA 80점 이상 비율 80% 이상 |
| 속도 | 10초 p95 45분 이내 또는 야간 운영량 충족 | 30초 전체 p95 20분 이내 목표, 공급자 queue 포함 |
| 비용 | 시간·전력·실패 포함 시 유리 | 통과 30초 모션 편당 15,000원 이하 목표 |
| 권리 | 모든 입력·모델 검증 | 공급자·입력·출력 모두 검증 |

로컬 영상이 기준 미달이면 완전 로컬을 고집하지 않는다. 대본/편집/음성만 Mac에 남기고 영상은 클라우드 API 또는 CUDA 임대 Worker로 보내는 대안을 검증한다. 기준은 사용자가 요청한 영상 품질을 보장하는 수치가 아니라 초기 사업 의사결정용이다.

## 14. 보안·권리·상용 라이선스

### 14.1 권리 게이트

실존 배우·아이돌의 얼굴이나 목소리, 원본 영상·안무·음원은 서로 다른 권리 항목이다. 상업 이용을 전제로 하므로 허락 없이 유명인 얼굴을 사용하는 자동 워크플로는 기본 차단. 원본이 YouTube에 공개되어 있다는 사실이 다운로드·복제·편집·재게시 허락을 의미하지 않는다. 촬영 계약서, 인물 동의, 안무·음원·영상 이용 범위, 상업 이용 여부, 플랫폼별 허용 범위와 기간을 기록한다. AI disclosure나 패러디 표시는 권리를 대체하지 않는다. 한국의 저작권·초상/성명 관련 권리와 광고 관련 법률은 출시 전 법률 전문가에게 검토받는다.

- `rights_records`는 APPROVED / PENDING / REJECTED / EXPIRED. 미확인 상태는 상용 생성 및 발행을 차단한다.
- 외부 API 전송에 대한 동의와 고객 개인정보 처리 계약·보관 정책도 검토한다.
- 사용자가 권리 철회하면 미래 작업 중지, 관련 자산 및 게시물 검토 요청. 타인의 권리 신고 접수·삭제 정책 마련.
- 반복적·독창성이 부족한 대량 생산 콘텐츠는 YouTube 수익화에 불리할 수 있다. 자동 업로드량보다 독창적인 영상과 품질을 우선. [S19]

### 14.2 모델/도구 라이선스

| 대상 | 확인 포인트 |
|---|---|
| Wan2.2 Animate | 공식 가중치 Apache-2.0 표기 [S4]. 변환 가중치·LoRA·보조 모델 별도 확인 |
| Wan Animate 2 / Qwen / TTS | 모델별 실제 repository/license/acceptable use policy 검토, 계열 전체를 동일 라이선스로 가정하지 않음 |
| FLUX.2 Klein 4B / 9B / FLUX 3 | 4B Apache-2.0, 9B 비상업 제한, FLUX 3 Kommunity License 자격 및 사용 조건 검토 [S47–S49] |
| ComfyUI | 코드 라이선스 및 외부 custom node의 배포·상용 조건 확인 |
| fal / Kling / Google / ElevenLabs | 서비스 약관, 상업 사용, 입력·출력 권리, 데이터 처리, 금지 콘텐츠 |
| n8n | 내부 업무와 외부 제품 제공의 허용 범위 구분 [S18] |
| Remotion | 자동 영상 서비스/배치 렌더의 라이선스 및 가격 요건 [S20] |
| FFmpeg | 빌드별 LGPL/GPL 및 배포 조건, 코덱·폰트 라이선스 [S21] |

### 14.3 보안 및 운영 통제

- API 키/OAuth refresh token은 Secret Manager 또는 KMS 기반 암호화 저장. Git, 브라우저, 로그, 프롬프트에 노출 금지. 최소 권한과 키 회전.
- Webhook은 공급자 공식 서명 검증, timestamp/replay 검사, payload size 제한, 이벤트 중복 제거. 서명 지원 상세를 검증하고 미지원이면 해당 payload를 신뢰하지 않고 인증된 provider 조회로 상태 재확인.
- 파일 업로드 MIME magic, 최대 크기/길이, 악성 파일 및 decompression risk 확인. FFmpeg는 argv 방식 호출(shell interpolation 금지), 시간/CPU/메모리 제한, 격리된 작업 디렉터리.
- 임의 URL fetch 제한(SSRF): private/link-local 주소, 리디렉션, 허용 도메인, 파일 크기 검증. provider 반환 URL도 예외 없이 검증. signed URL 만료 및 최소 권한 적용.
- ComfyUI 임의 사용자 graph/custom node 실행 금지. 신뢰된 템플릿의 정해진 입력만 patch. 비공개 로컬 AI 서버를 외부에 직접 공개 금지.
- 백업: DB 및 workflow manifest 정기 백업/복원 테스트. 파일 보관 기간 예시 원본/실패 30일, 승인 최종본 180일(고객 계약 우선). 비용·권리 감사 이력은 별도 정책.
- 관측: queue wait, generation latency, GPU memory pressure, job error rate, estimated vs actual cost, platform publish failure, token expiry, disk watermark. request ID와 project ID를 correlation ID로 기록하고 개인정보는 마스킹.

## 15. MVP 병렬 개발 로드맵·완료 기준

| 주 | 공통 작업 | 광고/커머스 | 엔터테인먼트 | 검증 산출물 |
|---|---|---|---|---|
| 1 | DB·권리·예산·fixture·모델 PoC | 실제 제품 촬영, 권리 및 claim 등록, 실제 PNG 합성 | Wan/Kling 동일 안무 짧은 비교 | 광고 5초 합성, 댄스 3초, 로그 |
| 2 | Provider Adapter, queue, 비용 ledger | 제품/브랜드/캠페인 API, 1종 수동 제품 등록 | 모션 전이 adapter | 두 목적의 mock end-to-end |
| 3 | DAG compiler, 씬별 입력/버전, 렌더 | PRODUCT_SHOWCASE/COMEDY 20~30초 | DANCE 20~30초 | 두 실제 렌더, QA 리포트 |
| 4 | 대본·스토리보드·TTS·편집 | MINIATURE/UGC 제한형, 제휴 수동 링크 | DRAMA/SITCOM 제한형 | 광고·드라마 최소 1편씩 |
| 5 | 관리자 승인, 보안, 발행 테스트 | 광고 고지/상품 일치/CTA, 고객 승인 | 캐릭터/동작 QA | 승인 바인딩, 재생성, 차단 테스트 |
| 6 | OAuth, 플랫폼별 예약/실패 복구 | 쿠팡 공식 API 권한 검증 또는 수동 fallback, 정산 CSV | 테스트 계정 발행 | 두 플랫폼 검증, 링크 실기기 확인 |
| 7 | 성과 수집, 정책 감사 | 자체 판매/제휴 수익, 소재 비교, B2B 납품 | 유지율/조회수 비교 | 수익/원가 리포트 |
| 8 | 회귀 테스트, 운영 매뉴얼, 출시 판단 | 고객 후보 영업용 포트폴리오, 첫 주문/리포트 테스트 | 채널 운영, 품질 비교 | 초기 MVP 승인 또는 범위 축소 |

8주는 직장 병행 1인 개발의 계획 목표. 권한 심사나 생성 성능에 따라 연장하며 기능이 미완성인 경우 차단 상태로 유지한다. 광고를 후순위로 미루지 않는다. P0 출시 게이트: 광고/모션/드라마 실제 20~40초 최소 1편씩, 상품 등록→검수→승인→구매 경로 및 성과 import, 최소 두 플랫폼 테스트 계정 발행(권한 없으면 미출시), 실패 시 안전하게 복구, 예산/권리/광고 하드 실패 차단. SaaS 결제는 제외.

### 15.1 Codex 구현 순서

1. README, 본문 및 광고 설계, JSON schema, `workflow-template.example.json` 읽기. ADR과 API contract, fixtures 우선. 실제 키 없이 mock으로 두 vertical slice를 구현한다.
2. 로컬 Mac 성공 그래프를 export, ComfyUI adapter 및 fal/cloud adapter. 동시에 실제 상품 사진을 이용한 deterministic compositing 및 product version/claim 관리.
3. DAG compiler와 snapshot hash, 비용 예약, worker, local GPU semaphore, 부분 재생성. 광고 및 모션 공통 편집/QA.
4. 광고 대본/UGC/드라마/시트콤 제한형과 실제 상품·권리·고지 QA. 모델은 registry에서 개별 활성화.
5. 고객 검수 및 관리자 승인, SNS 계정 권한 검증, 제휴 상품 수동/공식 API 전환, 리포트 import. 클릭 경로와 광고 표시 실기기 검증.
6. 실행 결과, 비용, 오류, 실제 클릭·주문 집계를 보고 Go/No-Go. 광고 제작비 상한 초과 시 정지 이미지+합성으로 대체하거나 캠페인 중단.

### 15.2 테스트 케이스

기존 테스트는 모두 유지한다. T01 로컬 외부 호출 차단, T02 중복 요청, T03 동시 예산, T04 submit unknown, T05 webhook replay, T06 단일 GPU, T07 OOM, T08 부분 재생성, T09 권리 만료, T10 승인 후 수정, T11 부분 게시, T12 권한, T13 SSRF/경로 traversal, T14 MP4 전체 decode. 광고 및 교차 목적 테스트는 `ACCEPTANCE_TESTS.md`에 별도 명시한다.

### 15.3 초기 운영 실험

목표 50편: 댄스 10, 드라마 10, 자사 제품 10, 제휴 10, 프리미엄 제품 5, UGC 5. 모두 제작할 의무는 없으며 첫 6~10편 결과와 예산 한도로 다음 배치를 승인한다. 최초 1주 산출물은 모션 비교뿐 아니라 실제 제품 사진 기반 광고 합성 테스트와 상품/claim fixture이다.

## 16. 공식 문서 및 확인 사항

2026-12-11 확인 기준. 신규 계정의 모델 접근/권한, 실제 Mac 실행 호환성 및 실청구는 미검증. 일부 링크는 수시 변경되므로 개발 시 재확인한다.

| ID | 자료 | 링크 |
|---|---|---|
| S1 | ComfyUI 공식 README / macOS 지원 | https://github.com/Comfy-Org/ComfyUI |
| S2 | Wan2.2 Animate 공식 ComfyUI 템플릿, 가중치 및 노드 | https://docs.comfy.org/tutorials/video/wan/wan2-2-animate |
| S3 | Wan Animate 2 공식 ComfyUI 템플릿 | https://docs.comfy.org/tutorials/video/wan/wan-animate-2 |
| S4 | Wan2.2 Animate 공식 가중치·라이선스 | https://huggingface.co/Wan-AI/Wan2.2-Animate-14B |
| S5 | Wan2.2 공식 코드·모델 설명 | https://github.com/Wan-Video/Wan2.2 |
| S6 | 제3자 GGUF 변환 모델 후보(별도 검토) | https://huggingface.co/QuantStack/Wan2.2-Animate-14B-GGUF |
| S7 | Ollama API 및 Qwen3 태그 | https://docs.ollama.com/api/chat / https://ollama.com/library/qwen3 |
| S8 | ComfyUI HTTP/WebSocket routes | https://docs.comfy.org/development/comfyui-server/comms_routes |
| S9 | Google Flow 제품 업데이트 | https://blog.google/innovation-and-ai/models-and-research/google-labs/new-creative-controls-google-flow/ |
| S10 | Gemini API 가격 | https://ai.google.dev/gemini-api/docs/pricing |
| S11 | Google 모델 종료 안내 및 포럼의 Omni 전환 사례 | https://ai.google.dev/gemini-api/docs/deprecations / https://discuss.ai.google.dev/t/veo-models-missing-from-listmodels-and-return-404-on-paid-tier-1-prepaid-project/208594 |
| S12 | Kling Motion Control 가격 및 비교 | https://fal.ai/kling-motion-control |
| S13 | Kling V3 Pro API | https://fal.ai/models/fal-ai/kling-video/v3/pro/motion-control/api |
| S14 | Wan Animate Replace API | https://fal.ai/models/fal-ai/wan/v2.2-14b/animate/replace |
| S15 | ElevenLabs TTS timing | https://elevenlabs.io/docs/api-reference/text-to-speech/convert-with-timestamps |
| S16 | YouTube 업로드·리소스·변경 이력 | https://developers.google.com/youtube/data/guides/uploading_a_video / https://developers.google.com/youtube/data/reference/rest/v3/videos / https://developers.google.com/youtube/data/revision_history |
| S17 | Meta Instagram Content Publishing | https://developers.facebook.com/documentation/instagram-platform/content-publishing |
| S18 | n8n 라이선스 안내 | https://support.n8n.io/article/can-i-use-your-license-for-my-use-case |
| S19 | YouTube 수익화 및 AI 표시 정책 | https://support.google.com/youtube/answer/1311392 / https://support.google.com/youtube/answer/14328491 |
| S20 | Remotion 라이선스·가격 | https://www.remotion.dev/docs/license/pricing |
| S21 | FFmpeg 문서 및 법적 안내 | https://ffmpeg.org/documentation.html / https://ffmpeg.org/legal.html |
| S22 | fal queue API | https://fal.ai/docs/documentation/model-apis/inference/queue |
| S23 | MLX Audio | https://github.com/Blaizzy/mlx-audio |
| S24 | BullMQ 문서 | https://docs.bullmq.io/ |
| S25 | Nano Banana 3 공개 및 1K 요금 | https://cloud.google.com/blog/products/ai-machine-learning/announcing-nano-banana-3 |
| S26 | Nano Banana 3 모델 ID 및 개발 가이드 | https://docs.cloud.google.com/gemini/platform/models/gemini/nano-banana-3 |
| S27 | Google Cloud 표준/Flex/Priority 가격 | https://cloud.google.com/model-garden/pricing?hl=ko |
| S28 | Nano Banana 3 API 개발 가이드 | https://docs.cloud.google.com/gemini/platform/models/guides/gemini-nano-banana-3 |
| S29 | Google Cloud 모델 수명주기 | https://docs.cloud.google.com/gemini/platform/models/model-versions |
| S30 | GPT-6.2 Sol API, 표준 가격 | https://developers.openai.com/api/docs/models/gpt-6.2-sol |
| S31 | OpenAI 표준 가격, GPT-6.2 Astra 및 Image | https://developers.openai.com/api/docs/pricing?image-pricing-expanded=true&latest-pricing-expanded=true |
| S32 | GPT Image 2.6 API | https://fal.ai/gpt-image-2.6 |
| S33 | Gemini 3.5 Flash 모델 | https://docs.cloud.google.com/gemini/platform/models/gemini/3-5-flash |
| S34 | Gemini Omni 1.2 Flash 모델 | https://docs.cloud.google.com/gemini/platform/models/gemini/omni-1-2-flash |
| S35 | Kling 4.0 I2V 현재 가격 | https://fal.ai/models/kling/v4/image-to-video |
| S36 | Kling 4.0 Flash I2V | https://fal.ai/models/kling/v4/flash/image-to-video |
| S37 | H3 Max I2V 현재 가격 | https://fal.ai/models/minimax/h3-max/image-to-video |
| S38 | Wan 3.0 API 및 해상도 가격 | https://fal.ai/wan-3 |
| S39 | Seedance 2.5 US I2V | https://fal.ai/models/bytedance/seedance-2.5/us/image-to-video |
| S40 | Seedance 2.5 Flash I2V | https://fal.ai/models/bytedance/seedance-2.5/flash/image-to-video |
| S41 | ElevenLabs API 요금 | https://elevenlabs.io/pricing/api |
| S42 | ElevenLabs 모델 및 ID | https://elevenlabs.io/docs/overview/models/ |
| S43 | Qwen4 공식 출시 및 가중치 | https://github.com/QwenLM/Qwen4 |
| S44 | Ollama Qwen4 패키지 | https://ollama.com/library/qwen4 |
| S45 | Qwen3.5 태그와 용량 | https://ollama.com/library/qwen3.5 |
| S46 | FLUX.2 Klein ComfyUI 공식 템플릿 | https://docs.comfy.org/tutorials/flux/flux-2-klein |
| S47 | FLUX.2 Klein 4B Apache-2.0 / 9B 제한 | https://huggingface.co/black-forest-labs/FLUX.2-klein-4B |
| S48 | FLUX 3 Image Klein 최신 가중치 및 라이선스 | https://huggingface.co/black-forest-labs/flux-3-image-klein |
| S49 | FLUX 3 Kommunity License 전문 | https://huggingface.co/black-forest-labs/flux-3-image-klein/blob/main/LICENSE.md |
| S50 | Qwen3-TTS 공식 저장소 | https://github.com/QwenLM/Qwen3-TTS |
| S51 | MLX Audio Qwen3-TTS 호환 모델 | https://github.com/Blaizzy/mlx-audio/blob/main/docs/models/tts/qwen3-tts.md |
| S52 | Runway 모델 가격 및 ID | https://docs.dev.runwayml.com/guides/models/ |
| S53 | H3 Max 이미지 기반 lip sync | https://fal.ai/models/minimax/h3-max/lip-sync/image-to-video |
| S54 | fal 비용 조회 및 estimate API | https://fal.ai/docs/documentation/model-apis/pricing |
| S55 | Gemini 3.8 Flash 등 Developer API 가격 | https://ai.google.dev/gemini-api/docs/pricing?sid=4323e669-367d-4e2f-b0be-2b51d68ae70f |
| S56 | GPT Image 2.6 Sunburst 공개 토큰 단가 | https://fal.ai/learn/tools/best-text-to-image-apis-2026 |
| S57 | Claude 최신 API 모델 및 기본 단가 | https://platform.claude.com/docs/en/models/overview?trk=feed_main-feed-card_feed-article-content |
| S58 | Gemini 4 Hydrogen 모델/동영상 QA/structured output | https://docs.cloud.google.com/gemini/platform/models/gemini/4-hydrogen |
| S59 | Gemini 4 모델 전체 목록 | https://docs.cloud.google.com/gemini/platform/models/google-models |
| S60 | Gemini 4 SDK 마이그레이션 | https://docs.cloud.google.com/gemini/platform/models/start/get-started-with-gemini-4 |

**설계 확정 전 남은 의사결정:** 사용자 실제 월 생산량과 허용 원가, 콘텐츠 장르 우선순위, 권리 확보 전략, Mac 실제 생성 성능, 각 API 계정 승인 여부. 본 설계에서는 1인 운영, 광고와 엔터테인먼트 동시 MVP(광고 사업 검증 우선), 수동 발행 승인, 30초 기준, 로컬 동시성 1을 기본값으로 가정하였다.

## 17. 광고·커머스 설계 연결 및 이행

`COMMERCE_ADVERTISING_DESIGN.md`는 본 문서의 필수 일부로, 상품 버전, campaign, claim evidence, 광고 권리, 합성, 제휴 링크, 매출 정산, 출시 차단 및 정책 출처의 상세 계약을 정의한다. `project.schema.json`은 v2 신규 계약, `script.schema.json`은 공통 장면 계약이다. `workflow-template.example.json`은 실행 가능한 ComfyUI/n8n 그래프가 아니라 DAG 설계 예시다. 기존 API·가격은 v1.1 검토 자료를 그대로 참고하며 실제 계정 가격 및 모델 ID는 재확인한다.
