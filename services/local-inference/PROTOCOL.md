# Local Inference Worker — implementation protocol

Binding conventions for everything under `services/local-inference/` and for the NestJS adapter that talks to it.
The design source is `LOCAL_INFERENCE_DESIGN.md` and `local-worker.schema.json` (repo root). Where this file is more
specific than the design, this file wins for the implementation; where they disagree, fix this file.

## 1. Host layout

`ACS_LOCAL_HOME` (default `~/AIStudio`) is outside the repository.

| Path | Content |
|---|---|
| `models/` | Downloaded model packs. Read-only at inference time. |
| `venvs/<name>/` | One Python venv per backend family (dependencies conflict). Created with `uv venv --python 3.12`. |
| `src/<project>/` | Git checkouts of community ports, pinned to a commit recorded in the profile file. |
| `staging/inputs/<assetId>.<ext>` | Pre-staged input assets. Exactly one file per asset ID. Written by the NestJS adapter. |
| `cache/jobs/<workerJobId>/` | Per-job working directory: `runner-input.json`, logs, temporary outputs. |
| `artifacts/<objectKey>` | Final immutable outputs. `objectKey = jobs/<workerJobId>/<role>.<ext>`. |
| `run/gpu.lock` | Host-wide GPU lock (see §4). |
| `run/worker.sqlite` | Worker job store. |

Asset IDs and worker job IDs match `^[A-Za-z0-9_-]+$`. Anything else is rejected before touching the filesystem.

## 2. HTTP API (worker side, `/v1`)

Binds `127.0.0.1:8190` by default (`ACS_LOCAL_INFERENCE_HOST`, `ACS_LOCAL_INFERENCE_PORT`).
Every route except `/v1/health/live` requires `Authorization: Bearer $ACS_LOCAL_INFERENCE_TOKEN`.
The worker refuses to start without a token unless `ACS_LOCAL_INFERENCE_ALLOW_NO_TOKEN=true` (tests).

Error body, every non-2xx: `{"error": {"code": "...", "retryable": bool, "message": "...", "correlationId": "..."}}`.
Requests may send `X-Correlation-Id`; the worker echoes it or generates one.

| Route | Success | Notes |
|---|---|---|
| `GET /v1/health/live` | `200 {"status":"ok"}` | Process only. No auth. |
| `GET /v1/health/ready` | `200` or `503`, same body | `{"ready":bool,"protocolVersion":"2.1","status":"READY\|BUSY\|DRAINING\|UNHEALTHY","draining":bool,"slots":{"max":1,"busy":0\|1,"queued":n},"checks":{"assetPaths":bool,"disk":bool,"memory":bool,"metal":bool},"reasons":[...]}`. BUSY is still ready. |
| `GET /v1/worker` | `200` | The `worker` object of `local-worker.schema.json`. |
| `GET /v1/resources` | `200` | The `resources` object of the schema. |
| `GET /v1/models` | `200 {"models":[Model]}` | Installed profiles only. |
| `GET /v1/models/{profileKey}/capabilities` | `200 Model` | `404 MODEL_NOT_INSTALLED`. |
| `POST /v1/jobs` | `202 jobStatus` | Body is `jobRequest`. See idempotency below. |
| `GET /v1/jobs/{workerJobId}` | `200 jobStatus` | `404 JOB_NOT_FOUND`. |
| `GET /v1/jobs?idempotencyKey=...` | `200 jobStatus` | Reconcile after a lost response. `404 JOB_NOT_FOUND`. |
| `GET /v1/jobs/{workerJobId}/metrics` | `200 Metrics` | Extension; `jobStatus` itself stays schema-exact. |
| `POST /v1/jobs/{workerJobId}/cancel` | `202 jobStatus` (cancel requested) or `200 jobStatus` (already terminal) | Idempotent. |

`Model`: `{"profileKey","profileRevision","executionBackend","capabilities":[...],"inputRoles":{"<CAPABILITY>":["role",...]},"supportedOutputs":[{"width","height","fps","minDurationMs","maxDurationMs"}],"modelDigest":string|null,"smokeStatus":"NOT_RUN|PASS|FAIL","enabled":bool}`.

`Metrics`: `{"queuedAt","startedAt","finishedAt","loadSec","inferenceSec","maxRssBytes","mlxPeakBytes","swapStartBytes","swapMaxBytes","memoryPressureMax","runner":{...free-form runner metrics}}`. Unknown values are `null`.

`POST /v1/jobs` rules:

- Persist the accepted job and its idempotency key before responding 202.
- Same `idempotencyKey` and byte-equivalent canonical request: `200` with the existing `jobStatus`. Same key, different request: `409 IDEMPOTENCY_CONFLICT`.
- `422`: `INVALID_REQUEST` (schema), `MODEL_NOT_INSTALLED`, `CAPABILITY_UNSUPPORTED`, `PROFILE_REVISION_MISMATCH`, `INVALID_ASSET` (missing staged file, sha256 mismatch, missing required role), `OUTPUT_UNSUPPORTED`.
- `429 QUEUE_FULL` and `503 DISK_LOW | MEMORY_PRESSURE | DRAINING` carry `Retry-After` and `retryable: true`.
- `executionMode` is `LOCAL_ONLY` or `HYBRID`; the worker never makes outbound network calls either way. Runners run with `HF_HUB_OFFLINE=1`, `TRANSFORMERS_OFFLINE=1`.

Job states: `QUEUED → LOADING → RUNNING → SUCCEEDED | FAILED`, `CANCEL_REQUESTED → CANCELLED`. Progress is monotonic.
A succeeded job is immutable; a late cancel returns it unchanged. On restart, jobs found in `LOADING`/`RUNNING`
become `FAILED` with `WORKER_RESTARTED` (retryable), and `QUEUED` jobs are re-queued.

TTS 모델 목록의 선택 필드 `voiceProfileIds`는 프로필이 명시적으로 제공하는 내장 화자 ID다. 이 필드는 화자 이름을 제외한 실행기 옵션 및 호스트 경로를 노출하지 않는다. `voiceSettingsDigest`는 속도 등 실제 옵션이 달라졌을 때 미리 듣기 캐시를 무효화할 수 있도록 설정을 해시한 값이다. Qwen CustomVoice에서 화자 ID가 생략되면 기본 화자를 사용하고, 지정한 ID를 프로필이 제공하지 않으면 `VOICE_UNAVAILABLE`로 실패한다.

Stable error codes: `MODEL_NOT_INSTALLED`, `CAPABILITY_UNSUPPORTED`, `INVALID_ASSET`, `DEVICE_UNSUPPORTED`, `GPU_OOM`,
`DISK_LOW`, `MEMORY_PRESSURE`, `CANCELLED`, `RUNNER_FAILED`, `RUNNER_TIMEOUT`, `OUTPUT_INVALID`, `WORKER_RESTARTED`.

## 3. Runner protocol

One job = one subprocess, so all model memory is returned to the OS when it exits. The worker never imports MLX.

```
<ACS_LOCAL_HOME>/venvs/<venv>/bin/python services/local-inference/runners/<runner>.py --job <jobdir>/runner-input.json
```

`runner-input.json`:

```json
{
  "profileKey": "ltx25.mlx.q4",
  "capability": "IMAGE_TO_VIDEO",
  "modelDir": "/abs/path/to/pack",
  "parameters": {"prompt": "...", "negativePrompt": "...", "language": "ko", "voiceProfileId": "...", "motionCaption": "...", "seed": 42},
  "output": {"width": 480, "height": 848, "fps": 24, "durationMs": 3000},
  "inputs": [{"role": "keyframe", "assetId": "...", "path": "/abs/staged/file.png"}],
  "outDir": "/abs/jobdir/out",
  "options": {"...": "fixed per-profile values from profiles.d, never from the caller"}
}
```

Runner obligations:

- Emit JSON lines on stdout: `{"event":"progress","stage":"LOADING"|"RUNNING","progress":0.0-1.0}`. Anything else goes to stderr.
- Write output files into `outDir` and finish by writing `outDir/runner-result.json`:
  `{"artifacts":[{"role":"video","file":"video.mp4","contentType":"video/mp4"}],"metrics":{"loadSec":..,"inferenceSec":..,"mlxPeakBytes":..},"error":null}`.
  Allowed content types: `video/mp4`, `audio/wav`, `image/png`, `application/json`.
- On failure exit non-zero and, when possible, write `{"artifacts":[],"metrics":{...},"error":{"code":"GPU_OOM","retryable":false,"message":"..."}}`.
- Handle `SIGTERM` by stopping at the next safe point and exiting with code 143 (cancel).
- Use only the staged paths, `modelDir`, and `options`. No network, no weight downloads, no paths or shell arguments from `parameters`.
- Must be runnable standalone for smoke tests: `gpu_lock.py -- <venv python> runners/<runner>.py --job input.json`.

The worker computes sha256, byte size and content sniffing of every output, probes media with `ffprobe`, and only
then moves the files to `artifacts/` atomically.

## 4. Host GPU lock

`tools/gpu_lock.py` (stdlib only). Every process that loads a model on Metal must hold it — the worker for each job,
and any manual smoke run:

```
python3 services/local-inference/tools/gpu_lock.py --label "ltx q4 smoke" -- <command> [args...]
```

It blocks until the lock is free (default wait 2 h), records the holder in `run/gpu.lock.json`, runs the command,
samples memory while it runs and prints a one-line JSON summary (`maxRssBytes`, `swapStartBytes`, `swapMaxBytes`,
`memoryPressureMax`, `wallSec`, `abortedBy`) to stderr when it finishes. A watchdog terminates the command when swap
grows by more than `--max-swap-growth-gb` (default 12) or memory pressure stays CRITICAL for `--critical-sec` (default 45).

## 5. Installed-profile inventory

`profiles.d/*.json`, one file per backend family, merged at worker start. A profile only appears in `/v1/models`
when its venv, runner and `modelDir` exist.

```json
{
  "profiles": [{
    "profileKey": "ltx25.mlx.q4",
    "profileRevision": "2026-12-12.1",
    "executionBackend": "MLX_NATIVE",
    "capabilities": ["TEXT_TO_VIDEO", "IMAGE_TO_VIDEO"],
    "inputRoles": {"TEXT_TO_VIDEO": [], "IMAGE_TO_VIDEO": ["keyframe"]},
    "supportedOutputs": [{"width": 480, "height": 848, "fps": 24, "minDurationMs": 1000, "maxDurationMs": 5000}],
    "venv": "ltx-mlx",
    "runner": "ltx_mlx.py",
    "modelDir": "dgrauet/ltx-2.5-mlx-q4",
    "source": {"repo": "https://github.com/...", "commit": "<sha>", "packages": {"mlx": "x.y.z"}},
    "options": {},
    "timeoutSec": 3600,
    "enabled": true,
    "smokeStatus": "NOT_RUN"
  }]
}
```

Profile keys for the packs on this machine:

| profileKey | Pack (`models/…`) | Capabilities | Input roles |
|---|---|---|---|
| `qwen35.9b.mlx` | `mlx-community/Qwen3.5-9B-4bit` | SCRIPT | — |
| `qwen35.9b.mlx.quality` | Same pack through mlx-vlm | QUALITY_CHECK | `video`, optional `reference_video` and `product_reference` |
| `flux2.klein4b.mlx` | `mlx-community/flux2-klein-4b-4bit` | IMAGE_GENERATE, IMAGE_EDIT | IMAGE_EDIT: `source_image` |
| `qwen.tts.0.6b.customvoice` | `mlx-community/Qwen3-TTS-12Hz-0.6B-CustomVoice-bf16` | TTS | — |
| `qwen.tts.1.7b.customvoice` | `mlx-community/Qwen3-TTS-12Hz-1.7B-CustomVoice-bf16` | TTS | — |
| `whisper.local` | `mlx-community/whisper-turbo` | STT | `audio` |
| `ltx25.mlx.q4` | `dgrauet/ltx-2.5-mlx-q4` | TEXT_TO_VIDEO, IMAGE_TO_VIDEO | I2V: `keyframe` |
| `ltx25.mlx.q8` | `dgrauet/ltx-2.5-mlx-q8` | TEXT_TO_VIDEO, IMAGE_TO_VIDEO | I2V: `keyframe` |
| `wan22.ti2v.mlx.q8` | `Anes1032/Wan2.2-TI2V-5B-mlx-q8` | TEXT_TO_VIDEO, IMAGE_TO_VIDEO | I2V: `keyframe` |
| `wan22.animate.mlx.move` | `Wan-AI/Wan2.2-Animate-14B` | MOTION_TRANSFER, CHARACTER_ANIMATION | `driving_video`, `character_image` |
| `wan22.animate.mlx.mix` | `Wan-AI/Wan2.2-Animate-14B` | CHARACTER_REPLACEMENT | `source_video`, `character_image`, `mask` |

SCRIPT, QUALITY_CHECK and STT results are a single `application/json` artifact (`role: "json"`). TTS is `audio/wav` (`role: "audio"`),
images `image/png` (`role: "image"`), video `video/mp4` (`role: "video"`).
QUALITY_CHECK samples four ordered frames from the candidate, up to four from a supplied motion reference, and accepts one registered product image as an optional visual reference. The JSON envelope contains the model text and `json: {hardFails, rubric}`. This frame-based scoring is applied together with the engine's rights, compliance and full-decode checks.

## 6. NestJS side (shared filesystem in development)

- Before `POST /v1/jobs` the adapter copies each input asset to `staging/inputs/<assetId>.<ext>` (temp file + rename).
- Artifacts are referenced as `acs-local://<objectKey>` and resolved against `ACS_LOCAL_ARTIFACT_DIR`
  (default `$ACS_LOCAL_HOME/artifacts`). Staging uses `ACS_LOCAL_STAGING_DIR` (default `$ACS_LOCAL_HOME/staging/inputs`).
- `manifestSha256` = sha256 of the canonical JSON of `{profileKey, profileRevision, capability, requiredCapabilities, inputs, output, parameters}`.
- `idempotencyKey` = `<attemptId>:<manifestSha256>`.
- Wire capability names follow `local-worker.schema.json` (`CHARACTER_REPLACEMENT`); the legacy internal
  `CHARACTER_REPLACE` is normalised at the adapter boundary.

Deferred: push registration/heartbeat (`/internal/v1/local-workers/*`), mTLS, object storage.
