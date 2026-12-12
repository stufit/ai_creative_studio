"""Everything that is checked before a job is accepted (PROTOCOL.md §2, `POST /v1/jobs`)."""
from __future__ import annotations

import hashlib
import json
import os
import re
import stat
from pathlib import Path
from typing import Any

from jsonschema import Draft202012Validator

from .errors import ApiError, unprocessable
from .profiles import Profile

ID_RE = re.compile(r"^[A-Za-z0-9_-]+$")
_EXT_RE = re.compile(r"^[A-Za-z0-9]+$")
MAX_ID_LENGTH = 200


def is_safe_id(value: Any) -> bool:
    """Asset IDs and worker job IDs: `^[A-Za-z0-9_-]+$`. Nothing else may reach the filesystem."""
    return isinstance(value, str) and len(value) <= MAX_ID_LENGTH and bool(ID_RE.fullmatch(value))


def _normalise(value: Any) -> Any:
    if isinstance(value, float) and value == int(value):
        return int(value)  # 24.0 and 24 are the same request
    if isinstance(value, dict):
        return {k: _normalise(v) for k, v in value.items()}
    if isinstance(value, list):
        return [_normalise(v) for v in value]
    return value


def canonical_json(value: Any) -> bytes:
    """Sorted keys, no whitespace, raw UTF-8, integral floats printed as integers."""
    return json.dumps(_normalise(value), sort_keys=True, separators=(",", ":"), ensure_ascii=False).encode("utf-8")


def request_sha256(request: dict[str, Any]) -> str:
    return hashlib.sha256(canonical_json(request)).hexdigest()


def file_sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with open(path, "rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


class RequestValidator:
    def __init__(self, schema_path: Path) -> None:
        schema = json.loads(schema_path.read_text(encoding="utf-8"))
        self.schema = schema
        self._job_request = Draft202012Validator({"$ref": "#/$defs/jobRequest", "$defs": schema["$defs"]})

    def validate_job_request(self, body: Any) -> None:
        error = next(iter(sorted(self._job_request.iter_errors(body), key=lambda e: list(map(str, e.absolute_path)))), None)
        if error is not None:
            where = "/".join(str(p) for p in error.absolute_path) or "(body)"
            raise unprocessable("INVALID_REQUEST", f"{where}: {error.message[:300]}")


# --- staged inputs ----------------------------------------------------------------------------------------------
def find_staged_file(staging_dir: Path, asset_id: str) -> Path:
    """`staging/inputs/<assetId>.<ext>`: exactly one regular file, single alphanumeric extension, no symlinks.

    Temp files (dot-prefixed or with a second extension) never match, so a half-written upload is invisible.
    """
    if not is_safe_id(asset_id):
        raise unprocessable("INVALID_ASSET", "assetId must match ^[A-Za-z0-9_-]+$")
    matches: list[Path] = []
    try:
        with os.scandir(staging_dir) as entries:
            for entry in entries:
                stem, dot, ext = entry.name.partition(".")
                if stem == asset_id and dot and _EXT_RE.fullmatch(ext):
                    matches.append(Path(entry.path))
    except OSError:
        raise unprocessable("INVALID_ASSET", f"asset {asset_id} is not staged") from None
    if not matches:
        raise unprocessable("INVALID_ASSET", f"asset {asset_id} is not staged")
    if len(matches) > 1:
        raise unprocessable("INVALID_ASSET", f"asset {asset_id} has more than one staged file")
    path = matches[0]
    try:
        mode = os.lstat(path).st_mode
    except OSError:
        raise unprocessable("INVALID_ASSET", f"asset {asset_id} is not staged") from None
    if not stat.S_ISREG(mode):
        raise unprocessable("INVALID_ASSET", f"asset {asset_id} is not a regular file")
    return path


def resolve_inputs(staging_dir: Path, inputs: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Locate every staged file and verify its sha256. Returns the runner `inputs` plus the expected hash."""
    for item in inputs:  # reject every malformed ID before the first filesystem access
        if not is_safe_id(item["assetId"]):
            raise unprocessable("INVALID_ASSET", "assetId must match ^[A-Za-z0-9_-]+$")
    resolved = []
    verified: dict[str, tuple[Path, str]] = {}
    for item in inputs:
        asset_id = item["assetId"]
        if asset_id not in verified:
            path = find_staged_file(staging_dir, asset_id)
            try:
                verified[asset_id] = (path, file_sha256(path))
            except OSError:
                raise unprocessable("INVALID_ASSET", f"asset {asset_id} is not readable") from None
        path, actual = verified[asset_id]
        if actual != item["sha256"]:
            raise unprocessable("INVALID_ASSET", f"asset {asset_id} sha256 mismatch")
        resolved.append({"role": item["role"], "assetId": asset_id, "path": str(path), "sha256": item["sha256"]})
    return resolved


# --- output tuple -----------------------------------------------------------------------------------------------
def _same(a: Any, b: Any) -> bool:
    return abs(float(a) - float(b)) < 1e-6


def output_matches(tuple_: dict[str, Any], output: dict[str, Any]) -> bool:
    """A request matches one frozen tuple as a whole; dimensions, fps and duration are never mixed across tuples.

    A dimension the tuple defines must be requested with that exact value; one it leaves null must not be requested.
    """
    for name in ("width", "height", "fps"):
        expected, requested = tuple_.get(name), output.get(name)
        if expected is None:
            if requested is not None:
                return False
        elif requested is None or not _same(expected, requested):
            return False
    low, high, duration = tuple_.get("minDurationMs"), tuple_.get("maxDurationMs"), output.get("durationMs")
    if low is None and high is None:
        return duration is None
    if duration is None:
        return False
    return (low is None or duration >= low) and (high is None or duration <= high)


def check_output(profile: Profile, output: dict[str, Any]) -> None:
    if not profile.supported_outputs:
        return  # the profile freezes no output tuple (text, speech): `output` is passed through as is
    if not any(output_matches(t, output) for t in profile.supported_outputs):
        raise unprocessable(
            "OUTPUT_UNSUPPORTED",
            f"output {json.dumps(output, sort_keys=True)} is not a supported tuple of {profile.key}",
        )


def check_profile(profile: Profile | None, request: dict[str, Any]) -> Profile:
    """Profile installed and enabled, revision, capability, required capabilities, required roles, output tuple."""
    key = request["profileKey"]
    if profile is None:
        raise unprocessable("MODEL_NOT_INSTALLED", f"profile {key[:120]} is not installed on this worker")
    if not profile.enabled:
        raise unprocessable("MODEL_NOT_INSTALLED", f"profile {key} is installed but disabled")
    if request["profileRevision"] != profile.revision:
        raise unprocessable(
            "PROFILE_REVISION_MISMATCH", f"profile {key} is at revision {profile.revision}, request pinned another one"
        )
    capability = request["capability"]
    if capability not in profile.capabilities:
        raise unprocessable("CAPABILITY_UNSUPPORTED", f"profile {key} does not provide {capability}")
    unsupported = [c for c in request["requiredCapabilities"] if c not in profile.capabilities]
    if unsupported:
        raise unprocessable("CAPABILITY_UNSUPPORTED", f"profile {key} does not provide {', '.join(unsupported)}")
    present = {item["role"] for item in request["inputs"]}
    missing = [role for role in profile.input_roles.get(capability, ()) if role not in present]
    if missing:
        raise unprocessable("INVALID_ASSET", f"{capability} on {key} requires input role(s): {', '.join(missing)}")
    check_output(profile, request["output"])
    return profile


__all__ = [
    "ApiError",
    "RequestValidator",
    "canonical_json",
    "check_output",
    "check_profile",
    "file_sha256",
    "find_staged_file",
    "is_safe_id",
    "output_matches",
    "request_sha256",
    "resolve_inputs",
]
