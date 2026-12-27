"""Installed-profile inventory: profiles.d/*.json merged at worker start (PROTOCOL.md §5)."""
from __future__ import annotations

import hashlib
import json
import logging
import re
import sys
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

from .config import Settings

log = logging.getLogger("acs_worker.profiles")

BACKENDS = ("MLX_NATIVE", "COMFY_UI", "OLLAMA", "LOCAL_HTTP", "LOCAL_CLI", "MOCK")
SMOKE_STATUSES = ("NOT_RUN", "PASS", "FAIL")
OUTPUT_KEYS = ("width", "height", "fps", "minDurationMs", "maxDurationMs")
_NAME_RE = re.compile(r"^[A-Za-z0-9_.-]+$")
_RUNNER_RE = re.compile(r"^[A-Za-z0-9_.-]+\.py$")


@dataclass(frozen=True)
class Profile:
    key: str
    revision: str
    backend: str
    capabilities: tuple[str, ...]
    input_roles: dict[str, tuple[str, ...]]
    supported_outputs: tuple[dict[str, Any], ...]
    venv: str | None
    runner: str
    model_dir: str | None
    options: dict[str, Any] = field(default_factory=dict)
    timeout_sec: float | None = None
    enabled: bool = True
    smoke_status: str = "NOT_RUN"
    model_digest: str | None = None
    uses_gpu: bool = True
    source_file: str = ""

    def to_model(self) -> dict[str, Any]:
        """The `Model` object of PROTOCOL.md §2. Host paths, options and sources are not exposed."""
        voices = self.options.get("voices")
        voice_inventory = {}
        if isinstance(voices, (dict, list)):
            settings = json.dumps(self.options, sort_keys=True, separators=(",", ":"), ensure_ascii=False)
            voice_inventory = {
                "voiceProfileIds": list(voices),
                "voiceSettingsDigest": hashlib.sha256(settings.encode("utf-8")).hexdigest(),
            }
        return {
            "profileKey": self.key,
            "profileRevision": self.revision,
            "executionBackend": self.backend,
            "capabilities": list(self.capabilities),
            "inputRoles": {cap: list(roles) for cap, roles in self.input_roles.items()},
            "supportedOutputs": [dict(t) for t in self.supported_outputs],
            "modelDigest": self.model_digest,
            "smokeStatus": self.smoke_status,
            "enabled": self.enabled,
            **voice_inventory,
        }


class ProfileError(ValueError):
    pass


def _number(value: Any) -> bool:
    return isinstance(value, (int, float)) and not isinstance(value, bool) and value == value


def parse_profile(raw: Any, source_file: str = "") -> Profile:
    if not isinstance(raw, dict):
        raise ProfileError("profile must be an object")

    def text(name: str) -> str:
        value = raw.get(name)
        if not isinstance(value, str) or not value:
            raise ProfileError(f"{name} must be a non-empty string")
        return value

    key = text("profileKey")
    backend = text("executionBackend")
    if backend not in BACKENDS:
        raise ProfileError(f"executionBackend {backend!r} is not one of {BACKENDS}")
    is_mock = backend == "MOCK"

    capabilities = raw.get("capabilities")
    if not isinstance(capabilities, list) or not capabilities or not all(isinstance(c, str) and c for c in capabilities):
        raise ProfileError("capabilities must be a non-empty list of strings")

    roles_raw = raw.get("inputRoles", {})
    if not isinstance(roles_raw, dict):
        raise ProfileError("inputRoles must be an object")
    input_roles: dict[str, tuple[str, ...]] = {}
    for cap, roles in roles_raw.items():
        if not isinstance(roles, list) or not all(isinstance(r, str) and r for r in roles):
            raise ProfileError(f"inputRoles.{cap} must be a list of strings")
        input_roles[cap] = tuple(roles)

    outputs_raw = raw.get("supportedOutputs", [])
    if not isinstance(outputs_raw, list):
        raise ProfileError("supportedOutputs must be a list")
    outputs: list[dict[str, Any]] = []
    for item in outputs_raw:
        if not isinstance(item, dict):
            raise ProfileError("supportedOutputs items must be objects")
        tuple_: dict[str, Any] = {}
        for name in OUTPUT_KEYS:
            value = item.get(name)
            if value is not None and (not _number(value) or value <= 0):
                raise ProfileError(f"supportedOutputs.{name} must be a positive number or null")
            tuple_[name] = value
        outputs.append(tuple_)

    venv = raw.get("venv")
    if venv is None:
        if not is_mock:
            raise ProfileError("venv is required (only MOCK profiles may run on the worker interpreter)")
    elif not isinstance(venv, str) or not _NAME_RE.fullmatch(venv) or venv in (".", ".."):
        raise ProfileError("venv must be a plain directory name")

    runner = text("runner")
    if not _RUNNER_RE.fullmatch(runner):
        raise ProfileError("runner must be a plain file name ending in .py")

    model_dir = raw.get("modelDir")
    if model_dir is None:
        if not is_mock:
            raise ProfileError("modelDir is required")
    elif not isinstance(model_dir, str) or not model_dir:
        raise ProfileError("modelDir must be a non-empty string")

    options = raw.get("options")
    if options is None:
        options = {}
    if not isinstance(options, dict):
        raise ProfileError("options must be an object")

    timeout = raw.get("timeoutSec")
    if timeout is not None and (not _number(timeout) or timeout <= 0):
        raise ProfileError("timeoutSec must be a positive number")

    smoke = raw.get("smokeStatus", "NOT_RUN")
    if smoke not in SMOKE_STATUSES:
        raise ProfileError(f"smokeStatus must be one of {SMOKE_STATUSES}")

    digest = raw.get("modelDigest")
    if digest is not None and not isinstance(digest, str):
        raise ProfileError("modelDigest must be a string or null")

    uses_gpu = raw.get("usesGpu", True)
    if not isinstance(uses_gpu, bool):
        raise ProfileError("usesGpu must be a boolean")
    if not uses_gpu and not is_mock:
        log.warning("profile %s: usesGpu=false is honoured for MOCK profiles only; the GPU lock will be taken", key)
        uses_gpu = True

    enabled = raw.get("enabled", True)
    if not isinstance(enabled, bool):
        raise ProfileError("enabled must be a boolean")

    return Profile(
        key=key,
        revision=text("profileRevision"),
        backend=backend,
        capabilities=tuple(dict.fromkeys(capabilities)),
        input_roles=input_roles,
        supported_outputs=tuple(outputs),
        venv=venv,
        runner=runner,
        model_dir=model_dir,
        options=options,
        timeout_sec=float(timeout) if timeout is not None else None,
        enabled=enabled,
        smoke_status=smoke,
        model_digest=digest,
        uses_gpu=uses_gpu,
        source_file=source_file,
    )


class ProfileRegistry:
    """Profiles are read once at start; whether a profile is *installed* is re-checked on every lookup."""

    def __init__(self, settings: Settings) -> None:
        self.settings = settings
        self.profiles: dict[str, Profile] = {}
        self.problems: list[str] = []
        self._load()

    def _load(self) -> None:
        directory = self.settings.profiles_dir
        if not directory.is_dir():
            self.problems.append(f"profiles directory {directory} does not exist")
            return
        for path in sorted(directory.glob("*.json")):
            try:
                data = json.loads(path.read_text(encoding="utf-8"))
                entries = data["profiles"]
                if not isinstance(entries, list):
                    raise ProfileError("'profiles' must be a list")
            except (OSError, ValueError, KeyError, TypeError) as exc:
                self._problem(f"{path.name}: unreadable profile file ({exc})")
                continue
            for index, raw in enumerate(entries):
                try:
                    profile = parse_profile(raw, path.name)
                except ProfileError as exc:
                    name = raw.get("profileKey") if isinstance(raw, dict) else None
                    self._problem(f"{path.name}[{index}] {name or '?'}: {exc}")
                    continue
                if profile.backend == "MOCK" and not self.settings.enable_mock:
                    continue
                if profile.key in self.profiles:
                    self._problem(f"{path.name}[{index}] {profile.key}: duplicate profileKey, first definition kept")
                    continue
                self.profiles[profile.key] = profile

    def _problem(self, message: str) -> None:
        log.warning("profile skipped: %s", message)
        self.problems.append(message)

    # --- host paths -------------------------------------------------------------------------------------------
    def python_path(self, profile: Profile) -> Path:
        if profile.venv is None:
            return Path(sys.executable)
        return self.settings.venvs_dir / profile.venv / "bin" / "python"

    def runner_path(self, profile: Profile) -> Path:
        return self.settings.runners_dir / profile.runner

    def model_path(self, profile: Profile) -> Path | None:
        if profile.model_dir is None:
            return None
        path = Path(profile.model_dir).expanduser()
        return path if path.is_absolute() else self.settings.models_dir / path

    def missing(self, profile: Profile) -> list[str]:
        missing = []
        if not self.python_path(profile).is_file():
            missing.append("venv")
        if not self.runner_path(profile).is_file():
            missing.append("runner")
        model = self.model_path(profile)
        if model is not None and not model.is_dir():
            missing.append("modelDir")
        return missing

    # --- lookups ----------------------------------------------------------------------------------------------
    def installed(self) -> list[Profile]:
        return [p for p in self.profiles.values() if not self.missing(p)]

    def get_installed(self, key: str) -> Profile | None:
        profile = self.profiles.get(key)
        if profile is None or self.missing(profile):
            return None
        return profile
