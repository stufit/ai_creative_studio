#!/usr/bin/env python3
"""Deterministic scene checks for product-free pictures (QUALITY_CHECK) with Apple Vision. Standard library only.

Used by narrated explainers (no product, no registered reference). The same compiled tool as the product check
(`tools/productcheck`, modelDir `apple-vision-productcheck`) measures OCR text and motion; this runner ignores its
product measures and turns the rest into failure codes with the profile thresholds:

- Still (role "video" is the keyframe image): OCR (upright and rotated) of the picture.
  FOREIGN_TEXT: a brand of `brands`, or a term of parameters.forbiddenText (the brief's forbidden terms), is read.
- Clip (role "video" is an MP4, role "keyframe" its source image, parameters.sampleEndMs = the part the edit uses):
  OCR of five frames over [0, sampleEndMs) → FOREIGN_TEXT as above; every 1/12 s frame-to-frame feature distance and
  optical flow → MOTION_DISCONTINUITY (jump cut above `clipMaxStepDistance`, or a sustained flow reversal above
  `clipMaxReversal`), the thresholds calibrated for the ad clip check (docs/SCENE_QUALITY.md).

Text matching: NFKC, upper case, letters and digits only (Hangul included), Cyrillic look-alikes mapped to Latin. A
term of three characters or fewer must be a whole OCR word (so "LG" is not read inside an unrelated word); longer terms
match anywhere in a line. Every other read text is reported as a measure (`texts`) and is not a gate.
Output shape as the other checks: {"text": null, "json": {"hardFails": [...], "rubric": {...}, "measures": {...}}}.
"""
from __future__ import annotations

import time
import unicodedata

import _light_common as rc
import apple_vision_productcheck as pc

DEFAULTS = {"brands": [], "clipMaxStepDistance": 0.40, "clipMaxReversal": 0.48, "clipReversalWindow": 6}


def norm(text: str) -> str:
    t = unicodedata.normalize("NFKC", text.translate(pc.HOMOGLYPHS)).upper()
    return "".join(ch for ch in t if ch.isalnum())


def text_hits(texts: list[str], terms: list[str]) -> list[str]:
    """Terms read in the OCR lines (short terms only as whole words)."""
    words = {norm(w) for line in texts for w in line.split()}
    lines = [norm(line) for line in texts]
    hits = []
    for term in terms:
        n = norm(term)
        if not n:
            continue
        if (n in words) if len(n) <= 3 else any(n in line for line in lines):
            hits.append(term)
    return sorted(set(hits))


def decide_still(measures: dict, terms: list[str], options: dict) -> dict:
    cfg = {**DEFAULTS, **{k: options[k] for k in DEFAULTS if k in options}}
    texts = [t for t in measures.get("ocr", []) if isinstance(t, str)]
    hits = text_hits(texts, list(cfg["brands"]) + terms)
    fails = ["FOREIGN_TEXT"] if hits else []
    return {"hardFails": fails, "rubric": {"textClean": 0 if hits else 5},
            "measures": {"texts": texts, "checks": {"textHits": hits}}}


def decide_clip(measures: dict, terms: list[str], options: dict) -> dict:
    cfg = {**DEFAULTS, **{k: options[k] for k in DEFAULTS if k in options}}
    frames, steps = measures.get("frames") or [], measures.get("steps") or []
    texts = [t for f in frames for t in f.get("ocr", []) if isinstance(t, str)]
    hits = text_hits(texts, list(cfg["brands"]) + terms)
    step_max = round(max((float(s["featureDistance"]) for s in steps), default=0.0), 3)
    rev = pc.reversal(steps, int(cfg["clipReversalWindow"]))
    fails = []
    if hits:
        fails.append("FOREIGN_TEXT")
    if step_max > float(cfg["clipMaxStepDistance"]) or rev > float(cfg["clipMaxReversal"]):
        fails.append("MOTION_DISCONTINUITY")
    checks = {"textHits": hits, "maxStepDistance": step_max, "reversal": rev,
              "thresholds": {k: cfg[k] for k in ("clipMaxStepDistance", "clipMaxReversal", "clipReversalWindow")}}
    return {"hardFails": fails, "rubric": {"textClean": 0 if hits else 5, "motionContinuity": 0 if "MOTION_DISCONTINUITY" in fails else 5},
            "measures": {"texts": sorted(set(texts)), "steps": steps, "checks": checks}}


def forbidden_text(job: rc.Job) -> list[str]:
    terms = job.parameters.get("forbiddenText", [])
    if not isinstance(terms, list) or not all(isinstance(t, str) and t.strip() for t in terms):
        raise rc.RunnerError("INVALID_REQUEST", "parameters.forbiddenText must be a list of strings")
    return terms


def run(job: rc.Job) -> None:
    job.require_capability("QUALITY_CHECK")
    terms = forbidden_text(job)
    binary = pc.tool(job.require_model_dir())
    candidate = job.input_path("video")
    job.progress("LOADING", 1)
    job.metrics["loadSec"] = 0.0
    job.progress("RUNNING", 0)
    before = time.monotonic()
    if candidate.suffix.lower() in pc.STILL_SUFFIXES:
        # The tool compares against a reference; the picture itself stands in (only its OCR is used).
        payload = decide_still(pc.measure(binary, candidate, candidate), terms, job.options)
    else:
        end_ms = job.parameters.get("sampleEndMs")
        if not isinstance(end_ms, int) or end_ms <= 0:
            raise rc.RunnerError("INVALID_REQUEST", "parameters.sampleEndMs is required for a clip")
        payload = decide_clip(pc.measure(binary, job.input_path("keyframe"), candidate, end_ms), terms, job.options)
    job.metrics["inferenceSec"] = round(time.monotonic() - before, 3)
    job.metrics["hardFails"] = payload["hardFails"]
    rc.write_json_artifact(job, "quality.json", {"text": None, "json": payload})
    job.add_artifact("json", "quality.json", "application/json")
    job.progress("RUNNING", 1)


if __name__ == "__main__":
    rc.main(run)
