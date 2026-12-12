#!/usr/bin/env python3
"""Wan 2.2 TI2V-5B runner for MLX (PROTOCOL.md §3). Profile: wan22.ti2v.mlx.q8.

    <ACS_LOCAL_HOME>/venvs/wan-mlx/bin/python runners/wan_ti2v_mlx.py --job <jobdir>/runner-input.json

Runs the pinned mlx-video Wan pipeline (mlx_video.models.wan_2.generate.generate_video) in-process and hooks its
loaders, denoise loop and writer for progress, timing and cancellation. Nothing is fetched: the pipeline's only hub
lookup (the UMT5 tokenizer) is redirected to a local directory.

Legal output grid (README of the pack and of the port):
  - width and height divisible by 32, width*height <= config.max_area (704*1280)
  - fps == config.sample_fps (24)
  - frame count 4n+1; durationMs is snapped to the nearest n = round(durationMs * fps / 4000), n >= 1.
    The file therefore lasts (4n+1)/fps seconds, e.g. 3000 ms -> 73 frames -> 3.0417 s.

options (fixed per profile, never from the caller):
  steps          int    denoise steps            (default: config.sample_steps)
  guideScale     float  classifier-free guidance (default: config.sample_guide_scale)
  shift          float  noise schedule shift     (default: config.sample_shift)
  scheduler      str    unipc | dpm++ | euler    (default: unipc)
  tiling         str    VAE decode tiling mode   (default: auto)
  maxFrames      int    upper bound on 4n+1      (default: 121)
  t5Dtype        str    float32 | bfloat16       (default: float32, what the port does: it upcasts the stored bf16
                        UMT5-XXL weights, 11.4 GB on disk -> 22.7 GB resident. bfloat16 keeps them as stored, which
                        is also the dtype of the official Wan reference; softmax still runs in float32.)
  tokenizerDir   str    UMT5 tokenizer directory, absolute or relative to modelDir
                        (default: modelDir/tokenizer, then modelDir/google/umt5-xxl)
"""
from __future__ import annotations

import wan_common as rc  # first: claims stdout for protocol lines and forces offline mode

import argparse  # noqa: E402
import json  # noqa: E402
import sys  # noqa: E402
import time  # noqa: E402
from pathlib import Path  # noqa: E402

from wan_common import S, RunnerError, check_cancel, emit, enter_stage, log, need  # noqa: E402

CAPABILITIES = ("TEXT_TO_VIDEO", "IMAGE_TO_VIDEO")
PACK_FILES = ("config.json", "model.safetensors", "t5_encoder.safetensors", "vae.safetensors")
OPTIONS = {"steps", "guideScale", "shift", "scheduler", "tiling", "maxFrames", "tokenizerDir", "t5Dtype"}
TILING_MODES = ("auto", "none", "default", "aggressive", "conservative", "spatial", "temporal")
# Share of the overall progress bar: loading, denoising, VAE decode + mp4 encode.
P_LOADED, P_DENOISED = 0.10, 0.90


def resolve_grid(output: dict, cfg: dict, max_frames: int) -> tuple[int, int, int, int]:
    """Map output.{width,height,fps,durationMs} to (width, height, fps, frames) or raise OUTPUT_UNSUPPORTED."""
    code = "OUTPUT_UNSUPPORTED"
    need(isinstance(output, dict), code, "output must be an object")
    width, height = rc.as_int(output.get("width"), "output.width", code), rc.as_int(output.get("height"), "output.height", code)
    fps, duration_ms = rc.as_int(output.get("fps"), "output.fps", code), rc.as_int(output.get("durationMs"), "output.durationMs", code)

    patch, stride = cfg.get("patch_size", [1, 2, 2]), cfg.get("vae_stride", [4, 16, 16])
    align_h, align_w, t_stride = patch[1] * stride[1], patch[2] * stride[2], stride[0]
    model_fps, max_area = int(cfg.get("sample_fps", 24)), int(cfg.get("max_area", 0))

    need(width > 0 and height > 0 and width % align_w == 0 and height % align_h == 0, code,
         f"{width}x{height} is off the grid: width must be divisible by {align_w} and height by {align_h}")
    need(not max_area or width * height <= max_area, code,
         f"{width}x{height} = {width * height} px exceeds the model limit of {max_area} px (704x1280)")
    need(fps == model_fps, code, f"fps {fps} is not supported: this model renders at {model_fps} fps only")
    need(duration_ms > 0, code, f"durationMs must be positive, got {duration_ms}")

    n = round(duration_ms * model_fps / (1000 * t_stride))
    need(n >= 1, code, f"durationMs {duration_ms} is shorter than the smallest clip ({t_stride + 1} frames at {model_fps} fps)")
    frames = t_stride * n + 1
    need(frames <= max_frames, code,
         f"durationMs {duration_ms} needs {frames} frames, above this profile's limit of {max_frames} frames")
    return width, height, model_fps, frames


def resolve_tokenizer_dir(model_dir: Path, options: dict) -> Path:
    opt = options.get("tokenizerDir")
    if opt is not None:
        need(isinstance(opt, str) and opt, "RUNNER_FAILED", "options.tokenizerDir must be a non-empty string")
        p = Path(opt).expanduser()
        candidates = [p if p.is_absolute() else model_dir / p]
    else:
        candidates = [model_dir / "tokenizer", model_dir / "google" / "umt5-xxl"]
    for c in candidates:
        if (c / "tokenizer.json").is_file() or (c / "spiece.model").is_file():
            return c.resolve()
    raise RunnerError("MODEL_NOT_INSTALLED",
                      "UMT5 tokenizer not found (looked in: " + ", ".join(str(c) for c in candidates) + ")")


def parse_job(job: dict) -> dict:
    capability = job.get("capability")
    need(capability in CAPABILITIES, "CAPABILITY_UNSUPPORTED",
         f"capability {capability!r} is not supported by this runner (supported: {', '.join(CAPABILITIES)})")

    model_dir = Path(str(job.get("modelDir") or ""))
    need(model_dir.is_absolute() and model_dir.is_dir(), "MODEL_NOT_INSTALLED", f"modelDir does not exist: {model_dir}")
    missing = [f for f in PACK_FILES if not (model_dir / f).is_file()]
    need(not missing, "MODEL_NOT_INSTALLED", f"model pack is incomplete, missing: {', '.join(missing)}")
    cfg = json.loads((model_dir / "config.json").read_text())
    need(cfg.get("model_type") == "ti2v" and not cfg.get("dual_model"), "MODEL_NOT_INSTALLED",
         f"modelDir is not a Wan 2.2 TI2V single-model pack (model_type={cfg.get('model_type')!r})")

    options = rc.check_options(job.get("options"), OPTIONS)
    steps = options.get("steps", cfg.get("sample_steps", 40))
    need(isinstance(steps, int) and not isinstance(steps, bool) and 1 <= steps <= 200, "RUNNER_FAILED",
         f"options.steps must be 1..200, got {steps!r}")
    guide = options.get("guideScale", cfg.get("sample_guide_scale", 5.0))
    need(rc.is_number(guide) and 0 < guide <= 30, "RUNNER_FAILED", f"options.guideScale must be a number in (0, 30], got {guide!r}")
    shift = options.get("shift")
    need(shift is None or (rc.is_number(shift) and shift > 0), "RUNNER_FAILED", f"options.shift must be a positive number, got {shift!r}")
    scheduler = options.get("scheduler", "unipc")
    need(scheduler in ("unipc", "dpm++", "euler"), "RUNNER_FAILED", f"options.scheduler {scheduler!r} is not one of unipc, dpm++, euler")
    tiling = options.get("tiling", "auto")
    need(tiling in TILING_MODES, "RUNNER_FAILED", f"options.tiling {tiling!r} is not one of {', '.join(TILING_MODES)}")
    t5_dtype = options.get("t5Dtype", "float32")
    need(t5_dtype in ("float32", "bfloat16"), "RUNNER_FAILED", f"options.t5Dtype {t5_dtype!r} is not one of float32, bfloat16")
    max_frames = options.get("maxFrames", 121)
    need(isinstance(max_frames, int) and not isinstance(max_frames, bool) and max_frames >= 5, "RUNNER_FAILED",
         f"options.maxFrames must be an integer >= 5, got {max_frames!r}")

    width, height, fps, frames = resolve_grid(job.get("output"), cfg, max_frames)

    params = job.get("parameters") or {}
    need(isinstance(params, dict), "INVALID_REQUEST", "parameters must be an object")
    prompt = params.get("prompt")
    need(isinstance(prompt, str) and prompt.strip() != "", "INVALID_REQUEST", "parameters.prompt is required")
    negative = params.get("negativePrompt")
    need(negative is None or isinstance(negative, str), "INVALID_REQUEST", "parameters.negativePrompt must be a string")
    seed = rc.parse_seed(params)

    inputs = job.get("inputs") or []
    need(isinstance(inputs, list) and all(isinstance(i, dict) for i in inputs), "INVALID_ASSET", "inputs must be a list of objects")
    roles = [i.get("role") for i in inputs]
    image = None
    if capability == "IMAGE_TO_VIDEO":
        need(roles == ["keyframe"], "INVALID_ASSET", f"IMAGE_TO_VIDEO needs exactly one input with role 'keyframe', got roles {roles}")
        image = rc.staged_input(inputs, "keyframe")
    else:
        need(not roles, "INVALID_ASSET", f"TEXT_TO_VIDEO takes no inputs, got roles {roles}")

    return {
        "capability": capability, "model_dir": model_dir, "cfg": cfg,
        "width": width, "height": height, "fps": fps, "frames": frames,
        "prompt": prompt, "negative": negative, "seed": seed, "image": image,
        "steps": steps, "guide": float(guide), "shift": shift, "scheduler": scheduler, "tiling": tiling,
        "t5_dtype": t5_dtype,
        "tokenizer_dir": resolve_tokenizer_dir(model_dir, options),
        "quantization": cfg.get("quantization"),
    }


def install_hooks(gen, job: dict) -> dict:
    """Patch the names generate_video resolves at call time. Fails loudly if the pinned source changed shape."""
    hooked = ("load_t5_encoder", "load_vae_encoder", "load_wan_model", "load_vae_decoder", "save_video", "tqdm", "generate_video")
    missing = [n for n in hooked if not hasattr(gen, n)]
    need(not missing, "RUNNER_FAILED", f"mlx_video.models.wan_2.generate no longer exposes: {', '.join(missing)} (pinned commit changed?)")

    timings: dict = {"steps": [], "denoiseStart": None, "denoiseEnd": None, "decodeStart": None, "saveSec": None, "written": None}
    # LOADING covers: T5 load + text encode, [VAE encoder + image encode], transformer load.
    load_marks = {"load_t5_encoder": 0.02, "load_vae_encoder": 0.06, "load_wan_model": P_LOADED}
    stage_of = {"load_t5_encoder": "textEncode", "load_vae_encoder": "imageEncode", "load_wan_model": "denoise",
                "load_vae_decoder": "vaeDecode"}

    def timed_loader(name: str):
        original = getattr(gen, name)

        def wrapper(*args, **kwargs):
            check_cancel()
            enter_stage(stage_of[name])
            if name == "load_vae_decoder":
                timings["decodeStart"] = time.monotonic()
            t0 = time.monotonic()
            result = original(*args, **kwargs)
            rc.add_load(time.monotonic() - t0, name)
            if name in load_marks:
                emit("LOADING", load_marks[name])
            check_cancel()
            return result

        return wrapper

    if job["t5_dtype"] == "bfloat16":
        gen.load_t5_encoder = rc.load_t5_encoder_as_stored
    for name in stage_of:
        setattr(gen, name, timed_loader(name))
    rc.local_tokenizer_patch(job["tokenizer_dir"])

    def step_iter(iterable, *_args, **_kwargs):
        total = len(iterable)
        timings["denoiseStart"] = last = time.monotonic()
        emit("RUNNING", P_LOADED)
        for i, item in enumerate(iterable):
            check_cancel()
            yield item
            now = time.monotonic()
            timings["steps"].append(round(now - last, 3))
            last = now
            emit("RUNNING", P_LOADED + (P_DENOISED - P_LOADED) * (i + 1) / total)
            log(f"step {i + 1}/{total} {timings['steps'][-1]:.1f}s")
        timings["denoiseEnd"] = time.monotonic()

    gen.tqdm = step_iter

    original_save = gen.save_video

    def save(frames, output_path, fps=16):
        check_cancel()
        enter_stage("encode")
        emit("RUNNING", 0.97)
        t0 = time.monotonic()
        original_save(frames, output_path, fps=fps)
        timings["saveSec"] = time.monotonic() - t0
        timings["written"] = {"frames": int(frames.shape[0]), "height": int(frames.shape[1]), "width": int(frames.shape[2]), "fps": fps}

    gen.save_video = save
    return timings


def run(job: dict) -> list:
    t_import = time.monotonic()
    emit("LOADING", 0.0)
    if job["image"] is not None:
        rc.check_image(job["image"], "keyframe")
    import mlx.core as mx

    need(mx.metal.is_available(), "DEVICE_UNSUPPORTED", "Metal is not available to MLX on this host")
    from mlx_video.models.wan_2 import generate as gen

    mx.reset_peak_memory()
    timings = install_hooks(gen, job)
    rc.add_load(time.monotonic() - t_import, "imports")
    emit("LOADING", 0.01)
    check_cancel()

    out_path = S.out_dir / rc.OUTPUT_FILE
    S.metrics.update({
        "width": job["width"], "height": job["height"], "fps": job["fps"], "frames": job["frames"],
        "steps": job["steps"], "guideScale": job["guide"], "scheduler": job["scheduler"], "seed": job["seed"],
        "tiling": job["tiling"], "quantization": job["quantization"], "t5Dtype": job["t5_dtype"],
    })
    log(f"{job['capability']} {job['width']}x{job['height']} {job['frames']}f@{job['fps']} steps={job['steps']} "
        f"guide={job['guide']} seed={job['seed']}")

    t_run, load_before = time.monotonic(), S.load_sec
    gen.generate_video(
        model_dir=str(job["model_dir"]),
        prompt=job["prompt"],
        negative_prompt=job["negative"],
        image=str(job["image"]) if job["image"] is not None else None,
        width=job["width"],
        height=job["height"],
        num_frames=job["frames"],
        steps=job["steps"],
        guide_scale=job["guide"],
        shift=job["shift"],
        seed=job["seed"],
        output_path=str(out_path),
        scheduler=job["scheduler"],
        tiling=job["tiling"],
    )
    run_end = time.monotonic()
    check_cancel()

    S.metrics["loadSec"] = round(S.load_sec, 3)
    S.metrics["inferenceSec"] = round((run_end - t_run) - (S.load_sec - load_before), 3)
    steps = timings["steps"]
    if timings["denoiseStart"] and timings["denoiseEnd"]:
        S.metrics["denoiseSec"] = round(timings["denoiseEnd"] - timings["denoiseStart"], 3)
    if steps:
        S.metrics["firstStepSec"] = steps[0]
        if len(steps) > 1:
            S.metrics["secPerStepAfterFirst"] = round(sum(steps[1:]) / (len(steps) - 1), 3)
    if timings["decodeStart"] and timings["saveSec"] is not None:
        S.metrics["vaeDecodeSec"] = round(run_end - timings["decodeStart"] - timings["saveSec"] - S.metrics["loadDetail"].get("load_vae_decoder", 0.0), 3)
        S.metrics["encodeSec"] = round(timings["saveSec"], 3)

    written = timings["written"]
    need(written is not None and out_path.is_file() and out_path.stat().st_size > 0, "OUTPUT_INVALID",
         "the pipeline finished without writing video.mp4")
    need((written["width"], written["height"], written["frames"]) == (job["width"], job["height"], job["frames"]), "OUTPUT_INVALID",
         f"pipeline produced {written['width']}x{written['height']} {written['frames']}f, expected "
         f"{job['width']}x{job['height']} {job['frames']}f")
    S.metrics["outputBytes"] = out_path.stat().st_size
    emit("RUNNING", 1.0)
    return [{"role": "video", "file": rc.OUTPUT_FILE, "contentType": "video/mp4"}]


def main(argv: list[str]) -> int:
    ap = argparse.ArgumentParser(description="Wan 2.2 TI2V-5B MLX runner (PROTOCOL.md §3)")
    ap.add_argument("--job", required=True, help="path to runner-input.json")
    args = ap.parse_args(argv)
    return rc.run_main("wan_ti2v_mlx", args.job, parse_job, run)


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
