#!/usr/bin/env python3
"""STT runner: audio -> transcript JSON with mlx-whisper (PROTOCOL.md §3).

Input:   inputs[role=audio] (any container ffmpeg can decode), parameters.language (optional ISO-639-1, e.g. "ko";
         omitted or "auto" = Whisper language detection).
Options: wordTimestamps, conditionOnPreviousText, temperature (number or list), noSpeechThreshold,
         compressionRatioThreshold, logprobThreshold, hallucinationSilenceThreshold, initialPrompt, fp16.
Output:  transcript.json (role "json", application/json) =
         {"text", "language", "durationSec", "segments": [{"id", "start", "end", "text", "words"?: [{"word", "start", "end", "probability"}]}]}.
         Times are seconds from the start of the input.
"""
from __future__ import annotations

import time

import _light_common as rc  # must be imported before any model library


def run(job: rc.Job) -> None:
    job.require_capability("STT")
    model_dir = job.require_model_dir()
    audio_path = job.input_path("audio")
    opt = job.options
    rc.ensure_tool_on_path("ffmpeg")  # mlx-whisper decodes through the ffmpeg CLI

    language = job.parameters.get("language")
    if not isinstance(language, str) or language.strip().lower() in ("", "auto"):
        language = None
    else:
        language = language.strip().lower().split("-")[0]  # "ko-KR" -> "ko"

    job.progress("LOADING", 0.0)
    t0 = time.monotonic()
    import mlx.core as mx
    import mlx_whisper
    from mlx_whisper.audio import SAMPLE_RATE, load_audio
    from mlx_whisper.tokenizer import LANGUAGES
    from mlx_whisper.transcribe import ModelHolder

    if language is not None and language not in LANGUAGES:
        raise rc.RunnerError("INVALID_REQUEST", f"language '{language}' is not a Whisper language code")

    mx.reset_peak_memory()
    fp16 = bool(opt.get("fp16", True))
    # Same cache transcribe() uses, so the weights are loaded once and loadSec is measured separately.
    ModelHolder.get_model(str(model_dir), mx.float16 if fp16 else mx.float32)
    audio = load_audio(str(audio_path))
    duration = len(audio) / SAMPLE_RATE
    job.metrics["loadSec"] = round(time.monotonic() - t0, 3)
    job.progress("LOADING", 1.0)
    if duration <= 0:
        raise rc.RunnerError("INVALID_ASSET", "the audio input contains no samples")

    temperature = opt.get("temperature", [0.0, 0.2, 0.4, 0.6, 0.8, 1.0])
    temperature = tuple(temperature) if isinstance(temperature, list) else float(temperature)
    word_timestamps = bool(opt.get("wordTimestamps", False))

    job.progress("RUNNING", 0.0)
    t1 = time.monotonic()
    result = mlx_whisper.transcribe(
        audio,
        path_or_hf_repo=str(model_dir),
        verbose=None,
        language=language,
        task="transcribe",
        fp16=fp16,
        temperature=temperature,
        word_timestamps=word_timestamps,
        condition_on_previous_text=bool(opt.get("conditionOnPreviousText", True)),
        no_speech_threshold=opt.get("noSpeechThreshold", 0.6),
        compression_ratio_threshold=opt.get("compressionRatioThreshold", 2.4),
        logprob_threshold=opt.get("logprobThreshold", -1.0),
        hallucination_silence_threshold=opt.get("hallucinationSilenceThreshold"),
        initial_prompt=opt.get("initialPrompt"),
    )
    job.metrics["inferenceSec"] = round(time.monotonic() - t1, 3)

    segments = []
    for seg in result.get("segments", []):
        item = {
            "id": int(seg["id"]),
            "start": round(float(seg["start"]), 3),
            "end": round(float(seg["end"]), 3),
            "text": seg["text"].strip(),
        }
        if word_timestamps:
            item["words"] = [
                {
                    "word": w["word"],
                    "start": round(float(w["start"]), 3),
                    "end": round(float(w["end"]), 3),
                    "probability": round(float(w["probability"]), 4),
                }
                for w in seg.get("words", [])
            ]
        segments.append(item)

    payload = {
        "text": result.get("text", "").strip(),
        "language": result.get("language"),
        "durationSec": round(duration, 3),
        "segments": segments,
    }
    job.metrics.update(
        {
            "audioDurationSec": round(duration, 3),
            "segmentCount": len(segments),
            "detectedLanguage": result.get("language"),
            "languageForced": language is not None,
            "realTimeFactor": round(job.metrics["inferenceSec"] / duration, 4),
        }
    )
    rc.write_json_artifact(job, "transcript.json", payload)
    job.add_artifact("json", "transcript.json", "application/json")
    job.progress("RUNNING", 1.0)


if __name__ == "__main__":
    rc.main(run)
