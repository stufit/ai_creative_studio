"""Content-addressed artifact cache for deterministic profiles (opt-in per profile: `options.artifactCache: true`).

The key is the sha256 of the canonical JSON of everything that decides a deterministic runner's output:
profile key, capability, the profile's options, the inputs (role + content sha256), the frozen output tuple and the
request parameters (prompt, seed, ...). An identical request returns the stored outputs instead of running the model
again; any difference (one prompt character, another seed, another input file) is a miss and runs the model. Every
successful run of an opted-in profile is stored, so a fresh run fills the cache for the next one.

A hit is reported in the job metrics (`cacheHit: true`, `cacheKey`), so the caller can tell cached from fresh output.
Entries live under `<home>/cache/artifacts/<key>/` (outside the repository) and are never served for another key.
"""
from __future__ import annotations

import json
import logging
import os
import shutil
import tempfile
from pathlib import Path
from typing import Any

from .validation import canonical_json, file_sha256

log = logging.getLogger("acs_worker.artifact_cache")

RESULT = "runner-result.json"
MANIFEST = "cache-manifest.json"


def enabled(options: dict[str, Any]) -> bool:
    return options.get("artifactCache") is True


def runner_options(options: dict[str, Any]) -> dict[str, Any]:
    """Profile options without the worker-level cache switch: runners reject options they do not know."""
    return {k: v for k, v in options.items() if k != "artifactCache"}


def cache_key(profile_key: str, capability: str, options: dict[str, Any], inputs: list[dict[str, Any]],
              output: dict[str, Any], parameters: dict[str, Any]) -> str:
    import hashlib

    body = {
        "profileKey": profile_key,
        "capability": capability,
        "options": runner_options(options),
        "inputs": sorted(({"role": i["role"], "sha256": i["sha256"]} for i in inputs), key=lambda i: (i["role"], i["sha256"])),
        "output": output,
        "parameters": parameters,
    }
    return hashlib.sha256(canonical_json(body)).hexdigest()


def lookup(root: Path, key: str, out_dir: Path) -> bool:
    """Copy a stored entry into `out_dir`. False (and nothing copied) when absent or when a stored file was altered."""
    entry = root / key
    manifest_path = entry / MANIFEST
    if not manifest_path.is_file() or not (entry / RESULT).is_file():
        return False
    try:
        manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
        if manifest.get("key") != key:
            return False
        for name, digest in manifest["files"].items():
            if Path(name).name != name or file_sha256(entry / name) != digest:
                log.warning("artifact cache entry %s: %s does not match its manifest; treated as a miss", key, name)
                return False
        for name in manifest["files"]:
            shutil.copy2(entry / name, out_dir / name)
        shutil.copy2(entry / RESULT, out_dir / RESULT)
        return True
    except (OSError, ValueError, KeyError, TypeError):
        log.warning("artifact cache entry %s is unreadable; treated as a miss", key)
        return False


def store(root: Path, key: str, out_dir: Path, artifact_files: list[str]) -> None:
    """Store the artifacts of a successful run (best effort; a failure only costs a future cache hit)."""
    entry = root / key
    if entry.exists():
        return
    tmp: Path | None = None
    try:
        root.mkdir(parents=True, exist_ok=True)
        tmp = Path(tempfile.mkdtemp(prefix=f".{key[:12]}-", dir=root))
        files = {}
        for name in artifact_files:
            if Path(name).name != name:
                raise ValueError(f"artifact {name} is not a plain file name")
            shutil.copy2(out_dir / name, tmp / name)
            files[name] = file_sha256(tmp / name)
        shutil.copy2(out_dir / RESULT, tmp / RESULT)
        (tmp / MANIFEST).write_text(json.dumps({"key": key, "files": files}, indent=1), encoding="utf-8")
        os.replace(tmp, entry)
    except (OSError, ValueError) as exc:
        log.warning("could not store artifact cache entry %s: %s", key, exc)
        if tmp is not None:
            shutil.rmtree(tmp, ignore_errors=True)
