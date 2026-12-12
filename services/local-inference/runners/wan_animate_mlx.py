#!/usr/bin/env python3
"""Wan 2.2 Animate 14B runner for MLX (PROTOCOL.md §3), built on the Spielberg port.

Profiles: wan22.animate.mlx.move  MOTION_TRANSFER, CHARACTER_ANIMATION   inputs: driving_video, character_image
          wan22.animate.mlx.mix   CHARACTER_REPLACEMENT                  inputs: source_video, character_image, [mask]

    run       <ACS_LOCAL_HOME>/venvs/wan-animate-mlx/bin/python runners/wan_animate_mlx.py --job runner-input.json
    prepare   <ACS_LOCAL_HOME>/venvs/wan-animate-mlx/bin/python runners/wan_animate_mlx.py --prepare <modelDir> [--relight]

modelDir is models/Wan-AI/Wan2.2-Animate-14B:
    gguf/Wan2.2-Animate-14B-Q4_K_M.gguf        DiT, llama.cpp K-quants (input of --prepare)
    original/                                   official auxiliary files (T5, VAE, CLIP, LoRA, tokenizer, pose models)
    mlx-q4/                                     written by --prepare, read at inference:
        animate_dit.safetensors                 DiT, MLX 4-bit (group 64)               move
        animate_dit_relight.safetensors         DiT with the relighting LoRA merged     mix   (--relight)
        t5_encoder.safetensors                  UMT5-XXL encoder, bf16
        vae.safetensors                         Wan 2.1 VAE, f32
        clip_visual.safetensors                 CLIP ViT-H/14 visual tower, f32
        config.json, prepare.json

--prepare is a streaming re-implementation of `python -m engine.weights.convert` from the port: the port loads the
whole GGUF dequantized (17.3 B parameters as f16, about 34.5 GB) before quantizing, which does not fit beside the
rest of this machine. Here every tensor is dequantized, remapped with the port's own key/layout rules, quantized
with mx.quantize and appended to the output file one at a time. Every key and shape is checked against the port's
WanAnimateModel before anything is written, and the port loads the result with strict=True at inference.

Output grid:
  - width and height divisible by 16, width*height <= options.maxArea
  - any integer fps in 8..30 (the model was trained at 30); the input video is resampled to it
  - frames = round(durationMs * fps / 1000), at least 5; generated in clips of options.clipLen (4n+1) frames
  - the character image is scaled and centre-cropped to width x height (move) or letterboxed (mix, as the port does)
  - mix without a mask input uses the port's pose-derived body mask; a mask image/video is white where the
    character is to be replaced

options (fixed per profile, never from the caller):
  steps 20 | shift 5.0 | scheduler unipc|dpm++ | clipLen 77 | refertNum 1 | maxFrames 161 | maxArea 921600
  lowMemoryDecode false (single clip only; releases denoising models before VAE decode)
  t5Dtype bfloat16|float32 (bfloat16) | minPoseFrameRatio 0.5 (share of frames that must show a detectable body)
"""
from __future__ import annotations

import wan_common as rc  # first: claims stdout for protocol lines and forces offline mode

import argparse  # noqa: E402
import gc  # noqa: E402
import hashlib  # noqa: E402
import json  # noqa: E402
import os  # noqa: E402
import struct  # noqa: E402
import sys  # noqa: E402
import time  # noqa: E402
from pathlib import Path  # noqa: E402
from types import SimpleNamespace  # noqa: E402

from wan_common import S, RunnerError, check_cancel, emit, enter_stage, log, need  # noqa: E402

MOVE = ("MOTION_TRANSFER", "CHARACTER_ANIMATION")
MIX = ("CHARACTER_REPLACEMENT",)
MLX_SUBDIR = "mlx-q4"
GGUF_FILE = "gguf/Wan2.2-Animate-14B-Q4_K_M.gguf"
TOKENIZER_SUBDIR = "original/google/umt5-xxl"
DET_ONNX = "original/process_checkpoint/det/yolov10m.onnx"
POSE_ONNX = "original/process_checkpoint/pose2d/vitpose_h_wholebody.onnx"
MLX_FILES = ("config.json", "animate_dit.safetensors", "t5_encoder.safetensors", "vae.safetensors", "clip_visual.safetensors")
RELIGHT_FILE = "animate_dit_relight.safetensors"
OPTIONS = {"steps", "shift", "scheduler", "clipLen", "refertNum", "maxFrames", "maxArea", "t5Dtype", "minPoseFrameRatio", "lowMemoryDecode"}
BODY_CONF, BODY_MIN_KEYPOINTS = 0.3, 4
# Share of the overall progress bar.
P_PREPROCESSED, P_LOADED, P_DENOISED = 0.12, 0.22, 0.95


def import_port():
    """Import the Spielberg engine. Its vendored mlx_video lacks models/ (lost to a `models/` .gitignore rule), so
    upstream mlx-video has to be imported first; `import engine` would otherwise put the incomplete copy in front."""
    import mlx_video.models.wan_2  # noqa: F401
    import engine  # noqa: F401


# ----------------------------------------------------------------------------------------------------------------
# --prepare: streaming conversion
# ----------------------------------------------------------------------------------------------------------------

ST_ITEMSIZE = {"F32": 4, "F16": 2, "BF16": 2, "U32": 4}


class SafetensorsWriter:
    """Sequential safetensors writer: the header is fixed up front, tensors are appended in the declared order."""

    def __init__(self, path: Path, specs: list[tuple[str, str, tuple]]) -> None:
        self.path, self.tmp = path, path.with_name(path.name + ".tmp")
        header: dict = {"__metadata__": {"format": "mlx"}}
        offset = 0
        self.sizes = []
        for name, dtype, shape in specs:
            size = ST_ITEMSIZE[dtype]
            for d in shape:
                size *= int(d)
            need(name not in header, "RUNNER_FAILED", f"duplicate tensor {name}")
            header[name] = {"dtype": dtype, "shape": [int(d) for d in shape], "data_offsets": [offset, offset + size]}
            self.sizes.append((name, size))
            offset += size
        blob = json.dumps(header, separators=(",", ":")).encode()
        blob += b" " * (-len(blob) % 8)
        self.f = open(self.tmp, "wb")
        self.f.write(struct.pack("<Q", len(blob)) + blob)
        self.index = 0

    def add(self, name: str, array) -> None:
        import numpy as np

        expected, size = self.sizes[self.index]
        data = memoryview(np.ascontiguousarray(array)).cast("B")
        need(name == expected and len(data) == size, "RUNNER_FAILED",
             f"tensor {name}: got {len(data)} bytes, expected {expected} with {size} bytes")
        self.f.write(data)
        self.index += 1

    def close(self) -> None:
        need(self.index == len(self.sizes), "RUNNER_FAILED", f"{self.path.name}: {len(self.sizes) - self.index} tensors were not written")
        self.f.flush()
        os.fsync(self.f.fileno())
        self.f.close()
        os.replace(self.tmp, self.path)


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 24), b""):
            h.update(chunk)
    return h.hexdigest()


def load_relight_deltas(ckpt: Path):
    """LoRA factors of the official relighting LoRA, keyed by the DiT tensor they modify (`<module>.weight`)."""
    import torch

    sd = torch.load(str(ckpt), map_location="cpu", weights_only=True, mmap=True)
    sd = sd["state_dict"] if isinstance(sd, dict) and "state_dict" in sd else sd
    targets = sorted(k[: -len(".lora_A.weight")] for k in sd if k.endswith(".lora_A.weight"))
    need(targets, "RUNNER_FAILED", f"{ckpt.name} holds no lora_A/lora_B pairs")
    return {f"{t}.weight": (sd[f"{t}.lora_A.weight"], sd[f"{t}.lora_B.weight"]) for t in targets}


def prepare_dit(gguf_path: Path, out_path: Path, relight_ckpt: Path | None, bits: int = 4, group_size: int = 64) -> dict:
    import mlx.core as mx
    import mlx.utils
    import numpy as np
    from gguf import GGMLQuantizationType, GGUFReader
    from gguf.quants import dequantize

    import_port()
    from engine.animate.config import AnimateConfig
    from engine.animate.model import WanAnimateModel
    from engine.weights.convert import _quantize_predicate, _transpose_value, remap_key

    cfg = AnimateConfig.animate_14b()
    model = WanAnimateModel(cfg)  # parameters stay lazy: only shapes are read
    expected = {k: tuple(v.shape) for k, v in mlx.utils.tree_flatten(model.parameters())}
    expected.pop("freqs", None)  # computed RoPE buffer; the port's loader injects it
    quantized_layers = {p for p, m in model.named_modules() if _quantize_predicate(p, m)}

    reader = GGUFReader(str(gguf_path))
    deltas = load_relight_deltas(relight_ckpt) if relight_ckpt else {}

    plan, specs, seen = [], [], set()
    for t in reader.tensors:
        key = remap_key(t.name)
        orig_shape = tuple(int(d) for d in reversed(t.shape))
        out_shape = tuple(_transpose_value(key, mx.zeros(orig_shape)).shape)
        need(key in expected, "RUNNER_FAILED", f"GGUF tensor {t.name} -> {key} is not a parameter of the port's WanAnimateModel")
        need(expected[key] == out_shape, "RUNNER_FAILED", f"{key}: GGUF gives {out_shape}, the model expects {expected[key]}")
        seen.add(key)
        layer = key[: -len(".weight")] if key.endswith(".weight") else None
        is_quantized = layer in quantized_layers
        if is_quantized:
            wq, sc, bi = mx.quantize(mx.zeros(out_shape, dtype=mx.float16), group_size, bits)
            specs += [(key, "U32", tuple(wq.shape)), (f"{layer}.scales", "F16", tuple(sc.shape)), (f"{layer}.biases", "F16", tuple(bi.shape))]
        else:
            specs.append((key, "F32" if t.tensor_type == GGMLQuantizationType.F32 else "F16", out_shape))
        plan.append((t, key, orig_shape, layer, is_quantized))
    missing = sorted(set(expected) - seen)
    need(not missing, "RUNNER_FAILED", f"GGUF lacks {len(missing)} model parameters, e.g. {missing[:5]}")
    need(len([p for p in plan if p[4]]) == len(quantized_layers), "RUNNER_FAILED", "not every quantizable layer has a weight in the GGUF")
    unmatched = sorted(set(deltas) - {t.name for t in reader.tensors})
    need(not unmatched, "RUNNER_FAILED", f"relighting LoRA targets missing from the DiT, e.g. {unmatched[:5]}")

    log(f"{out_path.name}: {len(reader.tensors)} GGUF tensors -> {len(specs)} MLX tensors, "
        f"{len(quantized_layers)} layers at {bits}-bit, {len(deltas)} LoRA merges")
    writer = SafetensorsWriter(out_path, specs)
    merged, worst_err, t0 = 0, 0.0, time.monotonic()
    for i, (t, key, orig_shape, layer, is_quantized) in enumerate(plan):
        if t.tensor_type == GGMLQuantizationType.F32:
            arr = np.asarray(t.data, dtype=np.float32)
        else:
            arr = dequantize(t.data, t.tensor_type).astype(np.float32, copy=False)
        arr = arr.reshape(orig_shape)
        if t.name in deltas:
            a, b = deltas[t.name]
            arr = arr + (b.float() @ a.float()).numpy()  # alpha == rank in the official config, so scale 1
            merged += 1
        value = _transpose_value(key, mx.array(arr))
        if is_quantized:
            value = value.astype(mx.float16)
            wq, sc, bi = mx.quantize(value, group_size, bits)
            if i % 97 == 0:  # spot-check the 4-bit round trip against the dequantized GGUF weight
                back = mx.dequantize(wq, sc, bi, group_size, bits).astype(mx.float32)
                ref = value.astype(mx.float32)
                worst_err = max(worst_err, float(mx.sqrt(mx.sum((back - ref) ** 2) / mx.sum(ref**2)).item()))
            mx.eval(wq, sc, bi)
            writer.add(key, np.array(wq))
            writer.add(f"{layer}.scales", np.array(sc))
            writer.add(f"{layer}.biases", np.array(bi))
        else:
            dtype = mx.float32 if t.tensor_type == GGMLQuantizationType.F32 else mx.float16
            writer.add(key, np.array(value.astype(dtype)))
        if i % 100 == 0:
            mx.clear_cache()
            log(f"  {out_path.name}: {i + 1}/{len(plan)} tensors, {time.monotonic() - t0:.0f}s")
    writer.close()
    need(merged == len(deltas), "RUNNER_FAILED", f"merged {merged} of {len(deltas)} LoRA targets")
    return {"ggufTensors": len(reader.tensors), "mlxTensors": len(specs), "quantizedLayers": len(quantized_layers),
            "bits": bits, "groupSize": group_size, "loraMerged": merged, "roundTripRelErrMaxSampled": round(worst_err, 5),
            "sec": round(time.monotonic() - t0, 1)}


def prepare_torch_stream(src: Path, out_path: Path, rename, dtype: str) -> dict:
    """Stream a zip-format torch checkpoint into safetensors. rename(key, tensor) -> (new_key, tensor) or None."""
    import torch

    t0 = time.monotonic()
    sd = torch.load(str(src), map_location="cpu", weights_only=True, mmap=True)
    items = [r for r in (rename(k, v) for k, v in sd.items() if isinstance(v, torch.Tensor)) if r is not None]
    writer = SafetensorsWriter(out_path, [(k, dtype, tuple(v.shape)) for k, v in items])
    for k, v in items:
        if dtype == "BF16":
            writer.add(k, v.to(torch.bfloat16).contiguous().view(torch.int16).numpy())
        else:
            writer.add(k, v.float().contiguous().numpy())
    writer.close()
    return {"tensors": len(items), "sec": round(time.monotonic() - t0, 1)}


def prepare(model_dir: Path, relight: bool, force: bool) -> int:
    import importlib.metadata as md

    import mlx.core as mx

    import_port()
    from engine.animate.clip_image import remap_clip_key
    from engine.animate.config import AnimateConfig
    from mlx_video.models.wan_2.convert import load_torch_weights, sanitize_wan_vae_weights

    original, out = model_dir / "original", model_dir / MLX_SUBDIR
    gguf_path = model_dir / GGUF_FILE
    sources = {
        "dit": gguf_path, "t5": original / "models_t5_umt5-xxl-enc-bf16.pth", "vae": original / "Wan2.1_VAE.pth",
        "clip": original / "models_clip_open-clip-xlm-roberta-large-vit-huge-14.pth",
    }
    if relight:
        sources["relight"] = original / "relighting_lora.ckpt"
    missing = [str(p) for p in sources.values() if not p.is_file()]
    need(not missing, "MODEL_NOT_INSTALLED", "missing source files: " + ", ".join(missing))
    out.mkdir(parents=True, exist_ok=True)
    manifest_path = out / "prepare.json"
    manifest = json.loads(manifest_path.read_text()) if manifest_path.is_file() else {}
    manifest.setdefault("steps", {})

    def step(name: str, target: str, fn) -> None:
        path = out / target
        if path.is_file() and not force and name in manifest["steps"]:
            log(f"{target}: present, skipping")
            return
        log(f"{target}: converting")
        info = fn(path) or {}
        info.update({"file": target, "bytes": path.stat().st_size, "sha256": sha256_file(path)})
        manifest["steps"][name] = info
        manifest_path.write_text(json.dumps(manifest, indent=2))
        mx.clear_cache()

    def clip_rename(k, v):
        nk = remap_clip_key(k)
        if nk is None:
            return None
        return (nk, v.permute(0, 2, 3, 1)) if nk == "patch_embedding.weight" and v.ndim == 4 else (nk, v)

    def vae(path: Path) -> dict:
        w = sanitize_wan_vae_weights(load_torch_weights(str(sources["vae"])))
        mx.save_safetensors(str(path), {k: v.astype(mx.float32) for k, v in w.items()})
        return {"tensors": len(w)}

    manifest.update({
        "tool": "wan_animate_mlx.py --prepare",
        "sources": {k: {"file": str(p.relative_to(model_dir)), "bytes": p.stat().st_size} for k, p in sources.items()},
        "packages": {p: md.version(p) for p in ("mlx", "gguf", "torch", "numpy")},
    })
    step("vae", "vae.safetensors", vae)
    step("clip", "clip_visual.safetensors", lambda p: prepare_torch_stream(sources["clip"], p, clip_rename, "F32"))
    step("t5", "t5_encoder.safetensors",
         lambda p: prepare_torch_stream(sources["t5"], p, lambda k, v: (k.replace(".ffn.gate.0.", ".ffn.gate_proj."), v), "BF16"))
    step("dit", "animate_dit.safetensors", lambda p: prepare_dit(gguf_path, p, None))
    if relight:
        step("ditRelight", RELIGHT_FILE, lambda p: prepare_dit(gguf_path, p, sources["relight"]))

    cfg = AnimateConfig.animate_14b()
    meta = {k: getattr(cfg, k) for k in (
        "dim", "num_heads", "num_layers", "ffn_dim", "in_dim", "out_dim", "text_dim", "clip_in_dim", "img_context_len",
        "motion_encoder_dim", "motion_dim", "face_adapter_heads")}
    meta.update({"patch_size": list(cfg.patch_size), "vae_stride": list(cfg.vae_stride), "quantization": {"bits": 4, "group_size": 64}})
    (out / "config.json").write_text(json.dumps(meta, indent=2))
    manifest["finishedAt"] = time.strftime("%Y-%m-%dT%H:%M:%S%z")
    manifest_path.write_text(json.dumps(manifest, indent=2))
    log(f"prepared {out}")
    return 0


# ----------------------------------------------------------------------------------------------------------------
# --job
# ----------------------------------------------------------------------------------------------------------------


def parse_job(job: dict) -> dict:
    capability = job.get("capability")
    need(capability in MOVE + MIX, "CAPABILITY_UNSUPPORTED",
         f"capability {capability!r} is not supported by this runner (supported: {', '.join(MOVE + MIX)})")
    mix = capability in MIX

    model_dir = Path(str(job.get("modelDir") or ""))
    need(model_dir.is_absolute() and model_dir.is_dir(), "MODEL_NOT_INSTALLED", f"modelDir does not exist: {model_dir}")
    pose_path = model_dir / POSE_ONNX
    if pose_path.is_dir():
        pose_path /= "end2end.onnx"
    required = [f"{MLX_SUBDIR}/{f}" for f in MLX_FILES]
    required += [DET_ONNX, str(pose_path.relative_to(model_dir)), f"{TOKENIZER_SUBDIR}/tokenizer.json"]
    if mix:
        required.append(f"{MLX_SUBDIR}/{RELIGHT_FILE}")
    missing = [f for f in required if not (model_dir / f).is_file()]
    need(not missing, "MODEL_NOT_INSTALLED",
         f"model pack is not prepared, missing: {', '.join(missing)} (run this runner with --prepare{' --relight' if mix else ''})")

    o = rc.check_options(job.get("options"), OPTIONS)
    steps, clip_len, refert = o.get("steps", 20), o.get("clipLen", 77), o.get("refertNum", 1)
    max_frames, max_area = o.get("maxFrames", 161), o.get("maxArea", 1280 * 720)
    for name, v, lo, hi in (("steps", steps, 1, 100), ("clipLen", clip_len, 5, 121), ("maxFrames", max_frames, 5, 2000),
                            ("maxArea", max_area, 16 * 16, 1280 * 720)):
        need(isinstance(v, int) and not isinstance(v, bool) and lo <= v <= hi, "RUNNER_FAILED", f"options.{name} must be {lo}..{hi}, got {v!r}")
    need((clip_len - 1) % 4 == 0, "RUNNER_FAILED", f"options.clipLen must be 4n+1, got {clip_len}")
    need(refert in (1, 5), "RUNNER_FAILED", f"options.refertNum must be 1 or 5, got {refert!r}")
    shift = o.get("shift", 5.0)
    need(rc.is_number(shift) and shift > 0, "RUNNER_FAILED", f"options.shift must be a positive number, got {shift!r}")
    scheduler = o.get("scheduler", "unipc")
    need(scheduler in ("unipc", "dpm++"), "RUNNER_FAILED", f"options.scheduler {scheduler!r} is not one of unipc, dpm++")
    t5_dtype = o.get("t5Dtype", "bfloat16")
    need(t5_dtype in ("float32", "bfloat16"), "RUNNER_FAILED", f"options.t5Dtype {t5_dtype!r} is not one of float32, bfloat16")
    min_pose = o.get("minPoseFrameRatio", 0.5)
    need(rc.is_number(min_pose) and 0 <= min_pose <= 1, "RUNNER_FAILED", f"options.minPoseFrameRatio must be 0..1, got {min_pose!r}")

    code = "OUTPUT_UNSUPPORTED"
    output = job.get("output")
    need(isinstance(output, dict), code, "output must be an object")
    width, height = rc.as_int(output.get("width"), "output.width", code), rc.as_int(output.get("height"), "output.height", code)
    fps, duration_ms = rc.as_int(output.get("fps"), "output.fps", code), rc.as_int(output.get("durationMs"), "output.durationMs", code)
    need(width > 0 and height > 0 and width % 16 == 0 and height % 16 == 0, code,
         f"{width}x{height} is off the grid: width and height must be divisible by 16")
    need(width * height <= max_area, code, f"{width}x{height} = {width * height} px exceeds this profile's limit of {max_area} px")
    need(8 <= fps <= 30, code, f"fps {fps} is not supported: 8..30 (the model is trained at 30)")
    frames = round(duration_ms * fps / 1000)
    need(frames >= 5, code, f"durationMs {duration_ms} at {fps} fps is {frames} frames; at least 5 are needed")
    need(frames <= max_frames, code, f"durationMs {duration_ms} at {fps} fps is {frames} frames, above this profile's limit of {max_frames}")
    low_memory_decode = o.get("lowMemoryDecode", False)
    need(isinstance(low_memory_decode, bool), "RUNNER_FAILED", "options.lowMemoryDecode must be a boolean")
    need(not low_memory_decode or frames <= clip_len, code, "lowMemoryDecode requires a single clip")

    params = job.get("parameters") or {}
    need(isinstance(params, dict), "INVALID_REQUEST", "parameters must be an object")
    prompt = params.get("prompt")
    need(prompt is None or isinstance(prompt, str), "INVALID_REQUEST", "parameters.prompt must be a string")

    inputs = job.get("inputs") or []
    need(isinstance(inputs, list) and all(isinstance(i, dict) for i in inputs), "INVALID_ASSET", "inputs must be a list of objects")
    video_role = "source_video" if mix else "driving_video"
    allowed = {video_role, "character_image"} | ({"mask"} if mix else set())
    extra = sorted({str(i.get("role")) for i in inputs} - allowed)
    need(not extra, "INVALID_ASSET", f"{capability} does not take inputs with roles: {', '.join(extra)}")

    return {
        "capability": capability, "mix": mix, "model_dir": model_dir, "pose_path": pose_path,
        "width": width, "height": height, "fps": fps,
        "frames": frames, "clip_len": min(clip_len, 4 * -(-(frames - 1) // 4) + 1), "refert": refert, "steps": steps,
        "shift": float(shift), "scheduler": scheduler, "t5_dtype": t5_dtype, "min_pose": float(min_pose),
        "low_memory_decode": low_memory_decode,
        "prompt": prompt.strip() if prompt and prompt.strip() else None, "seed": rc.parse_seed(params),
        "video": rc.staged_input(inputs, video_role), "video_role": video_role,
        "character": rc.staged_input(inputs, "character_image"),
        "mask": rc.staged_input(inputs, "mask", required=False) if mix else None,
    }


def read_video(path: Path, fps: int, frames: int, role: str):
    """Decode `frames` frames resampled to `fps` as [N, H, W, 3] uint8 RGB (bundled ffmpeg, no shell)."""
    import imageio_ffmpeg
    import numpy as np

    try:
        reader = imageio_ffmpeg.read_frames(str(path), pix_fmt="rgb24", output_params=["-vf", f"fps={fps}", "-frames:v", str(frames)])
        meta = next(reader)
        w, h = meta["size"]
        out = [np.frombuffer(buf, dtype=np.uint8).reshape(h, w, 3) for buf in reader]
    except RunnerError:
        raise
    except Exception as e:  # noqa: BLE001 - any decode problem is an invalid asset
        raise RunnerError("INVALID_ASSET", f"{role} is not a readable video: {type(e).__name__}: {str(e)[:300]}") from None
    need(len(out) >= frames, "INVALID_ASSET",
         f"{role} is too short: {len(out)} frames at {fps} fps, the requested output needs {frames}")
    return np.stack(out[:frames])


def cover_resize(img, width: int, height: int):
    """Scale to cover width x height, then centre-crop."""
    import cv2

    h, w = img.shape[:2]
    scale = max(width / w, height / h)
    nw, nh = max(width, round(w * scale)), max(height, round(h * scale))
    img = cv2.resize(img, (nw, nh), interpolation=cv2.INTER_AREA if scale < 1 else cv2.INTER_LINEAR)
    x, y = (nw - width) // 2, (nh - height) // 2
    return img[y:y + height, x:x + width]


def read_mask(path: Path, fps: int, frames: int, width: int, height: int):
    """Mask input as [N, H, W] float32 in {0, 1}; a still image applies to every frame."""
    import cv2
    import numpy as np
    from PIL import Image

    try:
        with Image.open(path) as im:
            stack = np.asarray(im.convert("L"))[None]
    except Exception:  # noqa: BLE001 - not a still image: treat it as a video
        stack = read_video(path, fps, frames, "mask").mean(axis=-1)
    resized = np.stack([cv2.resize(m.astype(np.uint8), (width, height), interpolation=cv2.INTER_NEAREST) for m in stack])
    masks = (resized > 127).astype(np.float32)
    return np.repeat(masks, frames, axis=0) if len(masks) == 1 else masks


def preprocess(job: dict) -> dict:
    """Driving/source video -> pose skeleton frames, face crops, reference (and background + mask for mix)."""
    import cv2
    import numpy as np

    from engine.preprocess import extract  # also puts the port's wan_pose/ helpers on sys.path
    from engine.preprocess.replace import _pose_body_mask
    from human_visualization import draw_aapose_by_meta_new
    from pose2d_utils import AAPoseMeta
    from utils import get_face_bboxes, padding_resize

    W, H, N = job["width"], job["height"], job["frames"]
    frames = read_video(job["video"], job["fps"], N, job["video_role"])
    character = extract._read_image_rgb(str(job["character"]))
    if job["mix"]:
        frames = np.stack([cover_resize(f, W, H) for f in frames])
        ref = padding_resize(character, H, W)
    else:
        ref = cover_resize(character, W, H)
    check_cancel()

    # Bound the port's CPU sessions for the external-data ViTPose pack.
    # Keep the original model graph and weights.
    import pose2d as pose_runtime

    ort = pose_runtime.onnxruntime
    options = ort.SessionOptions()
    options.graph_optimization_level = ort.GraphOptimizationLevel.ORT_DISABLE_ALL
    options.execution_mode = ort.ExecutionMode.ORT_SEQUENTIAL
    options.intra_op_num_threads = 2
    options.inter_op_num_threads = 1
    options.enable_cpu_mem_arena = False
    options.enable_mem_pattern = False

    def create_session(checkpoint, **kwargs):
        return ort.InferenceSession(checkpoint, sess_options=options, **kwargs)

    t0 = time.monotonic()
    log("loading bounded CPU pose sessions")
    pose_runtime.onnxruntime = SimpleNamespace(InferenceSession=create_session)
    try:
        pose2d = pose_runtime.Pose2d(checkpoint=str(job["pose_path"]),
                                     detector_checkpoint=str(job["model_dir"] / DET_ONNX), device="cpu")
    finally:
        pose_runtime.onnxruntime = ort
    rc.add_load(time.monotonic() - t0, "poseModels")
    log(f"extracting pose from {N} frames")
    metas = pose2d(list(frames))
    # Release both CPU inference sessions before loading the MLX weights.
    del pose2d
    gc.collect()
    check_cancel()

    fh, fw = frames.shape[1:3]
    face = np.zeros((N, 512, 512, 3), dtype=np.uint8)
    pose = np.zeros((N, H, W, 3), dtype=np.uint8)
    with_body = 0
    for i, meta in enumerate(metas):
        body = np.asarray(meta["keypoints_body"], dtype=np.float32)
        with_body += int((np.nan_to_num(body[:, 2]) >= BODY_CONF).sum() >= BODY_MIN_KEYPOINTS)
        x1, x2, y1, y2 = get_face_bboxes(meta["keypoints_face"][:, :2], scale=1.3, image_shape=(fh, fw))
        crop = frames[i][y1:y2, x1:x2]
        if crop.size:
            face[i] = cv2.resize(crop, (512, 512))
        skeleton = draw_aapose_by_meta_new(np.zeros((fh, fw, 3), dtype=np.uint8), AAPoseMeta.from_humanapi_meta(meta))
        pose[i] = padding_resize(skeleton, H, W)
    S.metrics["poseFramesWithBody"] = with_body
    need(with_body >= job["min_pose"] * N, "INVALID_ASSET",
         f"{job['video_role']} shows a detectable body in only {with_body} of {N} frames "
         f"(this profile needs {job['min_pose']:.0%})")

    pre = {"pose": pose, "face": face, "ref": ref, "bg": None, "mask": None}
    if job["mix"]:
        if job["mask"] is not None:
            mask = read_mask(job["mask"], job["fps"], N, W, H)
            S.metrics["maskSource"] = "input"
        else:
            mask = np.stack([_pose_body_mask(m, H, W) for m in metas]).astype(np.float32)
            S.metrics["maskSource"] = "pose"
        pre["mask"] = mask
        pre["bg"] = (frames * (1 - mask[..., None])).astype(np.uint8)
    return pre


class _DecodeDeferred(Exception):
    """Unwind the single-clip port's denoising call before decoding its completed latent."""


def run(job: dict) -> list:
    t_import = time.monotonic()
    emit("LOADING", 0.0)
    rc.check_image(job["character"], "character_image")
    import imageio
    import mlx.core as mx

    need(mx.metal.is_available(), "DEVICE_UNSUPPORTED", "Metal is not available to MLX on this host")
    if job["low_memory_decode"]:
        mx.set_cache_limit(2 * 1024**3)
    import_port()
    import mlx_video.models.wan_2.scheduler as scheduler_mod
    import mlx_video.models.wan_2.utils as wan_utils
    from engine.animate import pipeline as port

    mx.reset_peak_memory()
    rc.local_tokenizer_patch(job["model_dir"] / TOKENIZER_SUBDIR)

    upstream_t5 = wan_utils.load_t5_encoder

    def load_t5(path, config):
        enter_stage("textEncode")
        t0 = time.monotonic()
        encoder = (rc.load_t5_encoder_as_stored if job["t5_dtype"] == "bfloat16" else upstream_t5)(path, config)
        rc.add_load(time.monotonic() - t0, "t5")
        return encoder

    wan_utils.load_t5_encoder = load_t5

    # The port's sampling loop never forces evaluation; do it per step so progress, timing and cancel are real.
    for cls in (scheduler_mod.FlowUniPCScheduler, scheduler_mod.FlowDPMPP2MScheduler):
        def step(self, *args, _original=cls.step, **kwargs):
            out = _original(self, *args, **kwargs)
            mx.eval(out)
            return out

        cls.step = step
    rc.add_load(time.monotonic() - t_import, "imports")
    emit("LOADING", 0.02)
    check_cancel()

    S.metrics.update({
        "mode": "mix" if job["mix"] else "move", "width": job["width"], "height": job["height"], "fps": job["fps"],
        "frames": job["frames"], "clipLen": job["clip_len"], "refertNum": job["refert"], "steps": job["steps"],
        "scheduler": job["scheduler"], "seed": job["seed"], "t5Dtype": job["t5_dtype"],
        "lowMemoryDecode": job["low_memory_decode"],
        "quantization": {"bits": 4, "group_size": 64},
    })
    log(f"{job['capability']} {job['width']}x{job['height']} {job['frames']}f@{job['fps']} clipLen={job['clip_len']} "
        f"steps={job['steps']} seed={job['seed']}")

    enter_stage("preprocess")
    t0 = time.monotonic()
    pre = preprocess(job)
    S.metrics["preprocessSec"] = round(time.monotonic() - t0, 3)
    emit("LOADING", P_PREPROCESSED)

    enter_stage("clipLoad")
    t0 = time.monotonic()
    pipe = port.AnimatePipeline(job["model_dir"] / MLX_SUBDIR)
    rc.add_load(time.monotonic() - t0, "clip")
    need(pipe.clip_encoder is not None, "MODEL_NOT_INSTALLED", "clip_visual.safetensors could not be loaded")

    def timed(method_name: str, label: str, stage: str, mark: float | None):
        original = getattr(pipe, method_name)

        def wrapper(*args, **kwargs):
            check_cancel()
            already = label in S.metrics.get("loadDetail", {})
            if not already:
                enter_stage(stage)
            t = time.monotonic()
            result = original(*args, **kwargs)
            if not already:
                rc.add_load(time.monotonic() - t, label)
                if mark is not None:
                    emit("LOADING", mark)
            return result

        setattr(pipe, method_name, wrapper)

    timed("_load_dit", "dit", "ditLoad", None)
    timed("_load_vae", "vae", "encodeAndFirstStep", P_LOADED)

    step_sec: list = []
    clips: list = []
    total, clip_len, refert, steps = job["frames"], job["clip_len"], job["refert"], job["steps"]
    start = 0
    while start + refert < total:
        clips.append(start)
        start += clip_len - refert
    marks = {"last": None}

    def progress(start_clip: int, step: int, total_steps: int) -> None:
        now = time.monotonic()
        if marks["last"] is not None:
            step_sec.append(round(now - marks["last"], 3))
        marks["last"] = now
        done = clips.index(start_clip) * total_steps + step
        emit("RUNNING", P_LOADED + (P_DENOISED - P_LOADED) * done / (len(clips) * total_steps))
        log(f"clip {clips.index(start_clip) + 1}/{len(clips)} step {step}/{total_steps}" + (f" {step_sec[-1]:.1f}s" if step_sec else ""))
        enter_stage("vaeDecode" if step == total_steps else "denoise")
        check_cancel()

    params = port.GenParams(clip_len=clip_len, refert_num=refert, steps=steps, shift=job["shift"], guide_scale=1.0,
                            seed=job["seed"], solver=job["scheduler"], prompt=job["prompt"] or port.DEFAULT_PROMPT)
    t_run, load_before = time.monotonic(), S.load_sec
    decode = latent = None
    if job["low_memory_decode"]:
        load_vae = pipe._load_vae

        def defer_decode(z):
            nonlocal latent
            mx.eval(z)
            latent = z
            raise _DecodeDeferred

        def load_deferred_vae():
            nonlocal decode
            encoder, decoder = load_vae()
            decode = decoder.decode
            return encoder, SimpleNamespace(decode=defer_decode)

        pipe._load_vae = load_deferred_vae
    try:
        video = pipe.generate(pre["pose"], pre["face"], pre["ref"], bg_frames=pre["bg"], mask_frames=pre["mask"],
                              params=params, progress=progress)
    except _DecodeDeferred:
        # Let Python release the exception traceback and its transformer references before decoding.
        pass
    if job["low_memory_decode"]:
        import numpy as np

        need(decode is not None and latent is not None, "RUNNER_FAILED", "Wan did not produce a latent for deferred decode")
        del load_vae, pipe, pre
        gc.collect()
        mx.clear_cache()
        log("decoding after releasing denoising models")
        check_cancel()
        rgb = np.array(decode(latent)[0, :, :total])
        video = np.transpose(((np.clip(rgb, -1, 1) + 1) * 127.5).astype(np.uint8), (1, 2, 3, 0))
    check_cancel()
    need(tuple(video.shape) == (total, job["height"], job["width"], 3), "OUTPUT_INVALID",
         f"pipeline produced {tuple(video.shape)}, expected {(total, job['height'], job['width'], 3)}")

    enter_stage("encode")
    emit("RUNNING", 0.97)
    t_enc = time.monotonic()
    out_path = S.out_dir / rc.OUTPUT_FILE
    imageio.mimwrite(str(out_path), list(video), fps=job["fps"], codec="libx264", quality=8, macro_block_size=16)
    end = time.monotonic()
    need(out_path.is_file() and out_path.stat().st_size > 0, "OUTPUT_INVALID", "video.mp4 was not written")

    S.metrics["loadSec"] = round(S.load_sec, 3)
    S.metrics["inferenceSec"] = round(S.metrics["preprocessSec"] + (end - t_run) - (S.load_sec - load_before), 3)
    S.metrics["encodeSec"] = round(end - t_enc, 3)
    S.metrics["clips"] = len(clips)
    if step_sec:
        # intervals between step callbacks; across a clip boundary one interval also holds a VAE decode + encode
        S.metrics["stepSec"] = step_sec
    S.metrics["outputBytes"] = out_path.stat().st_size
    emit("RUNNING", 1.0)
    return [{"role": "video", "file": rc.OUTPUT_FILE, "contentType": "video/mp4"}]


def main(argv: list[str]) -> int:
    ap = argparse.ArgumentParser(description="Wan 2.2 Animate 14B MLX runner (PROTOCOL.md §3)")
    mode = ap.add_mutually_exclusive_group(required=True)
    mode.add_argument("--job", help="path to runner-input.json")
    mode.add_argument("--prepare", metavar="MODEL_DIR", help="one-time conversion of the pack into MODEL_DIR/mlx-q4")
    ap.add_argument("--relight", action="store_true", help="with --prepare: also build the relighting-LoRA DiT used by mix")
    ap.add_argument("--force", action="store_true", help="with --prepare: rebuild files that already exist")
    args = ap.parse_args(argv)
    if args.job:
        return rc.run_main("wan_animate_mlx", args.job, parse_job, run)
    S.name = "wan_animate_mlx"
    try:
        return prepare(Path(args.prepare).expanduser().resolve(), args.relight, args.force)
    except RunnerError as e:
        log(f"{e.code}: {e.message}")
        return 1


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
