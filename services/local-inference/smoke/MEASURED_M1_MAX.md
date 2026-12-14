# M1 Max 로컬 추론 실측

2026-12-12, Apple M1 Max, 통합 메모리 64 GiB. 시작 전 메모리 압력 NORMAL, 스왑 사용 약 13.2 GiB, 작업 볼륨 여유 405 GiB.

모델을 순차 실행했다. GPU 잠금에서 스왑 증가가 6 GiB를 넘거나 CRITICAL이 1초 이상 지속되면 중단했다. Q8은 직전 단계가 성공하고 CRITICAL에 도달하지 않았으며 스왑이 6 GiB 미만 증가했을 때만 해상도 또는 길이를 올렸다. 704×1280은 448×832 5초에서 NORMAL, 스왑 증가 3 GiB 미만, 프로세스 트리 RSS 42 GiB 미만을 확인한 뒤 실행했다.

| 단계 | 요청 | 로딩 s | 추론 s | MLX 피크 GiB | RSS 피크 GiB | 스왑 증가 GiB | 압력 | 결과 |
|---|---|---:|---:|---:|---:|---:|---|---|
| q8-1s | TEXT_TO_VIDEO 320×576, 1초, 24fps | 7.7 | 44.4 | 20.9 | 16.2 | 0.0 | NORMAL | ffprobe·전체 디코딩 통과, 1.042초 |
| q8-3s | IMAGE_TO_VIDEO 448×832, 3초, 24fps | 7.7 | 147.8 | 23.2 | 17.7 | 0.0 | NORMAL | ffprobe·전체 디코딩 통과, 3.042초 |
| q8-5s | IMAGE_TO_VIDEO 448×832, 5초, 24fps | 7.4 | 247.0 | 33.0 | 18.6 | 0.0 | NORMAL | ffprobe·전체 디코딩 통과, 5.042초 |
| q8-720p | IMAGE_TO_VIDEO 704×1280, 5초, 24fps | 7.6 | 603.1 | 29.6 | 18.6 | 0.0 | NORMAL | ffprobe·전체 디코딩 통과, 5.042초 |
| wan-animate-minimum | MOTION_TRANSFER 256×448, 1초, 16fps | — | — | — | — | 0.0 | NORMAL | model pack is not prepared, missing: original/process_checkpoint/pose2d/vitpose_h_wholebody.onnx (run this runner with --prepare) |
| q8-lowram | IMAGE_TO_VIDEO 704×1280, 5초, 24fps (저메모리) | 3.2 | 616.9 | 27.1 | 18.9 | 0.0 | NORMAL | ffprobe·전체 디코딩 통과, 5.042초 |
| wan-animate-recovery | MOTION_TRANSFER 256×448, 1초, 16fps | — | — | — | 16.4 | 7.9 | CRITICAL | swap grew 6.8 GiB |
| wan-animate-bounded | MOTION_TRANSFER 256×448, 0.313초, 16fps | 12.2 | 204.9 | 20.2 | 16.2 | 5.8 | CRITICAL | ffprobe·전체 디코딩 통과, 0.312초 (안전 기준 미충족) |
| wan-animate-release-pose | MOTION_TRANSFER 256×448, 0.313초, 16fps | 12.3 | 199.7 | 20.2 | 14.7 | 0.0 | NORMAL | ffprobe·전체 디코딩 통과, 0.312초 |

실행 입력, 원시 로그, ffprobe JSON과 MP4는 이 머신의 `$HOME/AIStudio/cache/smoke/acs-measured.gf0kf8` 아래 단계별 하위 폴더에 있다.

## 경량 프로필과 실제 워커 연동

- FLUX.2 Klein 480×848 생성·편집 PNG를 디코딩했고, Qwen3-TTS 0.6B·1.7B WAV를 끝까지 디코딩했다. Whisper Turbo의 한국어 왕복 결과에는 유효한 문장과 구간이 있었다.
- TS 어댑터와 실제 Python 워커를 통해 SCRIPT와 QUALITY_CHECK를 실행했다. SCRIPT는 한국어 5초 스토리보드의 스키마와 타임라인을 통과했고, QUALITY_CHECK는 네 프레임을 입력받아 요청한 다섯 기준의 JSON 점수를 반환했다.
- QUALITY_CHECK 워커 상태 `SUCCEEDED`, 로딩 4.7초, 추론 6.3초, MLX 피크 6.4 GiB.
- SCRIPT 워커 상태 `SUCCEEDED`, 로딩 2.0초, 추론 23.5초, MLX 피크 5.4 GiB.

- `applevision.scenecheck`(설명형 쇼츠 장면 검사, 2026-12-13): 광고 실행의 FLUX 키프레임(정지)과 LTX 3초 클립(`sampleEndMs` 3000)으로 런너를 직접 실행해 스키마에 맞는 `quality.json`을 받았다. 정지 0.75초·RSS 79 MB, 클립 7.6초·RSS 245 MB. 하드 실패 없음(클립 OCR `TA`, `dj`는 브랜드 단어 아님, 최대 특징 거리 0.11, 역방향 0.0). `smokeStatus` PASS.

## Q8 모드 비교

같은 704×1280, 5초 I2V, 시드 42에서 일반/저메모리 모드를 각각 실행했다. 둘 다 121프레임, 24fps, AAC 오디오 포함 5.042초 MP4를 생성했고 스왑 증가는 0이었다. 저메모리 모드는 일반 모드보다 추론이 13.8초 길었고 MLX 피크가 2.4 GiB 낮았다. 프로세스 트리 RSS는 약 0.3 GiB 높았다.

## Wan Animate 재검증

Wan 2.2 Animate 14B의 4-bit MLX move 경로를 고정했다. 공식 ViTPose 체크포인트는 외부 데이터 파일과 함께 설치된 디렉터리 구조였으며, 러너가 내부 `end2end.onnx`를 인식하도록 수정했다. 16프레임 재시도는 CPU 전처리 도중 스왑 한도를 넘어 중단됐다. CPU ONNX 세션의 최적화와 할당을 제한한 5프레임 재시도는 영상을 만들었으나 순간 CRITICAL이 관찰됐다. 두 포즈 세션을 MLX 모델을 로딩하기 전에 해제하는 방식으로 바꾼 뒤, 같은 5프레임 입력은 스왑 증가 0과 NORMAL 압력으로 통과했다. 이 통과 범위는 256×448, 16fps, 5프레임이다.
