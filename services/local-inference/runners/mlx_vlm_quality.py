#!/usr/bin/env python3
"""Inspect sampled frames of staged video with the offline Qwen3.5 vision model."""
from __future__ import annotations

import math
import subprocess
import time
from pathlib import Path

import _light_common as rc
from mlx_lm_script import extract_json


def frames(video: Path, prefix: str, output: Path, count: int) -> list[str]:
    probe = rc.ensure_tool_on_path("ffprobe")
    ffmpeg = rc.ensure_tool_on_path("ffmpeg")
    try:
        duration = float(subprocess.check_output([
            probe, "-v", "error", "-protocol_whitelist", "file,pipe", "-show_entries", "format=duration", "-of",
            "default=noprint_wrappers=1:nokey=1", str(video),
        ], stderr=subprocess.DEVNULL, timeout=20))
        if not math.isfinite(duration) or duration <= 0:
            raise ValueError("non-positive duration")
        paths = []
        for index in range(count):
            path = output / f"{prefix}-{index}.png"
            subprocess.run([
                ffmpeg, "-nostdin", "-loglevel", "error", "-xerror", "-protocol_whitelist", "file,pipe",
                "-ss", str(duration * (index + 0.5) / count), "-i", str(video), "-map", "0:v:0",
                "-frames:v", "1", "-vf", "scale=448:448:force_original_aspect_ratio=decrease",
                str(path),
            ], check=True, capture_output=True, timeout=25)
            if not path.is_file():
                raise ValueError("no frame at sampled position")
            paths.append(str(path))
        return paths
    except (ValueError, subprocess.SubprocessError) as error:
        raise rc.RunnerError("INVALID_ASSET", f"Cannot sample {prefix} video: {error}") from error


def rubric_payload(text: str) -> dict:
    value = extract_json(text)
    if not isinstance(value, dict) or set(value) != {"hardFails", "rubric"}:
        raise rc.RunnerError("OUTPUT_INVALID", "QA model did not return hardFails and rubric")
    failures, scores = value["hardFails"], value["rubric"]
    if not isinstance(failures, list) or not all(isinstance(failure, str) for failure in failures):
        raise rc.RunnerError("OUTPUT_INVALID", "QA hardFails must be an array of strings")
    if not isinstance(scores, dict) or not scores or not all(
        type(score) in (int, float) and 0 <= score <= 5 for score in scores.values()
    ):
        raise rc.RunnerError("OUTPUT_INVALID", "QA rubric scores must be numbers from 0 to 5")
    return value


def run(job: rc.Job) -> None:
    job.require_capability("QUALITY_CHECK")
    prompt = job.text_parameter("prompt")
    model_dir = job.require_model_dir()
    job.progress("LOADING", 0)
    before_load = time.monotonic()
    sample_dir = job.out_dir / "qa-samples"
    sample_dir.mkdir(exist_ok=True)
    images = frames(job.input_path("video"), "candidate", sample_dir, 4)
    context = "The first four images are chronologically ordered frames from the candidate."
    if any(asset.get("role") == "reference_video" for asset in job.inputs):
        images.extend(frames(job.input_path("reference_video"), "reference", sample_dir, 4))
        context += " The next four images show the chronologically ordered motion reference."
    if any(asset.get("role") == "product_reference" for asset in job.inputs):
        images.append(str(job.input_path("product_reference")))
        context += " The last image is the registered product reference."
    import mlx.core as mx
    from mlx_vlm import generate, load
    from mlx_vlm.prompt_utils import apply_chat_template

    mx.reset_peak_memory()
    mx.random.seed(job.seed())
    model, processor = load(str(model_dir))
    job.metrics["loadSec"] = round(time.monotonic() - before_load, 3)
    job.metrics["frameInputs"] = len(images)
    job.progress("LOADING", 1)
    job.progress("RUNNING", 0)
    before_inference = time.monotonic()
    text = apply_chat_template(processor, model.config, f"{context}\n{prompt}",
                               num_images=len(images), enable_thinking=False)
    result = generate(model, processor, text, image=images, max_tokens=512, temperature=0)
    job.metrics["inferenceSec"] = round(time.monotonic() - before_inference, 3)
    rc.write_json_artifact(job, "quality.json", {"text": result.text, "json": rubric_payload(result.text)})
    job.add_artifact("json", "quality.json", "application/json")
    job.progress("RUNNING", 1)


if __name__ == "__main__":
    rc.main(run)
