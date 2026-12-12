#!/usr/bin/env python3
"""LTX 2.5 MLX video runner (PROTOCOL.md §3).

    <ACS_LOCAL_HOME>/venvs/ltx-mlx/bin/python services/local-inference/runners/ltx_mlx.py --job runner-input.json

Capabilities: TEXT_TO_VIDEO, IMAGE_TO_VIDEO (one input with role `keyframe`, pinned on frame 0).
Backend: the community port dgrauet/ltx-2-mlx, called in-process through `ltx_pipelines_mlx.DistilledPipeline`
(half-resolution distilled pass -> 2x latent upsample -> distilled refine, video + 48 kHz stereo audio in one mp4).

Output grid of that pipeline (taken from the port at run time, not re-implemented here):
  * width and height must both be multiples of 64 (two-stage: the half-resolution pass needs multiples of 32);
  * the frame count lives on 8k+1 (9, 17, 25, ... 121, ...).
An off-grid width/height is REJECTED (`OUTPUT_UNSUPPORTED`); the port itself would floor it silently.
`durationMs` is not a frame count, so it is mapped by `options.frameSnap`:
  * "ceil"  (default) the shortest grid clip that covers the requested duration
            (24 fps: 1000 ms -> 25 frames, 3000 ms -> 73, 5000 ms -> 121; never more than 7 frames longer);
  * "exact" reject unless round(durationMs * fps / 1000) is already on the grid.
The frame count actually rendered is reported in `metrics.numFrames` / `metrics.actualDurationMs`.

Everything that is not prompt / negativePrompt / seed / output / staged inputs comes from `options` (profiles.d).
No network: HF_HUB_OFFLINE=1 and TRANSFORMERS_OFFLINE=1 are forced and weights are read from `modelDir` only.

stdout carries protocol JSON lines only; the port's own output is redirected to stderr.
Exit codes: 0 ok, 2 rejected request, 1 runtime failure, 143 cancelled (SIGTERM / SIGINT).
"""
from __future__ import annotations

import argparse
import contextlib
import json
import math
import os
import secrets
import signal
import sys
import threading
import time
import traceback
from pathlib import Path
from typing import Any, Iterator

# --- protocol channel: keep the real stdout for JSON lines, send everything else (port prints, tqdm) to stderr ---
_PROTO = os.fdopen(os.dup(1), "w", buffering=1, encoding="utf-8")
os.dup2(2, 1)
sys.stdout = sys.stderr

# --- offline, always (PROTOCOL.md §2/§3) ---
for _k in ("HF_HUB_OFFLINE", "TRANSFORMERS_OFFLINE", "HF_DATASETS_OFFLINE", "HF_HUB_DISABLE_TELEMETRY"):
    os.environ[_k] = "1"

CAPABILITIES = ("TEXT_TO_VIDEO", "IMAGE_TO_VIDEO")
KEYFRAME_ROLE = "keyframe"
OUTPUT_FILE = "video.mp4"
RESULT_FILE = "runner-result.json"
EXIT_REJECTED, EXIT_FAILED, EXIT_CANCELLED = 2, 1, 143

# Files the distilled path of an LTX 2.5 pack reads. Checked up front so a broken pack fails before any load.
REQUIRED_PACK_FILES = (
    "embedded_config.json",
    "transformer-distilled.safetensors",
    "text_encoder.safetensors",
    "connector.safetensors",
    "tokenizer.json",
    "spatial_upscaler_x2_v1_0.safetensors",
    "vae_encoder_conv.safetensors",
    "vae_decoder_conv.safetensors",
)
AUDIO_PACK_FILES = ("audio_vae.safetensors", "vocoder.safetensors")

# Fixed per-profile settings. Unknown keys are rejected so a typo in profiles.d cannot be ignored silently.
DEFAULT_OPTIONS: dict[str, Any] = {
    "pipeline": "distilled",       # only mode this runner drives (the packs on this host carry no dev transformer)
    "stage1Steps": None,           # None = the port's full distilled table (8)
    "stage2Steps": None,           # None = the port's full refine table (3)
    "lowRam": False,               # port --low-ram: stream transformer blocks from disk
    "allowedFps": [24],
    "frameSnap": "ceil",           # "ceil" | "exact"
    "minFrames": 9,
    "maxFrames": 257,
    "keyframeStrength": 1.0,
    "keyframeCrf": None,           # None = port default for the pack generation (18 on 2.5)
    "negativePrompt": "reject",    # "nag" | "ignore" | "reject" -- distilled has no CFG, see _resolve_negative()
    "nagScale": None,              # None = port defaults (11.0 / 0.25 / 2.5)
    "nagAlpha": None,
    "nagTau": None,
    "nagAudio": True,
    "generateAudio": True,
    "tileFrames": 1,
    "tileSpatial": 1,
    "tileOverlap": 2,
    "env": {},                     # allow-listed port environment knobs only
    "ffmpegDir": "/opt/homebrew/bin",
    "cancelGraceSec": 15,
}
ALLOWED_ENV = {
    "LTX2_COMPUTE_DTYPE", "LTX2_VAE_DECODE_BUDGET_GB", "LTX2_VAE_DECODE_KEEP_CACHE", "LTX2_DIT_EVAL_EVERY",
    "LTX2_GEMMA_EVAL_EVERY", "LTX2_SOL_TAU", "AGX_RELAX_CDM_CTXSTORE_TIMEOUT",
}
# Private methods of the pinned port revision that this runner wraps for timing and progress.
PORT_HOOKS = ("_stage1", "_stage2", "_upsample_latent", "_load_text_encoder", "_encode_text", "load",
              "_load_decoders", "_decode_and_save_video", "_stepwise_hook")

OOM_MARKERS = ("metal::malloc", "unable to allocate", "insufficient memory", "outofmemory", "out of memory")
WATCHDOG_MARKERS = ("impacting interactivity",)


class RunnerError(Exception):
    def __init__(self, code: str, message: str, *, retryable: bool = False, exit_code: int = EXIT_FAILED) -> None:
        super().__init__(message)
        self.code, self.message, self.retryable, self.exit_code = code, message, retryable, exit_code


def rejected(code: str, message: str) -> RunnerError:
    return RunnerError(code, message, retryable=False, exit_code=EXIT_REJECTED)


class Cancelled(BaseException):
    """Raised in the main thread by the SIGTERM/SIGINT handler."""


def log(msg: str) -> None:
    print(f"[ltx_mlx] {msg}", file=sys.stderr, flush=True)


# --------------------------------------------------------------------------------------------------------------
# progress
# --------------------------------------------------------------------------------------------------------------
class Progress:
    """One monotonic 0..1 value across LOADING and RUNNING (LOADING never follows RUNNING)."""

    def __init__(self) -> None:
        self._last = -1.0
        self._stage = "LOADING"

    def emit(self, stage: str, value: float) -> None:
        if self._stage == "RUNNING":
            stage = "RUNNING"
        value = round(min(1.0, max(0.0, value, self._last)), 4)
        if value == self._last and stage == self._stage:
            return
        self._last, self._stage = value, stage
        _PROTO.write(json.dumps({"event": "progress", "stage": stage, "progress": value}) + "\n")
        _PROTO.flush()


# --------------------------------------------------------------------------------------------------------------
# request validation (no MLX import needed up to resolve_grid)
# --------------------------------------------------------------------------------------------------------------
def load_options(raw: Any) -> dict[str, Any]:
    if raw is None:
        raw = {}
    if not isinstance(raw, dict):
        raise rejected("INVALID_REQUEST", "options must be an object")
    unknown = sorted(set(raw) - set(DEFAULT_OPTIONS))
    if unknown:
        raise rejected("INVALID_REQUEST", f"unknown options for ltx_mlx runner: {unknown}")
    opt = {**DEFAULT_OPTIONS, **raw}
    if opt["pipeline"] != "distilled":
        raise rejected("INVALID_REQUEST", f"options.pipeline={opt['pipeline']!r}: only 'distilled' is implemented")
    if opt["frameSnap"] not in ("ceil", "exact"):
        raise rejected("INVALID_REQUEST", "options.frameSnap must be 'ceil' or 'exact'")
    if opt["negativePrompt"] not in ("nag", "ignore", "reject"):
        raise rejected("INVALID_REQUEST", "options.negativePrompt must be 'nag', 'ignore' or 'reject'")
    for key in ("stage1Steps", "stage2Steps"):
        if opt[key] is not None and not (isinstance(opt[key], int) and not isinstance(opt[key], bool) and opt[key] >= 1):
            raise rejected("INVALID_REQUEST", f"options.{key} must be a positive integer or null")
    for key in ("tileFrames", "tileSpatial", "tileOverlap", "minFrames", "maxFrames"):
        if not (isinstance(opt[key], int) and not isinstance(opt[key], bool) and opt[key] >= 0):
            raise rejected("INVALID_REQUEST", f"options.{key} must be a non-negative integer")
    if not (isinstance(opt["allowedFps"], list) and opt["allowedFps"] and all(isinstance(f, int) and f > 0 for f in opt["allowedFps"])):
        raise rejected("INVALID_REQUEST", "options.allowedFps must be a non-empty list of positive integers")
    if not isinstance(opt["env"], dict) or any(k not in ALLOWED_ENV or not isinstance(v, str) for k, v in opt["env"].items()):
        raise rejected("INVALID_REQUEST", f"options.env may only set {sorted(ALLOWED_ENV)} to string values")
    return opt


def frames_for(duration_ms: int, fps: int, snap: str) -> int:
    """Map a requested duration to a frame count on the port's 8k+1 grid."""
    exact = duration_ms * fps / 1000.0
    if snap == "exact":
        n = round(exact)
        if n < 1 or (n - 1) % 8 != 0:
            lo = max(9, 8 * ((n - 1) // 8) + 1)
            hi = lo + 8
            raise rejected(
                "OUTPUT_UNSUPPORTED",
                f"durationMs={duration_ms} at {fps} fps is {exact:.2f} frames, which is not on the 8k+1 frame grid; "
                f"nearest legal clips are {lo} frames ({lo * 1000 / fps:.0f} ms) and {hi} frames ({hi * 1000 / fps:.0f} ms)",
            )
        return n
    n = max(1, math.ceil(exact - 1e-9))
    return 8 * math.ceil((n - 1) / 8) + 1


def validate_request(job: dict[str, Any], opt: dict[str, Any]) -> dict[str, Any]:
    """Everything that can be checked without loading MLX. Returns the normalised request."""
    capability = job.get("capability")
    if capability not in CAPABILITIES:
        raise rejected("CAPABILITY_UNSUPPORTED", f"capability {capability!r} is not supported by ltx_mlx (supported: {list(CAPABILITIES)})")

    model_dir = Path(str(job.get("modelDir") or ""))
    if not model_dir.is_absolute() or not model_dir.is_dir():
        raise rejected("MODEL_NOT_INSTALLED", f"modelDir is not an existing absolute directory: {model_dir}")
    needed = REQUIRED_PACK_FILES + (AUDIO_PACK_FILES if opt["generateAudio"] else ())
    missing = [f for f in needed if not (model_dir / f).is_file()]
    if missing:
        raise rejected("MODEL_NOT_INSTALLED", f"pack {model_dir} is missing files required by the distilled path: {missing}")

    params = job.get("parameters") or {}
    if not isinstance(params, dict):
        raise rejected("INVALID_REQUEST", "parameters must be an object")
    prompt = params.get("prompt")
    if not isinstance(prompt, str) or not prompt.strip():
        raise rejected("INVALID_REQUEST", "parameters.prompt must be a non-empty string")
    negative = params.get("negativePrompt")
    if negative is not None and not isinstance(negative, str):
        raise rejected("INVALID_REQUEST", "parameters.negativePrompt must be a string")
    negative = negative.strip() if isinstance(negative, str) and negative.strip() else None
    seed = params.get("seed")
    seed_source = "request"
    if seed is None:
        seed, seed_source = secrets.randbelow(2**31), "generated"
    if not isinstance(seed, int) or isinstance(seed, bool) or not 0 <= seed < 2**31:
        raise rejected("INVALID_REQUEST", "parameters.seed must be an integer in [0, 2^31)")
    ignored = sorted(k for k in params if k not in ("prompt", "negativePrompt", "seed"))

    out = job.get("output") or {}
    try:
        width, height, fps, duration_ms = (out[k] for k in ("width", "height", "fps", "durationMs"))
    except (KeyError, TypeError):
        raise rejected("INVALID_REQUEST", "output must carry width, height, fps and durationMs") from None
    for name, value in (("width", width), ("height", height), ("fps", fps), ("durationMs", duration_ms)):
        if not isinstance(value, int) or isinstance(value, bool) or value <= 0:
            raise rejected("INVALID_REQUEST", f"output.{name} must be a positive integer, got {value!r}")
    if fps not in opt["allowedFps"]:
        raise rejected("OUTPUT_UNSUPPORTED", f"output.fps={fps} is not enabled for this profile (allowed: {opt['allowedFps']})")
    num_frames = frames_for(duration_ms, fps, opt["frameSnap"])
    if not opt["minFrames"] <= num_frames <= opt["maxFrames"]:
        raise rejected(
            "OUTPUT_UNSUPPORTED",
            f"durationMs={duration_ms} at {fps} fps maps to {num_frames} frames, outside [{opt['minFrames']}, {opt['maxFrames']}] for this profile",
        )

    inputs = job.get("inputs") or []
    if not isinstance(inputs, list) or any(not isinstance(i, dict) for i in inputs):
        raise rejected("INVALID_REQUEST", "inputs must be a list of objects")
    keyframe: Path | None = None
    if capability == "IMAGE_TO_VIDEO":
        frames = [i for i in inputs if i.get("role") == KEYFRAME_ROLE]
        other = sorted({str(i.get("role")) for i in inputs if i.get("role") != KEYFRAME_ROLE})
        if len(frames) != 1 or other:
            raise rejected("INVALID_ASSET", f"IMAGE_TO_VIDEO needs exactly one input with role '{KEYFRAME_ROLE}' (got {len(frames)}, other roles: {other})")
        keyframe = Path(str(frames[0].get("path") or ""))
        if not keyframe.is_absolute() or not keyframe.is_file():
            raise rejected("INVALID_ASSET", f"keyframe is not an existing absolute file path: {keyframe}")
    elif inputs:
        raise rejected("INVALID_ASSET", f"TEXT_TO_VIDEO takes no inputs (got roles {[i.get('role') for i in inputs]})")

    return {
        "capability": capability, "modelDir": model_dir, "prompt": prompt, "negativePrompt": negative,
        "seed": seed, "seedSource": seed_source, "ignoredParameters": ignored,
        "width": width, "height": height, "fps": fps, "durationMs": duration_ms, "numFrames": num_frames,
        "keyframe": keyframe,
    }


def check_grid(req: dict[str, Any]) -> None:
    """Ask the pinned port what it would do with this size; reject anything it would change."""
    from ltx_core_mlx.components.patchifiers import snap_output_dimensions
    from ltx_pipelines_mlx.utils.blocks import snap_frames_to_grid

    h, w = snap_output_dimensions(req["height"], req["width"], two_stage=True, warn=False)
    if (h, w) != (req["height"], req["width"]):
        up_w, up_h = w + (64 if w != req["width"] else 0), h + (64 if h != req["height"] else 0)
        raise rejected(
            "OUTPUT_UNSUPPORTED",
            f"{req['width']}x{req['height']} is not on the LTX distilled two-stage grid: width and height must both be "
            f"multiples of 64. Nearest legal sizes: {w}x{h} (smaller) or {up_w}x{up_h} (larger). "
            "The runner does not change the requested size.",
        )
    snapped = snap_frames_to_grid(req["numFrames"])
    if snapped != req["numFrames"]:
        raise rejected("OUTPUT_UNSUPPORTED", f"{req['numFrames']} frames is not on the port's frame grid (it would render {snapped})")


def check_keyframe(path: Path) -> dict[str, Any]:
    from PIL import Image

    try:
        with Image.open(path) as im:
            im.verify()
        with Image.open(path) as im:
            fmt, size = im.format, im.size
    except Exception as e:  # noqa: BLE001 - PIL raises many types for corrupt files
        raise rejected("INVALID_ASSET", f"keyframe cannot be decoded as an image: {e}") from None
    if fmt not in ("PNG", "JPEG", "WEBP"):
        raise rejected("INVALID_ASSET", f"keyframe format {fmt} is not accepted (PNG, JPEG, WEBP)")
    return {"format": fmt, "width": size[0], "height": size[1]}


# --------------------------------------------------------------------------------------------------------------
# metrics
# --------------------------------------------------------------------------------------------------------------
def process_memory() -> dict[str, int | None]:
    """Resident size and (lifetime peak) physical footprint of this process via libproc. None when unavailable."""
    import ctypes

    out: dict[str, int | None] = {"residentBytes": None, "physFootprintBytes": None, "peakPhysFootprintBytes": None}
    try:
        buf = (ctypes.c_uint64 * 64)()
        lib = ctypes.CDLL("/usr/lib/libproc.dylib", use_errno=True)
        if lib.proc_pid_rusage(os.getpid(), 4, ctypes.byref(buf)) == 0:  # RUSAGE_INFO_V4; 16-byte uuid, then uint64 fields
            out.update(residentBytes=int(buf[2 + 6]), physFootprintBytes=int(buf[2 + 7]), peakPhysFootprintBytes=int(buf[2 + 28]))
    except Exception:  # noqa: BLE001 - metrics are best effort
        pass
    return out


class Tracker:
    """Wall time per phase, MLX peak per phase, and progress."""

    # (stage, start, span) of the global progress bar taken by each denoise stage.
    STAGE_SPAN = {1: (0.15, 0.25), 2: (0.42, 0.43)}

    def __init__(self, progress: Progress) -> None:
        self.progress = progress
        self.phases: dict[str, float] = {}
        self.load_sec = 0.0
        self.peaks: dict[str, int] = {}
        self.peak_overall = 0
        self.step_sec: dict[str, list[float]] = {}
        self._stage_t: dict[int, float] = {}
        self.tokens: dict[str, Any] = {}
        self._mx = None

    def bind_mlx(self, mx: Any) -> None:
        self._mx = mx
        mx.reset_peak_memory()

    def add(self, name: str, sec: float, *, load: bool) -> None:
        self.phases[name] = round(self.phases.get(name, 0.0) + sec, 3)
        if load:
            self.load_sec += sec

    @contextlib.contextmanager
    def timed(self, name: str, *, load: bool = False) -> Iterator[None]:
        t0 = time.monotonic()
        try:
            yield
        finally:
            self.add(name, time.monotonic() - t0, load=load)

    def mark_peak(self, name: str) -> None:
        if self._mx is None:
            return
        peak = int(self._mx.get_peak_memory())
        self.peaks[name] = max(self.peaks.get(name, 0), peak)
        self.peak_overall = max(self.peak_overall, peak)
        self._mx.reset_peak_memory()

    def stage_begin(self, stage: int, latent: tuple[int, int, int]) -> None:
        self._stage_t[stage] = time.monotonic()
        self.step_sec[f"stage{stage}"] = []
        f, h, w = latent
        self.tokens[f"stage{stage}"] = {"latentFrames": f, "latentHeight": h, "latentWidth": w, "videoTokens": f * h * w}

    def step(self, stage: int, step_idx: int, num_steps: int) -> None:
        now = time.monotonic()
        self.step_sec[f"stage{stage}"].append(round(now - self._stage_t[stage], 3))
        self._stage_t[stage] = now
        start, span = self.STAGE_SPAN.get(stage, (0.15, 0.7))
        self.progress.emit("RUNNING", start + span * (step_idx + 1) / max(1, num_steps))


# --------------------------------------------------------------------------------------------------------------
# generation
# --------------------------------------------------------------------------------------------------------------
def build_pipeline(req: dict[str, Any], opt: dict[str, Any], tr: Tracker):
    from ltx_pipelines_mlx.distilled import DistilledPipeline

    missing = [h for h in PORT_HOOKS if not callable(getattr(DistilledPipeline, h, None))]
    if missing:
        raise RunnerError("RUNNER_FAILED", f"ltx-2-mlx API differs from the pinned revision (DistilledPipeline lacks {missing}); re-pin the profile")

    class TrackedDistilledPipeline(DistilledPipeline):
        """DistilledPipeline with timing, MLX peak marks and progress around the port's own phases."""

        def _load_text_encoder(self) -> None:
            with tr.timed("textEncoderLoadSec", load=True):
                super()._load_text_encoder()
            tr.progress.emit("LOADING", 0.06)

        def _encode_text(self, prompt: str):
            tr.progress.emit("RUNNING", 0.06)
            with tr.timed("textEncodeSec"):
                out = super()._encode_text(prompt)
                mx.eval(*out)
            tr.progress.emit("RUNNING", 0.10)
            return out

        def load(self) -> None:
            if self._loaded:
                return
            tr.mark_peak("textEncoder")
            with tr.timed("transformerLoadSec", load=True):
                super().load()
            tr.progress.emit("RUNNING", 0.15)

        def _stage1(self, *a, **kw):
            t0 = time.monotonic()
            try:
                return super()._stage1(*a, **kw)
            finally:
                tr.phases["stage1WallSec"] = round(time.monotonic() - t0, 3)
                tr.mark_peak("transformerLoadAndStage1")

        def _upsample_latent(self, *a, **kw):
            with tr.timed("upsampleSec"):
                out = super()._upsample_latent(*a, **kw)
            tr.progress.emit("RUNNING", 0.42)
            return out

        def _stage2(self, *a, **kw):
            try:
                with tr.timed("stage2WallSec"):
                    return super()._stage2(*a, **kw)
            finally:
                tr.mark_peak("upsampleAndStage2")
                tr.progress.emit("RUNNING", 0.85)

        def _load_decoders(self) -> None:
            with tr.timed("decodersLoadSec", load=True):
                super()._load_decoders()
            tr.progress.emit("RUNNING", 0.87)

        def _decode_and_save_video(self, *a, **kw):
            try:
                with tr.timed("decodeAndMuxSec"):
                    return super()._decode_and_save_video(*a, **kw)
            finally:
                tr.mark_peak("decode")
                tr.progress.emit("RUNNING", 0.98)

        def _stepwise_hook(self, latent_frames, latent_height, latent_width, *, stage=None):
            st = int(stage or 1)
            tr.stage_begin(st, (latent_frames, latent_height, latent_width))
            return lambda step_idx, num_steps, _x0, _sigma: tr.step(st, step_idx, num_steps)

    import mlx.core as mx

    tile = None
    if opt["tileFrames"] > 1 or opt["tileSpatial"] > 1:
        from ltx_core_mlx.model.video_vae.tiling import DimensionTilingConfig, TileCountConfig

        tf, ts, ov = max(1, opt["tileFrames"]), max(1, opt["tileSpatial"]), opt["tileOverlap"]
        tile = TileCountConfig(
            frames=DimensionTilingConfig(num_tiles=tf, overlap=ov if tf > 1 else 0),
            height=DimensionTilingConfig(num_tiles=ts, overlap=ov if ts > 1 else 0),
            width=DimensionTilingConfig(num_tiles=ts, overlap=ov if ts > 1 else 0),
        )
    pipe = TrackedDistilledPipeline(model_dir=str(req["modelDir"]), low_memory=True, low_ram_streaming=bool(opt["lowRam"]), tile_count=tile)
    pipe.verbose = True
    pipe.generate_audio = bool(opt["generateAudio"])
    if not getattr(pipe, "_is_25", False):
        raise rejected("MODEL_NOT_INSTALLED", f"{req['modelDir']} is not an LTX 2.5 pack; this runner only drives 2.5 packs (pack-local text encoder)")
    return pipe


def resolve_negative(req: dict[str, Any], opt: dict[str, Any]) -> tuple[dict[str, Any], str]:
    """The distilled pipeline has no CFG. A negative prompt can only act through NAG (experimental in the port)."""
    if req["negativePrompt"] is None:
        return {}, "none"
    mode = opt["negativePrompt"]
    if mode == "reject":
        raise rejected("INVALID_REQUEST", "parameters.negativePrompt is not supported by this profile: the distilled pipeline has no CFG and NAG is not enabled (options.negativePrompt)")
    if mode == "ignore":
        log("negativePrompt ignored (options.negativePrompt=ignore); reported as negativePromptMode=ignored")
        return {}, "ignored"
    from ltx_core_mlx.guidance.nag import NAGConfig

    cfg = {k: v for k, v in (("scale", opt["nagScale"]), ("alpha", opt["nagAlpha"]), ("tau", opt["nagTau"])) if v is not None}
    return {"negative_prompt": req["negativePrompt"], "nag": NAGConfig(audio=bool(opt["nagAudio"]), **cfg)}, "nag"


def probe_output(path: Path, req: dict[str, Any], opt: dict[str, Any]) -> dict[str, Any] | None:
    """Sanity-check the file the port wrote. The worker runs the authoritative ffprobe afterwards."""
    if not path.is_file() or path.stat().st_size == 0:
        raise RunnerError("OUTPUT_INVALID", f"the pipeline finished without writing {path.name}")
    try:
        from ltx_core_mlx.utils.ffmpeg import probe_video_info

        info = probe_video_info(str(path))
    except Exception as e:  # noqa: BLE001 - ffprobe missing: leave validation to the worker
        log(f"ffprobe self-check skipped: {e}")
        return None
    probe = {"width": info.width, "height": info.height, "numFrames": info.num_frames, "fps": round(info.fps, 4),
             "durationSec": round(info.duration, 4), "hasAudio": bool(info.has_audio)}
    problems = []
    if (info.width, info.height) != (req["width"], req["height"]):
        problems.append(f"size {info.width}x{info.height} != requested {req['width']}x{req['height']}")
    if info.num_frames and info.num_frames != req["numFrames"]:
        problems.append(f"{info.num_frames} frames != {req['numFrames']}")
    if abs(info.fps - req["fps"]) > 0.01:
        problems.append(f"fps {info.fps} != {req['fps']}")
    if opt["generateAudio"] and not info.has_audio:
        problems.append("no audio stream")
    if problems:
        raise RunnerError("OUTPUT_INVALID", "output does not match the request: " + "; ".join(problems))
    return probe


def package_versions() -> dict[str, str]:
    import importlib.metadata as md

    out = {}
    for name in ("mlx", "mlx-metal", "mlx-lm", "ltx-core-mlx", "ltx-pipelines-mlx", "transformers", "numpy"):
        with contextlib.suppress(md.PackageNotFoundError):
            out[name] = md.version(name)
    return out


def run(job: dict[str, Any], out_dir: Path, progress: Progress, metrics: dict[str, Any]) -> list[dict[str, str]]:
    t_start = time.monotonic()
    opt = load_options(job.get("options"))
    req = validate_request(job, opt)
    state.grace_sec = float(opt["cancelGraceSec"])
    for k, v in opt["env"].items():
        os.environ[k] = v
    ffmpeg_dir = str(opt["ffmpegDir"] or "")
    if ffmpeg_dir and ffmpeg_dir not in os.environ.get("PATH", "").split(os.pathsep):
        os.environ["PATH"] = os.environ.get("PATH", "") + os.pathsep + ffmpeg_dir

    metrics.update({
        "profileKey": job.get("profileKey"), "capability": req["capability"], "pipeline": "distilled",
        "width": req["width"], "height": req["height"], "fps": req["fps"],
        "requestedDurationMs": req["durationMs"], "numFrames": req["numFrames"],
        "actualDurationMs": round(req["numFrames"] * 1000 / req["fps"]), "frameSnap": opt["frameSnap"],
        "seed": req["seed"], "seedSource": req["seedSource"], "lowRam": bool(opt["lowRam"]),
        "stage1Steps": opt["stage1Steps"], "stage2Steps": opt["stage2Steps"], "generateAudio": bool(opt["generateAudio"]),
        "env": dict(opt["env"]), "ignoredParameters": req["ignoredParameters"],
    })
    progress.emit("LOADING", 0.0)

    tr = Tracker(progress)
    try:
        with tr.timed("importSec", load=True):
            import mlx.core as mx

            tr.bind_mlx(mx)
            check_grid(req)
            keyframe_info = check_keyframe(req["keyframe"]) if req["keyframe"] else None
            nag_kwargs, negative_mode = resolve_negative(req, opt)
            pipe = build_pipeline(req, opt, tr)
        metrics.update({"negativePromptMode": negative_mode, "keyframe": keyframe_info, "packages": package_versions()})
        progress.emit("LOADING", 0.02)

        kwargs: dict[str, Any] = dict(
            prompt=req["prompt"], output_path=str(out_dir / f".partial-{OUTPUT_FILE}"),
            height=req["height"], width=req["width"], num_frames=req["numFrames"],
            frame_rate=float(req["fps"]), seed=req["seed"], **nag_kwargs,
        )
        if req["keyframe"] is not None:
            from ltx_pipelines_mlx.utils.types import ImageConditioningInput

            kwargs["images"] = [ImageConditioningInput.at(str(req["keyframe"]), 0, float(opt["keyframeStrength"]), opt["keyframeCrf"])]
        if opt["stage1Steps"] is not None:
            kwargs["stage1_steps"] = opt["stage1Steps"]
        if opt["stage2Steps"] is not None:
            kwargs["stage2_steps"] = opt["stage2Steps"]

        partial = Path(kwargs["output_path"])
        partial.unlink(missing_ok=True)
        with tr.timed("generateWallSec"):
            pipe.generate_and_save(**kwargs)
        tr.mark_peak("final")
        probe = probe_output(partial, req, opt)
        state.finalizing = True  # from here on the job is a success; a late SIGTERM no longer cancels it
        os.replace(partial, out_dir / OUTPUT_FILE)
        metrics["probe"] = probe
        metrics["outputBytes"] = (out_dir / OUTPUT_FILE).stat().st_size
        return [{"role": "video", "file": OUTPUT_FILE, "contentType": "video/mp4"}]
    finally:
        total = time.monotonic() - t_start
        tr.mark_peak("final")
        stage1_denoise = tr.phases.get("stage1WallSec")
        if stage1_denoise is not None:
            stage1_denoise = round(stage1_denoise - sum(tr.phases.get(k, 0.0) for k in ("textEncoderLoadSec", "textEncodeSec", "transformerLoadSec")), 3)
        metrics.update({
            "loadSec": round(tr.load_sec, 3),
            "inferenceSec": round(max(0.0, total - tr.load_sec), 3),
            "mlxPeakBytes": tr.peak_overall or None,
            "totalSec": round(total, 3),
            "phases": {**tr.phases, "stage1DenoiseSec": stage1_denoise},
            "mlxPeakBytesByPhase": tr.peaks,
            "stepSec": tr.step_sec,
            "tokens": tr.tokens,
            **process_memory(),
        })


# --------------------------------------------------------------------------------------------------------------
# result file, cancellation, entry point
# --------------------------------------------------------------------------------------------------------------
class State:
    out_dir: Path | None = None
    metrics: dict[str, Any] = {}
    result_written = False
    finalizing = False
    cancel_requested = False
    grace_sec = float(DEFAULT_OPTIONS["cancelGraceSec"])
    lock = threading.Lock()


state = State()


def write_result(artifacts: list[dict[str, str]], error: dict[str, Any] | None) -> None:
    with state.lock:
        if state.result_written or state.out_dir is None:
            return
        body = {"artifacts": artifacts, "metrics": state.metrics, "error": error}
        tmp = state.out_dir / f".{RESULT_FILE}.tmp"
        tmp.write_text(json.dumps(body, ensure_ascii=False, indent=2, default=str) + "\n", encoding="utf-8")
        os.replace(tmp, state.out_dir / RESULT_FILE)
        state.result_written = True


def cancelled_error() -> dict[str, Any]:
    return {"code": "CANCELLED", "retryable": False, "message": "runner received SIGTERM/SIGINT and stopped"}


def _discard_partial() -> None:
    if state.out_dir is not None:
        for name in (f".partial-{OUTPUT_FILE}", OUTPUT_FILE):
            with contextlib.suppress(OSError):
                (state.out_dir / name).unlink()


def _hard_exit_after_grace() -> None:
    """The main thread may be inside one long MLX evaluation; do not let a cancel wait for it forever."""
    time.sleep(state.grace_sec)
    if state.finalizing:
        return
    log(f"cancel: no safe point within {state.grace_sec:.0f}s, exiting now")
    _discard_partial()
    write_result([], cancelled_error())
    os._exit(EXIT_CANCELLED)


def _on_signal(signum: int, _frame: Any) -> None:
    if state.finalizing or state.cancel_requested:
        return
    state.cancel_requested = True
    log(f"signal {signum}: cancelling at the next safe point")
    threading.Thread(target=_hard_exit_after_grace, daemon=True).start()
    raise Cancelled()


def classify(exc: BaseException) -> dict[str, Any]:
    text = f"{type(exc).__name__}: {exc}"
    low = text.lower()
    if isinstance(exc, MemoryError) or any(m in low for m in OOM_MARKERS):
        return {"code": "GPU_OOM", "retryable": False, "message": text[:2000]}
    if any(m in low for m in WATCHDOG_MARKERS):
        return {"code": "RUNNER_FAILED", "retryable": True,
                "message": ("macOS GPU watchdog killed the Metal command buffer (ml-explore/mlx#3267); retry with the display "
                            "asleep or options.env.AGX_RELAX_CDM_CTXSTORE_TIMEOUT=1. " + text)[:2000]}
    return {"code": "RUNNER_FAILED", "retryable": False, "message": text[:2000]}


def main(argv: list[str]) -> int:
    ap = argparse.ArgumentParser(description="LTX 2.5 MLX runner (PROTOCOL.md §3)")
    ap.add_argument("--job", required=True, help="path to runner-input.json")
    args = ap.parse_args(argv)

    try:
        job = json.loads(Path(args.job).read_text(encoding="utf-8"))
        if not isinstance(job, dict):
            raise ValueError("job file must contain a JSON object")
        out_dir = Path(str(job.get("outDir") or ""))
        if not out_dir.is_absolute():
            raise ValueError(f"outDir must be an absolute path, got {job.get('outDir')!r}")
        out_dir.mkdir(parents=True, exist_ok=True)
    except Exception as e:  # noqa: BLE001 - nowhere to write a result file yet
        log(f"cannot read job: {type(e).__name__}: {e}")
        return EXIT_REJECTED

    state.out_dir = out_dir
    with contextlib.suppress(OSError):
        (out_dir / RESULT_FILE).unlink()
    signal.signal(signal.SIGTERM, _on_signal)
    signal.signal(signal.SIGINT, _on_signal)
    progress = Progress()

    try:
        artifacts = run(job, out_dir, progress, state.metrics)
        write_result(artifacts, None)
        progress.emit("RUNNING", 1.0)
        log(f"done: {out_dir / OUTPUT_FILE}")
        code = 0
    except Cancelled:
        _discard_partial()
        write_result([], cancelled_error())
        log("cancelled")
        code = EXIT_CANCELLED
    except RunnerError as e:
        _discard_partial()
        write_result([], {"code": e.code, "retryable": e.retryable, "message": e.message})
        log(f"{e.code}: {e.message}")
        code = e.exit_code
    except BaseException as e:  # noqa: BLE001 - every failure must leave a result file
        if state.cancel_requested and not state.finalizing:
            _discard_partial()
            write_result([], cancelled_error())
            code = EXIT_CANCELLED
        else:
            traceback.print_exc(file=sys.stderr)
            _discard_partial()
            err = classify(e)
            write_result([], err)
            log(f"{err['code']}: {err['message']}")
            code = EXIT_FAILED

    sys.stderr.flush()
    _PROTO.flush()
    # Skip interpreter teardown: the process owns tens of GB of Metal buffers and the OS reclaims them faster.
    os._exit(code)


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
