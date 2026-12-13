"""Deterministic keyframe product check runner (runners/apple_vision_productcheck.py), standalone with a stand-in tool.

The stand-in prints fixed measures, so the decision rules and thresholds are tested without Apple Vision. The measured
values mirror the calibration set (docs/SCENE_QUALITY.md, "키프레임 제품 검수").
"""
from __future__ import annotations

import hashlib
import json
import subprocess
import sys
from pathlib import Path

import pytest

SERVICE_DIR = Path(__file__).resolve().parent.parent
RUNNER = SERVICE_DIR / "runners" / "apple_vision_productcheck.py"
SOURCE = SERVICE_DIR / "tools" / "productcheck" / "productcheck.swift"
OPTIONS = json.loads((SERVICE_DIR / "profiles.d" / "mlx-light.json").read_text())
OPTIONS = next(p for p in OPTIONS["profiles"] if p["profileKey"] == "applevision.productcheck")["options"]


def run_check(tmp_path: Path, measures: dict | str, marks: list | None = None, source_hash: str | None = None):
    model = tmp_path / "model"
    model.mkdir()
    tool = model / "productcheck"
    body = measures if isinstance(measures, str) else json.dumps(measures)
    tool.write_text(f"#!/bin/sh\ncat <<'EOF'\n{body}\nEOF\n")
    tool.chmod(0o755)
    (model / "source.sha256").write_text(source_hash or hashlib.sha256(SOURCE.read_bytes()).hexdigest())
    for name in ("kf.png", "ref.jpg"):
        (tmp_path / name).write_bytes(b"x")
    out = tmp_path / "out"
    job = {"profileKey": "applevision.productcheck", "capability": "QUALITY_CHECK", "modelDir": str(model),
           "parameters": {} if marks is None else {"requiredMarks": marks}, "output": {}, "outDir": str(out), "options": OPTIONS,
           "inputs": [{"role": "video", "path": str(tmp_path / "kf.png")}, {"role": "product_reference", "path": str(tmp_path / "ref.jpg")}]}
    (tmp_path / "input.json").write_text(json.dumps(job))
    process = subprocess.run([sys.executable, str(RUNNER), "--job", str(tmp_path / "input.json")], capture_output=True, text=True, timeout=60)
    result = json.loads((out / "runner-result.json").read_text())
    payload = json.loads((out / "quality.json").read_text())["json"] if not result["error"] else None
    return process, result, payload


def m(ocr=(), found=True, full=0.7, crop=0.6):
    return {"ocr": list(ocr), "productFound": found, "fullDistance": full, "cropDistance": crop if found else None, "box": [0, 0, 1, 1]}


@pytest.mark.parametrize("measures, marks, fails", [
    (m(), [], []),                                                    # good BACK keyframe, nothing read
    (m(full=0.921), [], []),                                          # largest good full-frame distance
    (m(["• FOCKET 4", "ODSFG"]), ["POCKET 4"], []),                   # one OCR slip is within markMaxEdits
    (m(["• POCKEТ 4"]), ["POCKET 4"], []),                            # Cyrillic look-alike Т
    (m(["OS6KR4", "OB6KR4"]), ["POCKET 4"], ["PRODUCT_LOGO_CHANGED"]),  # garbled side mark (drifted keyframe)
    (m(["SONY", "SONY"]), [], ["PRODUCT_LOGO_CHANGED"]),              # foreign logo painted over the mark
    (m(found=False, full=1.167), [], ["PRODUCT_IDENTITY_CHANGED"]),   # no product in the frame
    (m(full=1.06), [], ["PRODUCT_IDENTITY_CHANGED"]),                 # crop found but the frame is far from the photo
])
def test_decisions(tmp_path, measures, marks, fails):
    process, result, payload = run_check(tmp_path, measures, marks)
    assert process.returncode == 0, process.stderr
    assert result["error"] is None
    assert payload["hardFails"] == fails
    assert payload["rubric"] == {"productAccuracy": 0 if fails else 5}
    assert payload["measures"]["checks"]["thresholds"] == {"maxFullDistance": 1.05, "markMaxEdits": 1}


def test_unreadable_tool_output_fails_the_job(tmp_path):
    process, result, _ = run_check(tmp_path, "not json")
    assert process.returncode != 0 and result["error"]["code"] == "OUTPUT_INVALID"


def test_binary_built_from_other_source_is_refused(tmp_path):
    _, result, _ = run_check(tmp_path, m(), source_hash="0" * 64)
    assert result["error"]["code"] == "MODEL_NOT_INSTALLED"


def test_marks_must_be_strings(tmp_path):
    _, result, _ = run_check(tmp_path, m(), marks=[4])
    assert result["error"]["code"] == "INVALID_REQUEST"


# --- clip mode (scene-QA gate) -------------------------------------------------------------------------------------
def clip(frames=None, steps=None):
    frames = frames or [dict(m(), t=i * 0.5, cropDrift=0.1) for i in range(5)]
    steps = steps or [{"t": i / 12, "featureDistance": 0.1, "tx": 0.05, "ty": 0.0, "div": 0.3} for i in range(1, 24)]
    return {"mode": "clip", "frames": frames, "steps": steps}


def run_clip(tmp_path: Path, measures: dict | str, marks: list | None = None, end_ms: int | None = 2000):
    model = tmp_path / "model"
    model.mkdir()
    tool = model / "productcheck"
    body = measures if isinstance(measures, str) else json.dumps(measures)
    tool.write_text(f"#!/bin/sh\n[ \"$1\" = clip ] || exit 9\ncat <<'EOF'\n{body}\nEOF\n")
    tool.chmod(0o755)
    (model / "source.sha256").write_text(hashlib.sha256(SOURCE.read_bytes()).hexdigest())
    (tmp_path / "clip.mp4").write_bytes(b"x")
    (tmp_path / "ref.jpg").write_bytes(b"x")
    out = tmp_path / "out"
    params = {} if end_ms is None else {"sampleEndMs": end_ms}
    if marks is not None:
        params["requiredMarks"] = marks
    job = {"profileKey": "applevision.productcheck", "capability": "QUALITY_CHECK", "modelDir": str(model), "parameters": params, "output": {},
           "outDir": str(out), "options": OPTIONS,
           "inputs": [{"role": "video", "path": str(tmp_path / "clip.mp4")}, {"role": "product_reference", "path": str(tmp_path / "ref.jpg")}]}
    (tmp_path / "input.json").write_text(json.dumps(job))
    subprocess.run([sys.executable, str(RUNNER), "--job", str(tmp_path / "input.json")], capture_output=True, text=True, timeout=60)
    result = json.loads((out / "runner-result.json").read_text())
    return result, (json.loads((out / "quality.json").read_text())["json"] if not result["error"] else None)


def steps_with(at: int, **change):
    s = [{"t": i / 12, "featureDistance": 0.1, "tx": 0.05, "ty": 0.0, "div": 0.3} for i in range(1, 24)]
    for i in range(at, len(s)):
        s[i] = {**s[i], **change}
    return s


@pytest.mark.parametrize("measures, marks, fails", [
    (clip(), [], []),
    (clip(frames=[dict(m(["POCKET 4"]), t=i * 0.5) for i in range(5)]), ["POCKET 4"], []),
    (clip(frames=[dict(m(["POCKET 4"] if i < 2 else []), t=i * 0.5) for i in range(5)]), ["POCKET 4"], ["PRODUCT_LOGO_CHANGED"]),   # 2 of 5 < 3
    (clip(frames=[dict(m(["SONY"]), t=i * 0.5) for i in range(5)]), [], ["PRODUCT_LOGO_CHANGED"]),
    (clip(frames=[dict(m(found=i < 3, full=0.8 if i < 3 else 1.17), t=i * 0.5) for i in range(5)]), [], ["PRODUCT_IDENTITY_CHANGED"]),  # vanishes mid-clip
    (clip(steps=steps_with(12, featureDistance=0.1) [:11] + [{"t": 1.0, "featureDistance": 0.645, "tx": 0, "ty": 0, "div": 0}] + steps_with(0)[12:]), [], ["MOTION_DISCONTINUITY"]),  # jump
    (clip(steps=[{**x, "tx": 0.6 if i < 12 else -0.6} for i, x in enumerate(steps_with(0))]), [], ["MOTION_DISCONTINUITY"]),  # sustained reversal
    (clip(steps=[{**x, "tx": 0.3 if i < 12 else -0.3} for i, x in enumerate(steps_with(0))]), [], []),  # drift turn below 0.48
])
def test_clip_decisions(tmp_path, measures, marks, fails):
    result, payload = run_clip(tmp_path, measures, marks)
    assert result["error"] is None, result["error"]
    assert payload["hardFails"] == fails
    assert payload["measures"]["checks"]["thresholds"]["clipMaxReversal"] == 0.48


def test_clip_needs_sample_end(tmp_path):
    result, _ = run_clip(tmp_path, clip(), end_ms=None)
    assert result["error"]["code"] == "INVALID_REQUEST"


def test_clip_without_steps_is_invalid_output(tmp_path):
    result, _ = run_clip(tmp_path, {"mode": "clip", "frames": [m()]})
    assert result["error"]["code"] == "OUTPUT_INVALID"
