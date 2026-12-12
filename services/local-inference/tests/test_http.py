"""Health, inventory, auth, correlation IDs and the error body."""
from __future__ import annotations

import pytest
from fastapi.testclient import TestClient

from acs_worker.__main__ import main
from acs_worker.app import create_app
from acs_worker.config import ConfigError, Settings

from conftest import AUTH, GIB, REVISION, assert_error, assert_schema

MODEL_KEYS = {"profileKey", "profileRevision", "executionBackend", "capabilities", "inputRoles", "supportedOutputs", "modelDigest", "smokeStatus", "enabled"}
READY_KEYS = {"ready", "protocolVersion", "status", "draining", "slots", "checks", "reasons"}

PROTECTED = [
    ("GET", "/v1/health/ready"),
    ("GET", "/v1/worker"),
    ("GET", "/v1/resources"),
    ("GET", "/v1/models"),
    ("GET", "/v1/models/mock.script/capabilities"),
    ("POST", "/v1/jobs"),
    ("GET", "/v1/jobs?idempotencyKey=x"),
    ("GET", "/v1/jobs/wj_x"),
    ("GET", "/v1/jobs/wj_x/metrics"),
    ("POST", "/v1/jobs/wj_x/cancel"),
    ("GET", "/v1/does-not-exist"),
]


# --- health ---------------------------------------------------------------------------------------------------
def test_live_needs_no_auth(client):
    response = TestClient(client.app).get("/v1/health/live")
    assert response.status_code == 200
    assert response.json() == {"status": "ok"}


def test_ready_when_idle(client):
    response = client.get("/v1/health/ready")
    assert response.status_code == 200
    body = response.json()
    assert set(body) == READY_KEYS
    assert body == {
        "ready": True,
        "protocolVersion": "2.1",
        "status": "READY",
        "draining": False,
        "slots": {"max": 1, "busy": 0, "queued": 0},
        "checks": {"assetPaths": True, "disk": True, "memory": True, "metal": True},
        "reasons": [],
    }


def test_ready_reports_busy_and_queue(client):
    from conftest import slow

    first = client.accept(parameters=slow())
    client.wait(first, ("LOADING", "RUNNING"))
    second = client.accept(parameters=slow(61))
    response = client.get("/v1/health/ready")
    assert response.status_code == 200  # BUSY is still ready
    body = response.json()
    assert body["ready"] is True and body["status"] == "BUSY"
    assert body["slots"] == {"max": 1, "busy": 1, "queued": 1}
    assert client.get("/v1/worker").json()["status"] == "BUSY"
    for job_id in (second, first):
        client.post(f"/v1/jobs/{job_id}/cancel")
    client.wait(first, ("CANCELLED",))


@pytest.mark.parametrize(
    "change, check, reason",
    [
        (lambda env: setattr(env.probe, "free", 1 * GIB), "disk", "DISK_LOW"),
        (lambda env: setattr(env.probe, "pressure", "CRITICAL"), "memory", "MEMORY_PRESSURE"),
        (lambda env: setattr(env.probe, "metal", False), "metal", "DEVICE_UNSUPPORTED"),
        (lambda env: (env.home / "staging" / "inputs").rmdir(), "assetPaths", "ASSET_PATHS_UNAVAILABLE"),
    ],
)
def test_ready_503_keeps_the_same_body(env, client, change, check, reason):
    change(env)
    response = client.get("/v1/health/ready")
    assert response.status_code == 503
    body = response.json()
    assert set(body) == READY_KEYS  # not the error envelope
    assert body["ready"] is False and body["status"] == "UNHEALTHY"
    assert body["checks"][check] is False
    assert reason in body["reasons"]
    assert client.get("/v1/worker").json()["status"] == "UNHEALTHY"


def test_warn_pressure_is_ready_by_default(env, client):
    env.probe.pressure = "WARN"
    body = client.get("/v1/health/ready").json()
    assert body["ready"] is True and body["checks"]["memory"] is True


def test_draining(env, client):
    client.settings.drain_file.touch()
    response = client.get("/v1/health/ready")
    assert response.status_code == 503
    body = response.json()
    assert body["status"] == "DRAINING" and body["draining"] is True and body["ready"] is False
    worker = client.get("/v1/worker").json()
    assert worker["status"] == "DRAINING"
    assert_schema("worker", worker)
    error = assert_error(client.submit(), 503, "DRAINING", retryable=True)
    assert error
    client.settings.drain_file.unlink()
    assert client.get("/v1/health/ready").status_code == 200
    assert client.submit().status_code == 202


def test_missing_ffprobe_is_unhealthy(env):
    client = env.start(ffprobe=None)
    response = client.get("/v1/health/ready")
    assert response.status_code == 503
    assert "FFPROBE_MISSING" in response.json()["reasons"]


# --- inventory ------------------------------------------------------------------------------------------------
def test_worker_matches_schema(client):
    response = client.get("/v1/worker")
    assert response.status_code == 200
    body = response.json()
    assert_schema("worker", body)
    assert body["workerId"] == "test-worker"
    assert body["hardwareProfileId"] == "m1max-64gb"
    assert body["status"] == "READY"
    assert body["maxConcurrency"] == 1
    assert set(body["executionBackends"]) == {"MOCK", "MLX_NATIVE"}
    assert "mock.video" in body["installedProfileKeys"] and "fake.mlx" in body["installedProfileKeys"]
    assert "missing.mlx" not in body["installedProfileKeys"]


def test_worker_without_any_profile_still_matches_schema(env, tmp_path):
    empty = tmp_path / "empty-profiles"
    empty.mkdir()
    client = env.start(profiles_dir=empty)
    body = client.get("/v1/worker").json()
    assert_schema("worker", body)
    assert body["installedProfileKeys"] == []
    assert client.get("/v1/models").json() == {"models": []}


def test_resources_matches_schema(client):
    response = client.get("/v1/resources")
    assert response.status_code == 200
    body = response.json()
    assert_schema("resources", body)
    assert body == {
        "unifiedMemoryBytes": 64 * GIB,
        "processResidentBytes": 123456789,
        "mlxPeakBytes": None,
        "swapBytes": 0,
        "memoryPressure": "NORMAL",
        "availableDiskBytes": 500 * GIB,
    }


def test_resources_with_the_real_host_probe(env):
    """No fake: whatever this machine reports must still be schema-valid."""
    app = create_app(env.settings())
    with TestClient(app, headers=AUTH) as http:
        resources = http.get("/v1/resources").json()
        assert_schema("resources", resources)
        assert resources["unifiedMemoryBytes"] > 0
        assert_schema("worker", http.get("/v1/worker").json())
        assert set(http.get("/v1/health/ready").json()) == READY_KEYS


def test_models_lists_installed_profiles_only(client):
    response = client.get("/v1/models")
    assert response.status_code == 200
    models = {m["profileKey"]: m for m in response.json()["models"]}
    assert {"mock.video", "mock.image", "mock.tts", "mock.script", "mock.stt", "fake.mlx", "mock.disabled"} <= set(models)
    assert "missing.mlx" not in models  # venv and modelDir do not exist
    for model in models.values():
        assert set(model) == MODEL_KEYS
        assert model["smokeStatus"] in ("NOT_RUN", "PASS", "FAIL")
        for output in model["supportedOutputs"]:
            assert set(output) == {"width", "height", "fps", "minDurationMs", "maxDurationMs"}
    assert models["mock.disabled"]["enabled"] is False
    fake = models["fake.mlx"]
    assert fake == {
        "profileKey": "fake.mlx",
        "profileRevision": "rev-7",
        "executionBackend": "MLX_NATIVE",
        "capabilities": ["IMAGE_GENERATE"],
        "inputRoles": {"IMAGE_GENERATE": []},
        "supportedOutputs": [{"width": 64, "height": 64, "fps": None, "minDurationMs": None, "maxDurationMs": None}],
        "modelDigest": "sha256:abc",
        "smokeStatus": "PASS",
        "enabled": True,
    }
    assert models["mock.video"]["inputRoles"]["IMAGE_TO_VIDEO"] == ["keyframe"]
    assert models["mock.video"]["profileRevision"] == REVISION


def test_profile_disappears_when_its_model_dir_is_removed(env, client):
    (env.home / "models" / "org" / "pack").rmdir()
    keys = [m["profileKey"] for m in client.get("/v1/models").json()["models"]]
    assert "fake.mlx" not in keys
    assert_error(client.get("/v1/models/fake.mlx/capabilities"), 404, "MODEL_NOT_INSTALLED", retryable=False)


def test_mock_profiles_need_the_enable_flag(env):
    client = env.start(enable_mock=False)
    keys = [m["profileKey"] for m in client.get("/v1/models").json()["models"]]
    assert keys == ["fake.mlx"]
    assert_error(client.get("/v1/models/mock.video/capabilities"), 404, "MODEL_NOT_INSTALLED")
    assert_error(client.submit(), 422, "MODEL_NOT_INSTALLED")


def test_model_capabilities(client):
    response = client.get("/v1/models/mock.image/capabilities")
    assert response.status_code == 200
    body = response.json()
    assert set(body) == MODEL_KEYS
    assert body["capabilities"] == ["IMAGE_GENERATE", "IMAGE_EDIT"]
    assert body["inputRoles"] == {"IMAGE_GENERATE": [], "IMAGE_EDIT": ["source_image"]}
    assert_error(client.get("/v1/models/nope/capabilities"), 404, "MODEL_NOT_INSTALLED", retryable=False)
    assert_error(client.get("/v1/models/missing.mlx/capabilities"), 404, "MODEL_NOT_INSTALLED")


# --- auth -----------------------------------------------------------------------------------------------------
@pytest.mark.parametrize("method, path", PROTECTED)
@pytest.mark.parametrize("headers", [{}, {"Authorization": "Bearer wrong"}, {"Authorization": "Basic dGVzdC10b2tlbg=="}, {"Authorization": "test-token"}, {"Authorization": "Bearer "}])
def test_every_other_route_requires_the_bearer_token(client, method, path, headers):
    response = TestClient(client.app).request(method, path, headers=headers)
    assert_error(response, 401, "UNAUTHORIZED", retryable=False)
    assert response.headers["www-authenticate"] == "Bearer"


def test_worker_refuses_to_start_without_a_token(env, monkeypatch, capsys):
    with pytest.raises(ConfigError):
        env.settings(token=None)
    with pytest.raises(ConfigError):
        Settings.from_env({"ACS_LOCAL_HOME": str(env.home)})
    monkeypatch.delenv("ACS_LOCAL_INFERENCE_ALLOW_NO_TOKEN", raising=False)
    assert main([]) == 2
    assert "ACS_LOCAL_INFERENCE_TOKEN" in capsys.readouterr().err


def test_allow_no_token_mode(env):
    client = env.start(token=None, allow_no_token=True)
    assert TestClient(client.app).get("/v1/worker").status_code == 200


def test_settings_from_env(env, tmp_path):
    settings = Settings.from_env(
        {
            "ACS_LOCAL_HOME": str(env.home),
            "ACS_LOCAL_INFERENCE_TOKEN": "s3cret",
            "ACS_LOCAL_INFERENCE_PORT": "9001",
            "ACS_LOCAL_INFERENCE_HOST": "127.0.0.2",
            "ACS_LOCAL_INFERENCE_ENABLE_MOCK": "true",
            "ACS_LOCAL_MIN_FREE_DISK_GB": "2.5",
            "ACS_LOCAL_MEMORY_BLOCK_LEVEL": "warn",
            "ACS_LOCAL_ARTIFACT_DIR": str(tmp_path / "art"),
            "ACS_LOCAL_STAGING_DIR": str(tmp_path / "stage"),
            "ACS_LOCAL_INFERENCE_QUEUE_MAX": "3",
        }
    )
    assert (settings.host, settings.port, settings.token, settings.enable_mock) == ("127.0.0.2", 9001, "s3cret", True)
    assert settings.min_free_disk_bytes == int(2.5 * GIB)
    assert settings.memory_block_level == "WARN"
    assert settings.artifact_dir == (tmp_path / "art").resolve() and settings.staging_dir == (tmp_path / "stage").resolve()
    assert settings.queue_max == 3
    assert settings.sqlite_path == env.home.resolve() / "run" / "worker.sqlite"

    defaults = Settings.from_env({"ACS_LOCAL_HOME": str(env.home), "ACS_LOCAL_INFERENCE_TOKEN": "x"})
    assert (defaults.host, defaults.port, defaults.enable_mock) == ("127.0.0.1", 8190, False)
    assert defaults.min_free_disk_bytes == 100 * GIB and defaults.memory_block_level == "CRITICAL"
    assert defaults.staging_dir == env.home.resolve() / "staging" / "inputs"
    assert defaults.artifact_dir == env.home.resolve() / "artifacts"
    with pytest.raises(ConfigError):
        Settings.from_env({"ACS_LOCAL_HOME": str(env.home), "ACS_LOCAL_INFERENCE_TOKEN": "x", "ACS_LOCAL_MEMORY_BLOCK_LEVEL": "sometimes"})
    with pytest.raises(ConfigError):
        Settings.from_env({"ACS_LOCAL_HOME": str(env.home), "ACS_LOCAL_INFERENCE_TOKEN": "x", "ACS_LOCAL_INFERENCE_PORT": "abc"})


# --- correlation IDs and error envelope -----------------------------------------------------------------------
def test_correlation_id_is_echoed(client):
    response = client.get("/v1/worker", headers={"X-Correlation-Id": "req-123:abc"})
    assert response.headers["x-correlation-id"] == "req-123:abc"
    error = assert_error(client.get("/v1/jobs/wj_missing", headers={"X-Correlation-Id": "req-404"}), 404, "JOB_NOT_FOUND")
    assert error["correlationId"] == "req-404"


def test_correlation_id_is_generated(client):
    first = client.get("/v1/worker").headers["x-correlation-id"]
    second = client.get("/v1/worker").headers["x-correlation-id"]
    assert first and second and first != second
    for bad in ("has space", "x" * 200, "new\tline", "<script>"):
        echoed = client.get("/v1/worker", headers={"X-Correlation-Id": bad}).headers["x-correlation-id"]
        assert echoed != bad and len(echoed) == 32
    live = TestClient(client.app).get("/v1/health/live", headers={"X-Correlation-Id": "live-1"})
    assert live.headers["x-correlation-id"] == "live-1"


def test_unknown_route_and_method_use_the_error_body(client):
    assert_error(client.get("/v1/nope"), 404, "NOT_FOUND", retryable=False)
    assert_error(client.get("/"), 404, "NOT_FOUND")
    assert_error(client.http.delete("/v1/jobs/wj_x"), 405, "METHOD_NOT_ALLOWED", retryable=False)
    assert_error(client.http.put("/v1/worker"), 405, "METHOD_NOT_ALLOWED")
    assert_error(client.get("/docs"), 404, "NOT_FOUND")
    assert_error(client.get("/openapi.json"), 404, "NOT_FOUND")


def test_unhandled_error_is_a_500_with_the_error_body(client, monkeypatch):
    def boom():
        raise RuntimeError("secret detail")

    monkeypatch.setattr(client.worker, "resources", boom)
    error = assert_error(client.get("/v1/resources"), 500, "INTERNAL_ERROR", retryable=True)
    assert "secret" not in error["message"]
