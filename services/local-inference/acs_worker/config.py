"""Worker settings. Everything comes from environment variables (see README.md)."""
from __future__ import annotations

import os
import shutil
import socket
from dataclasses import dataclass, field
from pathlib import Path
from typing import Mapping

SERVICE_DIR = Path(__file__).resolve().parents[1]  # services/local-inference
REPO_ROOT = SERVICE_DIR.parents[1]

MEMORY_BLOCK_LEVELS = ("OFF", "WARN", "CRITICAL")


class ConfigError(ValueError):
    pass


def _bool(env: Mapping[str, str], name: str, default: bool = False) -> bool:
    raw = env.get(name)
    if raw is None or raw.strip() == "":
        return default
    return raw.strip().lower() in ("1", "true", "yes", "on")


def _float(env: Mapping[str, str], name: str, default: float, minimum: float = 0.0) -> float:
    raw = env.get(name)
    if raw is None or raw.strip() == "":
        return default
    try:
        value = float(raw)
    except ValueError:
        raise ConfigError(f"{name} must be a number, got {raw!r}") from None
    if value != value or value < minimum:
        raise ConfigError(f"{name} must be >= {minimum}, got {raw!r}")
    return value


def _int(env: Mapping[str, str], name: str, default: int, minimum: int = 0) -> int:
    value = _float(env, name, float(default), float(minimum))
    if value != int(value):
        raise ConfigError(f"{name} must be an integer")
    return int(value)


def _path(env: Mapping[str, str], name: str, default: Path) -> Path:
    raw = env.get(name)
    return Path(raw).expanduser().resolve() if raw else default


def _find_ffprobe(env: Mapping[str, str]) -> str | None:
    raw = env.get("ACS_LOCAL_FFPROBE")
    if raw:
        return raw
    if Path("/opt/homebrew/bin/ffprobe").is_file():
        return "/opt/homebrew/bin/ffprobe"
    return shutil.which("ffprobe")


@dataclass(frozen=True)
class Settings:
    home: Path
    host: str = "127.0.0.1"
    port: int = 8190
    token: str | None = None
    allow_no_token: bool = False
    enable_mock: bool = False

    staging_dir: Path = field(default=None)  # type: ignore[assignment]
    artifact_dir: Path = field(default=None)  # type: ignore[assignment]
    profiles_dir: Path = SERVICE_DIR / "profiles.d"
    runners_dir: Path = SERVICE_DIR / "runners"
    schema_path: Path = REPO_ROOT / "local-worker.schema.json"
    ffprobe: str | None = None

    queue_max: int = 8
    min_free_disk_bytes: int = 100 * 1024**3
    memory_block_level: str = "CRITICAL"
    retry_after_sec: int = 15

    default_timeout_sec: float = 3600.0
    cancel_grace_sec: float = 20.0
    gpu_lock_wait_sec: float = 7200.0
    max_swap_growth_bytes: int = 12 * 1024**3
    critical_sec: float = 45.0
    sample_interval_sec: float = 1.0

    worker_id: str = "local-worker"
    hardware_profile_id: str = "m1-max-64gb"
    log_level: str = "info"

    def __post_init__(self) -> None:
        object.__setattr__(self, "home", Path(self.home).expanduser().resolve())
        if self.staging_dir is None:
            object.__setattr__(self, "staging_dir", self.home / "staging" / "inputs")
        if self.artifact_dir is None:
            object.__setattr__(self, "artifact_dir", self.home / "artifacts")
        if self.memory_block_level not in MEMORY_BLOCK_LEVELS:
            raise ConfigError(f"memory_block_level must be one of {MEMORY_BLOCK_LEVELS}")
        if not self.token and not self.allow_no_token:
            raise ConfigError(
                "ACS_LOCAL_INFERENCE_TOKEN is required (set ACS_LOCAL_INFERENCE_ALLOW_NO_TOKEN=true only for tests)"
            )

    # Host layout (PROTOCOL.md §1)
    @property
    def models_dir(self) -> Path:
        return self.home / "models"

    @property
    def venvs_dir(self) -> Path:
        return self.home / "venvs"

    @property
    def cache_jobs_dir(self) -> Path:
        return self.home / "cache" / "jobs"

    @property
    def artifact_cache_dir(self) -> Path:
        """Content-addressed outputs of profiles with options.artifactCache (acs_worker/artifact_cache.py)."""
        return self.home / "cache" / "artifacts"

    @property
    def run_dir(self) -> Path:
        return self.home / "run"

    @property
    def sqlite_path(self) -> Path:
        return self.run_dir / "worker.sqlite"

    @property
    def drain_file(self) -> Path:
        return self.run_dir / "worker.drain"

    @property
    def incoming_dir(self) -> Path:
        """Hidden staging area on the artifact volume; finished job directories are renamed out of it."""
        return self.artifact_dir / ".incoming"

    @classmethod
    def from_env(cls, env: Mapping[str, str] | None = None) -> "Settings":
        env = os.environ if env is None else env
        home = Path(env.get("ACS_LOCAL_HOME") or Path.home() / "AIStudio").expanduser().resolve()
        level = (env.get("ACS_LOCAL_MEMORY_BLOCK_LEVEL") or "CRITICAL").strip().upper()
        if level not in MEMORY_BLOCK_LEVELS:
            raise ConfigError(f"ACS_LOCAL_MEMORY_BLOCK_LEVEL must be one of {MEMORY_BLOCK_LEVELS}, got {level!r}")
        port = _int(env, "ACS_LOCAL_INFERENCE_PORT", 8190, 0)
        if port > 65535:
            raise ConfigError("ACS_LOCAL_INFERENCE_PORT out of range")
        return cls(
            home=home,
            host=env.get("ACS_LOCAL_INFERENCE_HOST") or "127.0.0.1",
            port=port,
            token=(env.get("ACS_LOCAL_INFERENCE_TOKEN") or "").strip() or None,
            allow_no_token=_bool(env, "ACS_LOCAL_INFERENCE_ALLOW_NO_TOKEN"),
            enable_mock=_bool(env, "ACS_LOCAL_INFERENCE_ENABLE_MOCK"),
            staging_dir=_path(env, "ACS_LOCAL_STAGING_DIR", home / "staging" / "inputs"),
            artifact_dir=_path(env, "ACS_LOCAL_ARTIFACT_DIR", home / "artifacts"),
            profiles_dir=_path(env, "ACS_LOCAL_INFERENCE_PROFILES_DIR", SERVICE_DIR / "profiles.d"),
            runners_dir=_path(env, "ACS_LOCAL_INFERENCE_RUNNERS_DIR", SERVICE_DIR / "runners"),
            schema_path=_path(env, "ACS_LOCAL_WORKER_SCHEMA", REPO_ROOT / "local-worker.schema.json"),
            ffprobe=_find_ffprobe(env),
            queue_max=_int(env, "ACS_LOCAL_INFERENCE_QUEUE_MAX", 8, 0),
            min_free_disk_bytes=int(_float(env, "ACS_LOCAL_MIN_FREE_DISK_GB", 100.0) * 1024**3),
            memory_block_level=level,
            retry_after_sec=_int(env, "ACS_LOCAL_INFERENCE_RETRY_AFTER_SEC", 15, 1),
            default_timeout_sec=_float(env, "ACS_LOCAL_INFERENCE_DEFAULT_TIMEOUT_SEC", 3600.0, 0.001),
            cancel_grace_sec=_float(env, "ACS_LOCAL_INFERENCE_CANCEL_GRACE_SEC", 20.0),
            gpu_lock_wait_sec=_float(env, "ACS_LOCAL_GPU_LOCK_WAIT_SEC", 7200.0),
            max_swap_growth_bytes=int(_float(env, "ACS_LOCAL_MAX_SWAP_GROWTH_GB", 12.0) * 1024**3),
            critical_sec=_float(env, "ACS_LOCAL_CRITICAL_SEC", 45.0),
            sample_interval_sec=_float(env, "ACS_LOCAL_SAMPLE_INTERVAL_SEC", 1.0, 0.05),
            worker_id=env.get("ACS_LOCAL_INFERENCE_WORKER_ID") or f"local-{socket.gethostname().split('.')[0]}",
            hardware_profile_id=env.get("ACS_LOCAL_HARDWARE_PROFILE_ID") or "m1-max-64gb",
            log_level=(env.get("ACS_LOCAL_INFERENCE_LOG_LEVEL") or "info").lower(),
        )
