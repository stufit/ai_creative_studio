"""Shared PROTOCOL.md §3 plumbing for the Wan runners (wan_ti2v_mlx.py, wan_animate_mlx.py). Not a runner itself.

Importing this module claims stdout for protocol JSON lines: file descriptor 1 is re-pointed at stderr, so anything a
library prints (Python or native) lands on stderr. Import it before any library that might print.
"""
from __future__ import annotations

import os
import sys

# Offline before anything imports huggingface_hub / transformers.
os.environ["HF_HUB_OFFLINE"] = "1"
os.environ["TRANSFORMERS_OFFLINE"] = "1"
os.environ.setdefault("HF_HUB_DISABLE_TELEMETRY", "1")
os.environ.setdefault("TOKENIZERS_PARALLELISM", "false")

_PROTO = os.fdopen(os.dup(1), "w", buffering=1)
os.dup2(2, 1)
sys.stdout = sys.stderr

import json  # noqa: E402
import signal  # noqa: E402
import threading  # noqa: E402
import time  # noqa: E402
import traceback  # noqa: E402
from pathlib import Path  # noqa: E402
from typing import Callable  # noqa: E402

TOKENIZER_REPO = "google/umt5-xxl"
OUTPUT_FILE = "video.mp4"
CANCEL_EXIT = 143
# gpu_lock.py sends SIGKILL 20 s after its SIGTERM; leave a result file before that.
CANCEL_GRACE_SEC = 15.0


class RunnerError(Exception):
    def __init__(self, code: str, message: str, retryable: bool = False) -> None:
        super().__init__(message)
        self.code, self.message, self.retryable = code, message, retryable


class Cancelled(Exception):
    pass


class State:
    """Mutable run state shared by the hooks, the signal handler and the result writer."""

    def __init__(self) -> None:
        self.name = "wan"
        self.out_dir: Path | None = None
        self.metrics: dict = {"loadSec": None, "inferenceSec": None, "mlxPeakBytes": None}
        self.cancel = threading.Event()
        self.progress = 0.0
        self.load_sec = 0.0
        self.peak_all = 0
        self.stage = "setup"
        self.started = time.monotonic()
        self.finished = False
        self.lock = threading.Lock()


S = State()


def log(msg: str) -> None:
    print(f"[{S.name}] {msg}", file=sys.stderr, flush=True)


def emit(stage: str, progress: float) -> None:
    """One protocol progress line. Progress never goes backwards."""
    S.progress = max(S.progress, min(1.0, max(0.0, progress)))
    _PROTO.write(json.dumps({"event": "progress", "stage": stage, "progress": round(S.progress, 4)}) + "\n")
    _PROTO.flush()


def enter_stage(name: str | None) -> None:
    """Close the current stage: record its MLX peak, reset the counter, and open the next stage."""
    mx = sys.modules.get("mlx.core")
    if mx is None:
        return
    try:
        peak = int(mx.get_peak_memory())
        mx.reset_peak_memory()
    except Exception:  # noqa: BLE001 - metrics must never mask the real outcome
        return
    S.peak_all = max(S.peak_all, peak)
    by_stage = S.metrics.setdefault("mlxPeakBytesByStage", {})
    by_stage[S.stage] = max(by_stage.get(S.stage, 0), peak)
    if name is not None:
        S.stage = name


def add_load(seconds: float, label: str | None = None) -> None:
    S.load_sec += seconds
    if label:
        detail = S.metrics.setdefault("loadDetail", {})
        detail[label] = round(detail.get(label, 0.0) + seconds, 3)


def write_result(artifacts: list, error: dict | None) -> None:
    """Write outDir/runner-result.json atomically. First writer wins (normal path vs. cancel deadline)."""
    with S.lock:
        if S.finished or S.out_dir is None:
            return
        S.finished = True
        enter_stage(None)
        S.metrics["mlxPeakBytes"] = S.peak_all or None
        if S.metrics["loadSec"] is None and S.load_sec:
            S.metrics["loadSec"] = round(S.load_sec, 3)
        S.metrics["totalSec"] = round(time.monotonic() - S.started, 3)
        body = {"artifacts": artifacts, "metrics": S.metrics, "error": error}
        try:
            S.out_dir.mkdir(parents=True, exist_ok=True)
            tmp = S.out_dir / "runner-result.json.tmp"
            tmp.write_text(json.dumps(body, ensure_ascii=False, indent=2))
            os.replace(tmp, S.out_dir / "runner-result.json")
        except OSError as e:
            log(f"could not write runner-result.json: {e}")


def discard_output() -> None:
    if S.out_dir is not None:
        try:
            (S.out_dir / OUTPUT_FILE).unlink()
        except OSError:
            pass


def check_cancel() -> None:
    if S.cancel.is_set():
        raise Cancelled()


def _on_signal(signum, _frame) -> None:
    """Stop at the next safe point (between denoise steps / pipeline stages). Hard deadline if none is reached."""
    if S.cancel.is_set():
        return
    S.cancel.set()
    log(f"signal {signum}: cancelling at the next safe point")

    def deadline() -> None:
        log(f"no safe point within {CANCEL_GRACE_SEC:.0f}s, exiting")
        discard_output()
        write_result([], {"code": "CANCELLED", "retryable": False, "message": "cancelled (hard deadline)"})
        os._exit(CANCEL_EXIT)

    t = threading.Timer(CANCEL_GRACE_SEC, deadline)
    t.daemon = True
    t.start()


def need(cond: bool, code: str, message: str) -> None:
    if not cond:
        raise RunnerError(code, message)


def as_int(value, name: str, code: str = "INVALID_REQUEST") -> int:
    need(isinstance(value, int) and not isinstance(value, bool), code, f"{name} must be an integer, got {value!r}")
    return value


def is_number(value) -> bool:
    return isinstance(value, (int, float)) and not isinstance(value, bool)


def check_options(options, known: set) -> dict:
    options = options or {}
    need(isinstance(options, dict), "RUNNER_FAILED", "options must be an object")
    unknown = sorted(set(options) - known)
    need(not unknown, "RUNNER_FAILED", f"unknown options for this runner: {', '.join(unknown)}")
    return options


def parse_seed(params: dict) -> int:
    seed = params.get("seed")
    if seed is None:
        import random

        seed = random.SystemRandom().randint(0, 2**32 - 1)
    need(isinstance(seed, int) and not isinstance(seed, bool) and 0 <= seed < 2**32, "INVALID_REQUEST",
         f"parameters.seed must be an integer in [0, 2^32), got {seed!r}")
    return seed


def staged_input(inputs: list, role: str, required: bool = True) -> Path | None:
    """The staged file of the single input with this role."""
    matches = [i for i in inputs if i.get("role") == role]
    if not matches and not required:
        return None
    need(len(matches) == 1, "INVALID_ASSET", f"expected exactly one input with role '{role}', got {len(matches)}")
    path = Path(str(matches[0].get("path") or ""))
    need(path.is_absolute() and path.is_file(), "INVALID_ASSET", f"{role} file does not exist: {path}")
    return path


def check_image(path: Path, role: str) -> None:
    from PIL import Image

    try:
        with Image.open(path) as im:
            im.verify()
        with Image.open(path) as im:
            w, h = im.size
    except Exception as e:  # noqa: BLE001 - any decode problem is an invalid asset
        raise RunnerError("INVALID_ASSET", f"{role} is not a readable image: {e}") from None
    need(w >= 16 and h >= 16, "INVALID_ASSET", f"{role} is too small: {w}x{h}")


def load_t5_encoder_as_stored(model_path, config):
    """mlx_video.models.wan_2.utils.load_t5_encoder without the float32 upcast (weights stay bf16 as stored)."""
    import mlx.core as mx
    from mlx_video.models.wan_2.text_encoder import T5Encoder

    encoder = T5Encoder(
        vocab_size=config.t5_vocab_size, dim=config.t5_dim, dim_attn=config.t5_dim_attn, dim_ffn=config.t5_dim_ffn,
        num_heads=config.t5_num_heads, num_layers=config.t5_num_layers, num_buckets=config.t5_num_buckets, shared_pos=False,
    )
    encoder.load_weights(list(mx.load(str(model_path)).items()))
    mx.eval(encoder.parameters())
    return encoder


def local_tokenizer_patch(tokenizer_dir: Path) -> None:
    """Redirect the pipeline's only hub lookup (the UMT5 tokenizer) to a local directory; refuse anything else."""
    import transformers

    original = transformers.AutoTokenizer.from_pretrained

    def from_local(name, *args, **kwargs):
        need(name == TOKENIZER_REPO, "RUNNER_FAILED", f"unexpected tokenizer request {name!r}; refusing a hub lookup")
        t0 = time.monotonic()
        kwargs["local_files_only"] = True
        tok = original(str(tokenizer_dir), *args, **kwargs)
        add_load(time.monotonic() - t0, "tokenizer")
        return tok

    transformers.AutoTokenizer.from_pretrained = staticmethod(from_local)


def classify(exc: BaseException) -> RunnerError:
    text = f"{type(exc).__name__}: {exc}"
    low = text.lower()
    if isinstance(exc, MemoryError) or any(k in low for k in ("out of memory", "insufficient memory", "unable to allocate", "metal::malloc")):
        return RunnerError("GPU_OOM", text[:2000])
    return RunnerError("RUNNER_FAILED", text[:2000])


def run_main(name: str, job_path: str, parse_job: Callable[[dict], dict], run: Callable[[dict], list]) -> int:
    """Read the job, run it, and always leave outDir/runner-result.json. Returns the process exit code."""
    S.name = name
    for sig in (signal.SIGTERM, signal.SIGINT):
        signal.signal(sig, _on_signal)

    try:
        raw = json.loads(Path(job_path).read_text())
    except (OSError, ValueError) as e:
        log(f"cannot read job file: {e}")
        return 2
    out_dir = raw.get("outDir") if isinstance(raw, dict) else None
    if isinstance(out_dir, str) and os.path.isabs(out_dir):
        S.out_dir = Path(out_dir)

    def fail(code: str, message: str, retryable: bool = False) -> None:
        discard_output()
        write_result([], {"code": code, "retryable": retryable, "message": message})

    try:
        need(isinstance(raw, dict), "INVALID_REQUEST", "runner input must be a JSON object")
        need(S.out_dir is not None, "RUNNER_FAILED", "outDir must be an absolute path")
        job = parse_job(raw)
        S.out_dir.mkdir(parents=True, exist_ok=True)
        artifacts = run(job)
        check_cancel()
        write_result(artifacts, None)
        return 0
    except Cancelled:
        fail("CANCELLED", "cancelled")
        log("cancelled")
        return CANCEL_EXIT
    except RunnerError as e:
        fail(e.code, e.message, e.retryable)
        log(f"{e.code}: {e.message}")
        return 1
    except BaseException as e:  # noqa: BLE001 - every failure must leave a result file
        if S.cancel.is_set():
            fail("CANCELLED", "cancelled")
            return CANCEL_EXIT
        traceback.print_exc(file=sys.stderr)
        err = classify(e)
        fail(err.code, err.message, err.retryable)
        return 1
