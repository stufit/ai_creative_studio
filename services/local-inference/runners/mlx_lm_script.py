#!/usr/bin/env python3
"""SCRIPT runner: text -> JSON with an MLX chat model through mlx-lm (PROTOCOL.md §3).

Input:   parameters.prompt (user message), parameters.seed (optional).
Options: maxTokens, temperature, topP, topK, minP, repetitionPenalty, presencePenalty, enableThinking,
         systemPrompt, defaultSeed, progressEveryTokens. All fixed per profile.
Output:  script.json (role "json", application/json) = {"text": <raw model output>, "json": <parsed object or null>}.
"""
from __future__ import annotations

import json
import re
import time

import _light_common as rc  # must be imported before any model library

_FENCE = re.compile(r"```(?:json|JSON)?\s*\n?(.*?)```", re.DOTALL)
_THINK = re.compile(r"<think>.*?</think>", re.DOTALL)


def extract_json(text: str):
    """Best-effort extraction of one JSON object or array from model output. Returns None when nothing parses."""
    body = _THINK.sub("", text).strip()
    candidates = [body]
    candidates += [m.strip() for m in _FENCE.findall(body)]
    decoder = json.JSONDecoder()
    for candidate in candidates:
        try:
            return json.loads(candidate)
        except ValueError:
            pass
    # First position where a JSON object/array decodes, ignoring text around it.
    for match in re.finditer(r"[{\[]", body):
        try:
            value, _end = decoder.raw_decode(body[match.start():])
        except ValueError:
            continue
        if isinstance(value, (dict, list)):
            return value
    return None


def run(job: rc.Job) -> None:
    job.require_capability("SCRIPT")
    model_dir = job.require_model_dir()
    prompt = job.text_parameter("prompt")
    opt = job.options
    max_tokens = int(opt.get("maxTokens", 2048))

    job.progress("LOADING", 0.0)
    t0 = time.monotonic()
    import mlx.core as mx
    from mlx_lm import load, stream_generate
    from mlx_lm.sample_utils import make_logits_processors, make_sampler

    mx.reset_peak_memory()
    model, tokenizer = load(str(model_dir))
    job.metrics["loadSec"] = round(time.monotonic() - t0, 3)
    job.progress("LOADING", 1.0)

    messages = []
    if opt.get("systemPrompt"):
        messages.append({"role": "system", "content": str(opt["systemPrompt"])})
    messages.append({"role": "user", "content": prompt})
    prompt_tokens = tokenizer.apply_chat_template(
        messages,
        add_generation_prompt=True,
        enable_thinking=bool(opt.get("enableThinking", False)),
    )

    mx.random.seed(job.seed())
    sampler = make_sampler(
        temp=float(opt.get("temperature", 0.7)),
        top_p=float(opt.get("topP", 0.0)),
        min_p=float(opt.get("minP", 0.0)),
        top_k=int(opt.get("topK", 0)),
    )
    logits_processors = make_logits_processors(
        repetition_penalty=opt.get("repetitionPenalty"),
        presence_penalty=opt.get("presencePenalty"),
    )

    job.progress("RUNNING", 0.0)
    t1 = time.monotonic()
    every = max(1, int(opt.get("progressEveryTokens", 16)))
    pieces: list[str] = []
    last = None
    for response in stream_generate(
        model,
        tokenizer,
        prompt_tokens,
        max_tokens=max_tokens,
        sampler=sampler,
        logits_processors=logits_processors,
    ):
        pieces.append(response.text)
        last = response
        if response.generation_tokens % every == 0:
            # The length of the answer is unknown; progress is the share of the token budget used, capped below 1.
            job.progress("RUNNING", min(0.99, response.generation_tokens / max_tokens))
    job.metrics["inferenceSec"] = round(time.monotonic() - t1, 3)

    text = "".join(pieces)
    parsed = extract_json(text)
    if last is not None:
        job.metrics.update(
            {
                "promptTokens": last.prompt_tokens,
                "generationTokens": last.generation_tokens,
                "promptTps": round(last.prompt_tps, 2),
                "generationTps": round(last.generation_tps, 2),
                "finishReason": last.finish_reason,
            }
        )
    job.metrics["jsonParsed"] = parsed is not None
    job.metrics["maxTokens"] = max_tokens
    if not text.strip():
        raise rc.RunnerError("OUTPUT_INVALID", "the model returned an empty response")

    rc.write_json_artifact(job, "script.json", {"text": text, "json": parsed})
    job.add_artifact("json", "script.json", "application/json")
    job.progress("RUNNING", 1.0)


if __name__ == "__main__":
    rc.main(run)
