"""Output registration: verify what the runner wrote, then publish it atomically (PROTOCOL.md §3).

Files are checked inside the job's `out` directory, moved into a hidden per-job directory on the artifact volume,
hashed there, and the whole directory is renamed to `artifacts/jobs/<workerJobId>` in one step. A reader of
`artifacts/` therefore sees either nothing or the complete, verified set.
"""
from __future__ import annotations

import errno
import json
import os
import re
import shutil
import stat
import subprocess
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from .validation import file_sha256

CONTENT_TYPES = {
    "video/mp4": "mp4",
    "audio/wav": "wav",
    "image/png": "png",
    "application/json": "json",
}
_ROLE_RE = re.compile(r"^[A-Za-z0-9_-]{1,64}$")
_ERROR_CODE_RE = re.compile(r"^[A-Z][A-Z0-9_]{0,63}$")
MAX_JSON_BYTES = 64 * 1024 * 1024
MAX_ARTIFACTS = 32


class OutputInvalid(Exception):
    """The runner's result cannot be registered. Becomes FAILED / OUTPUT_INVALID."""


@dataclass(frozen=True)
class RunnerResult:
    artifacts: list[dict[str, Any]]
    metrics: dict[str, Any]
    error: dict[str, Any] | None


def read_runner_result(out_dir: Path) -> RunnerResult | None:
    """Parse `runner-result.json`. None when it is absent; OutputInvalid when it is malformed."""
    path = out_dir / "runner-result.json"
    try:
        if not stat.S_ISREG(os.lstat(path).st_mode):
            raise OutputInvalid("runner-result.json is not a regular file")
        raw = path.read_bytes()
    except FileNotFoundError:
        return None
    except OSError as exc:
        raise OutputInvalid(f"runner-result.json is unreadable: {exc.strerror}") from None
    try:
        data = json.loads(raw)
    except ValueError:
        raise OutputInvalid("runner-result.json is not valid JSON") from None
    if not isinstance(data, dict):
        raise OutputInvalid("runner-result.json must be an object")
    artifacts = data.get("artifacts", [])
    if not isinstance(artifacts, list) or not all(isinstance(a, dict) for a in artifacts):
        raise OutputInvalid("runner-result.json: artifacts must be a list of objects")
    metrics = data.get("metrics") or {}
    if not isinstance(metrics, dict):
        raise OutputInvalid("runner-result.json: metrics must be an object")
    return RunnerResult(artifacts=artifacts, metrics=metrics, error=parse_runner_error(data.get("error")))


def parse_runner_error(error: Any) -> dict[str, Any] | None:
    """A well-formed runner error, or None. Malformed errors are dropped (the worker reports RUNNER_FAILED)."""
    if not isinstance(error, dict):
        return None
    code, retryable, message = error.get("code"), error.get("retryable"), error.get("message")
    if not isinstance(code, str) or not _ERROR_CODE_RE.fullmatch(code):
        return None
    if not isinstance(message, str) or not message.strip():
        message = code
    return {"code": code, "retryable": retryable is True, "message": message.strip()[:2000]}


# --- content checks ---------------------------------------------------------------------------------------------
def sniff_content_type(path: Path) -> str | None:
    """Content type from magic bytes (JSON: the file must parse). None when it is none of the four allowed types."""
    try:
        size = path.stat().st_size
        with open(path, "rb") as handle:
            head = handle.read(16)
    except OSError:
        return None
    if head.startswith(b"\x89PNG\r\n\x1a\n"):
        return "image/png"
    if head[:4] == b"RIFF" and head[8:12] == b"WAVE":
        return "audio/wav"
    if head[4:8] == b"ftyp":
        return "video/mp4"
    if 0 < size <= MAX_JSON_BYTES:
        try:
            json.loads(path.read_bytes().decode("utf-8"))
            return "application/json"
        except ValueError:
            return None
    return None


def ffprobe_media(ffprobe: str | None, path: Path, content_type: str) -> dict[str, Any]:
    """Probe an mp4 or wav. Raises OutputInvalid unless ffprobe opens it and finds the expected stream."""
    if not ffprobe:
        raise OutputInvalid("ffprobe is not available on this worker")
    try:
        proc = subprocess.run(
            [ffprobe, "-v", "error", "-print_format", "json", "-show_format", "-show_streams", str(path)],
            capture_output=True,
            text=True,
            timeout=120,
            stdin=subprocess.DEVNULL,
        )
    except (OSError, subprocess.SubprocessError) as exc:
        raise OutputInvalid(f"ffprobe could not run: {exc}") from None
    if proc.returncode != 0:
        raise OutputInvalid(f"ffprobe rejected the file: {proc.stderr.strip()[:200]}")
    try:
        probe = json.loads(proc.stdout)
    except ValueError:
        raise OutputInvalid("ffprobe returned no description") from None
    streams = probe.get("streams") or []
    format_name = (probe.get("format") or {}).get("format_name", "")
    wanted = "video" if content_type == "video/mp4" else "audio"
    expected_format = "mp4" if content_type == "video/mp4" else "wav"
    if expected_format not in format_name.split(","):
        raise OutputInvalid(f"ffprobe sees container {format_name!r}, expected {expected_format}")
    if not any(s.get("codec_type") == wanted for s in streams):
        raise OutputInvalid(f"ffprobe found no {wanted} stream")
    return probe


def _inside(path: Path, directory: Path) -> bool:
    try:
        path.resolve().relative_to(directory.resolve())
        return True
    except ValueError:
        return False


def _move(source: Path, target: Path) -> None:
    try:
        os.replace(source, target)
    except OSError as exc:
        if exc.errno != errno.EXDEV:
            raise
        shutil.copyfile(source, target)  # artifact volume differs from the cache volume
        os.unlink(source)
    with open(target, "rb") as handle:
        os.fsync(handle.fileno())


def stage_outputs(
    *, out_dir: Path, result: RunnerResult, incoming_dir: Path, worker_job_id: str, ffprobe: str | None
) -> tuple[Path, list[dict[str, Any]]]:
    """Verify every declared file and move it to `<incoming_dir>/<workerJobId>/<role>.<ext>`.

    Returns the staged directory and the `artifacts` list for `jobStatus`. Nothing is visible under
    `artifacts/jobs/` until `publish()` renames the directory.
    """
    if not result.artifacts:
        raise OutputInvalid("runner reported success without artifacts")
    if len(result.artifacts) > MAX_ARTIFACTS:
        raise OutputInvalid("runner reported too many artifacts")

    checked: list[tuple[str, str, Path]] = []
    roles: set[str] = set()
    for item in result.artifacts:
        role, name, content_type = item.get("role"), item.get("file"), item.get("contentType")
        if not isinstance(role, str) or not _ROLE_RE.fullmatch(role):
            raise OutputInvalid("artifact role must match ^[A-Za-z0-9_-]{1,64}$")
        if role in roles:
            raise OutputInvalid(f"artifact role {role} is declared twice")
        roles.add(role)
        if content_type not in CONTENT_TYPES:
            raise OutputInvalid(f"artifact {role}: content type {str(content_type)[:60]!r} is not allowed")
        if not isinstance(name, str) or not name or "\x00" in name or Path(name).is_absolute():
            raise OutputInvalid(f"artifact {role}: file must be a relative path inside outDir")
        path = out_dir / name
        if not _inside(path, out_dir):
            raise OutputInvalid(f"artifact {role}: file is outside outDir")
        try:
            mode = os.lstat(path).st_mode
        except OSError:
            raise OutputInvalid(f"artifact {role}: file does not exist") from None
        if not stat.S_ISREG(mode):
            raise OutputInvalid(f"artifact {role}: not a regular file")
        if path.stat().st_size == 0:
            raise OutputInvalid(f"artifact {role}: file is empty")
        sniffed = sniff_content_type(path)
        if sniffed != content_type:
            raise OutputInvalid(f"artifact {role}: declared {content_type} but the content is {sniffed or 'unrecognised'}")
        if content_type in ("video/mp4", "audio/wav"):
            ffprobe_media(ffprobe, path, content_type)
        checked.append((role, content_type, path))

    staged_dir = incoming_dir / worker_job_id
    shutil.rmtree(staged_dir, ignore_errors=True)
    staged_dir.mkdir(parents=True)
    artifacts = []
    try:
        for role, content_type, path in checked:
            file_name = f"{role}.{CONTENT_TYPES[content_type]}"
            target = staged_dir / file_name
            _move(path, target)
            os.chmod(target, 0o444)
            artifacts.append(
                {
                    "role": role,
                    "objectKey": f"jobs/{worker_job_id}/{file_name}",
                    "sha256": file_sha256(target),
                    "contentType": content_type,
                    "bytes": target.stat().st_size,
                }
            )
    except OSError as exc:
        shutil.rmtree(staged_dir, ignore_errors=True)
        raise OutputInvalid(f"could not stage outputs: {exc.strerror or exc}") from None
    return staged_dir, artifacts


def publish(staged_dir: Path, artifact_dir: Path, worker_job_id: str) -> Path:
    """Atomic directory rename into `artifacts/jobs/<workerJobId>`."""
    jobs_dir = artifact_dir / "jobs"
    jobs_dir.mkdir(parents=True, exist_ok=True)
    final = jobs_dir / worker_job_id
    if final.exists():
        shutil.rmtree(final)  # leftover of a crash between publish and the SUCCEEDED commit
    os.rename(staged_dir, final)
    try:
        fd = os.open(jobs_dir, os.O_RDONLY)
        try:
            os.fsync(fd)
        finally:
            os.close(fd)
    except OSError:
        pass
    return final
