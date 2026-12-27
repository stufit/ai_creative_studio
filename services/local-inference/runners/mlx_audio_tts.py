#!/usr/bin/env python3
"""TTS runner: text -> WAV with Qwen3-TTS CustomVoice through mlx-audio (PROTOCOL.md §3).

Input:   parameters.prompt (text to speak), parameters.language (ISO-639-1 such as "ko", or a model language name),
         parameters.voiceProfileId (mapped to a built-in speaker), parameters.seed (optional).
Options: voices {voiceProfileId: speaker}, defaultVoice, languages {code: model language}, defaultLanguage,
         temperature, topK, topP, repetitionPenalty, maxTokens (codec frames, 12.5 per second of audio),
         instruct (ignored by the 0.6B model), minPeakAmplitude, defaultSeed,
         voiceOptions (override options for a selected voice ID).
Output:  audio.wav (role "audio", audio/wav): mono 16-bit PCM at the model sample rate.
"""
from __future__ import annotations

import time
import wave

import _light_common as rc  # must be imported before any model library

# ISO-639-1 -> Qwen3-TTS language names (talker_config.codec_language_id keys). Profile options may extend this.
DEFAULT_LANGUAGES = {
    "ko": "korean",
    "en": "english",
    "ja": "japanese",
    "zh": "chinese",
    "de": "german",
    "fr": "french",
    "es": "spanish",
    "it": "italian",
    "pt": "portuguese",
    "ru": "russian",
}
FRAMES_PER_SEC = 12.5


def resolve_language(job: rc.Job, supported: list[str]) -> str:
    raw = job.parameters.get("language")
    table = {**DEFAULT_LANGUAGES, **(job.options.get("languages") or {})}
    default = str(job.options.get("defaultLanguage", "auto")).lower()
    if not isinstance(raw, str) or not raw.strip():
        return default
    key = raw.strip().lower()
    name = table.get(key) or table.get(key.split("-")[0]) or key
    return name if name in supported else default


def resolve_voice(job: rc.Job, supported: list[str]) -> tuple[str, bool]:
    """Returns (speaker, mapped). Only an omitted voiceProfileId uses the default speaker."""
    voices = job.options.get("voices") or {}
    profile_id = job.parameters.get("voiceProfileId")
    speaker = voices.get(profile_id) if isinstance(profile_id, str) else None
    mapped = speaker is not None
    if profile_id is not None and not mapped:
        raise rc.RunnerError("VOICE_UNAVAILABLE", "the requested voice is not configured for this profile")
    if speaker is None:
        speaker = job.options.get("defaultVoice")
    if not speaker:
        raise rc.RunnerError("RUNNER_FAILED", "profile options define neither a matching voice nor defaultVoice")
    by_lower = {s.lower(): s for s in supported}
    if speaker.lower() not in by_lower:
        raise rc.RunnerError("RUNNER_FAILED", f"speaker '{speaker}' is not built into this model (available: {sorted(by_lower)})")
    return by_lower[speaker.lower()], mapped


def run(job: rc.Job) -> None:
    job.require_capability("TTS")
    model_dir = job.require_model_dir()
    text = job.text_parameter("prompt")
    voice_id = job.parameters.get("voiceProfileId")
    opt = {**job.options, **(job.options.get("voiceOptions") or {}).get(voice_id, {})}
    if opt.get("sentenceEnd") and text[-1] not in ".?!。？！":
        text += "."
    max_tokens = int(opt.get("maxTokens", 1024))

    job.progress("LOADING", 0.0)
    t0 = time.monotonic()
    import mlx.core as mx
    import numpy as np
    from mlx_audio.tts.utils import load_model

    mx.reset_peak_memory()
    model = load_model(str(model_dir))
    if getattr(model, "speech_tokenizer", None) is None or getattr(model, "tokenizer", None) is None:
        # mlx-audio only prints a warning when these fail to load from the pack.
        raise rc.RunnerError("MODEL_NOT_INSTALLED", "the pack's tokenizer or speech tokenizer could not be loaded")
    job.metrics["loadSec"] = round(time.monotonic() - t0, 3)
    job.progress("LOADING", 1.0)

    speaker, mapped = resolve_voice(job, list(model.get_supported_speakers()))
    language = resolve_language(job, list(model.get_supported_languages()))

    # The library exposes no step callback. Count codec frames by wrapping the per-frame sampler; this is only
    # used for progress lines (an estimate from the text length, capped below 1).
    estimated_frames = max(25.0, len(text) * float(opt.get("progressFramesPerChar", 2.5)))
    frames = {"n": 0}
    original_sample = getattr(model, "_sample_token", None)
    if callable(original_sample):

        def counting_sample(*args, **kwargs):
            frames["n"] += 1
            if frames["n"] % 10 == 0:
                job.progress("RUNNING", min(0.95, frames["n"] / estimated_frames))
            return original_sample(*args, **kwargs)

        model._sample_token = counting_sample

    mx.random.seed(job.seed())
    job.progress("RUNNING", 0.0)
    t1 = time.monotonic()
    chunks = []
    token_count = 0
    sample_rate = int(model.sample_rate)
    for result in model.generate(
        text=text,
        voice=speaker,
        lang_code=language,
        instruct=opt.get("instruct"),
        temperature=opt.get("temperature"),
        top_k=opt.get("topK"),
        top_p=opt.get("topP"),
        repetition_penalty=opt.get("repetitionPenalty"),
        max_tokens=max_tokens,
        verbose=False,
        stream=False,
    ):
        chunks.append(np.asarray(result.audio, dtype=np.float32).reshape(-1))
        token_count += int(result.token_count)
        sample_rate = int(result.sample_rate)
    job.metrics["inferenceSec"] = round(time.monotonic() - t1, 3)

    if not chunks:
        raise rc.RunnerError("OUTPUT_INVALID", "the model produced no audio")
    audio = np.concatenate(chunks)
    if opt.get("trimSilence") and len(audio) >= sample_rate // 100:
        # Same 10 ms RMS envelope and boundary padding used for the verified Sohee take.
        block = sample_rate // 100
        frames = audio[:len(audio) // block * block].reshape(-1, block)
        levels = np.sqrt(np.mean(np.square(frames), axis=1))
        active = np.flatnonzero(levels > max(0.005, 0.045 * float(np.max(levels))))
        if len(active):
            lo = max(0, (active[0] - 5) * block)
            hi = min(len(audio), (active[-1] + 10) * block)
            audio = audio[lo:hi].copy()
            fade = min(sample_rate // 200, len(audio) // 2)
            if fade:
                audio[:fade] *= np.linspace(0, 1, fade)
                audio[-fade:] *= np.linspace(1, 0, fade)
    duration = len(audio) / sample_rate
    peak = float(np.max(np.abs(audio))) if len(audio) else 0.0
    rms = float(np.sqrt(np.mean(np.square(audio, dtype=np.float64)))) if len(audio) else 0.0
    job.metrics.update(
        {
            "audioDurationSec": round(duration, 3),
            "sampleRate": sample_rate,
            "codecFrames": token_count,
            "maxTokens": max_tokens,
            "hitMaxTokens": token_count >= max_tokens,
            "peakAmplitude": round(peak, 5),
            "rmsAmplitude": round(rms, 5),
            "realTimeFactor": round(job.metrics["inferenceSec"] / duration, 4) if duration > 0 else None,
            "speaker": speaker,
            "voiceMapped": mapped,
            "language": language,
        }
    )
    if voice_id == "sohee" and token_count >= max_tokens:
        raise rc.RunnerError("OUTPUT_INVALID", "the selected voice reached its codec frame limit")
    if duration <= 0 or not np.isfinite(audio).all():
        raise rc.RunnerError("OUTPUT_INVALID", "the generated audio is empty or not finite")
    if peak < float(opt.get("minPeakAmplitude", 0.01)):
        raise rc.RunnerError("OUTPUT_INVALID", f"the generated audio is silent (peak amplitude {peak:.5f})")

    pcm = (np.clip(audio, -1.0, 1.0) * 32767.0).astype("<i2")
    tmp = job.out_dir / "audio.wav.tmp"
    with wave.open(str(tmp), "wb") as wav:
        wav.setnchannels(1)
        wav.setsampwidth(2)
        wav.setframerate(sample_rate)
        wav.writeframes(pcm.tobytes())
    tmp.replace(job.out_dir / "audio.wav")
    job.add_artifact("audio", "audio.wav", "audio/wav")
    job.progress("RUNNING", 1.0)


if __name__ == "__main__":
    rc.main(run)
