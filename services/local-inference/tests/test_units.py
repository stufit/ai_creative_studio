"""Pure functions: canonical JSON, output tuples, content sniffing, profile parsing, the mock runner standalone."""
from __future__ import annotations

import json
import subprocess
import sys
import wave
from pathlib import Path

import pytest

from acs_worker.config import SERVICE_DIR
from acs_worker.outputs import OutputInvalid, RunnerResult, parse_runner_error, read_runner_result, sniff_content_type, stage_outputs
from acs_worker.profiles import ProfileError, ProfileRegistry, parse_profile
from acs_worker.validation import canonical_json, is_safe_id, output_matches, request_sha256

from conftest import EXTRA_PROFILES, SCHEMA, assert_schema, job_request


# --- canonical request ------------------------------------------------------------------------------------------
def test_canonical_json():
    assert canonical_json({"b": 1, "a": {"d": [3, 2.0, 1.5], "c": "한글"}}) == '{"a":{"c":"한글","d":[3,2,1.5]},"b":1}'.encode("utf-8")
    assert request_sha256({"a": 1, "b": 24}) == request_sha256({"b": 24.0, "a": 1})
    assert request_sha256({"a": 1}) != request_sha256({"a": 2})
    assert request_sha256({"a": True}) != request_sha256({"a": 1})


@pytest.mark.parametrize("value, ok", [("abc", True), ("A-b_9", True), ("wj_0af3", True), ("", False), ("a.b", False), ("a/b", False), ("..", False), ("a b", False), ("a\n", False), ("é", False), (None, False), (12, False), ("x" * 201, False)])
def test_safe_id(value, ok):
    assert is_safe_id(value) is ok


def test_job_request_fixture_matches_schema():
    assert_schema("jobRequest", job_request())
    assert set(SCHEMA["$defs"]) >= {"worker", "resources", "jobRequest", "jobStatus"}


# --- output tuples ----------------------------------------------------------------------------------------------
VIDEO = {"width": 480, "height": 848, "fps": 24, "minDurationMs": 1000, "maxDurationMs": 5000}
IMAGE = {"width": 1024, "height": 1024, "fps": None, "minDurationMs": None, "maxDurationMs": None}


@pytest.mark.parametrize(
    "tuple_, output, expected",
    [
        (VIDEO, {"width": 480, "height": 848, "fps": 24, "durationMs": 3000}, True),
        (VIDEO, {"width": 480, "height": 848, "fps": 24.0, "durationMs": 1000}, True),
        (VIDEO, {"width": 480, "height": 848, "fps": 24, "durationMs": 5000}, True),
        (VIDEO, {"width": 480, "height": 848, "fps": 24, "durationMs": 5001}, False),
        (VIDEO, {"width": 480, "height": 848, "fps": 24, "durationMs": 999}, False),
        (VIDEO, {"width": 848, "height": 480, "fps": 24, "durationMs": 3000}, False),
        (VIDEO, {"width": 480, "height": 848, "fps": 23.976, "durationMs": 3000}, False),
        (VIDEO, {"width": 480, "height": 848, "fps": 24}, False),
        (VIDEO, {}, False),
        (IMAGE, {"width": 1024, "height": 1024}, True),
        (IMAGE, {"width": 1024, "height": 1024, "fps": 24}, False),
        (IMAGE, {"width": 1024, "height": 1024, "durationMs": 1}, False),
        (IMAGE, {"width": 1024}, False),
        ({"minDurationMs": 500, "maxDurationMs": None}, {"durationMs": 999999}, True),
        ({"minDurationMs": 500, "maxDurationMs": None}, {"durationMs": 499}, False),
        ({"minDurationMs": None, "maxDurationMs": 30000}, {"durationMs": 30000}, True),
    ],
)
def test_output_matches(tuple_, output, expected):
    assert output_matches(tuple_, output) is expected


# --- content sniffing -------------------------------------------------------------------------------------------
def test_sniff_content_type(tmp_path):
    def write(name: str, data: bytes) -> Path:
        path = tmp_path / name
        path.write_bytes(data)
        return path

    assert sniff_content_type(write("a", b"\x89PNG\r\n\x1a\n" + b"\x00" * 20)) == "image/png"
    assert sniff_content_type(write("b", b"RIFF\x24\x00\x00\x00WAVEfmt ")) == "audio/wav"
    assert sniff_content_type(write("c", b"\x00\x00\x00\x20ftypisom\x00\x00\x02\x00")) == "video/mp4"
    assert sniff_content_type(write("d", '{"text": "한글"}'.encode())) == "application/json"
    assert sniff_content_type(write("e", b"[1, 2, 3]")) == "application/json"
    # The extension and the declared type mean nothing; only the bytes count.
    assert sniff_content_type(write("f.png", b"<html>not a png</html>")) is None
    assert sniff_content_type(write("g.mp4", b"RIFF\x24\x00\x00\x00AVI LIST")) is None
    assert sniff_content_type(write("h.json", b"{broken")) is None
    assert sniff_content_type(write("i.json", b"\xff\xfe{}")) is None
    assert sniff_content_type(write("j", b"")) is None
    assert sniff_content_type(tmp_path / "missing") is None


def test_runner_result_parsing(tmp_path):
    assert read_runner_result(tmp_path) is None
    (tmp_path / "runner-result.json").write_text("{nope")
    with pytest.raises(OutputInvalid):
        read_runner_result(tmp_path)
    (tmp_path / "runner-result.json").write_text(json.dumps({"artifacts": "x"}))
    with pytest.raises(OutputInvalid):
        read_runner_result(tmp_path)
    (tmp_path / "runner-result.json").write_text(json.dumps({"artifacts": [], "metrics": None, "error": {"code": "GPU_OOM", "retryable": False, "message": "boom"}}))
    result = read_runner_result(tmp_path)
    assert result.error == {"code": "GPU_OOM", "retryable": False, "message": "boom"} and result.metrics == {}

    assert parse_runner_error(None) is None
    assert parse_runner_error({"code": "lower case", "message": "x"}) is None
    assert parse_runner_error({"code": "X", "retryable": "yes", "message": ""}) == {"code": "X", "retryable": False, "message": "X"}
    assert len(parse_runner_error({"code": "X", "retryable": True, "message": "m" * 5000})["message"]) == 2000


def test_stage_outputs_rejects_files_outside_out_dir(tmp_path):
    out_dir, incoming = tmp_path / "job" / "out", tmp_path / "artifacts" / ".incoming"
    out_dir.mkdir(parents=True)
    (tmp_path / "job" / "secret.json").write_text("{}")
    (out_dir / "ok.json").write_text("{}")
    (out_dir / "link.json").symlink_to(tmp_path / "job" / "secret.json")
    (out_dir / "dir.json").mkdir()

    def stage(file: str, role: str = "json", content_type: str = "application/json"):
        result = RunnerResult(artifacts=[{"role": role, "file": file, "contentType": content_type}], metrics={}, error=None)
        return stage_outputs(out_dir=out_dir, result=result, incoming_dir=incoming, worker_job_id="wj_1", ffprobe=None)

    for bad in ("../secret.json", str(tmp_path / "job" / "secret.json"), "link.json", "dir.json", "missing.json", "", "a\x00b", "ok.json/../../secret.json"):
        with pytest.raises(OutputInvalid):
            stage(bad)
    for role in ("", "a/b", "..", "a.b", "x" * 65, None):
        with pytest.raises(OutputInvalid):
            stage("ok.json", role=role)
    for content_type in ("text/html", "image/jpeg", None, "application/json; charset=utf-8"):
        with pytest.raises(OutputInvalid):
            stage("ok.json", content_type=content_type)
    assert not incoming.exists() or not list(incoming.iterdir())

    staged, artifacts = stage("ok.json")
    assert staged == incoming / "wj_1" and (staged / "json.json").read_text() == "{}"
    assert artifacts == [{"role": "json", "objectKey": "jobs/wj_1/json.json", "sha256": "44136fa355b3678a1146ad16f7e8649e94fb4fc21fe77e8310c060f61caaff8a", "contentType": "application/json", "bytes": 2}]
    assert not (out_dir / "ok.json").exists()  # moved, not copied


# --- profiles ---------------------------------------------------------------------------------------------------
def valid_profile(**overrides) -> dict:
    profile = {
        "profileKey": "ltx25.mlx.q4",
        "profileRevision": "2026-12-12.1",
        "executionBackend": "MLX_NATIVE",
        "capabilities": ["TEXT_TO_VIDEO", "IMAGE_TO_VIDEO"],
        "inputRoles": {"TEXT_TO_VIDEO": [], "IMAGE_TO_VIDEO": ["keyframe"]},
        "supportedOutputs": [{"width": 480, "height": 848, "fps": 24, "minDurationMs": 1000, "maxDurationMs": 5000}],
        "venv": "ltx-mlx",
        "runner": "ltx_mlx.py",
        "modelDir": "dgrauet/ltx-2.5-mlx-q4",
        "source": {"repo": "https://github.com/...", "commit": "<sha>", "packages": {"mlx": "x.y.z"}},
        "options": {},
        "timeoutSec": 3600,
        "enabled": True,
        "smokeStatus": "NOT_RUN",
    }
    profile.update(overrides)
    return profile


def test_protocol_example_profile_parses():
    profile = parse_profile(valid_profile())
    assert profile.key == "ltx25.mlx.q4" and profile.uses_gpu is True and profile.timeout_sec == 3600
    model = profile.to_model()
    assert model["supportedOutputs"] == [{"width": 480, "height": 848, "fps": 24, "minDurationMs": 1000, "maxDurationMs": 5000}]
    assert model["modelDigest"] is None and "venv" not in model and "options" not in model


@pytest.mark.parametrize(
    "overrides",
    [
        {"profileKey": ""},
        {"executionBackend": "CLOUD"},
        {"capabilities": []},
        {"venv": "../../usr"},
        {"venv": None},  # only MOCK may run on the worker's interpreter
        {"modelDir": None},
        {"runner": "../evil.py"},
        {"runner": "runner.sh"},
        {"runner": "sub/dir.py"},
        {"timeoutSec": 0},
        {"smokeStatus": "MAYBE"},
        {"supportedOutputs": [{"width": -1}]},
        {"inputRoles": {"TEXT_TO_VIDEO": "keyframe"}},
        {"options": []},
        {"enabled": "yes"},
    ],
)
def test_malformed_profile_is_rejected(overrides):
    with pytest.raises(ProfileError):
        parse_profile(valid_profile(**overrides))


def test_uses_gpu_false_is_for_mock_only():
    assert parse_profile(valid_profile(usesGpu=False)).uses_gpu is True
    mock = parse_profile(valid_profile(executionBackend="MOCK", usesGpu=False, venv=None, modelDir=None))
    assert mock.uses_gpu is False


def test_registry_skips_broken_files_and_duplicates(env):
    (env.profiles_dir / "broken.json").write_text("{not json")
    (env.profiles_dir / "no-list.json").write_text(json.dumps({"profiles": {}}))
    (env.profiles_dir / "zz-duplicate.json").write_text(json.dumps({"profiles": [EXTRA_PROFILES["profiles"][0], valid_profile(runner="../x.py")]}))
    registry = ProfileRegistry(env.settings())
    assert "mock.timeout" in registry.profiles and "ltx25.mlx.q4" not in registry.profiles
    assert len(registry.problems) == 4
    assert registry.missing(registry.profiles["missing.mlx"]) == ["venv", "modelDir"]
    assert registry.get_installed("missing.mlx") is None and registry.get_installed("fake.mlx") is not None


def test_shipped_profile_files_parse():
    """Every profiles.d/*.json in the repository (also the ones owned by the model runners) must load."""
    for path in sorted((SERVICE_DIR / "profiles.d").glob("*.json")):
        for raw in json.loads(path.read_text())["profiles"]:
            profile = parse_profile(raw, path.name)
            assert profile.key and profile.capabilities


# --- mock runner, standalone (PROTOCOL.md §3: runnable without the worker) ----------------------------------------
def run_mock(tmp_path: Path, capability: str, output: dict, prompt: str = "standalone", options: dict | None = None):
    out_dir = tmp_path / "out"
    job = {"profileKey": "mock", "capability": capability, "modelDir": None, "parameters": {"prompt": prompt, "seed": 5}, "output": output, "inputs": [], "outDir": str(out_dir), "options": {"allowPromptDirectives": True} if options is None else options}
    (tmp_path / "input.json").write_text(json.dumps(job))
    process = subprocess.run([sys.executable, str(SERVICE_DIR / "runners" / "mock_runner.py"), "--job", str(tmp_path / "input.json")], capture_output=True, text=True, timeout=60)
    result_path = out_dir / "runner-result.json"
    return process, json.loads(result_path.read_text()) if result_path.exists() else None, out_dir


@pytest.mark.parametrize(
    "capability, output, file, content_type",
    [
        ("TEXT_TO_VIDEO", {"width": 320, "height": 240, "fps": 24, "durationMs": 1000}, "video.mp4", "video/mp4"),
        ("IMAGE_GENERATE", {"width": 64, "height": 48}, "image.png", "image/png"),
        ("TTS", {"durationMs": 500}, "audio.wav", "audio/wav"),
        ("SCRIPT", {}, "result.json", "application/json"),
    ],
)
def test_mock_runner_standalone(tmp_path, capability, output, file, content_type):
    process, result, out_dir = run_mock(tmp_path, capability, output)
    assert process.returncode == 0, process.stderr
    events = [json.loads(line) for line in process.stdout.splitlines()]  # stdout carries protocol lines only
    assert all(set(e) == {"event", "stage", "progress"} and e["event"] == "progress" and 0 <= e["progress"] <= 1 for e in events)
    assert [e["stage"] for e in events][0] == "LOADING" and events[-1] == {"event": "progress", "stage": "RUNNING", "progress": 1.0}
    assert result["error"] is None and set(result) == {"artifacts", "metrics", "error"}
    assert result["artifacts"] == [{"role": result["artifacts"][0]["role"], "file": file, "contentType": content_type}]
    assert sniff_content_type(out_dir / file) == content_type
    if content_type == "audio/wav":
        with wave.open(str(out_dir / file)) as audio:
            assert audio.getnframes() == 12000


def test_mock_runner_injected_failure_and_directive_gate(tmp_path):
    process, result, _ = run_mock(tmp_path, "SCRIPT", {}, prompt="x [[mock: fail=GPU_OOM exitCode=9]]")
    assert process.returncode == 9
    assert result == {"artifacts": [], "metrics": result["metrics"], "error": {"code": "GPU_OOM", "retryable": False, "message": "mock runner: injected GPU_OOM"}}
    # Without the profile option the prompt has no power over the runner.
    process, result, _ = run_mock(tmp_path, "SCRIPT", {}, prompt="x [[mock: fail=GPU_OOM]]", options={})
    assert process.returncode == 0 and result["error"] is None


def test_mock_runner_exits_143_on_sigterm(tmp_path):
    import signal
    import time

    out_dir = tmp_path / "out"
    job = {"profileKey": "mock", "capability": "SCRIPT", "modelDir": None, "parameters": {"prompt": "x"}, "output": {}, "inputs": [], "outDir": str(out_dir), "options": {"delaySec": 60, "steps": 600}}
    (tmp_path / "input.json").write_text(json.dumps(job))
    process = subprocess.Popen([sys.executable, str(SERVICE_DIR / "runners" / "mock_runner.py"), "--job", str(tmp_path / "input.json")], stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
    assert json.loads(process.stdout.readline())["stage"] == "LOADING"
    time.sleep(0.3)
    process.send_signal(signal.SIGTERM)
    assert process.wait(timeout=10) == 143
    result = json.loads((out_dir / "runner-result.json").read_text())
    assert result["artifacts"] == [] and result["error"]["code"] == "CANCELLED"


def test_customvoice_uses_default_only_when_voice_is_omitted():
    # The runner disables networking and redirects standard output at import time.
    script = """
from types import SimpleNamespace
from mlx_audio_tts import resolve_voice
from _light_common import RunnerError

job = SimpleNamespace(options={"voices": {"sohee": "sohee"}, "defaultVoice": "ryan"}, parameters={})
assert resolve_voice(job, ["sohee", "ryan"]) == ("ryan", False)
job.parameters["voiceProfileId"] = "sohee"
assert resolve_voice(job, ["sohee", "ryan"]) == ("sohee", True)
job.parameters["voiceProfileId"] = "removed-voice"
try:
    resolve_voice(job, ["sohee", "ryan"])
except RunnerError as error:
    assert error.code == "VOICE_UNAVAILABLE"
else:
    raise AssertionError("a selected voice must never fall back to the default")
"""
    subprocess.run([sys.executable, "-c", script], cwd=SERVICE_DIR / "runners", check=True)
