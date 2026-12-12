"""POST /v1/jobs: validation (every 422 code), idempotency, admission control, lookups."""
from __future__ import annotations

import copy
import hashlib
import json
import os
import sqlite3
import threading

import pytest

from conftest import GIB, REVISION, assert_error, assert_schema, job_request, slow, video_request


def stored_jobs(client) -> int:
    with sqlite3.connect(client.settings.sqlite_path) as db:
        return db.execute("SELECT COUNT(*) FROM jobs").fetchone()[0]


# --- accepted -------------------------------------------------------------------------------------------------
def test_accept_returns_202_and_persists_before_responding(client):
    request = job_request(parameters=slow())
    assert_schema("jobRequest", request)
    response = client.post("/v1/jobs", json=request)
    assert response.status_code == 202
    body = response.json()
    assert_schema("jobStatus", body)
    assert body["attemptId"] == "attempt-1"
    assert body["status"] in ("QUEUED", "LOADING", "RUNNING")
    assert body["artifacts"] == [] and body["error"] is None
    # Read the database through a second connection: the row and its key are already durable.
    with sqlite3.connect(client.settings.sqlite_path) as db:
        row = db.execute("SELECT worker_job_id, idempotency_key, attempt_id FROM jobs").fetchone()
    assert row == (body["workerJobId"], request["idempotencyKey"], "attempt-1")
    assert body["workerJobId"].startswith("wj_")
    client.post(f"/v1/jobs/{body['workerJobId']}/cancel")
    client.wait(body["workerJobId"])


# --- idempotency ----------------------------------------------------------------------------------------------
def test_same_key_same_request_replays_with_200(client):
    request = job_request(parameters=slow())
    first = client.post("/v1/jobs", json=request)
    again = client.post("/v1/jobs", json=copy.deepcopy(request))
    assert first.status_code == 202 and again.status_code == 200
    assert_schema("jobStatus", again.json())
    assert again.json()["workerJobId"] == first.json()["workerJobId"]
    assert stored_jobs(client) == 1
    # Key order and 24 vs 24.0 do not make it a different request.
    reordered = json.dumps(dict(reversed(list(request.items()))))
    assert client.post("/v1/jobs", content=reordered).status_code == 200
    client.post(f"/v1/jobs/{first.json()['workerJobId']}/cancel")


def test_integral_float_is_the_same_request(client):
    request = job_request(**video_request(), idempotencyKey="k-float")
    first = client.post("/v1/jobs", json=request)
    assert first.status_code == 202
    request["output"]["fps"] = 24.0
    again = client.post("/v1/jobs", json=request)
    assert again.status_code == 200 and again.json()["workerJobId"] == first.json()["workerJobId"]


@pytest.mark.parametrize(
    "change",
    [
        lambda r: r["parameters"].update(seed=2),
        lambda r: r["parameters"].update(prompt="hello!"),
        lambda r: r.update(attemptId="attempt-2"),
        lambda r: r.update(manifestSha256="1" * 64),
        lambda r: r.update(executionMode="HYBRID"),
        lambda r: r.update(profileKey="mock.tts", capability="TTS", requiredCapabilities=["TTS"]),
    ],
)
def test_same_key_different_request_is_409(client, change):
    request = job_request(idempotencyKey="fixed-key")
    assert client.post("/v1/jobs", json=request).status_code == 202
    other = copy.deepcopy(request)
    change(other)
    assert_error(client.post("/v1/jobs", json=other), 409, "IDEMPOTENCY_CONFLICT", retryable=False)
    assert stored_jobs(client) == 1


def test_replay_after_completion_returns_the_final_status(client):
    request = job_request()
    job_id = client.post("/v1/jobs", json=request).json()["workerJobId"]
    final = client.wait(job_id, ("SUCCEEDED",))[-1]
    again = client.post("/v1/jobs", json=request)
    assert again.status_code == 200
    assert again.json() == final


def test_replay_is_answered_even_when_new_work_would_be_refused(env, client):
    asset_sha = env.stage("asset1", b"audio-bytes", "wav")
    request = job_request(profileKey="mock.stt", capability="STT", requiredCapabilities=["STT"], inputs=[{"role": "audio", "assetId": "asset1", "sha256": asset_sha}])
    job_id = client.post("/v1/jobs", json=request).json()["workerJobId"]
    client.wait(job_id, ("SUCCEEDED",))
    (env.home / "staging" / "inputs" / "asset1.wav").unlink()  # staged file cleaned up
    env.probe.free = 0
    env.probe.pressure = "CRITICAL"
    client.settings.drain_file.touch()
    again = client.post("/v1/jobs", json=request)
    assert again.status_code == 200 and again.json()["workerJobId"] == job_id
    assert_error(client.submit(attemptId="new"), 503, "DRAINING")


def test_concurrent_submissions_of_one_key_create_one_job(client):
    request = job_request(parameters=slow())
    results: list[tuple[int, str]] = []

    def submit() -> None:
        response = client.post("/v1/jobs", json=request)
        results.append((response.status_code, response.json().get("workerJobId")))

    threads = [threading.Thread(target=submit) for _ in range(8)]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join()
    assert sorted(code for code, _ in results) == [200] * 7 + [202]
    assert len({job_id for _, job_id in results}) == 1
    assert stored_jobs(client) == 1
    client.post(f"/v1/jobs/{results[0][1]}/cancel")


def test_lookup_by_idempotency_key(client):
    request = job_request(idempotencyKey="attempt-1:with:colons/and spaces")
    job_id = client.post("/v1/jobs", json=request).json()["workerJobId"]
    found = client.get("/v1/jobs", params={"idempotencyKey": request["idempotencyKey"]})
    assert found.status_code == 200
    assert_schema("jobStatus", found.json())
    assert found.json()["workerJobId"] == job_id
    assert_error(client.get("/v1/jobs", params={"idempotencyKey": "unknown"}), 404, "JOB_NOT_FOUND", retryable=False)
    assert_error(client.get("/v1/jobs"), 422, "INVALID_REQUEST")
    assert_error(client.get("/v1/jobs", params={"idempotencyKey": ""}), 422, "INVALID_REQUEST")


def test_job_lookup_404(client):
    assert_error(client.get("/v1/jobs/wj_0000"), 404, "JOB_NOT_FOUND", retryable=False)
    assert_error(client.get("/v1/jobs/wj_0000/metrics"), 404, "JOB_NOT_FOUND")
    assert_error(client.post("/v1/jobs/wj_0000/cancel"), 404, "JOB_NOT_FOUND")


@pytest.mark.parametrize("bad_id", ["..", "%2e%2e", "a.b", "..%2F..%2Fetc%2Fpasswd", "wj_1%00", "wj%20x", "x" * 300, "wj_1;rm", "~root"])
def test_job_id_charset_makes_traversal_impossible(client, bad_id):
    for suffix, method in (("", "GET"), ("/metrics", "GET"), ("/cancel", "POST")):
        response = client.http.request(method, f"/v1/jobs/{bad_id}{suffix}")
        assert response.status_code == 404
        assert response.json()["error"]["code"] in ("JOB_NOT_FOUND", "NOT_FOUND")


# --- 422 INVALID_REQUEST --------------------------------------------------------------------------------------
@pytest.mark.parametrize(
    "mutate",
    [
        lambda r: r.pop("attemptId"),
        lambda r: r.pop("profileRevision"),
        lambda r: r.pop("manifestSha256"),
        lambda r: r.pop("output"),
        lambda r: r.update(extra="field"),
        lambda r: r.update(capability="TELEPORT"),
        lambda r: r.update(requiredCapabilities=[]),
        lambda r: r.update(executionMode="CLOUD_ONLY"),
        lambda r: r.update(manifestSha256="ABC"),
        lambda r: r.update(idempotencyKey=""),
        lambda r: r.update(inputs=[{"role": "audio", "assetId": "a"}]),
        lambda r: r.update(inputs=[{"role": "audio", "assetId": "a", "sha256": "0" * 64, "path": "/etc/passwd"}]),
        lambda r: r.update(inputs=[{"role": "audio", "assetId": "a", "sha256": "XYZ"}]),
        lambda r: r.update(output={"width": 0}),
        lambda r: r.update(output={"path": "/tmp/x"}),
        lambda r: r["parameters"].update(seed=-1),
        lambda r: r["parameters"].update(outputPath="/tmp/x"),
        lambda r: r["parameters"].update(url="http://example.com/x.png"),
        lambda r: r["parameters"].update(prompt="x" * 16001),
    ],
)
def test_schema_violation_is_422_invalid_request(client, mutate):
    request = job_request()
    mutate(request)
    assert_error(client.post("/v1/jobs", json=request), 422, "INVALID_REQUEST", retryable=False)
    assert stored_jobs(client) == 0


@pytest.mark.parametrize("raw", [b"", b"{not json", b"[]", b'"text"', b"null", b'{"output": NaN}', b"\xff\xfe"])
def test_unparseable_body_is_422_invalid_request(client, raw):
    assert_error(client.post("/v1/jobs", content=raw), 422, "INVALID_REQUEST")


def test_nan_and_infinity_are_rejected(client):
    body = json.dumps(job_request(**video_request())).replace('"fps": 24', '"fps": Infinity')
    assert "Infinity" in body
    assert_error(client.post("/v1/jobs", content=body), 422, "INVALID_REQUEST")


def test_oversized_body_is_413(client):
    assert_error(client.post("/v1/jobs", content=b" " * (1024 * 1024 + 1)), 413, "PAYLOAD_TOO_LARGE")


# --- 422 MODEL_NOT_INSTALLED / CAPABILITY / REVISION ----------------------------------------------------------
@pytest.mark.parametrize("profile_key", ["nope", "missing.mlx", "mock.disabled", "../../etc/passwd"])
def test_model_not_installed(client, profile_key):
    assert_error(client.submit(profileKey=profile_key), 422, "MODEL_NOT_INSTALLED", retryable=False)
    assert stored_jobs(client) == 0


def test_capability_unsupported(client):
    assert_error(client.submit(capability="TTS", requiredCapabilities=["TTS"]), 422, "CAPABILITY_UNSUPPORTED", retryable=False)
    # The job capability is fine, but one of the required capabilities is not provided by the profile.
    assert_error(client.submit(requiredCapabilities=["SCRIPT", "QUALITY_CHECK"]), 422, "CAPABILITY_UNSUPPORTED")
    assert_error(client.submit(**video_request(capability="AUDIO_TO_VIDEO", requiredCapabilities=["AUDIO_TO_VIDEO"])), 422, "CAPABILITY_UNSUPPORTED")
    assert stored_jobs(client) == 0


def test_profile_revision_mismatch(client):
    assert_error(client.submit(profileRevision="2026-01-01.1"), 422, "PROFILE_REVISION_MISMATCH", retryable=False)
    assert_error(client.submit(profileKey="fake.mlx", capability="IMAGE_GENERATE", requiredCapabilities=["IMAGE_GENERATE"], output={"width": 64, "height": 64}), 422, "PROFILE_REVISION_MISMATCH")
    assert stored_jobs(client) == 0


# --- 422 INVALID_ASSET ----------------------------------------------------------------------------------------
def stt(asset_id: str, sha: str, role: str = "audio") -> dict:
    return dict(profileKey="mock.stt", capability="STT", requiredCapabilities=["STT"], inputs=[{"role": role, "assetId": asset_id, "sha256": sha}])


def test_staged_asset_is_accepted(env, client):
    sha = env.stage("clip_01-A", b"RIFFxxxxWAVE", "wav")
    job_id = client.accept(**stt("clip_01-A", sha))
    final = client.wait(job_id, ("SUCCEEDED",))[-1]
    payload = json.loads(client.artifact_path(final["artifacts"][0]).read_text())
    assert payload["inputs"] == [{"role": "audio", "assetId": "clip_01-A", "bytes": 12}]


def test_missing_staged_file(env, client):
    assert_error(client.submit(**stt("ghost", "0" * 64)), 422, "INVALID_ASSET", retryable=False)
    assert stored_jobs(client) == 0


def test_sha256_mismatch(env, client):
    env.stage("asset1", b"the real bytes", "wav")
    wrong = hashlib.sha256(b"other bytes").hexdigest()
    error = assert_error(client.submit(**stt("asset1", wrong)), 422, "INVALID_ASSET", retryable=False)
    assert "sha256" in error["message"]
    assert stored_jobs(client) == 0


def test_missing_required_role(env, client):
    sha = env.stage("asset1", b"x", "wav")
    error = assert_error(client.submit(**stt("asset1", sha, role="voice")), 422, "INVALID_ASSET", retryable=False)
    assert "audio" in error["message"]
    assert_error(client.submit(profileKey="mock.stt", capability="STT", requiredCapabilities=["STT"]), 422, "INVALID_ASSET")
    key = env.stage("key1")
    partial = video_request(capability="CHARACTER_REPLACEMENT", requiredCapabilities=["CHARACTER_REPLACEMENT"], inputs=[{"role": "source_video", "assetId": "key1", "sha256": key}, {"role": "mask", "assetId": "key1", "sha256": key}])
    error = assert_error(client.submit(**partial), 422, "INVALID_ASSET")
    assert "character_image" in error["message"]
    assert stored_jobs(client) == 0


@pytest.mark.parametrize(
    "asset_id",
    ["../../../etc/passwd", "..", ".", "a/b", "/etc/passwd", "asset1/../../x", "asset 1", "asset1.wav", "~", "a\x00b", "*", "asset?", "ásset", "x" * 500, "asset1\n", "\nasset1"],
)
def test_asset_id_traversal_is_rejected_before_the_filesystem(env, client, asset_id, monkeypatch):
    env.stage("asset1", b"x", "wav")
    touched: list[str] = []
    real_scandir = os.scandir
    monkeypatch.setattr("acs_worker.validation.os.scandir", lambda path: touched.append(str(path)) or real_scandir(path))
    sha = hashlib.sha256(b"x").hexdigest()
    assert_error(client.submit(**stt(asset_id, sha)), 422, "INVALID_ASSET", retryable=False)
    # A valid first input does not get the second one a filesystem lookup either.
    both = stt("asset1", sha)
    both["inputs"].append({"role": "extra", "assetId": asset_id, "sha256": sha})
    assert_error(client.submit(**both), 422, "INVALID_ASSET")
    assert touched == []
    assert stored_jobs(client) == 0


def test_secret_outside_staging_cannot_be_referenced(env, client):
    secret = env.home / "secret.txt"
    secret.write_text("top secret")
    sha = hashlib.sha256(b"top secret").hexdigest()
    link = env.home / "staging" / "inputs" / "linked.txt"
    link.symlink_to(secret)
    error = assert_error(client.submit(**stt("linked", sha)), 422, "INVALID_ASSET")
    assert "regular file" in error["message"]


def test_partial_uploads_and_duplicates(env, client):
    staging = env.home / "staging" / "inputs"
    data = b"complete"
    sha = hashlib.sha256(data).hexdigest()
    (staging / ".tmp-abc123-asset1").write_bytes(data)  # the adapter's temp name
    (staging / "asset1.wav.part").write_bytes(data)
    (staging / "asset1").write_bytes(data)
    (staging / "asset12.wav").write_bytes(data)  # a different asset with a common prefix
    assert_error(client.submit(**stt("asset1", sha)), 422, "INVALID_ASSET")
    (staging / "asset1.wav").write_bytes(data)
    assert client.submit(**stt("asset1", sha)).status_code == 202
    (staging / "asset1.mp3").write_bytes(data)  # exactly one file per asset ID
    error = assert_error(client.submit(**stt("asset1", sha), attemptId="again"), 422, "INVALID_ASSET")
    assert "more than one" in error["message"]


# --- 422 OUTPUT_UNSUPPORTED -----------------------------------------------------------------------------------
@pytest.mark.parametrize(
    "output",
    [
        {"width": 1080, "height": 1920, "fps": 24, "durationMs": 1000},  # not a frozen tuple
        {"width": 480, "height": 848, "fps": 30, "durationMs": 1000},
        {"width": 480, "height": 480, "fps": 24, "durationMs": 1000},  # dimensions mixed across tuples
        {"width": 480, "height": 848, "fps": 24, "durationMs": 999},
        {"width": 480, "height": 848, "fps": 24, "durationMs": 10001},
        {"width": 480, "height": 848, "fps": 24},
        {"width": 480, "height": 848, "durationMs": 1000},
        {},
    ],
)
def test_video_output_unsupported(client, output):
    assert_error(client.submit(**video_request(output=output)), 422, "OUTPUT_UNSUPPORTED", retryable=False)
    assert stored_jobs(client) == 0


@pytest.mark.parametrize("output", [{"width": 1024, "height": 1000}, {"width": 1024}, {}, {"width": 1024, "height": 1024, "fps": 24}, {"width": 1024, "height": 1024, "durationMs": 1000}])
def test_image_output_unsupported(client, output):
    request = dict(profileKey="mock.image", capability="IMAGE_GENERATE", requiredCapabilities=["IMAGE_GENERATE"], output=output)
    assert_error(client.submit(**request), 422, "OUTPUT_UNSUPPORTED", retryable=False)


@pytest.mark.parametrize("output", [{"width": 480, "height": 848, "fps": 24, "durationMs": 1000}, {"width": 848, "height": 480, "fps": 24.0, "durationMs": 10000}, {"width": 720, "height": 1280, "fps": 24, "durationMs": 5000}])
def test_video_output_supported(client, output):
    request = video_request(output=output, parameters=slow())
    job_id = client.accept(**request)
    client.post(f"/v1/jobs/{job_id}/cancel")
    client.wait(job_id)


def test_profile_without_tuples_passes_output_through(client):
    assert client.submit(profileKey="mock.tts", capability="TTS", requiredCapabilities=["TTS"], output={"durationMs": 1500}).status_code == 202
    assert client.submit(profileKey="mock.script", output={}).status_code == 202


# --- admission control ----------------------------------------------------------------------------------------
def assert_retry_hint(response) -> None:
    assert response.headers["retry-after"] == "15"
    assert int(response.headers["retry-after"]) > 0


def test_queue_full_is_429(env):
    client = env.start(queue_max=1)
    running = client.accept(parameters=slow(60))
    queued = client.accept(parameters=slow(61))
    rejected = client.submit(parameters=slow(62))
    assert_error(rejected, 429, "QUEUE_FULL", retryable=True)
    assert_retry_hint(rejected)
    assert stored_jobs(client) == 2
    # A replay of an accepted job is still answered.
    assert client.submit(parameters=slow(60)).status_code == 200
    # A free place in the queue is usable again.
    assert client.post(f"/v1/jobs/{queued}/cancel").status_code == 202
    assert client.submit(parameters=slow(63)).status_code == 202
    assert_error(client.submit(parameters=slow(64)), 429, "QUEUE_FULL")
    client.post(f"/v1/jobs/{running}/cancel")


def test_queue_depth_zero_still_runs_one_job(env):
    client = env.start(queue_max=0)
    running = client.accept(parameters=slow(60))
    assert_error(client.submit(parameters=slow(61)), 429, "QUEUE_FULL")
    client.post(f"/v1/jobs/{running}/cancel")
    client.wait(running)
    assert client.submit(parameters=slow(62)).status_code == 202


def test_disk_low_is_503(env, client):
    env.probe.free = 99 * GIB  # default floor is 100 GiB
    response = client.submit()
    assert_error(response, 503, "DISK_LOW", retryable=True)
    assert_retry_hint(response)
    assert stored_jobs(client) == 0
    env.probe.free = 101 * GIB
    assert client.submit().status_code == 202


def test_disk_floor_is_configurable(env):
    client = env.start(min_free_disk_bytes=1 * GIB)
    env.probe.free = 2 * GIB
    assert client.submit().status_code == 202


def test_critical_memory_pressure_is_503(env, client):
    env.probe.pressure = "CRITICAL"
    response = client.submit()
    assert_error(response, 503, "MEMORY_PRESSURE", retryable=True)
    assert_retry_hint(response)
    assert stored_jobs(client) == 0


@pytest.mark.parametrize("pressure", ["NORMAL", "WARN", "UNKNOWN"])
def test_warn_pressure_does_not_block_by_default(env, client, pressure):
    env.probe.pressure = pressure
    assert client.submit().status_code == 202


def test_blocking_level_is_configurable(env):
    strict = env.start(memory_block_level="WARN")
    env.probe.pressure = "WARN"
    assert_error(strict.submit(), 503, "MEMORY_PRESSURE", retryable=True)
    env.probe.pressure = "NORMAL"
    assert strict.submit().status_code == 202
    strict.stop()
    off = env.start(memory_block_level="OFF")
    env.probe.pressure = "CRITICAL"
    assert off.submit(attemptId="off").status_code == 202


def test_permanent_errors_win_over_retryable_ones(env, client):
    env.probe.free = 0
    assert_error(client.submit(profileRevision="old"), 422, "PROFILE_REVISION_MISMATCH", retryable=False)


def test_revision_constant_matches_shipped_mock_profiles(client):
    for model in client.get("/v1/models").json()["models"]:
        if model["profileKey"] in ("mock.video", "mock.image", "mock.tts", "mock.script", "mock.stt"):
            assert model["profileRevision"] == REVISION and model["executionBackend"] == "MOCK"
