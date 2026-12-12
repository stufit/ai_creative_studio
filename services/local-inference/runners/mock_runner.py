#!/usr/bin/env python3
"""MOCK runner (PROTOCOL.md §3). No GPU, no model, standard library only (+ ffmpeg for mp4).

Produces small but real files so the whole worker pipeline can be exercised without Metal:
  video capabilities → out/video.mp4 (ffmpeg lavfi testsrc2, H.264)
  image capabilities → out/image.png
  speech capabilities → out/audio.wav
  SCRIPT / STT / QUALITY_CHECK → out/result.json

Behaviour is controlled by the profile's fixed `options` and, when `options.allowPromptDirectives` is true, by a
directive inside the prompt:  "a cat [[mock: delaySec=2 fail=GPU_OOM]]". Directive values are numbers, booleans and
upper-case codes only; they never become paths or shell arguments.

  loadSec=F         time spent in the LOADING stage            (default 0)
  delaySec=F        time spent in the RUNNING stage            (default 0)
  steps=N           progress events during RUNNING             (default 10)
  fail=CODE         fail with this error code after `failAt`   (writes runner-result.json, exit 1)
  failRetryable=B   `retryable` of that error                  (default false)
  failAt=F          RUNNING progress at which to fail          (default 0.5)
  exitCode=N        exit code used with fail / noResult        (default 1)
  noResult=B        exit non-zero without runner-result.json   (a crash)
  ignoreSigterm=B   ignore SIGTERM (exercises the SIGKILL path)
  mlxPeakBytes=N    pretend MLX peak memory in the metrics
  badOutput=KIND    succeed with a broken result: MISSING_FILE | WRONG_TYPE | TRAVERSAL | EMPTY | SYMLINK |
                    DUPLICATE_ROLE | BAD_ROLE | NO_ARTIFACTS | NO_RESULT | CORRUPT_MEDIA
"""
from __future__ import annotations

import argparse
import json
import math
import os
import re
import shutil
import signal
import struct
import subprocess
import sys
import time
import wave
import zlib
from pathlib import Path

VIDEO = {
    "TEXT_TO_VIDEO", "IMAGE_TO_VIDEO", "MOTION_TRANSFER", "CHARACTER_ANIMATION", "CHARACTER_REPLACEMENT",
    "AUDIO_TO_VIDEO", "AUDIO_DRIVEN_LIPSYNC", "VIDEO_EDIT", "PERFORMANCE_TRANSFER", "POSE_CONDITIONING",
    "FACE_EXPRESSION_TRANSFER", "BACKGROUND_PRESERVATION",
}
IMAGE = {"IMAGE_GENERATE", "IMAGE_EDIT"}
AUDIO = {"TTS", "VOICE_CLONE", "VOICE_DESIGN", "EMOTIONAL_TTS", "MULTILINGUAL_TTS", "FIXED_VOICE"}

_DIRECTIVE_RE = re.compile(r"\[\[mock:([^\]]*)\]\]")
_PAIR_RE = re.compile(r"([A-Za-z]+)=([A-Za-z0-9_.+-]+)")
_BAD_OUTPUTS = {"MISSING_FILE", "WRONG_TYPE", "TRAVERSAL", "EMPTY", "SYMLINK", "DUPLICATE_ROLE", "BAD_ROLE", "NO_ARTIFACTS", "NO_RESULT", "CORRUPT_MEDIA"}


class Cancelled(BaseException):
    pass


def emit(stage: str, progress: float) -> None:
    sys.stdout.write(json.dumps({"event": "progress", "stage": stage, "progress": round(min(1.0, max(0.0, progress)), 4)}) + "\n")
    sys.stdout.flush()


def _bool(value) -> bool:
    return value is True or str(value).lower() in ("1", "true", "yes", "on")


def _clamp(value, low: float, high: float, default: float) -> float:
    try:
        number = float(value)
    except (TypeError, ValueError):
        return default
    if number != number:
        return default
    return min(high, max(low, number))


def controls(job: dict) -> dict:
    options = job.get("options") or {}
    raw = {k: options[k] for k in ("loadSec", "delaySec", "steps", "fail", "failRetryable", "failAt", "exitCode", "noResult", "ignoreSigterm", "mlxPeakBytes", "badOutput") if k in options}
    prompt = (job.get("parameters") or {}).get("prompt") or ""
    if _bool(options.get("allowPromptDirectives", False)):
        for block in _DIRECTIVE_RE.findall(prompt):
            for key, value in _PAIR_RE.findall(block):
                raw[key] = value
    fail = str(raw.get("fail") or "")
    bad = str(raw.get("badOutput") or "").upper()
    return {
        "loadSec": _clamp(raw.get("loadSec"), 0, 600, 0.0),
        "delaySec": _clamp(raw.get("delaySec"), 0, 3600, 0.0),
        "steps": int(_clamp(raw.get("steps"), 1, 1000, 10)),
        "fail": fail if re.fullmatch(r"[A-Z][A-Z0-9_]{0,63}", fail) else "",
        "failRetryable": _bool(raw.get("failRetryable", False)),
        "failAt": _clamp(raw.get("failAt"), 0, 1, 0.5),
        "exitCode": int(_clamp(raw.get("exitCode"), 1, 255, 1)),
        "noResult": _bool(raw.get("noResult", False)),
        "ignoreSigterm": _bool(raw.get("ignoreSigterm", False)),
        "mlxPeakBytes": int(_clamp(raw.get("mlxPeakBytes"), 0, 2**53, -1)) if "mlxPeakBytes" in raw else None,
        "badOutput": bad if bad in _BAD_OUTPUTS else "",
    }


def sleep_in_steps(stage: str, seconds: float, steps: int, on_step=None) -> None:
    for step in range(1, steps + 1):
        if seconds > 0:
            time.sleep(seconds / steps)
        emit(stage, step / steps)
        if on_step:
            on_step(step / steps)


# --- file generators ------------------------------------------------------------------------------------------
def write_png(path: Path, width: int, height: int, seed: int) -> None:
    def chunk(tag: bytes, data: bytes) -> bytes:
        return struct.pack(">I", len(data)) + tag + data + struct.pack(">I", zlib.crc32(tag + data) & 0xFFFFFFFF)

    r, g, b = (seed * 53) % 256, (seed * 97 + 80) % 256, (seed * 193 + 160) % 256
    row = bytearray([0])
    for x in range(width):
        shade = (x * 255) // max(1, width - 1)
        row += bytes(((r + shade) % 256, g, (b + 255 - shade) % 256))
    compressor = zlib.compressobj(6)
    body = bytearray()
    row_bytes = bytes(row)
    for _ in range(height):
        body += compressor.compress(row_bytes)
    body += compressor.flush()
    header = struct.pack(">IIBBBBB", width, height, 8, 2, 0, 0, 0)
    path.write_bytes(b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", header) + chunk(b"IDAT", bytes(body)) + chunk(b"IEND", b""))


def write_wav(path: Path, duration_ms: int, seed: int) -> None:
    rate = 24000
    frames = max(1, rate * duration_ms // 1000)
    frequency = 220.0 + (seed % 12) * 20.0
    period = [int(9000 * math.sin(2 * math.pi * frequency * n / rate)) for n in range(rate)]
    with wave.open(str(path), "wb") as out:
        out.setnchannels(1)
        out.setsampwidth(2)
        out.setframerate(rate)
        written = 0
        while written < frames:
            count = min(rate, frames - written)
            out.writeframes(struct.pack(f"<{count}h", *period[:count]))
            written += count


def find_ffmpeg(options: dict) -> str:
    for candidate in (options.get("ffmpeg"), os.environ.get("ACS_LOCAL_FFMPEG"), "/opt/homebrew/bin/ffmpeg", shutil.which("ffmpeg")):
        if candidate and Path(candidate).is_file():
            return str(candidate)
    raise RuntimeError("ffmpeg not found (needed by the mock runner for mp4 output)")


_child: subprocess.Popen | None = None


def write_mp4(path: Path, width: int, height: int, fps: float, duration_ms: int, ffmpeg: str) -> None:
    global _child
    width, height = max(16, width - width % 2), max(16, height - height % 2)
    source = f"testsrc2=size={width}x{height}:rate={fps:g}:duration={duration_ms / 1000:.3f}"
    command = [ffmpeg, "-hide_banner", "-loglevel", "error", "-nostdin", "-y", "-f", "lavfi", "-i", source,
               "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", "-movflags", "+faststart", str(path)]
    _child = subprocess.Popen(command, stdin=subprocess.DEVNULL, stdout=sys.stderr, stderr=sys.stderr)
    try:
        code = _child.wait()
    finally:
        if _child.poll() is None:
            _child.kill()
            _child.wait()
        _child = None
    if code != 0:
        raise RuntimeError(f"ffmpeg exited with {code}")


def output_kind(job: dict) -> str:
    kind = (job.get("options") or {}).get("kind")
    if kind in ("video", "image", "audio", "json"):
        return kind
    capability = job.get("capability")
    if capability in VIDEO:
        return "video"
    if capability in IMAGE:
        return "image"
    if capability in AUDIO:
        return "audio"
    return "json"


def produce(job: dict, out_dir: Path) -> dict:
    output = job.get("output") or {}
    parameters = job.get("parameters") or {}
    seed = int(parameters.get("seed") or 0)
    kind = output_kind(job)
    if kind == "video":
        write_mp4(out_dir / "video.mp4", int(output.get("width") or 320), int(output.get("height") or 240),
                  float(output.get("fps") or 24), int(output.get("durationMs") or 1000), find_ffmpeg(job.get("options") or {}))
        return {"role": "video", "file": "video.mp4", "contentType": "video/mp4"}
    if kind == "image":
        write_png(out_dir / "image.png", int(output.get("width") or 256), int(output.get("height") or 256), seed)
        return {"role": "image", "file": "image.png", "contentType": "image/png"}
    if kind == "audio":
        write_wav(out_dir / "audio.wav", int(output.get("durationMs") or 1000), seed)
        return {"role": "audio", "file": "audio.wav", "contentType": "audio/wav"}
    prompt = _DIRECTIVE_RE.sub("", parameters.get("prompt") or "").strip()
    payload = {
        "mock": True,
        "capability": job.get("capability"),
        "language": parameters.get("language"),
        "text": f"[mock] {prompt}" if prompt else "[mock]",
        "inputs": [{"role": i.get("role"), "assetId": i.get("assetId"), "bytes": Path(i["path"]).stat().st_size} for i in job.get("inputs") or []],
    }
    (out_dir / "result.json").write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")
    return {"role": "json", "file": "result.json", "contentType": "application/json"}


def sabotage(kind: str, artifact: dict, out_dir: Path) -> list[dict]:
    """Deliberately broken results for the worker's OUTPUT_INVALID checks."""
    target = out_dir / artifact["file"]
    if kind == "MISSING_FILE":
        target.unlink()
    elif kind == "WRONG_TYPE":
        return [{**artifact, "contentType": "image/png" if artifact["contentType"] != "image/png" else "video/mp4"}]
    elif kind == "TRAVERSAL":
        escaped = out_dir.parent / "escaped.json"
        escaped.write_text("{}")
        return [{"role": "json", "file": "../escaped.json", "contentType": "application/json"}]
    elif kind == "EMPTY":
        target.write_bytes(b"")
    elif kind == "SYMLINK":
        real = out_dir.parent / "runner-input.json"
        target.unlink()
        target.symlink_to(real)
        return [{"role": "json", "file": artifact["file"], "contentType": "application/json"}]
    elif kind == "DUPLICATE_ROLE":
        return [artifact, dict(artifact)]
    elif kind == "BAD_ROLE":
        return [{**artifact, "role": "../../evil"}]
    elif kind == "NO_ARTIFACTS":
        return []
    elif kind == "CORRUPT_MEDIA":
        head = target.read_bytes()[:12]
        target.write_bytes(head + b"\x00" * 64)
    return [artifact]


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--job", required=True)
    args = parser.parse_args()
    job = json.loads(Path(args.job).read_text(encoding="utf-8"))
    out_dir = Path(job["outDir"])
    out_dir.mkdir(parents=True, exist_ok=True)
    control = controls(job)
    started = time.monotonic()
    metrics: dict = {"mock": True, "loadSec": None, "inferenceSec": None, "mlxPeakBytes": control["mlxPeakBytes"]}

    def write_result(artifacts: list, error: dict | None) -> None:
        temp = out_dir / "runner-result.json.tmp"
        temp.write_text(json.dumps({"artifacts": artifacts, "metrics": metrics, "error": error}, ensure_ascii=False), encoding="utf-8")
        os.replace(temp, out_dir / "runner-result.json")

    def on_sigterm(_signum, _frame) -> None:
        if _child is not None and _child.poll() is None:
            _child.terminate()
        raise Cancelled()

    signal.signal(signal.SIGTERM, signal.SIG_IGN if control["ignoreSigterm"] else on_sigterm)

    try:
        for item in job.get("inputs") or []:  # prove the staged paths are usable
            with open(item["path"], "rb") as handle:
                handle.read(16)

        emit("LOADING", 0.0)
        sleep_in_steps("LOADING", control["loadSec"], 4 if control["loadSec"] > 0 else 1)
        metrics["loadSec"] = round(time.monotonic() - started, 3)
        running_started = time.monotonic()
        emit("RUNNING", 0.0)

        def maybe_fail(progress: float) -> None:
            if progress + 1e-9 < control["failAt"]:
                return
            if control["noResult"]:
                print("mock runner: injected crash", file=sys.stderr)
                sys.exit(control["exitCode"])
            if control["fail"]:
                metrics["inferenceSec"] = round(time.monotonic() - running_started, 3)
                write_result([], {"code": control["fail"], "retryable": control["failRetryable"], "message": f"mock runner: injected {control['fail']}"})
                print(f"mock runner: injected failure {control['fail']}", file=sys.stderr)
                sys.exit(control["exitCode"])

        maybe_fail(0.0)
        steps = control["steps"]
        for step in range(1, steps + 1):
            if control["delaySec"] > 0:
                time.sleep(control["delaySec"] / steps)
            progress = step / (steps + 1)  # the last slice is writing the file
            emit("RUNNING", progress)
            maybe_fail(progress)
        maybe_fail(1.0)

        artifact = produce(job, out_dir)
        artifacts = sabotage(control["badOutput"], artifact, out_dir) if control["badOutput"] else [artifact]
        metrics["inferenceSec"] = round(time.monotonic() - running_started, 3)
        emit("RUNNING", 1.0)
        if control["badOutput"] == "NO_RESULT":
            return 0
        signal.signal(signal.SIGTERM, signal.SIG_IGN)  # the job has succeeded; do not tear the result file
        write_result(artifacts, None)
        return 0
    except Cancelled:
        for leftover in out_dir.iterdir():
            if leftover.is_file() or leftover.is_symlink():
                leftover.unlink()
        metrics["inferenceSec"] = None
        write_result([], {"code": "CANCELLED", "retryable": False, "message": "mock runner: cancelled (SIGTERM)"})
        return 143
    except Exception as exc:  # noqa: BLE001
        write_result([], {"code": "RUNNER_FAILED", "retryable": False, "message": f"mock runner: {type(exc).__name__}: {exc}"})
        print(f"mock runner failed: {exc}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    sys.exit(main())
