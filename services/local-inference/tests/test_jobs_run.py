"""Scheduler: execution, progress, outputs, failure, timeout, cancel, FIFO, GPU lock."""
from __future__ import annotations

import hashlib
import json
import sqlite3
import stat
import subprocess
import time
import wave
from pathlib import Path

import pytest

from acs_worker import host

from conftest import assert_error, assert_schema, slow, video_request

METRIC_KEYS = {"queuedAt", "startedAt", "finishedAt", "loadSec", "inferenceSec", "maxRssBytes", "mlxPeakBytes", "swapStartBytes", "swapMaxBytes", "memoryPressureMax", "runner"}


def runner_processes(client, job_id: str) -> list[str]:
    job_dir = str(client.settings.cache_jobs_dir / job_id)
    out = subprocess.run(["/bin/ps", "-axo", "pid=,command="], capture_output=True, text=True).stdout
    return [line for line in out.splitlines() if job_dir in line]


def wait_gone(client, job_id: str, timeout: float = 5.0) -> None:
    deadline = time.monotonic() + timeout
    while runner_processes(client, job_id):
        assert time.monotonic() < deadline, runner_processes(client, job_id)
        time.sleep(0.05)


def check_artifact(client, job: dict, role: str, content_type: str, extension: str) -> Path:
    assert job["status"] == "SUCCEEDED" and job["progress"] == 1 and job["error"] is None
    assert len(job["artifacts"]) == 1
    artifact = job["artifacts"][0]
    assert artifact["role"] == role and artifact["contentType"] == content_type
    assert artifact["objectKey"] == f"jobs/{job['workerJobId']}/{role}.{extension}"
    path = client.artifact_path(artifact)
    data = path.read_bytes()
    assert artifact["bytes"] == len(data) > 0
    assert artifact["sha256"] == hashlib.sha256(data).hexdigest()
    assert stat.S_IMODE(path.stat().st_mode) == 0o444  # immutable output
    assert sorted(p.name for p in path.parent.iterdir()) == [path.name]
    # Nothing is left where a partial file could be picked up.
    assert not list(client.settings.incoming_dir.glob("*"))
    assert not (client.settings.cache_jobs_dir / job["workerJobId"] / "out").exists()
    return path


# --- success for every output type ----------------------------------------------------------------------------
def test_video_job(client):
    job_id = client.accept(**video_request(output={"width": 480, "height": 848, "fps": 24, "durationMs": 2000}))
    final = client.wait(job_id, ("SUCCEEDED",))[-1]
    path = check_artifact(client, final, "video", "video/mp4", "mp4")
    probe = json.loads(subprocess.run([client.settings.ffprobe, "-v", "error", "-print_format", "json", "-show_streams", "-show_format", str(path)], capture_output=True, text=True, check=True).stdout)
    stream = probe["streams"][0]
    assert (stream["codec_type"], stream["width"], stream["height"], stream["r_frame_rate"]) == ("video", 480, 848, "24/1")
    assert abs(float(probe["format"]["duration"]) - 2.0) < 0.1


def test_image_job(client):
    job_id = client.accept(profileKey="mock.image", capability="IMAGE_GENERATE", requiredCapabilities=["IMAGE_GENERATE"], output={"width": 768, "height": 1344})
    path = check_artifact(client, client.wait(job_id, ("SUCCEEDED",))[-1], "image", "image/png", "png")
    data = path.read_bytes()
    assert data[:8] == b"\x89PNG\r\n\x1a\n"
    assert (int.from_bytes(data[16:20], "big"), int.from_bytes(data[20:24], "big")) == (768, 1344)
    probe = subprocess.run([client.settings.ffprobe, "-v", "error", "-show_entries", "stream=width,height", "-of", "csv=p=0", str(path)], capture_output=True, text=True)
    assert probe.stdout.strip() == "768,1344"  # a decoder agrees it is a real PNG


def test_tts_job(client):
    job_id = client.accept(profileKey="mock.tts", capability="TTS", requiredCapabilities=["TTS"], output={"durationMs": 1500}, parameters={"prompt": "안녕하세요", "language": "ko", "voiceProfileId": "voice-1"})
    path = check_artifact(client, client.wait(job_id, ("SUCCEEDED",))[-1], "audio", "audio/wav", "wav")
    with wave.open(str(path)) as audio:
        assert audio.getnframes() / audio.getframerate() == pytest.approx(1.5, abs=0.01)


def test_script_job_keeps_unicode(client):
    job_id = client.accept(parameters={"prompt": "고양이가 춤추는 광고 🐈", "language": "ko", "seed": 3})
    path = check_artifact(client, client.wait(job_id, ("SUCCEEDED",))[-1], "json", "application/json", "json")
    payload = json.loads(path.read_text(encoding="utf-8"))
    assert payload["text"] == "[mock] 고양이가 춤추는 광고 🐈" and payload["language"] == "ko"


def test_image_to_video_with_staged_keyframe(env, client):
    sha = env.stage("keyframe_1")
    request = video_request(capability="IMAGE_TO_VIDEO", requiredCapabilities=["IMAGE_TO_VIDEO"], inputs=[{"role": "keyframe", "assetId": "keyframe_1", "sha256": sha}])
    job_id = client.accept(**request)
    check_artifact(client, client.wait(job_id, ("SUCCEEDED",))[-1], "video", "video/mp4", "mp4")
    runner_input = json.loads((client.settings.cache_jobs_dir / job_id / "runner-input.json").read_text())
    assert runner_input["inputs"] == [{"role": "keyframe", "assetId": "keyframe_1", "path": str(env.home / "staging" / "inputs" / "keyframe_1.png")}]
    assert runner_input["capability"] == "IMAGE_TO_VIDEO" and runner_input["modelDir"] is None


def test_artifact_and_staging_dir_overrides(env, tmp_path):
    artifacts, staging = tmp_path / "elsewhere" / "artifacts", tmp_path / "elsewhere" / "staging"
    staging.mkdir(parents=True)
    client = env.start(artifact_dir=artifacts, staging_dir=staging)
    data = b"staged elsewhere"
    (staging / "a1.wav").write_bytes(data)
    job_id = client.accept(profileKey="mock.stt", capability="STT", requiredCapabilities=["STT"], inputs=[{"role": "audio", "assetId": "a1", "sha256": hashlib.sha256(data).hexdigest()}])
    final = client.wait(job_id, ("SUCCEEDED",))[-1]
    assert (artifacts / final["artifacts"][0]["objectKey"]).is_file()
    assert not (env.home / "artifacts" / "jobs" / job_id).exists()


# --- runner contract ------------------------------------------------------------------------------------------
def test_runner_command_input_and_environment(env, client, monkeypatch):
    monkeypatch.setenv("ACS_LOCAL_INFERENCE_TOKEN", "must-not-leak")
    monkeypatch.setenv("PYTHONPATH", "/somewhere/else")
    job_id = client.accept(profileKey="mock.env", parameters={"prompt": "p", "negativePrompt": "n", "language": "ko", "voiceProfileId": "v", "motionCaption": "m", "seed": 42}, output={"durationMs": 3000})
    history = client.wait(job_id, ("SUCCEEDED",))
    final = history[-1]
    dump = json.loads(client.artifact_path(final["artifacts"][0]).read_text())
    child_env, job = dump["env"], dump["job"]
    assert child_env["HF_HUB_OFFLINE"] == "1" and child_env["TRANSFORMERS_OFFLINE"] == "1"
    assert "ACS_LOCAL_INFERENCE_TOKEN" not in child_env and "PYTHONPATH" not in child_env
    assert child_env["ACS_LOCAL_HOME"] == str(env.home)
    job_dir = client.settings.cache_jobs_dir / job_id
    assert Path(dump["cwd"]).resolve() == job_dir.resolve()
    assert set(job) == {"profileKey", "capability", "modelDir", "parameters", "output", "inputs", "outDir", "options"}
    assert job["parameters"] == {"prompt": "p", "negativePrompt": "n", "language": "ko", "voiceProfileId": "v", "motionCaption": "m", "seed": 42}
    assert job["output"] == {"durationMs": 3000} and job["outDir"] == str(job_dir / "out")
    assert (job_dir / "runner.stdout.log").read_text().count("\n") == 5

    metrics = client.get(f"/v1/jobs/{job_id}/metrics").json()
    assert set(metrics) == METRIC_KEYS
    assert (metrics["loadSec"], metrics["inferenceSec"], metrics["mlxPeakBytes"]) == (0.25, 1.5, 4096)
    assert metrics["runner"] == {"loadSec": 0.25, "inferenceSec": 1.5, "mlxPeakBytes": 4096, "custom": "x"}
    assert metrics["queuedAt"] <= metrics["startedAt"] <= metrics["finishedAt"]
    assert metrics["memoryPressureMax"] in ("NORMAL", "WARN", "CRITICAL", "UNKNOWN")
    # /v1/resources reports the MLX peak of the last runner.
    resources = client.get("/v1/resources").json()
    assert resources["mlxPeakBytes"] == 4096
    assert_schema("resources", resources)


def test_mlx_peak_is_null_when_the_runner_reports_none(client):
    job_id = client.accept()
    client.wait(job_id, ("SUCCEEDED",))
    metrics = client.get(f"/v1/jobs/{job_id}/metrics").json()
    assert set(metrics) == METRIC_KEYS and metrics["mlxPeakBytes"] is None
    assert client.get("/v1/resources").json()["mlxPeakBytes"] is None
    second = client.accept(parameters={"prompt": "x [[mock: mlxPeakBytes=987654321]]"})
    client.wait(second, ("SUCCEEDED",))
    assert client.get("/v1/resources").json()["mlxPeakBytes"] == 987654321


def test_profile_with_venv_model_dir_and_gpu_lock(env, client):
    request = dict(profileKey="fake.mlx", profileRevision="rev-7", capability="IMAGE_GENERATE", requiredCapabilities=["IMAGE_GENERATE"], output={"width": 64, "height": 64})
    job_id = client.accept(**request)
    check_artifact(client, client.wait(job_id, ("SUCCEEDED",))[-1], "image", "image/png", "png")
    runner_input = json.loads((client.settings.cache_jobs_dir / job_id / "runner-input.json").read_text())
    assert runner_input["modelDir"] == str(env.home / "models" / "org" / "pack")
    assert runner_input["options"] == {"allowPromptDirectives": True, "secretOption": "not-exposed"}
    assert (env.home / "run" / "gpu.lock").exists()  # the host lock was taken in the temporary home


# --- progress -------------------------------------------------------------------------------------------------
def test_progress_is_monotonic_and_states_advance_in_order(client):
    job_id = client.accept(parameters={"prompt": "x [[mock: loadSec=0.4 delaySec=1.2 steps=12]]"})
    history = client.wait(job_id, ("SUCCEEDED",), interval=0.01)
    statuses = [h["status"] for h in history]
    order = {"QUEUED": 0, "LOADING": 1, "RUNNING": 2, "SUCCEEDED": 3}
    assert [order[s] for s in statuses] == sorted(order[s] for s in statuses)
    assert "LOADING" in statuses and "RUNNING" in statuses and statuses[-1] == "SUCCEEDED"
    progress = [h["progress"] for h in history]
    assert progress == sorted(progress)
    assert progress[-1] == 1
    assert len({p for p in progress if 0 < p < 1}) >= 3  # intermediate values were visible
    assert all(h["progress"] == 0 for h in history if h["status"] in ("QUEUED", "LOADING"))
    assert all(h["artifacts"] == [] for h in history[:-1])


def test_out_of_order_runner_events_never_move_progress_back(client):
    """env_runner emits RUNNING 0.5, then RUNNING 0.2, then LOADING 0.1."""
    job_id = client.accept(profileKey="mock.env")
    history = client.wait(job_id, ("SUCCEEDED",), interval=0.005)
    progress = [h["progress"] for h in history]
    assert progress == sorted(progress)
    statuses = [h["status"] for h in history]
    assert "LOADING" not in statuses[statuses.index("RUNNING"):] if "RUNNING" in statuses else True


# --- failures -------------------------------------------------------------------------------------------------
@pytest.mark.parametrize("code, retryable", [("GPU_OOM", False), ("DEVICE_UNSUPPORTED", False), ("TRANSIENT_GLITCH", True)])
def test_runner_reported_failure(client, code, retryable):
    job_id = client.accept(parameters={"prompt": f"x [[mock: fail={code} failRetryable={str(retryable).lower()} mlxPeakBytes=777]]"})
    final = client.wait(job_id, ("FAILED",))[-1]
    assert final["error"]["code"] == code and final["error"]["retryable"] is retryable
    assert final["artifacts"] == [] and final["progress"] < 1
    assert not (client.settings.artifact_dir / "jobs" / job_id).exists()
    metrics = client.get(f"/v1/jobs/{job_id}/metrics").json()
    assert metrics["mlxPeakBytes"] == 777 and metrics["finishedAt"] is not None


def test_runner_crash_without_result(client):
    job_id = client.accept(parameters={"prompt": "x [[mock: noResult=true exitCode=7]]"})
    final = client.wait(job_id, ("FAILED",))[-1]
    assert final["error"]["code"] == "RUNNER_FAILED" and final["error"]["retryable"] is False
    assert "exit code 7" in final["error"]["message"] and "injected crash" in final["error"]["message"]
    assert set(client.get(f"/v1/jobs/{job_id}/metrics").json()) == METRIC_KEYS


def test_runner_that_cannot_start(env, client):
    (env.runners_dir / "env_runner.py").write_text("raise SystemExit(3)\n")
    job_id = client.accept(profileKey="mock.env")
    final = client.wait(job_id, ("FAILED",))[-1]
    assert final["error"]["code"] == "RUNNER_FAILED" and "exit code 3" in final["error"]["message"]


def test_profile_removed_after_accept(env, client):
    blocker = client.accept(parameters=slow())
    queued = client.accept(profileKey="mock.env")
    (env.runners_dir / "env_runner.py").unlink()
    client.post(f"/v1/jobs/{blocker}/cancel")
    final = client.wait(queued, ("FAILED",))[-1]
    assert final["error"]["code"] == "MODEL_NOT_INSTALLED"


def test_staged_input_changed_after_accept(env, client):
    sha = env.stage("a1", b"original", "wav")
    blocker = client.accept(parameters=slow())
    queued = client.accept(profileKey="mock.stt", capability="STT", requiredCapabilities=["STT"], inputs=[{"role": "audio", "assetId": "a1", "sha256": sha}])
    (env.home / "staging" / "inputs" / "a1.wav").write_bytes(b"tampered")
    client.post(f"/v1/jobs/{blocker}/cancel")
    final = client.wait(queued, ("FAILED",))[-1]
    assert final["error"]["code"] == "INVALID_ASSET"


@pytest.mark.parametrize("kind", ["MISSING_FILE", "WRONG_TYPE", "TRAVERSAL", "EMPTY", "SYMLINK", "DUPLICATE_ROLE", "BAD_ROLE", "NO_ARTIFACTS", "NO_RESULT"])
def test_invalid_output_is_never_published(client, kind):
    job_id = client.accept(parameters={"prompt": f"x [[mock: badOutput={kind}]]"})
    final = client.wait(job_id, ("FAILED",))[-1]
    assert final["error"]["code"] == "OUTPUT_INVALID" and final["error"]["retryable"] is False
    assert final["artifacts"] == []
    assert not (client.settings.artifact_dir / "jobs" / job_id).exists()
    assert not list(client.settings.incoming_dir.glob("*"))
    assert not list(client.settings.artifact_dir.rglob("escaped.json"))
    assert not list(client.settings.artifact_dir.rglob("*.json"))


def test_media_that_ffprobe_rejects_is_not_published(client):
    job_id = client.accept(**video_request(prompt="x [[mock: badOutput=CORRUPT_MEDIA]]"))
    final = client.wait(job_id, ("FAILED",))[-1]
    assert final["error"]["code"] == "OUTPUT_INVALID" and "ffprobe" in final["error"]["message"]
    assert not (client.settings.artifact_dir / "jobs" / job_id).exists()


def test_media_cannot_be_published_without_ffprobe(env):
    client = env.start(ffprobe=None)
    job_id = client.accept(profileKey="mock.tts", capability="TTS", requiredCapabilities=["TTS"])
    final = client.wait(job_id, ("FAILED",))[-1]
    assert final["error"]["code"] == "OUTPUT_INVALID"


# --- timeout --------------------------------------------------------------------------------------------------
def test_profile_timeout(client):
    started = time.monotonic()
    job_id = client.accept(profileKey="mock.timeout", parameters=slow(60))
    final = client.wait(job_id, ("FAILED",))[-1]
    elapsed = time.monotonic() - started
    assert final["error"]["code"] == "RUNNER_TIMEOUT" and final["error"]["retryable"] is True
    assert 0.9 <= elapsed < 4.5  # timeoutSec is 1; the runner honours SIGTERM at once
    wait_gone(client, job_id)
    assert not (client.settings.artifact_dir / "jobs" / job_id).exists()


def test_timeout_escalates_to_sigkill(env):
    client = env.start(cancel_grace_sec=0.5)
    job_id = client.accept(profileKey="mock.timeout", parameters=slow(60, "ignoreSigterm=true"))
    final = client.wait(job_id, ("FAILED",))[-1]
    assert final["error"]["code"] == "RUNNER_TIMEOUT"
    wait_gone(client, job_id)


# --- cancel ---------------------------------------------------------------------------------------------------
def test_cancel_while_queued(client):
    running = client.accept(parameters=slow(60))
    client.wait(running, ("RUNNING",))
    queued = client.accept(parameters=slow(61))
    assert client.status(queued)["status"] == "QUEUED"
    response = client.post(f"/v1/jobs/{queued}/cancel")
    assert response.status_code == 202
    body = response.json()
    assert_schema("jobStatus", body)
    assert body["status"] == "CANCELLED" and body["artifacts"] == []
    assert body["error"] == {"code": "CANCELLED", "retryable": False, "message": "job was cancelled"}
    again = client.post(f"/v1/jobs/{queued}/cancel")
    assert again.status_code == 200 and again.json() == body  # idempotent
    assert not (client.settings.cache_jobs_dir / queued).exists()  # it never ran
    assert client.status(running)["status"] == "RUNNING"
    client.post(f"/v1/jobs/{running}/cancel")
    client.wait(running, ("CANCELLED",))
    assert client.status(queued) == body


def test_cancel_while_running(client):
    job_id = client.accept(**video_request(parameters=slow(60)))
    client.wait(job_id, ("RUNNING",))
    assert len(runner_processes(client, job_id)) == 1
    started = time.monotonic()
    response = client.post(f"/v1/jobs/{job_id}/cancel")
    assert response.status_code == 202
    assert_schema("jobStatus", response.json())
    assert response.json()["status"] == "CANCEL_REQUESTED"
    second = client.post(f"/v1/jobs/{job_id}/cancel")
    assert second.status_code in (202, 200)
    history = client.wait(job_id, ("CANCELLED",))
    assert time.monotonic() - started < 3.0  # SIGTERM was enough, no need to wait for the grace period
    assert {h["status"] for h in history} <= {"CANCEL_REQUESTED", "CANCELLED"}
    final = history[-1]
    assert final["artifacts"] == [] and final["error"]["code"] == "CANCELLED"
    wait_gone(client, job_id)
    assert not (client.settings.artifact_dir / "jobs" / job_id).exists()
    assert not (client.settings.cache_jobs_dir / job_id / "out").exists()
    late = client.post(f"/v1/jobs/{job_id}/cancel")
    assert late.status_code == 200 and late.json() == final
    # The slot is free again.
    follow_up = client.accept()
    client.wait(follow_up, ("SUCCEEDED",))


def test_cancel_escalates_to_sigkill_after_the_grace_period(env):
    client = env.start(cancel_grace_sec=0.5)
    job_id = client.accept(parameters=slow(60, "ignoreSigterm=true"))
    client.wait(job_id, ("RUNNING",))
    started = time.monotonic()
    assert client.post(f"/v1/jobs/{job_id}/cancel").status_code == 202
    time.sleep(0.25)
    assert client.status(job_id)["status"] == "CANCEL_REQUESTED"  # still inside the grace period
    assert runner_processes(client, job_id)
    client.wait(job_id, ("CANCELLED",))
    assert 0.4 < time.monotonic() - started < 4.0
    wait_gone(client, job_id)


def test_late_cancel_does_not_change_a_succeeded_job(client):
    job_id = client.accept(**video_request())
    final = client.wait(job_id, ("SUCCEEDED",))[-1]
    path = client.artifact_path(final["artifacts"][0])
    digest = hashlib.sha256(path.read_bytes()).hexdigest()
    for _ in range(2):
        response = client.post(f"/v1/jobs/{job_id}/cancel")
        assert response.status_code == 200
        assert response.json() == final
    assert client.status(job_id) == final
    assert hashlib.sha256(path.read_bytes()).hexdigest() == digest == final["artifacts"][0]["sha256"]


def test_cancel_of_a_failed_job_returns_it_unchanged(client):
    job_id = client.accept(parameters={"prompt": "x [[mock: fail=GPU_OOM]]"})
    final = client.wait(job_id, ("FAILED",))[-1]
    response = client.post(f"/v1/jobs/{job_id}/cancel")
    assert response.status_code == 200 and response.json() == final


def test_cancel_wins_over_a_result_that_arrives_at_the_same_time(client):
    """The runner finishes successfully, but the cancel was requested first: no artifacts may appear."""
    job_id = client.accept(parameters={"prompt": "x [[mock: delaySec=0.6 ignoreSigterm=true]]"})
    client.wait(job_id, ("RUNNING",))
    assert client.post(f"/v1/jobs/{job_id}/cancel").status_code == 202
    final = client.wait(job_id, ("CANCELLED",))[-1]
    assert final["artifacts"] == []
    assert not (client.settings.artifact_dir / "jobs" / job_id).exists()
    assert not list(client.settings.incoming_dir.glob("*"))


# --- queue discipline -----------------------------------------------------------------------------------------
def test_fifo_and_one_job_at_a_time(client):
    job_ids = [client.accept(attemptId=f"attempt-{n}", parameters={"prompt": f"job {n} [[mock: delaySec=0.4]]"}) for n in range(4)]
    active_seen = 0
    deadline = time.monotonic() + 30
    while True:
        with sqlite3.connect(client.settings.sqlite_path) as db:  # one consistent snapshot of all four jobs
            statuses = [row[0] for row in db.execute("SELECT status FROM jobs ORDER BY seq")]
        active = sum(s in ("LOADING", "RUNNING", "CANCEL_REQUESTED") for s in statuses)
        assert active <= 1, statuses
        active_seen = max(active_seen, active)
        slots = client.get("/v1/health/ready").json()["slots"]
        assert slots["busy"] in (0, 1) and slots["max"] == 1
        if all(s == "SUCCEEDED" for s in statuses):
            break
        assert time.monotonic() < deadline, statuses
        time.sleep(0.02)
    assert active_seen == 1
    metrics = [client.get(f"/v1/jobs/{job_id}/metrics").json() for job_id in job_ids]
    for earlier, later in zip(metrics, metrics[1:]):
        assert earlier["queuedAt"] <= later["queuedAt"]
        assert earlier["finishedAt"] <= later["startedAt"]  # strictly one after the other, in submission order
    assert len(list((client.settings.artifact_dir / "jobs").iterdir())) == 4


# --- host GPU lock --------------------------------------------------------------------------------------------
def test_job_waits_for_the_host_gpu_lock(env, client):
    with host.host_gpu_lock(label="manual smoke run", wait_sec=5):
        job_id = client.accept(profileKey="mock.gpu")
        client.wait(job_id, ("LOADING",))
        time.sleep(0.8)
        assert client.status(job_id) == {"workerJobId": job_id, "attemptId": "attempt-1", "status": "LOADING", "progress": 0, "artifacts": [], "error": None}
        assert not runner_processes(client, job_id)  # nothing touches the GPU while someone else holds it
        assert not (client.settings.cache_jobs_dir / job_id / "runner.stdout.log").exists()
        assert client.get(f"/v1/jobs/{job_id}/metrics").json()["startedAt"] is None
    final = client.wait(job_id, ("SUCCEEDED",))[-1]
    assert final["artifacts"]


def test_worker_holds_the_gpu_lock_while_the_runner_runs(env, client):
    job_id = client.accept(profileKey="mock.gpu", parameters=slow(60))
    client.wait(job_id, ("RUNNING",))
    holder = host.gpu_lock.holder()
    assert holder and job_id in holder["label"] and "mock.gpu" in holder["label"]
    with pytest.raises(host.GpuLockTimeout):
        with host.host_gpu_lock(label="intruder", wait_sec=0.3, poll_sec=0.05):
            pass
    client.post(f"/v1/jobs/{job_id}/cancel")
    client.wait(job_id, ("CANCELLED",))
    with host.host_gpu_lock(label="free again", wait_sec=3, poll_sec=0.05):
        pass


def test_cancel_while_waiting_for_the_gpu_lock(env, client):
    with host.host_gpu_lock(label="manual smoke run", wait_sec=5):
        job_id = client.accept(profileKey="mock.gpu")
        client.wait(job_id, ("LOADING",))
        response = client.post(f"/v1/jobs/{job_id}/cancel")
        assert response.status_code == 202 and response.json()["status"] == "CANCEL_REQUESTED"
        final = client.wait(job_id, ("CANCELLED",))[-1]
        assert final["error"]["code"] == "CANCELLED"
        assert not (client.settings.cache_jobs_dir / job_id / "runner.stdout.log").exists()


def test_gpu_lock_wait_has_a_limit(env):
    client = env.start(gpu_lock_wait_sec=0.5)
    with host.host_gpu_lock(label="stuck holder", wait_sec=5):
        job_id = client.accept(profileKey="mock.gpu")
        final = client.wait(job_id, ("FAILED",))[-1]
    assert final["error"] == {"code": "GPU_LOCK_TIMEOUT", "retryable": True, "message": "host GPU lock was not released in time"}


def test_profile_without_gpu_does_not_take_the_lock(env, client):
    with host.host_gpu_lock(label="manual smoke run", wait_sec=5):
        job_id = client.accept(profileKey="mock.script")
        client.wait(job_id, ("SUCCEEDED",))


def test_error_route_shapes_for_jobs(client):
    assert_error(client.post("/v1/jobs/wj_unknown/cancel"), 404, "JOB_NOT_FOUND", retryable=False)


# --- memory watchdog (ResourceSampler from tools/gpu_lock.py) -----------------------------------------------------
def test_sustained_critical_pressure_stops_the_runner(env, monkeypatch):
    client = env.start(critical_sec=0.3, sample_interval_sec=0.05)
    monkeypatch.setattr(host.gpu_lock, "memory_pressure", lambda: "CRITICAL")
    job_id = client.accept(parameters=slow(60))
    final = client.wait(job_id, ("FAILED",))[-1]
    assert final["error"]["code"] == "MEMORY_PRESSURE" and final["error"]["retryable"] is True
    assert "CRITICAL" in final["error"]["message"]
    wait_gone(client, job_id)
    assert client.get(f"/v1/jobs/{job_id}/metrics").json()["memoryPressureMax"] == "CRITICAL"


def test_swap_growth_stops_the_runner(env, monkeypatch):
    client = env.start(max_swap_growth_bytes=1024**3, sample_interval_sec=0.05)
    readings = iter(range(0, 10**6))
    monkeypatch.setattr(host.gpu_lock, "swap_used_bytes", lambda: next(readings) * 300 * 1024**2)
    job_id = client.accept(parameters=slow(60))
    final = client.wait(job_id, ("FAILED",))[-1]
    assert final["error"]["code"] == "MEMORY_PRESSURE" and "swap grew" in final["error"]["message"]
    wait_gone(client, job_id)
    metrics = client.get(f"/v1/jobs/{job_id}/metrics").json()
    assert metrics["swapMaxBytes"] - metrics["swapStartBytes"] > 1024**3


def test_live_metrics_while_running(client):
    job_id = client.accept(parameters=slow(60))
    client.wait(job_id, ("RUNNING",))
    time.sleep(0.5)
    metrics = client.get(f"/v1/jobs/{job_id}/metrics").json()
    assert set(metrics) == METRIC_KEYS
    assert metrics["startedAt"] is not None and metrics["finishedAt"] is None
    assert metrics["maxRssBytes"] and metrics["maxRssBytes"] > 1024 * 1024  # sampled from the live runner
    assert metrics["loadSec"] is None and metrics["runner"] == {}
    client.post(f"/v1/jobs/{job_id}/cancel")
    client.wait(job_id, ("CANCELLED",))


def test_second_worker_on_the_same_home_refuses_to_start(env, client):
    with pytest.raises(RuntimeError, match="another acs-worker"):
        env.start()
    assert client.get("/v1/health/ready").status_code == 200  # the first one is unaffected
