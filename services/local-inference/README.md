# Local Inference Worker (`acs-worker`)

AI Creative Studio의 macOS arm64 네이티브 추론 워커. NestJS 어댑터가 loopback HTTP(`/v1`)로 작업을 맡기면, 워커는
작업 하나를 **런너 서브프로세스 하나**로 실행하고(호스트 GPU 잠금 보유), 결과 파일을 검증한 뒤 `artifacts/`에 원자적으로
등록한다. 구속력 있는 계약은 [`PROTOCOL.md`](./PROTOCOL.md)와 저장소 루트의 `local-worker.schema.json`이다. 이 문서는
설치·실행·테스트 방법과, 계약이 정하지 않은 부분을 워커가 어떻게 구현했는지를 적는다.

워커 프로세스는 MLX를 import하지 않고 외부 네트워크를 호출하지 않는다.

## 구성

| 경로 | 내용 |
|---|---|
| `acs_worker/` | 워커 패키지 (FastAPI + uvicorn, SQLite, jsonschema) |
| `acs_worker/app.py` | HTTP 라우트, 인증, correlation ID, 에러 본문, 수락 제어 |
| `acs_worker/scheduler.py` | 단일 슬롯 FIFO 스케줄러, 런너 실행·취소·타임아웃, 재시작 복구 |
| `acs_worker/store.py` | SQLite 작업 저장소 (`$ACS_LOCAL_HOME/run/worker.sqlite`) |
| `acs_worker/validation.py` | 요청 스키마, 프로필/역할/출력 튜플, 스테이징 파일·sha256 검증 |
| `acs_worker/outputs.py` | 결과 검증(매직 바이트, ffprobe, sha256)과 원자적 등록 |
| `acs_worker/profiles.py` | `profiles.d/*.json` 인벤토리 |
| `acs_worker/host.py` | `tools/gpu_lock.py` 로딩, 메모리·swap·디스크 측정 |
| `runners/mock_runner.py`, `profiles.d/mock.json` | GPU·모델이 필요 없는 MOCK 백엔드 |
| `tests/` | pytest (임시 `ACS_LOCAL_HOME`만 사용, `~/AIStudio`는 건드리지 않음) |
| `tools/gpu_lock.py` | 호스트 GPU 잠금 + ResourceSampler (수정하지 않고 그대로 사용) |

## 설치

Python 3.12, [uv](https://docs.astral.sh/uv/). 가상환경은 `services/local-inference/.venv` (gitignore 대상).

```bash
cd services/local-inference
uv sync            # .venv 생성 + 의존성 + dev 그룹(pytest, httpx2, rfc3339-validator)
```

mp4/wav 결과 검증에 `ffprobe`가 필요하다(`/opt/homebrew/bin/ffprobe` 또는 `PATH`). MOCK 런너의 mp4 생성에는 `ffmpeg`.

## 실행

```bash
cd services/local-inference
export ACS_LOCAL_INFERENCE_TOKEN="$(openssl rand -hex 32)"   # NestJS 쪽과 같은 값
uv run acs-worker                    # 또는: uv run python -m acs_worker
uv run acs-worker --check            # 설정과 프로필 인벤토리만 출력하고 종료 (서버·DB를 만들지 않음)
```

모델 없이 전체 경로를 시험하려면 MOCK 프로필을 켠다.

```bash
ACS_LOCAL_HOME=/tmp/acs-dev ACS_LOCAL_INFERENCE_TOKEN=devtoken ACS_LOCAL_INFERENCE_ENABLE_MOCK=true \
ACS_LOCAL_INFERENCE_PORT=18190 uv run acs-worker

curl -s localhost:18190/v1/health/live
curl -s -H 'Authorization: Bearer devtoken' localhost:18190/v1/models
curl -s -H 'Authorization: Bearer devtoken' -X POST localhost:18190/v1/jobs -d '{
  "attemptId":"a1","idempotencyKey":"a1:demo","profileKey":"mock.video","profileRevision":"2026-12-12.1",
  "capability":"TEXT_TO_VIDEO","requiredCapabilities":["TEXT_TO_VIDEO"],"executionMode":"LOCAL_ONLY",
  "manifestSha256":"0000000000000000000000000000000000000000000000000000000000000000",
  "inputs":[],"output":{"width":480,"height":848,"fps":24,"durationMs":2000},
  "parameters":{"prompt":"고양이 [[mock: delaySec=2]]","seed":3}}'
```

- 토큰이 없으면 시작하지 않는다(종료 코드 2). 테스트 전용 예외: `ACS_LOCAL_INFERENCE_ALLOW_NO_TOKEN=true`.
- 종료: `SIGTERM`/`Ctrl-C`. 실행 중인 런너는 SIGTERM → 유예 후 SIGKILL로 정리되고 그 작업은 `FAILED / WORKER_RESTARTED`
  (retryable)가 된다. 대기 중인 작업은 `QUEUED`로 남아 다음 시작 때 다시 실행된다.
- 드레인: `touch $ACS_LOCAL_HOME/run/worker.drain` → 새 작업은 `503 DRAINING`, readiness는 `DRAINING`. 파일을 지우면 해제.
  실행 중이거나 대기 중인 작업은 계속 처리한다.
- 같은 `ACS_LOCAL_HOME`에서 두 번째 워커는 시작을 거부한다(`run/worker.lock`).

## 테스트

LTX Q8, Wan Animate와 경량 프로필은 [M1 Max 실측 기록](./smoke/MEASURED_M1_MAX.md)에 실행 조건과 결과를 정리했다.

```bash
cd services/local-inference
uv run pytest            # 전체 (약 25초, GPU·모델 불필요, ffmpeg/ffprobe 필요)
uv run pytest -k cancel  # 일부
```

테스트는 `tmp_path` 아래의 임시 홈과 임시 `profiles.d`/`runners` 사본을 쓰고, 호스트 측정값은 가짜 probe로 고정한다.
`tests/test_restart.py::test_real_process_kill_9_and_restart`만 실제 `python -m acs_worker` 프로세스를 임의 포트에 띄운다.
모든 `jobStatus`/`worker`/`resources` 응답은 `local-worker.schema.json`으로 검증한다.

## 환경 변수

PROTOCOL.md가 정한 것:

| 변수 | 기본값 | 설명 |
|---|---|---|
| `ACS_LOCAL_HOME` | `~/AIStudio` | 호스트 레이아웃 루트 (§1) |
| `ACS_LOCAL_INFERENCE_HOST` / `ACS_LOCAL_INFERENCE_PORT` | `127.0.0.1` / `8190` | 바인드 주소 |
| `ACS_LOCAL_INFERENCE_TOKEN` | (필수) | Bearer 토큰 |
| `ACS_LOCAL_INFERENCE_ALLOW_NO_TOKEN` | `false` | 토큰 없이 시작 허용 (테스트 전용) |
| `ACS_LOCAL_ARTIFACT_DIR` | `$ACS_LOCAL_HOME/artifacts` | 결과 루트 (§6과 같은 변수) |
| `ACS_LOCAL_STAGING_DIR` | `$ACS_LOCAL_HOME/staging/inputs` | 입력 스테이징 (§6과 같은 변수) |

워커가 추가한 것:

| 변수 | 기본값 | 설명 |
|---|---|---|
| `ACS_LOCAL_INFERENCE_ENABLE_MOCK` | `false` | `executionBackend: "MOCK"` 프로필을 로드 |
| `ACS_LOCAL_MIN_FREE_DISK_GB` | `100` | 여유 디스크 하한. 미만이면 `503 DISK_LOW` |
| `ACS_LOCAL_MEMORY_BLOCK_LEVEL` | `CRITICAL` | 수락을 막는 메모리 압력 수준: `CRITICAL` \| `WARN` \| `OFF` |
| `ACS_LOCAL_INFERENCE_QUEUE_MAX` | `8` | 실행 중인 1건을 제외한 대기열 길이. 초과 시 `429 QUEUE_FULL` |
| `ACS_LOCAL_INFERENCE_RETRY_AFTER_SEC` | `15` | 429/503의 `Retry-After` |
| `ACS_LOCAL_INFERENCE_DEFAULT_TIMEOUT_SEC` | `3600` | 프로필에 `timeoutSec`가 없을 때의 런너 타임아웃 |
| `ACS_LOCAL_INFERENCE_CANCEL_GRACE_SEC` | `20` | SIGTERM 후 SIGKILL까지의 유예 |
| `ACS_LOCAL_GPU_LOCK_WAIT_SEC` | `7200` | 호스트 GPU 잠금 대기 한도. 초과 시 `FAILED / GPU_LOCK_TIMEOUT` |
| `ACS_LOCAL_MAX_SWAP_GROWTH_GB` | `12` | 작업 중 swap 증가 한도(0=끔). 초과 시 런너 종료, `FAILED / MEMORY_PRESSURE` |
| `ACS_LOCAL_CRITICAL_SEC` | `45` | CRITICAL 압력 지속 한도(0=끔). 초과 시 위와 같음 |
| `ACS_LOCAL_SAMPLE_INTERVAL_SEC` | `1` | ResourceSampler 주기 |
| `ACS_LOCAL_INFERENCE_PROFILES_DIR` | `./profiles.d` | 프로필 인벤토리 디렉터리 |
| `ACS_LOCAL_INFERENCE_RUNNERS_DIR` | `./runners` | 런너 디렉터리 |
| `ACS_LOCAL_WORKER_SCHEMA` | `<repo>/local-worker.schema.json` | 요청 검증에 쓰는 스키마 파일 |
| `ACS_LOCAL_FFPROBE` | `/opt/homebrew/bin/ffprobe` 또는 `PATH` | ffprobe 경로 |
| `ACS_LOCAL_INFERENCE_WORKER_ID` | `local-<hostname>` | `/v1/worker`의 `workerId` |
| `ACS_LOCAL_HARDWARE_PROFILE_ID` | `m1-max-64gb` | `/v1/worker`의 `hardwareProfileId` |
| `ACS_LOCAL_INFERENCE_LOG_LEVEL` | `info` | 로그 수준 |

이 머신은 평소에도 메모리 압력 WARN, swap 약 17 GB 상태일 수 있으므로 기본값은 CRITICAL에서만 수락을 막는다.

## 구현 메모 (PROTOCOL.md를 보충하는 부분)

### 요청 수락 순서 (`POST /v1/jobs`)

1. 인증 → JSON 파싱·스키마(`422 INVALID_REQUEST`; `NaN`/`Infinity`도 거부, 본문 1 MiB 초과는 `413 PAYLOAD_TOO_LARGE`).
2. 멱등성 조회. 같은 키가 있으면 요청 해시를 비교해 `200`(기존 `jobStatus`) 또는 `409 IDEMPOTENCY_CONFLICT`.
   재전송은 드레인·디스크 부족·대기열 초과 상태에서도, 스테이징 파일이 이미 지워졌어도 답을 받는다.
3. 드레인이면 `503 DRAINING`.
4. 프로필 검증: 설치·활성(`MODEL_NOT_INSTALLED`), revision(`PROFILE_REVISION_MISMATCH`), `capability`와
   `requiredCapabilities` 전체(`CAPABILITY_UNSUPPORTED`), 필수 입력 역할(`INVALID_ASSET`), 출력 튜플(`OUTPUT_UNSUPPORTED`).
5. 입력: asset ID 문자 집합 → 스테이징 파일 탐색 → sha256 (`INVALID_ASSET`).
6. 수락 제어: `503 DISK_LOW`, `503 MEMORY_PRESSURE`, `429 QUEUE_FULL` (모두 `Retry-After`, `retryable: true`).
7. SQLite에 `QUEUED`로 커밋(WAL, `synchronous=FULL`)한 뒤 `202`.

영구 오류(422)가 일시 오류(429/503)보다 먼저 판정된다.

- **요청 동등성**: 본문 전체의 canonical JSON(키 정렬, 공백 없음, UTF-8 그대로, `24.0`은 `24`로)의 sha256을 비교한다.
- **`manifestSha256`, `idempotencyKey` 형식은 검증하지 않는다.** 스키마 패턴만 확인하고 값은 저장만 한다.
- **비활성(`enabled: false`) 프로필**은 `/v1/models`에 `enabled: false`로 나오고, 작업 요청은 `422 MODEL_NOT_INSTALLED`.
- **입력 역할**: `inputRoles[capability]`의 역할이 모두 있어야 한다. 목록에 없는 추가 역할은 거부하지 않고 런너에
  그대로 전달한다(파일 존재와 sha256은 똑같이 검증).
- **출력 튜플**: 요청은 `supportedOutputs` 중 한 튜플과 통째로 일치해야 한다. 튜플이 값을 가진 `width`/`height`/`fps`는
  요청에 같은 값으로 있어야 하고, 튜플에서 null인 항목은 요청에 없어야 한다. 튜플에 `minDurationMs`/`maxDurationMs`가
  있으면 `durationMs`가 필요하고 범위 안이어야 한다. `supportedOutputs`가 빈 배열인 프로필(SCRIPT, TTS, STT)은 출력
  제약이 없으며 `output`을 그대로 런너에 넘긴다.
- **스테이징 파일**: `<stagingDir>/<assetId>.<ext>`에서 `<ext>`는 영숫자 한 덩어리여야 한다(`a1.png`은 되고
  `a1.png.part`, `.tmp-x-a1`, `a1`은 안 된다). 같은 ID로 파일이 둘 이상이거나 심볼릭 링크이면 `INVALID_ASSET`.
  sha256은 수락 시 한 번, 런너 시작 직전에 한 번 더 확인한다(그 사이에 바뀌면 `FAILED / INVALID_ASSET`).
- **ID**: asset ID와 worker job ID는 `^[A-Za-z0-9_-]+$`(전체 일치, 최대 200자). 맞지 않는 asset ID는 파일시스템에
  닿기 전에 `422 INVALID_ASSET`, 맞지 않는 job ID는 `404 JOB_NOT_FOUND`.

### 상태와 스케줄러

- `QUEUED → LOADING → RUNNING → SUCCEEDED | FAILED`, `CANCEL_REQUESTED → CANCELLED`.
- 스케줄러가 작업을 집는 순간 `LOADING`이 된다. 따라서 **호스트 GPU 잠금을 기다리는 시간도 `LOADING`**이다
  (수동 smoke 실행이 잠금을 쥐고 있을 때). 프로필 `timeoutSec`는 런너 프로세스가 시작된 시점부터 센다.
- `progress`는 런너의 `stage: "RUNNING"` 이벤트 값만 반영하고 절대 줄어들지 않는다. `LOADING` 단계 이벤트는 상태만
  유지하고 `progress`는 0에 둔다. 런너마다 진행률을 단계별로 다시 세기도 하고 전체로 세기도 해서, 어느 쪽이든 단조
  증가가 되도록 한 선택이다.
- 대기열 한도는 "실행 1건 + 대기 `QUEUE_MAX`건"이다.
- 취소: `QUEUED`는 즉시 `CANCELLED`(응답 `202`, 본문 상태 `CANCELLED`). 실행 중이면 `CANCEL_REQUESTED`로 바꾸고
  런너에 SIGTERM, 유예 후 프로세스 그룹에 SIGKILL, 종료 확인 후 `CANCELLED`. 이미 종료 상태면 `200`과 변경 없는 본문.
  취소 요청이 먼저였다면 런너가 성공으로 끝나도 결과를 등록하지 않고 `CANCELLED`가 된다.
- `CANCELLED` 작업의 `error`는 `{"code":"CANCELLED","retryable":false,...}`이다.
- 재시작: `LOADING`/`RUNNING` → `FAILED / WORKER_RESTARTED`(retryable), `CANCEL_REQUESTED` → `CANCELLED`, `QUEUED`는
  순서대로 재실행. 워커가 SIGKILL로 죽어 남은 런너 프로세스는 DB에 기록해 둔 pid(명령줄에 그 작업 디렉터리가 있을
  때만)로 찾아 종료한 뒤 대기열을 다시 연다. 커밋되지 않은 `artifacts/jobs/<id>`와 `artifacts/.incoming`도 치운다.

### 워커가 붙이는 오류 코드

| 코드 | retryable | 상황 |
|---|---|---|
| `RUNNER_FAILED` | false | 런너가 0이 아닌 코드로 끝났고 `runner-result.json`에 유효한 `error`가 없음 |
| (런너가 준 코드, 예: `GPU_OOM`) | 런너 값 | `runner-result.json`의 `error`를 그대로 사용 |
| `RUNNER_TIMEOUT` | true | 프로필 `timeoutSec` 초과 |
| `OUTPUT_INVALID` | false | 결과 파일 없음, 경로 이탈, 타입 불일치, ffprobe 실패, 아티팩트 0개 등 |
| `MEMORY_PRESSURE` | true | 작업 중 swap 급증 또는 CRITICAL 지속으로 워치독이 런너를 종료 |
| `GPU_LOCK_TIMEOUT` | true | 호스트 GPU 잠금을 한도 안에 얻지 못함 (PROTOCOL.md 목록에 없는 코드) |
| `WORKER_RESTARTED` | true | 워커 재시작·종료로 중단 |
| `MODEL_NOT_INSTALLED` / `INVALID_ASSET` | false | 수락 후 실행 전에 프로필이나 스테이징 파일이 사라지거나 바뀜 |
| `CANCELLED` | false | 취소 |

HTTP 전용 코드: `UNAUTHORIZED`(401), `NOT_FOUND`(404), `METHOD_NOT_ALLOWED`(405), `PAYLOAD_TOO_LARGE`(413),
`INTERNAL_ERROR`(500, retryable).

### 결과 등록

런너가 `0`으로 끝나면 `out/runner-result.json`의 각 아티팩트에 대해: 역할 이름(`^[A-Za-z0-9_-]{1,64}$`, 중복 불가),
허용 content type, `outDir` 안의 일반 파일(심볼릭 링크·경로 이탈 거부), 크기 > 0, 매직 바이트 판별 결과가 선언과
일치하는지 확인한다. mp4/wav는 `ffprobe`가 컨테이너와 video/audio 스트림을 확인해야 한다. 통과한 파일은
`artifacts/.incoming/<workerJobId>/<role>.<ext>`로 옮겨 sha256·bytes를 계산하고 읽기 전용(0444)으로 만든 다음,
디렉터리 전체를 `artifacts/jobs/<workerJobId>`로 **한 번의 rename**으로 공개하고 `SUCCEEDED`를 커밋한다.
`artifacts/jobs/` 아래에는 검증이 끝난 완전한 집합만 나타난다.

작업 디렉터리 `cache/jobs/<workerJobId>/`에는 `runner-input.json`, `runner.stdout.log`, `runner.stderr.log`가 남는다
(`out/`은 작업이 끝나면 지운다). 오래된 작업 디렉터리, 아티팩트, DB 행의 보존 정책은 아직 없다.

### 런너 환경

`<venv python> runners/<runner>.py --job <jobdir>/runner-input.json`, cwd는 작업 디렉터리, 자체 프로세스 그룹.
환경 변수는 워커의 것을 물려받되 `ACS_LOCAL_INFERENCE_TOKEN`, `PYTHONPATH`, `PYTHONHOME`은 제거하고,
`HF_HUB_OFFLINE=1`, `TRANSFORMERS_OFFLINE=1`, `HF_DATASETS_OFFLINE=1`, `PYTHONUNBUFFERED=1`, `ACS_LOCAL_HOME`,
`VIRTUAL_ENV`/`PATH`(프로필 venv의 `bin`이 맨 앞)를 설정한다.

### 헬스·인벤토리

- `GET /v1/health/ready`의 503은 에러 본문이 아니라 200과 **같은 본문**이다(PROTOCOL.md 표 그대로).
  `reasons` 값: `DRAINING`, `ASSET_PATHS_UNAVAILABLE`, `DISK_LOW`, `MEMORY_PRESSURE`, `DEVICE_UNSUPPORTED`,
  `SCHEDULER_NOT_RUNNING`, `FFPROBE_MISSING`.
- `checks.metal`은 "macOS arm64인가"만 본다. 워커가 MLX를 import하지 않기 때문이다.
- 프로필 파일은 시작할 때 한 번 읽는다(변경하면 재시작). venv python·런너 파일·`modelDir` 존재 여부는 조회할 때마다
  다시 확인한다. `modelDir`은 상대 경로면 `$ACS_LOCAL_HOME/models/` 기준이다.
- `modelDigest`는 프로필 파일의 `modelDigest` 값(없으면 null)이다. 워커가 모델 팩을 해시하지는 않는다.
- `/v1/resources.mlxPeakBytes`는 가장 최근에 끝난 작업의 런너가 보고한 값이다(보고하지 않았으면 null).
  `processResidentBytes`는 워커와 그 아래 런너 프로세스 트리의 RSS 합이다.
- `usesGpu: false`는 `executionBackend: "MOCK"` 프로필에서만 인정된다. 그 밖의 프로필은 항상 GPU 잠금을 잡는다.
  `venv: null`(워커 인터프리터 사용)과 `modelDir: null`도 MOCK 전용이다.

## MOCK 백엔드

`ACS_LOCAL_INFERENCE_ENABLE_MOCK=true`일 때만 로드된다. GPU 잠금 없이, 작지만 실제 파일을 만든다.

| profileKey | capability (필수 역할) | 출력 | `supportedOutputs` |
|---|---|---|---|
| `mock.video` | TEXT_TO_VIDEO, IMAGE_TO_VIDEO(`keyframe`), MOTION_TRANSFER·CHARACTER_ANIMATION(`driving_video`,`character_image`), CHARACTER_REPLACEMENT(`source_video`,`character_image`,`mask`) | `video.mp4` (ffmpeg lavfi, H.264) | 480x848, 848x480, 720x1280 @24fps, 1–10초 |
| `mock.image` | IMAGE_GENERATE, IMAGE_EDIT(`source_image`) | `image.png` | 1024x1024, 768x1344, 1344x768 |
| `mock.tts` | TTS | `audio.wav` | 없음 (`durationMs` 선택) |
| `mock.script` | SCRIPT | `json.json` | 없음 |
| `mock.stt` | STT(`audio`) | `json.json` | 없음 |

모두 `profileRevision: "2026-12-12.1"`. 프롬프트 안의 지시문으로 지연·실패를 주입한다(프로필 옵션
`allowPromptDirectives: true`일 때만. 값은 숫자·불리언·대문자 코드뿐이라 경로나 셸 인수가 될 수 없다).

```
"prompt": "제품 클로즈업 [[mock: delaySec=5 fail=GPU_OOM failAt=0.5]]"
```

| 지시문 | 뜻 |
|---|---|
| `loadSec=F`, `delaySec=F`, `steps=N` | LOADING/RUNNING 단계 시간, 진행률 이벤트 수 |
| `fail=CODE`, `failRetryable=B`, `failAt=F`, `exitCode=N` | `runner-result.json`에 오류를 쓰고 실패 |
| `noResult=true` | 결과 파일 없이 비정상 종료 (`RUNNER_FAILED`) |
| `ignoreSigterm=true` | SIGTERM 무시 (SIGKILL 경로 확인용) |
| `mlxPeakBytes=N` | 메트릭의 MLX peak 값 흉내 |
| `badOutput=KIND` | 깨진 결과: `MISSING_FILE`, `WRONG_TYPE`, `TRAVERSAL`, `EMPTY`, `SYMLINK`, `DUPLICATE_ROLE`, `BAD_ROLE`, `NO_ARTIFACTS`, `NO_RESULT`, `CORRUPT_MEDIA` (`OUTPUT_INVALID`) |

같은 값을 프로필 `options`에 고정해 둘 수도 있다. 단독 실행:
`python3 runners/mock_runner.py --job input.json` (입력 형식은 PROTOCOL.md §3).
