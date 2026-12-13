#!/usr/bin/env python3
"""Deterministic product and motion checks (QUALITY_CHECK) with Apple Vision. Standard library only.

Keyframe mode (role "video" is a still): the keyframe product check of recipe ads, described below.
Clip mode (role "video" is an MP4, parameters.sampleEndMs = the part the edit uses): the scene-QA hard gate. Five
frames over [0, sampleEndMs) get the keyframe rules (presence, foreign brand, the shot marks in at least
`clipMarkMinFrames` frames), and every 1/12 s the tool measures frame-to-frame feature distance and optical flow:

- MOTION_DISCONTINUITY: a step distance above `clipMaxStepDistance` (jump cut), or a sustained flow reversal: the mean
  flow of `clipReversalWindow` steps before and after a point points the opposite way (cosine < -0.5), both means
  at least `clipMaxReversal` (1/1000 of width per step).

Shape drift (e.g. a body that rotates to another side) is measured but not gated: it does not separate from good clips.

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

DEFAULTS = {"maxFullDistance": 1.05, "markMaxEdits": 1, "foreignBrands": [],
            "clipMarkMinFrames": 3, "clipMaxStepDistance": 0.40, "clipMaxReversal": 0.48, "clipReversalWindow": 6}
STILL_SUFFIXES = (".png", ".jpg", ".jpeg", ".webp")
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


def reversal(steps: list[dict], window: int) -> float:
    """Largest min(|mean flow before|, |mean flow after|) over points where the two means point opposite ways."""
    v = [(float(s.get("tx") or 0), float(s.get("ty") or 0)) for s in steps]
    best = 0.0
    for k in range(window, len(v) - window + 1):
        a = [sum(x[i] for x in v[k - window:k]) / window for i in (0, 1)]
        b = [sum(x[i] for x in v[k:k + window]) / window for i in (0, 1)]
        na, nb = (a[0] ** 2 + a[1] ** 2) ** 0.5, (b[0] ** 2 + b[1] ** 2) ** 0.5
        if na and nb and (a[0] * b[0] + a[1] * b[1]) / (na * nb) < -0.5:
            best = max(best, min(na, nb))
    return round(best, 3)


def decide_clip(measures: dict, required_marks: list[str], options: dict) -> dict:
    cfg = {**DEFAULTS, **{k: options[k] for k in DEFAULTS if k in options}}
    frames, steps = measures.get("frames") or [], measures.get("steps") or []
    per = [decide(f, [], options)["measures"]["checks"] for f in frames]
    absent = [f["t"] for f, c in zip(frames, per) if not c["productPresent"]]
    brands = sorted({b for c in per for b in c["foreignBrands"]})
    texts = [f.get("ocr", []) for f in frames]
    reads = {m: sum(mark_read(m, t, int(cfg["markMaxEdits"])) for t in texts) for m in required_marks}
    missing = [m for m, n in reads.items() if n < int(cfg["clipMarkMinFrames"])]
    step_max = round(max((float(s["featureDistance"]) for s in steps), default=0.0), 3)
    rev = reversal(steps, int(cfg["clipReversalWindow"]))
    fails = []
    if absent:
        fails.append("PRODUCT_IDENTITY_CHANGED")
    if brands or missing:
        fails.append("PRODUCT_LOGO_CHANGED")
    if step_max > float(cfg["clipMaxStepDistance"]) or rev > float(cfg["clipMaxReversal"]):
        fails.append("MOTION_DISCONTINUITY")
    checks = {"productAbsentAt": absent, "foreignBrands": brands, "markReads": reads, "missingMarks": missing,
              "maxStepDistance": step_max, "reversal": rev,
              "shapeDrift": max((float(f.get("cropDrift") or 0) for f in frames), default=0.0),
              "thresholds": {k: cfg[k] for k in ("maxFullDistance", "markMaxEdits", "clipMarkMinFrames", "clipMaxStepDistance", "clipMaxReversal", "clipReversalWindow")}}
    return {"hardFails": fails, "rubric": {"productAccuracy": 0 if absent or brands or missing else 5,
                                           "motionContinuity": 0 if "MOTION_DISCONTINUITY" in fails else 5},
            "measures": {**measures, "checks": checks}}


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


def measure(binary: Path, reference: Path, candidate: Path, end_ms: int | None = None) -> dict:
    argv = [str(binary), str(reference), str(candidate)] if end_ms is None else [str(binary), "clip", str(reference), str(candidate), str(end_ms)]
    try:
        done = subprocess.run(argv, capture_output=True, timeout=300, check=True)
        value = json.loads(done.stdout)
    except subprocess.TimeoutExpired as error:
        raise rc.RunnerError("RUNNER_TIMEOUT", "productcheck timed out") from error
    except (subprocess.CalledProcessError, ValueError) as error:
        raise rc.RunnerError("OUTPUT_INVALID", f"productcheck failed: {error}") from error
    frames = value.get("frames") if end_ms is not None and isinstance(value, dict) else [value]
    if not isinstance(frames, list) or not frames or not all(
            isinstance(f, dict) and isinstance(f.get("fullDistance"), (int, float)) and isinstance(f.get("ocr"), list) for f in frames):
        raise rc.RunnerError("OUTPUT_INVALID", "productcheck returned an unexpected shape")
    if end_ms is not None and not isinstance(value.get("steps"), list):
        raise rc.RunnerError("OUTPUT_INVALID", "productcheck returned no motion steps")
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
    if candidate.suffix.lower() in STILL_SUFFIXES:
        payload = decide(measure(binary, reference, candidate), marks, job.options)
    else:
        end_ms = job.parameters.get("sampleEndMs")
        if not isinstance(end_ms, int) or end_ms <= 0:
            raise rc.RunnerError("INVALID_REQUEST", "parameters.sampleEndMs is required for a clip")
        payload = decide_clip(measure(binary, reference, candidate, end_ms), marks, job.options)
    job.metrics["inferenceSec"] = round(time.monotonic() - before, 3)
    job.metrics["hardFails"] = payload["hardFails"]
    rc.write_json_artifact(job, "quality.json", {"text": None, "json": payload})
    job.add_artifact("json", "quality.json", "application/json")
    job.progress("RUNNING", 1)


if __name__ == "__main__":
    rc.main(run)
