#!/usr/bin/env python3
"""Deterministic keyframe product check (QUALITY_CHECK, rubric KEYFRAME_PRODUCT) with Apple Vision. Standard library only.

Inputs: role "video" = the generated keyframe (still), role "product_reference" = the registered product photo it was
edited from. The compiled tool `<modelDir>/productcheck` (tools/productcheck) measures OCR text, whether an object crop
exists, and feature-print distances; this runner turns the measures into failure codes with the profile thresholds:

- PRODUCT_IDENTITY_CHANGED: no product crop, or the whole frame is farther than `maxFullDistance` from the photo.
- PRODUCT_LOGO_CHANGED: a brand from `foreignBrands` is read, or a mark of parameters.requiredMarks (the marks the
  shot plan says face the camera) is not read within `markMaxEdits` edits.

Feature-print crop distance is reported but is not a gate: on the calibration set it does not separate good keyframes
from strap or texture drift (docs/SCENE_QUALITY.md). The artifact has the shape of the VLM checks:
{"text": null, "json": {"hardFails": [...], "rubric": {"productAccuracy": 0|5}, "measures": {...}}}.
"""
from __future__ import annotations

import hashlib
import json
import subprocess
import time
from pathlib import Path

import _light_common as rc

DEFAULTS = {"maxFullDistance": 1.05, "markMaxEdits": 1, "foreignBrands": []}
# Vision sometimes returns Cyrillic look-alikes for Latin capitals ("POCKEТ").
HOMOGLYPHS = str.maketrans("АВСЕНІКМОРТХУаеорсух", "ABCEHIKMOPTXYaeopcyx")


def normalize(text: str) -> str:
    return "".join(ch for ch in text.translate(HOMOGLYPHS).upper() if ch.isascii() and ch.isalnum())


def edits(a: str, b: str) -> int:
    row = list(range(len(b) + 1))
    for i, ca in enumerate(a, 1):
        prev, row[0] = row[0], i
        for j, cb in enumerate(b, 1):
            prev, row[j] = row[j], min(row[j] + 1, row[j - 1] + 1, prev + (ca != cb))
    return row[-1]


def mark_read(mark: str, texts: list[str], max_edits: int) -> bool:
    """True if some substring of one OCR line is within max_edits of the mark (both normalised)."""
    m = normalize(mark)
    for line in texts:
        t = normalize(line)
        for size in range(max(1, len(m) - max_edits), len(m) + max_edits + 1):
            if any(edits(t[i:i + size], m) <= max_edits for i in range(0, max(1, len(t) - size + 1))):
                return True
    return False


def decide(measures: dict, required_marks: list[str], options: dict) -> dict:
    cfg = {**DEFAULTS, **{k: options[k] for k in DEFAULTS if k in options}}
    texts = [t for t in measures.get("ocr", []) if isinstance(t, str)]
    product = bool(measures.get("productFound")) and float(measures["fullDistance"]) <= float(cfg["maxFullDistance"])
    brands = sorted({b for b in cfg["foreignBrands"] if any(normalize(b) in normalize(t) for t in texts)})
    missing = [m for m in required_marks if not mark_read(m, texts, int(cfg["markMaxEdits"]))]
    fails = []
    if not product:
        fails.append("PRODUCT_IDENTITY_CHANGED")
    if brands or missing:
        fails.append("PRODUCT_LOGO_CHANGED")
    checks = {"productPresent": product, "foreignBrands": brands, "missingMarks": missing,
              "thresholds": {"maxFullDistance": cfg["maxFullDistance"], "markMaxEdits": cfg["markMaxEdits"]}}
    return {"hardFails": fails, "rubric": {"productAccuracy": 0 if fails else 5}, "measures": {**measures, "checks": checks}}


def required_marks(job: rc.Job) -> list[str]:
    marks = job.parameters.get("requiredMarks", [])
    if not isinstance(marks, list) or not all(isinstance(m, str) and m.strip() for m in marks):
        raise rc.RunnerError("INVALID_REQUEST", "parameters.requiredMarks must be a list of strings")
    return marks


def tool(model_dir: Path) -> Path:
    """The compiled tool, refused when it was not built from the source in this checkout."""
    binary, recorded = model_dir / "productcheck", model_dir / "source.sha256"
    source = Path(__file__).resolve().parent.parent / "tools" / "productcheck" / "productcheck.swift"
    if not binary.is_file() or not recorded.is_file():
        raise rc.RunnerError("MODEL_NOT_INSTALLED", "productcheck is not built (tools/productcheck/build.sh)")
    if recorded.read_text().strip() != hashlib.sha256(source.read_bytes()).hexdigest():
        raise rc.RunnerError("MODEL_NOT_INSTALLED", "productcheck was built from a different source; rebuild it")
    return binary


def measure(binary: Path, reference: Path, candidate: Path) -> dict:
    try:
        done = subprocess.run([str(binary), str(reference), str(candidate)], capture_output=True, timeout=120, check=True)
        value = json.loads(done.stdout)
    except subprocess.TimeoutExpired as error:
        raise rc.RunnerError("RUNNER_TIMEOUT", "productcheck timed out") from error
    except (subprocess.CalledProcessError, ValueError) as error:
        raise rc.RunnerError("OUTPUT_INVALID", f"productcheck failed: {error}") from error
    if not isinstance(value, dict) or not isinstance(value.get("fullDistance"), (int, float)) or not isinstance(value.get("ocr"), list):
        raise rc.RunnerError("OUTPUT_INVALID", "productcheck returned an unexpected shape")
    return value


def run(job: rc.Job) -> None:
    job.require_capability("QUALITY_CHECK")
    marks = required_marks(job)
    binary = tool(job.require_model_dir())
    candidate, reference = job.input_path("video"), job.input_path("product_reference")
    job.progress("LOADING", 1)
    job.metrics["loadSec"] = 0.0
    job.progress("RUNNING", 0)
    before = time.monotonic()
    payload = decide(measure(binary, reference, candidate), marks, job.options)
    job.metrics["inferenceSec"] = round(time.monotonic() - before, 3)
    job.metrics["hardFails"] = payload["hardFails"]
    rc.write_json_artifact(job, "quality.json", {"text": None, "json": payload})
    job.add_artifact("json", "quality.json", "application/json")
    job.progress("RUNNING", 1)


if __name__ == "__main__":
    rc.main(run)
