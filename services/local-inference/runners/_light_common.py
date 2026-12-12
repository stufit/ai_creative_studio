"""Shared plumbing for the light MLX runners (PROTOCOL.md §3). Standard library only.

Used by mlx_lm_script.py, flux_image.py, mlx_audio_tts.py and mlx_whisper_stt.py. Import this module before any
model library: importing it

- forces offline mode (HF_HUB_OFFLINE / TRANSFORMERS_OFFLINE) and blocks outbound sockets,
- moves the process' stdout to stderr, so that only `emit_progress` can write to the protocol channel,
- installs the SIGTERM handler (exit code 143).

A runner is a function `run(job: Job) -> None` passed to `main(run)`. It registers artifacts and metrics on the job;
`main` writes `runner-result.json` on success, failure and cancel.
"""
from __future__ import annotations

import argparse
import json
import os
import shutil
import signal
import sys
import threading
import time
import traceback
from pathlib import Path
from typing import Any, Callable

# --- 1. offline, before any model library is imported -------------------------------------------------------------
os.environ["HF_HUB_OFFLINE"] = "1"
os.environ["TRANSFORMERS_OFFLINE"] = "1"
os.environ["HF_DATASETS_OFFLINE"] = "1"
os.environ["HF_HUB_DISABLE_TELEMETRY"] = "1"
os.environ["DO_NOT_TRACK"] = "1"
os.environ.setdefault("TOKENIZERS_PARALLELISM", "false")
os.environ.pop("HF_HUB_ENABLE_HF_TRANSFER", None)  # deprecated variable, only produces a warning


def _block_network() -> None:
    """Belt and braces on top of the offline variables: any attempt to open an outbound connection fails."""
    import socket

    def refuse(*_a: Any, **_k: Any):
        raise OSError("network access is disabled inside local-inference runners (PROTOCOL.md §3)")

    socket.socket.connect = refuse  # type: ignore[method-assign]
    socket.socket.connect_ex = refuse  # type: ignore[method-assign]
    socket.create_connection = refuse  # type: ignore[assignment]
    socket.getaddrinfo = refuse  # type: ignore[assignment]


_block_network()

# --- 2. stdout is the protocol channel -----------------------------------------------------------------------------
# Libraries print banners and progress bars to stdout. Keep a private handle on the real stdout and point fd 1 at
# stderr, so that prints from Python and from native code both end up on stderr.
sys.stdout.flush()
_PROTO = os.fdopen(os.dup(1), "w", buffering=1, encoding="utf-8")
os.dup2(2, 1)
sys.stdout = sys.stderr

ALLOWED_CONTENT_TYPES = {"video/mp4", "audio/wav", "image/png", "application/json"}
EXIT_CANCELLED = 143


class Cancelled(BaseException):
    """Raised in the main thread at the next bytecode boundary after SIGTERM. BaseException so that library
    `except Exception` blocks do not swallow it."""


class RunnerError(Exception):
    def __init__(self, code: str, message: str, retryable: bool = False) -> None:
        super().__init__(message)
        self.code, self.retryable = code, retryable


class Job:
    def __init__(self, spec: dict) -> None:
        self.spec = spec
        self.profile_key: str = spec.get("profileKey", "")
        self.capability: str = spec.get("capability", "")
        self.model_dir = Path(spec["modelDir"])
        self.parameters: dict = spec.get("parameters") or {}
        self.output: dict = spec.get("output") or {}
        self.inputs: list[dict] = spec.get("inputs") or []
        self.options: dict = spec.get("options") or {}
        self.out_dir = Path(spec["outDir"])
        self.artifacts: list[dict] = []
        self.metrics: dict[str, Any] = {"loadSec": None, "inferenceSec": None, "mlxPeakBytes": None}
        self._last_progress = {"LOADING": -1.0, "RUNNING": -1.0}
        self._stage_rank = 0

    # -- protocol output --
    def progress(self, stage: str, value: float) -> None:
        """Monotonic progress line on the protocol channel. Out-of-order or repeated values are dropped."""
        rank = {"LOADING": 1, "RUNNING": 2}[stage]
        value = round(max(0.0, min(1.0, float(value))), 4)
        if rank < self._stage_rank or value <= self._last_progress[stage]:
            return
        self._stage_rank, self._last_progress[stage] = rank, value
        _PROTO.write(json.dumps({"event": "progress", "stage": stage, "progress": value}) + "\n")
        _PROTO.flush()

    def add_artifact(self, role: str, file: str, content_type: str) -> None:
        if content_type not in ALLOWED_CONTENT_TYPES:
            raise RunnerError("OUTPUT_INVALID", f"content type {content_type} is not allowed")
        if not (self.out_dir / file).is_file():
            raise RunnerError("OUTPUT_INVALID", f"artifact file {file} was not written")
        self.artifacts.append({"role": role, "file": file, "contentType": content_type})

    # -- inputs --
    def input_path(self, role: str) -> Path:
        for item in self.inputs:
            if item.get("role") == role:
                path = Path(item.get("path", ""))
                if not path.is_file():
                    raise RunnerError("INVALID_ASSET", f"staged input for role '{role}' does not exist")
                return path
        raise RunnerError("INVALID_ASSET", f"required input role '{role}' is missing")

    def require_capability(self, *allowed: str) -> None:
        if self.capability not in allowed:
            raise RunnerError("CAPABILITY_UNSUPPORTED", f"{self.capability} is not supported by this runner ({', '.join(allowed)})")

    def require_model_dir(self) -> Path:
        if not self.model_dir.is_dir():
            raise RunnerError("MODEL_NOT_INSTALLED", f"modelDir does not exist: {self.model_dir}")
        return self.model_dir

    def text_parameter(self, name: str, required: bool = True) -> str:
        value = self.parameters.get(name)
        if value is None or (isinstance(value, str) and not value.strip()):
            if required:
                raise RunnerError("INVALID_REQUEST", f"parameters.{name} is required")
            return ""
        if not isinstance(value, str):
            raise RunnerError("INVALID_REQUEST", f"parameters.{name} must be a string")
        return value

    def seed(self) -> int:
        seed = self.parameters.get("seed")
        if seed is None:
            seed = self.options.get("defaultSeed", 0)
        return int(seed)

    def record_mlx_memory(self) -> None:
        """mlxPeakBytes from mx.get_peak_memory(); a no-op when MLX was never imported."""
        mx = sys.modules.get("mlx.core")
        if mx is None:
            return
        try:
            self.metrics["mlxPeakBytes"] = int(mx.get_peak_memory())
        except Exception:  # noqa: BLE001 - metric only
            pass

    def write_result(self, error: dict | None) -> None:
        self.out_dir.mkdir(parents=True, exist_ok=True)
        result = {"artifacts": [] if error else self.artifacts, "metrics": self.metrics, "error": error}
        tmp = self.out_dir / "runner-result.json.tmp"
        tmp.write_text(json.dumps(result, ensure_ascii=False, indent=2), encoding="utf-8")
        os.replace(tmp, self.out_dir / "runner-result.json")


def write_json_artifact(job: Job, file: str, payload: Any) -> None:
    tmp = job.out_dir / (file + ".tmp")
    tmp.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")
    os.replace(tmp, job.out_dir / file)


def ensure_tool_on_path(name: str) -> str:
    """ffmpeg is called by name by some libraries. Homebrew's bin is not on PATH for launchd-started workers."""
    found = shutil.which(name)
    if not found:
        for extra in ("/opt/homebrew/bin", "/usr/local/bin"):
            if (Path(extra) / name).is_file():
                os.environ["PATH"] = extra + os.pathsep + os.environ.get("PATH", "")
                found = str(Path(extra) / name)
                break
    if not found:
        raise RunnerError("RUNNER_FAILED", f"required tool '{name}' was not found on PATH")
    return found


_OOM_MARKERS = ("out of memory", "outofmemory", "insufficient memory", "failed to allocate", "unable to allocate", "metal::malloc")


def _classify(exc: BaseException) -> dict:
    if isinstance(exc, RunnerError):
        return {"code": exc.code, "retryable": exc.retryable, "message": str(exc)}
    text = f"{type(exc).__name__}: {exc}"
    if isinstance(exc, MemoryError) or any(marker in text.lower() for marker in _OOM_MARKERS):
        return {"code": "GPU_OOM", "retryable": False, "message": text[:2000]}
    return {"code": "RUNNER_FAILED", "retryable": False, "message": text[:2000]}


def main(run: Callable[[Job], None]) -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--job", required=True, help="path to runner-input.json")
    args = ap.parse_args()
    job = Job(json.loads(Path(args.job).read_text(encoding="utf-8")))
    job.out_dir.mkdir(parents=True, exist_ok=True)
    stale = job.out_dir / "runner-result.json"
    if stale.exists():
        stale.unlink()

    main_thread_done = threading.Event()

    def on_sigterm(_signum: int, _frame: Any) -> None:
        # Safe point = the next Python bytecode in the main thread. If the main thread is inside a long native
        # call (weight loading, one denoising step) and does not come back, the timer below ends the process.
        grace = float(job.options.get("cancelGraceSec", 10))

        def hard_exit() -> None:
            if main_thread_done.is_set():
                return
            try:
                job.record_mlx_memory()
                job.write_result({"code": "CANCELLED", "retryable": False, "message": "cancelled (SIGTERM, forced after grace period)"})
            finally:
                os._exit(EXIT_CANCELLED)

        timer = threading.Timer(grace, hard_exit)
        timer.daemon = True
        timer.start()
        raise Cancelled()

    signal.signal(signal.SIGTERM, on_sigterm)

    started = time.monotonic()
    code = 0
    try:
        run(job)
        # From here on the job has succeeded; a late SIGTERM must not turn it into a cancel.
        signal.signal(signal.SIGTERM, signal.SIG_IGN)
        job.record_mlx_memory()
        job.metrics["totalSec"] = round(time.monotonic() - started, 3)
        if not job.artifacts:
            raise RunnerError("OUTPUT_INVALID", "runner finished without artifacts")
        job.write_result(None)
    except Cancelled:
        # A second SIGTERM must not interrupt the result write.
        signal.signal(signal.SIGTERM, signal.SIG_IGN)
        job.record_mlx_memory()
        job.metrics["totalSec"] = round(time.monotonic() - started, 3)
        job.write_result({"code": "CANCELLED", "retryable": False, "message": "cancelled (SIGTERM)"})
        code = EXIT_CANCELLED
    except BaseException as exc:  # noqa: BLE001 - every failure must produce a result file
        traceback.print_exc(file=sys.stderr)
        job.record_mlx_memory()
        job.metrics["totalSec"] = round(time.monotonic() - started, 3)
        job.write_result(_classify(exc))
        code = 1
    finally:
        main_thread_done.set()
    sys.stderr.flush()
    # Skip interpreter teardown of large MLX graphs; the OS reclaims the memory.
    os._exit(code)
