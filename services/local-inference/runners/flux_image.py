#!/usr/bin/env python3
"""IMAGE_GENERATE / IMAGE_EDIT runner: FLUX.2 Klein through mflux (PROTOCOL.md §3).

Input:   parameters.prompt, parameters.seed, output.width / output.height (multiples of 16).
         IMAGE_EDIT additionally needs inputs[role=source_image] (the reference image the prompt edits).
Options: steps, guidance (1.0 for the distilled Klein checkpoints), computePrecision (null or "float16"),
         mlxCacheLimitGb, vaeTiling, vaeTileSize, defaultSeed, sourceFit. All fixed per profile.
         sourceFit {aspect: [w, h], size: [W, H]} (IMAGE_EDIT only): the source photo is EXIF-rotated, centre-cropped to
         the aspect and resized to the size (LANCZOS) before the edit, so a registered product photo of any shape gives
         the same reference framing. The derived reference is written without metadata.
Output:  image.png (role "image", image/png), exactly output.width x output.height, no embedded metadata.

parameters.negativePrompt is ignored: distilled FLUX.2 Klein has no negative branch.
"""
from __future__ import annotations

import time

import _light_common as rc  # must be imported before any model library

DIM_MULTIPLE = 16


def fit_source(path, fit: dict, target):
    """EXIF transpose -> centre crop to fit.aspect -> LANCZOS resize to fit.size. Plain PNG save (no metadata)."""
    from PIL import Image, ImageOps

    try:
        aw, ah = (int(v) for v in fit["aspect"])
        sw, sh = (int(v) for v in fit["size"])
    except (KeyError, TypeError, ValueError):
        raise rc.RunnerError("INVALID_REQUEST", "options.sourceFit needs aspect [w, h] and size [W, H]") from None
    with Image.open(path) as raw:
        image = ImageOps.exif_transpose(raw).convert("RGB")
    w, h = image.size
    if w * ah > h * aw:  # wider than the aspect: crop the width
        cw = int(h * aw / ah)
        x0 = (w - cw) // 2
        image = image.crop((x0, 0, x0 + cw, h))
    else:
        ch = int(w * ah / aw)
        y0 = (h - ch) // 2
        image = image.crop((0, y0, w, y0 + ch))
    image.resize((sw, sh), Image.LANCZOS).save(target, format="PNG")
    return target


def run(job: rc.Job) -> None:
    job.require_capability("IMAGE_GENERATE", "IMAGE_EDIT")
    model_dir = job.require_model_dir()
    prompt = job.text_parameter("prompt")
    opt = job.options
    editing = job.capability == "IMAGE_EDIT"
    source_image = job.input_path("source_image") if editing else None
    if source_image is not None and opt.get("sourceFit"):
        source_image = fit_source(source_image, opt["sourceFit"], job.out_dir.parent / "source-fit.png")

    try:
        width, height = int(job.output["width"]), int(job.output["height"])
    except (KeyError, TypeError, ValueError):
        raise rc.RunnerError("INVALID_REQUEST", "output.width and output.height are required") from None
    if width <= 0 or height <= 0 or width % DIM_MULTIPLE or height % DIM_MULTIPLE:
        raise rc.RunnerError("OUTPUT_UNSUPPORTED", f"width and height must be positive multiples of {DIM_MULTIPLE} (got {width}x{height})")

    steps = int(opt.get("steps", 4))
    guidance = float(opt.get("guidance", 1.0))
    seed = job.seed()

    job.progress("LOADING", 0.0)
    t0 = time.monotonic()
    import mlx.core as mx
    from mflux.models.common.compute_precision.compute_precision import ComputePrecision
    from mflux.models.common.config.model_config import ModelConfig
    from mflux.models.flux2.variants.edit.flux2_klein_edit import Flux2KleinEdit
    from mflux.models.flux2.variants.txt2img.flux2_klein import Flux2Klein

    mx.reset_peak_memory()
    if opt.get("mlxCacheLimitGb") is not None:
        mx.set_cache_limit(int(float(opt["mlxCacheLimitGb"]) * 1024**3))

    model_class = Flux2KleinEdit if editing else Flux2Klein
    model = model_class(
        model_config=ModelConfig.flux2_klein_4b(),
        quantize=None,  # the pack is already quantized; mflux reads the bit width from the pack metadata
        model_path=str(model_dir),
        compute_precision=ComputePrecision.dtype_for(opt.get("computePrecision")),
    )
    if opt.get("vaeTiling") or opt.get("vaeTileSize"):
        from mflux.models.common.vae.tiling_config import TilingConfig

        tile = int(opt.get("vaeTileSize", 512))
        model.tiling_config = TilingConfig(vae_decode_tile_size=tile)
    job.metrics["loadSec"] = round(time.monotonic() - t0, 3)
    job.progress("LOADING", 1.0)

    marks: dict[str, float] = {}

    class Progress:
        """mflux callbacks: one in-loop call per finished denoising step. Decode and save take the last 10 %.
        The before/after marks split inferenceSec into prompt encoding, denoising and VAE decode."""

        def call_before_loop(self, seed, prompt, latents, config, **_kwargs) -> None:  # noqa: ARG002
            marks["loopStart"] = time.monotonic()

        def call_in_loop(self, t, seed, prompt, latents, config, time_steps) -> None:  # noqa: ARG002
            job.progress("RUNNING", 0.9 * (int(t) + 1) / steps)

        def call_after_loop(self, seed, prompt, latents, config) -> None:  # noqa: ARG002
            marks["loopEnd"] = time.monotonic()

    model.callbacks.register(Progress())

    job.progress("RUNNING", 0.0)
    t1 = time.monotonic()
    common = dict(
        seed=seed,
        prompt=prompt,
        num_inference_steps=steps,
        height=height,
        width=width,
        guidance=guidance,
        scheduler="flow_match_euler_discrete",
    )
    if editing:
        generated = model.generate_image(image_paths=[str(source_image)], **common)
    else:
        generated = model.generate_image(**common)
    image = generated.image
    t2 = time.monotonic()
    job.metrics["inferenceSec"] = round(t2 - t1, 3)
    if "loopStart" in marks and "loopEnd" in marks:
        # mflux materialises weights lazily, so the first use of each component is included in its stage.
        job.metrics["promptEncodeSec"] = round(marks["loopStart"] - t1, 3)
        job.metrics["denoiseSec"] = round(marks["loopEnd"] - marks["loopStart"], 3)
        job.metrics["decodeSec"] = round(t2 - marks["loopEnd"], 3)

    if image.size != (width, height):
        raise rc.RunnerError("OUTPUT_INVALID", f"the model returned {image.size[0]}x{image.size[1]}, expected {width}x{height}")
    extrema = image.convert("L").getextrema()
    job.metrics.update(
        {
            "width": width,
            "height": height,
            "steps": steps,
            "guidance": guidance,
            "seed": seed,
            "quantizationBits": getattr(model, "bits", None),
            "computePrecision": opt.get("computePrecision"),
            "lumaMin": extrema[0],
            "lumaMax": extrema[1],
            "negativePromptIgnored": bool(job.parameters.get("negativePrompt")),
        }
    )
    if extrema[0] == extrema[1]:
        raise rc.RunnerError("OUTPUT_INVALID", "the generated image is a single flat colour")

    tmp = job.out_dir / "image.png.tmp"
    image.convert("RGB").save(tmp, format="PNG")  # plain PIL save: no EXIF/prompt metadata in the artifact
    tmp.replace(job.out_dir / "image.png")
    job.add_artifact("image", "image.png", "image/png")
    job.progress("RUNNING", 1.0)


if __name__ == "__main__":
    rc.main(run)
