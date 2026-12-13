"""Deterministic scene check for product-free pictures (runners/apple_vision_scenecheck.py) with a stand-in tool.

The stand-in prints fixed measures, so the text and motion rules are tested without Apple Vision.
"""
from __future__ import annotations

import hashlib
import json
import subprocess
import sys
from pathlib import Path

import pytest

SERVICE_DIR = Path(__file__).resolve().parent.parent
RUNNER = SERVICE_DIR / "runners" / "apple_vision_scenecheck.py"
SOURCE = SERVICE_DIR / "tools" / "productcheck" / "productcheck.swift"
PROFILE = next(p for p in json.loads((SERVICE_DIR / "profiles.d" / "mlx-light.json").read_text())["profiles"]
               if p["profileKey"] == "applevision.scenecheck")
OPTIONS = PROFILE["options"]


def run_check(tmp_path: Path, measures: dict | str, *, clip: bool = False, terms: list | None = None, end_ms: int | None = 3000):
    model = tmp_path / "model"
    model.mkdir()
    tool = model / "productcheck"
    body = measures if isinstance(measures, str) else json.dumps(measures)
    tool.write_text(f"#!/bin/sh\ncat <<'EOF'\n{body}\nEOF\n")
    tool.chmod(0o755)
    (model / "source.sha256").write_text(hashlib.sha256(SOURCE.read_bytes()).hexdigest())
    for name in ("kf.png", "clip.mp4"):
        (tmp_path / name).write_bytes(b"x")
    params: dict = {} if terms is None else {"forbiddenText": terms}
    inputs = [{"role": "video", "path": str(tmp_path / ("clip.mp4" if clip else "kf.png"))}]
    if clip:
        inputs.append({"role": "keyframe", "path": str(tmp_path / "kf.png")})
        if end_ms is not None:
            params["sampleEndMs"] = end_ms
    out = tmp_path / "out"
    job = {"profileKey": "applevision.scenecheck", "capability": "QUALITY_CHECK", "modelDir": str(model),
           "parameters": params, "output": {}, "outDir": str(out), "options": OPTIONS, "inputs": inputs}
    (tmp_path / "input.json").write_text(json.dumps(job))
    process = subprocess.run([sys.executable, str(RUNNER), "--job", str(tmp_path / "input.json")], capture_output=True, text=True, timeout=60)
    result = json.loads((out / "runner-result.json").read_text())
    payload = json.loads((out / "quality.json").read_text())["json"] if not result["error"] else None
    return process, result, payload


def still(*ocr):
    return {"ocr": list(ocr), "productFound": False, "fullDistance": 0.0, "cropDistance": None, "box": None}


def clip(ocr=(), steps=None):
    frames = [{"ocr": list(ocr), "productFound": False, "fullDistance": 0.3, "cropDistance": None, "box": None}] * 5
    return {"frames": frames, "steps": steps if steps is not None else [{"featureDistance": 0.1, "tx": 1.0, "ty": 0.0}] * 24}


def test_profile_shape():
    assert PROFILE["runner"] == "apple_vision_scenecheck.py"
    assert PROFILE["inputRoles"] == {"QUALITY_CHECK": ["video"]}
    assert "NIKE" in [b.upper() for b in OPTIONS["brands"]]


@pytest.mark.parametrize("ocr, terms, fails", [
    ((), None, []),                                   # clean illustration
    (("ZZZ wavy", "grass"), None, []),                # scribbles that are no brand
    (("NIKE",), None, ["FOREIGN_TEXT"]),              # a brand from the profile list
    (("NІKE",), None, ["FOREIGN_TEXT"]),              # Cyrillic look-alike І
    (("ＮＩＫＥ",), None, ["FOREIGN_TEXT"]),            # full-width letters (NFKC)
    (("ALGEBRA",), None, []),                         # "LG" inside a word is not the brand
    (("LG tv",), None, ["FOREIGN_TEXT"]),             # "LG" as a whole word is
    (("귀여운 카피바라",), ["카피바라"], ["FOREIGN_TEXT"]),  # the brief's forbidden term, Hangul included
    (("귀여운 동물",), ["카피바라"], []),
])
def test_still_decisions(tmp_path, ocr, terms, fails):
    process, result, payload = run_check(tmp_path, still(*ocr), terms=terms)
    assert process.returncode == 0, process.stderr
    assert result["error"] is None
    assert payload["hardFails"] == fails
    assert payload["rubric"] == {"textClean": 0 if fails else 5}


def test_clip_clean(tmp_path):
    _, result, payload = run_check(tmp_path, clip(), clip=True)
    assert result["error"] is None
    assert payload["hardFails"] == []
    assert payload["measures"]["checks"]["thresholds"] == {"clipMaxStepDistance": 0.40, "clipMaxReversal": 0.48, "clipReversalWindow": 6}


def test_clip_jump_cut(tmp_path):
    steps = [{"featureDistance": 0.1, "tx": 1.0, "ty": 0.0}] * 10 + [{"featureDistance": 0.55, "tx": 1.0, "ty": 0.0}]
    _, _, payload = run_check(tmp_path, clip(steps=steps), clip=True)
    assert payload["hardFails"] == ["MOTION_DISCONTINUITY"]
    assert payload["measures"]["checks"]["maxStepDistance"] == 0.55


def test_clip_reversal(tmp_path):
    steps = [{"featureDistance": 0.1, "tx": 2.0, "ty": 0.0}] * 8 + [{"featureDistance": 0.1, "tx": -2.0, "ty": 0.0}] * 8
    _, _, payload = run_check(tmp_path, clip(steps=steps), clip=True)
    assert payload["hardFails"] == ["MOTION_DISCONTINUITY"]


def test_clip_text_and_motion(tmp_path):
    steps = [{"featureDistance": 0.9, "tx": 0.0, "ty": 0.0}]
    _, _, payload = run_check(tmp_path, clip(ocr=("SAMSUNG",), steps=steps), clip=True)
    assert payload["hardFails"] == ["FOREIGN_TEXT", "MOTION_DISCONTINUITY"]


def test_clip_needs_sample_end(tmp_path):
    _, result, _ = run_check(tmp_path, clip(), clip=True, end_ms=None)
    assert result["error"]["code"] == "INVALID_REQUEST"


def test_forbidden_text_must_be_strings(tmp_path):
    _, result, _ = run_check(tmp_path, still(), terms=[4])
    assert result["error"]["code"] == "INVALID_REQUEST"


def test_unreadable_tool_output_fails_the_job(tmp_path):
    process, result, _ = run_check(tmp_path, "not json")
    assert process.returncode != 0 and result["error"]["code"] == "OUTPUT_INVALID"
