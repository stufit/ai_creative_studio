# M1 Max 64GB 모델 설치·실행 가이드

2026-12-12 기준. 모델 처리용 Python은 네이티브 arm64, Docker는 PostgreSQL 17과 Redis 7.4를 실행한다. 기기는 MacBook Pro M1 Max, 통합 메모리 64GB, SSD 2TB, Metal이다. NVIDIA CUDA 전용 체크포인트나 커널을 Mac에서 그대로 선택하지 않는다. 아래 명령은 후속 설치·검증 단계에 사용한다.

## 호스트 준비

`uname -m`은 arm64, `sw_vers`로 macOS 버전, `df -h`로 모델/작업 디스크를 확인한다. [Homebrew 공식 설치](https://brew.sh/) 후 [FFmpeg](https://formulae.brew.sh/formula/ffmpeg)와 [uv](https://docs.astral.sh/uv/getting-started/installation/)를 설치하고 추론 백엔드마다 venv를 분리한다. Python 예시는 3.11이며, 백엔드가 지정한 최신 지원 범위와 macOS 요구사항을 먼저 확인한다.

```sh
brew install ffmpeg uv
uv venv --python 3.11 .venv
source .venv/bin/activate
uv pip install mlx mlx-audio mlx-whisper
ffmpeg -version
```

MLX는 Apple 프로젝트, MLX Audio는 별도 커뮤니티 프로젝트, MLX Whisper는 Apple 예제 경로의 배포판이다. 버전은 smoke test 완료 조합으로 잠근다. [MLX 설치](https://ml-explore.github.io/mlx/build/html/install.html) · [MLX Audio](https://github.com/Neywa-Labs/mlx-audio) · [MLX Whisper](https://pypi.org/project/mlx-whisper/).

## 백엔드별 시작

| 경로 | 설치·시작·헬스 |
|---|---|
| Ollama | [macOS 설치](https://docs.ollama.com/macos) 후 앱 또는 `ollama serve`. 둘 중 하나만 실행. 태그는 `ollama pull qwen3.5:9b`, 모델 목록은 `curl -fsS http://127.0.0.1:11434/api/tags`. 로컬만 사용하도록 `OLLAMA_NO_CLOUD=1` 설정 및 네트워크 차단 검증. [태그](https://ollama.com/library/qwen3.5) · [Ollama FAQ](https://docs.ollama.com/faq) |
| ComfyUI | [Comfy Desktop 공식 Mac 설치](https://docs.comfy.org/installation/desktop/install) 또는 [수동 설치](https://docs.comfy.org/installation/manual_install). 수동 checkout/venv에서 공식 설치 단계 후 `python main.py --listen 127.0.0.1 --port 8188`. `curl -fsS http://127.0.0.1:8188/system_stats`로 확인. 템플릿과 노드·MPS 연산을 각각 pin. [LTX 템플릿](https://github.com/Lightricks/ComfyUI-LTXVideo/tree/master/example_workflows) · [FLUX.2 Klein](https://docs.comfy.org/tutorials/flux/flux-2-klein) |
| LTX Desktop | [공식 릴리스](https://github.com/Lightricks/LTX-Desktop/releases). 수동 비교에 사용. upstream은 macOS 26+ 로컬 생성, 32GB 최소 권장/48GB 권장, 디스크 100GB 이상(LoRA 사용 시 160GB 이상)을 안내. 현재 설치 build/model manifest를 기록하고 Cloud 기능은 로컬 비교에서 끈다. [요구사항](https://github.com/Lightricks/LTX-Desktop#system-requirements) |
| LTX MLX | [dgrauet/ltx-2-mlx](https://github.com/dgrauet/ltx-2-mlx) 커뮤니티 포트. 검토한 revision을 checkout하고 프로젝트 안에서 `uv sync --all-extras`. `uv run ltx-2-mlx --help` 및 `uv run ltx-2-mlx info --help`로 고정 revision 옵션을 확인. 예시는 사전 확보한 pack 경로만 받는다 |
| Wan TI2V / Wan Animate | [Wan2.2 공식 repo](https://github.com/Wan-Video/Wan2.2) reference는 CUDA 기준. Mac에서는 [ComfyUI Wan](https://docs.comfy.org/tutorials/video/wan/wan2_2), [Wan2.2 Animate](https://docs.comfy.org/tutorials/video/wan/wan2-2-animate), [Wan Animate 2](https://docs.comfy.org/tutorials/video/wan/wan-animate-2) 또는 [Spielberg MLX](https://github.com/dtellz/spielberg)의 pin된 README 설치 흐름을 검증 후 사용. Spielberg는 M4 Pro 48GB에서 검증을 보고한 커뮤니티 포트. M1 Max·모드별 벤치마크 전 API 등록 비활성 |
| Qwen3-TTS MLX | `mlx_audio.tts.generate --model /absolute/path/to/approved-pack --text "제품 소개입니다." --voice Vivian`은 CustomVoice 검증용 형태. Base/VoiceDesign은 문서의 함수·입력 계약을 사용. [포트의 모델 ID와 CLI](https://github.com/Neywa-Labs/mlx-audio/blob/main/docs/models/tts/qwen3-tts.md) |

커뮤니티 LTX 2.5 Distilled 문서의 CLI 형태는 다음과 같다. `-f 121`은 24fps에서 5초 근처의 고정 프레임 시험값이며, 실제 파일 시간과 frame grid를 ffprobe로 기록한다. 먼저 짧은 T2V smoke를 수행한 뒤 허가된 키프레임의 `--image` 옵션을 문서에 맞춰 추가한다.

```sh
uv run ltx-2-mlx generate --distilled --model /absolute/path/to/ltx-2.5-mlx-q4 \
  --prompt "A miniature studio with soft lighting" -f 121 --frame-rate 24 -o smoke.mp4
ffprobe -v error -show_streams -show_format -of json smoke.mp4
```

## 모델 위치와 용량

호스트 외부 경로 예시는 `~/AIStudio/models/{provider}/{model}/{revision}/`, 결과 staging은 `~/AIStudio/cache/jobs/`다. Hugging Face 캐시는 `HF_HOME`, Ollama 경로는 `OLLAMA_MODELS`, ComfyUI는 [extra paths config](https://docs.comfy.org/development/core-concepts/models)로 분리한다. 모델 파일·토크나이저·VAE·LoRA·노드 버전과 sha256을 manifest로 고정하고, 다운로드는 추론 프로세스와 분리된 승인 경로에서만 수행한다.

| pack | 공개 다운로드 용량 (약) | 메모리 판단 |
|---|---:|---|
| [LTX 2.5 Q4](https://huggingface.co/dgrauet/ltx-2.5-mlx-q4) | 47 GB | 초기 경량 후보. 64GB peak 미실측 |
| [LTX 2.5 Q8](https://huggingface.co/dgrauet/ltx-2.5-mlx-q8) | 75 GB | 디스크가 64GB를 넘어도 실행 가능성은 스트리밍·활성 메모리 실측으로 판단. 초기 low-RAM·짧은 클립부터 |
| [LTX 2.5 BF16](https://huggingface.co/dgrauet/ltx-2.5-mlx) | 120 GB | port가 low-RAM 동작을 보고. 본 장비 우선순위는 Q4/Q8 |
| [LTX 2.3 Q4](https://huggingface.co/dgrauet/ltx-2.3-mlx-q4) / [Q8](https://huggingface.co/dgrauet/ltx-2.3-mlx-q8) | 12 / 26 GB | 포트 표 Q4 16GB+, Q8 32GB+ 또는 low-RAM 16GB+. 동일 clip의 64GB peak 미실측 |
| Wan / Qwen / FLUX / Whisper | 선택한 pack과 보조 모델 파일 합산, 미고정 용량은 UNVERIFIED | 가중치 크기로 peak를 추정하지 않는다. 공식 CUDA 보고치는 비교 근거만 제공 |

pack 용량은 [포트 유지보수자 표](https://github.com/dgrauet/ltx-2-mlx#pre-converted-models) 기준 근사값이다. 단계 시작 시 다운로드·캐시 복사본·임시 렌더를 합산해 여유를 계산한다. 초기 운영 디스크 예비량 100GB, 시스템·Docker·편집기용 통합 메모리 예비량 12GB는 로컬 admission 정책의 시작값이다. 노란 압력이나 swap 지속 증가 시 새 job을 멈추고 profile 측정치로 조정한다. 빨간 압력 또는 반복 OOM은 프로필 사용 중지 후 짧은 프레임/낮은 해상도를 승인된 별도 시도로 실행한다.

Ollama는 `keep_alive: 0` 또는 `ollama stop qwen3.5:9b`로 해제한다. MLX는 실행 동기화 후 참조와 캐시를 해제하고, RSS가 회복되지 않으면 격리 subprocess를 종료한다. ComfyUI는 모델·VRAM 해제 기능을 고정된 버전에서 검증하고 잔류 시 관리형 프로세스를 재시작한다. 전처리·FFmpeg CPU 실행과 GPU 추론의 CPU 대체 가능성은 별개다.

## NestJS 연결 및 운영 순서

현재 `pnpm db:up`과 Mock 실행은 README 명령을 쓴다. 실제 Python 서버 entrypoint가 구현되면 호스트 서비스로 시작하고 `GET /v1/health/live`, `GET /v1/health/ready`, `GET /v1/models`, `GET /v1/resources`를 확인한 뒤 NestJS에 등록한다. 예정된 URL·토큰 변수는 `.env.example`에 주석으로 정의했다. ComfyUI, Ollama 등의 native health 경로와 자체 worker health는 분리한다. 현행 저장소에서 바로 실행 가능한 Python 서비스 시작 명령은 아직 없다. [등록·실행 계약](LOCAL_INFERENCE_DESIGN.md).
