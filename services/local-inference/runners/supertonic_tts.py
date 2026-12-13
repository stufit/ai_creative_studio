#!/usr/bin/env python3
"""TTS runner: text -> WAV with Supertonic 3 (ONNX on CPU, `supertonic` SDK) (PROTOCOL.md §3).

Input:   parameters.prompt (text to speak), parameters.language (ISO-639-1, default from options),
         parameters.voiceProfileId (one of options.voices), parameters.seed (optional).
Options: voices [allowed built-in voice style names], defaultVoice, defaultLanguage, speed (the engine's own duration
         control: 1.0 = model default pace), totalSteps, trimSilence {threshold, padBeforeMs, padAfterMs, maxPauseMs},
         defaultSeed. maxPauseMs shortens every silent gap inside the line (breath, comma) to at most that length.
Output:  audio.wav (role "audio", audio/wav): mono 16-bit PCM at the model sample rate. Leading and trailing silence
         is trimmed (keeping the configured padding) so the editor can place the line on the beat grid.

The model samples its initial latent from numpy's global generator; it is seeded per job, so the same seed, text,
voice and options give the same take.
"""
from __future__ import annotations

import time
import wave

import _light_common as rc  # must be imported before any model library


def trim(audio, sample_rate: int, cfg: dict):
    """Cut leading/trailing silence: 10 ms moving average of |x| against a threshold, then pad."""
    import numpy as np

    threshold = float(cfg.get("threshold", 0.004))
    window = max(1, int(sample_rate * 0.01))
    env = np.convolve(np.abs(audio), np.ones(window) / window, "same")
    voiced = np.nonzero(env > threshold)[0]
    if voiced.size == 0:
        raise rc.RunnerError("OUTPUT_INVALID", "the synthesized audio is silent")
    start = max(0, int(voiced[0]) - int(sample_rate * float(cfg.get("padBeforeMs", 60)) / 1000))
    end = min(audio.size, int(voiced[-1]) + int(sample_rate * float(cfg.get("padAfterMs", 120)) / 1000))
    return audio[start:end], start


def tighten_pauses(audio, sample_rate: int, cfg: dict):
    """Shorten silent gaps inside the line to `maxPauseMs` (10 ms fades at each cut). Returns (audio, removed samples)."""
    import numpy as np

    limit = cfg.get("maxPauseMs")
    if limit is None:
        return audio, 0
    keep = int(sample_rate * float(limit) / 1000)
    threshold = float(cfg.get("threshold", 0.004))
    window = max(1, int(sample_rate * 0.01))
    env = np.convolve(np.abs(audio), np.ones(window) / window, "same")
    quiet = env <= threshold
    voiced = np.nonzero(~quiet)[0]
    if voiced.size == 0:
        return audio, 0
    first, last = int(voiced[0]), int(voiced[-1])
    fade = min(window, keep // 2)
    audio = audio.copy()
    pieces, cursor, removed, i = [], 0, 0, first
    while i < last:
        if not quiet[i]:
            i += 1
            continue
        j = i
        while j < last and quiet[j]:
            j += 1
        if j - i > keep:
            cut_from, cut_to = i + keep // 2, j - (keep - keep // 2)
            if fade:
                audio[cut_from - fade:cut_from] *= np.linspace(1.0, 0.0, fade, dtype=audio.dtype)
                audio[cut_to:cut_to + fade] *= np.linspace(0.0, 1.0, fade, dtype=audio.dtype)
            pieces.append(audio[cursor:cut_from])
            cursor = cut_to
            removed += cut_to - cut_from
        i = j
    pieces.append(audio[cursor:])
    return np.concatenate(pieces), removed


def run(job: rc.Job) -> None:
    job.require_capability("TTS")
    model_dir = job.require_model_dir()
    text = job.text_parameter("prompt")
    opt = job.options
    voices = [str(v) for v in (opt.get("voices") or [])]
    voice = job.parameters.get("voiceProfileId") or opt.get("defaultVoice")
    if not isinstance(voice, str) or (voices and voice not in voices):
        raise rc.RunnerError("INVALID_REQUEST", f"voiceProfileId must be one of {voices}")
    language = str(job.parameters.get("language") or opt.get("defaultLanguage", "ko")).lower()[:2]
    speed = float(opt.get("speed", 1.05))
    steps = int(opt.get("totalSteps", 8))
    seed = job.seed()

    job.progress("LOADING", 0.0)
    t0 = time.monotonic()
    import numpy as np
    from supertonic import TTS

    tts = TTS(model="supertonic-3", model_dir=str(model_dir), auto_download=False)
    style = tts.get_voice_style(voice)
    job.metrics["loadSec"] = round(time.monotonic() - t0, 3)
    job.progress("LOADING", 1.0)

    job.progress("RUNNING", 0.0)
    t1 = time.monotonic()
    np.random.seed(seed % (2**32))
    wav, _ = tts.synthesize(text, voice_style=style, lang=language, speed=speed, total_steps=steps)
    audio = np.asarray(wav, dtype=np.float32).reshape(-1)
    sample_rate = int(tts.sample_rate)
    job.metrics["inferenceSec"] = round(time.monotonic() - t1, 3)

    raw_sec = audio.size / sample_rate
    if opt.get("trimSilence") is not None:
        audio, lead = trim(audio, sample_rate, opt["trimSilence"] or {})
        job.metrics["trimmedLeadMs"] = round(lead / sample_rate * 1000, 1)
        audio, removed = tighten_pauses(audio, sample_rate, opt["trimSilence"] or {})
        job.metrics["removedPauseMs"] = round(removed / sample_rate * 1000, 1)
    peak = float(np.abs(audio).max()) if audio.size else 0.0
    if peak < float(opt.get("minPeakAmplitude", 0.01)):
        raise rc.RunnerError("OUTPUT_INVALID", f"the synthesized audio is too quiet (peak {peak:.5f})")
    duration = audio.size / sample_rate
    job.metrics.update({
        "sampleRate": sample_rate, "voice": voice, "language": language, "speed": speed, "totalSteps": steps, "seed": seed,
        "rawDurationSec": round(raw_sec, 3), "durationSec": round(duration, 3), "peak": round(peak, 4),
        "realTimeFactor": round(job.metrics["inferenceSec"] / raw_sec, 4) if raw_sec > 0 else None,
    })

    tmp = job.out_dir / "audio.wav.tmp"
    with wave.open(str(tmp), "wb") as out:
        out.setnchannels(1)
        out.setsampwidth(2)
        out.setframerate(sample_rate)
        out.writeframes((np.clip(audio, -1.0, 1.0) * 32767).astype(np.int16).tobytes())
    tmp.replace(job.out_dir / "audio.wav")
    job.add_artifact("audio", "audio.wav", "audio/wav")
    job.progress("RUNNING", 1.0)


if __name__ == "__main__":
    rc.main(run)
