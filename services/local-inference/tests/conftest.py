"""Shared fixtures. Every test runs against a temporary ACS_LOCAL_HOME; nothing here may touch ~/AIStudio."""
from __future__ import annotations

import hashlib
import json
import shutil
import sys
import time
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient
from jsonschema import Draft202012Validator, FormatChecker

from acs_worker.app import create_app
from acs_worker.config import REPO_ROOT, SERVICE_DIR, Settings
from acs_worker.host import HostProbe

TOKEN = "test-token"
AUTH = {"Authorization": f"Bearer {TOKEN}"}
REVISION = "2026-12-12.1"
TERMINAL = ("SUCCEEDED", "FAILED", "CANCELLED")
GIB = 1024**3

SCHEMA = json.loads((REPO_ROOT / "local-worker.schema.json").read_text(encoding="utf-8"))


def schema_errors(definition: str, instance: Any) -> list[str]:
    validator = Draft202012Validator({"$ref": f"#/$defs/{definition}", "$defs": SCHEMA["$defs"]}, format_checker=FormatChecker())
    return [f"{'/'.join(map(str, e.absolute_path))}: {e.message}" for e in validator.iter_errors(instance)]


def assert_schema(definition: str, instance: Any) -> None:
    errors = schema_errors(definition, instance)
    assert not errors, f"{definition} violates local-worker.schema.json: {errors}\n{json.dumps(instance, indent=2)}"


def assert_error(response, status: int, code: str, retryable: bool | None = None) -> dict:
    assert response.status_code == status, response.text
    body = response.json()
    assert set(body) == {"error"}, body
    error = body["error"]
    assert set(error) == {"code", "retryable", "message", "correlationId"}, error
    assert error["code"] == code, error
    assert isinstance(error["retryable"], bool) and isinstance(error["message"], str) and error["message"]
    assert error["correlationId"] == response.headers["x-correlation-id"]
    if retryable is not None:
        assert error["retryable"] is retryable
    return error


class FakeProbe(HostProbe):
    """Deterministic host: the real machine may sit at WARN with a lot of swap."""

    def __init__(self) -> None:
        super().__init__()
        self.pressure = "NORMAL"
        self.free = 500 * GIB
        self.swap = 0
        self.metal = True

    def memory_pressure(self) -> str:
        return self.pressure

    def swap_used_bytes(self) -> int | None:
        return self.swap

    def free_disk_bytes(self, path: Path) -> int | None:
        return self.free

    def unified_memory_bytes(self) -> int:
        return 64 * GIB

    def process_resident_bytes(self) -> int | None:
        return 123456789

    def metal_available(self) -> bool:
        return self.metal


EXTRA_PROFILES = {
    "profiles": [
        {
            "profileKey": "mock.timeout",
            "profileRevision": REVISION,
            "executionBackend": "MOCK",
            "capabilities": ["SCRIPT"],
            "inputRoles": {"SCRIPT": []},
            "supportedOutputs": [],
            "venv": None,
            "runner": "mock_runner.py",
            "modelDir": None,
            "options": {"allowPromptDirectives": True},
            "timeoutSec": 1,
            "usesGpu": False,
        },
        {
            "profileKey": "mock.gpu",
            "profileRevision": REVISION,
            "executionBackend": "MOCK",
            "capabilities": ["SCRIPT"],
            "inputRoles": {"SCRIPT": []},
            "supportedOutputs": [],
            "venv": None,
            "runner": "mock_runner.py",
            "modelDir": None,
            "options": {"allowPromptDirectives": True},
            "timeoutSec": 60,
            "usesGpu": True,
        },
        {
            "profileKey": "mock.disabled",
            "profileRevision": REVISION,
            "executionBackend": "MOCK",
            "capabilities": ["SCRIPT"],
            "inputRoles": {"SCRIPT": []},
            "supportedOutputs": [],
            "venv": None,
            "runner": "mock_runner.py",
            "modelDir": None,
            "enabled": False,
            "usesGpu": False,
        },
        {
            # A deterministic profile that opted into the content-addressed artifact cache.
            "profileKey": "mock.cached",
            "profileRevision": REVISION,
            "executionBackend": "MOCK",
            "capabilities": ["IMAGE_EDIT"],
            "inputRoles": {"IMAGE_EDIT": ["source_image"]},
            "supportedOutputs": [{"width": 768, "height": 1344}],
            "venv": None,
            "runner": "mock_runner.py",
            "modelDir": None,
            "options": {"allowPromptDirectives": True, "artifactCache": True},
            "usesGpu": False,
        },
        {
            "profileKey": "mock.env",
            "profileRevision": REVISION,
            "executionBackend": "MOCK",
            "capabilities": ["SCRIPT"],
            "inputRoles": {"SCRIPT": []},
            "supportedOutputs": [],
            "venv": None,
            "runner": "env_runner.py",
            "modelDir": None,
            "usesGpu": False,
        },
        {
            # Shaped like a real MLX profile: own venv, a model pack, the GPU lock. The runner is still the mock.
            "profileKey": "fake.mlx",
            "profileRevision": "rev-7",
            "executionBackend": "MLX_NATIVE",
            "capabilities": ["IMAGE_GENERATE"],
            "inputRoles": {"IMAGE_GENERATE": []},
            "supportedOutputs": [{"width": 64, "height": 64}],
            "venv": "fake-venv",
            "runner": "mock_runner.py",
            "modelDir": "org/pack",
            "modelDigest": "sha256:abc",
            "source": {"repo": "https://example.invalid/x", "commit": "deadbeef", "packages": {}},
            "options": {"allowPromptDirectives": True, "secretOption": "not-exposed"},
            "timeoutSec": 60,
            "smokeStatus": "PASS",
        },
        {
            "profileKey": "missing.mlx",
            "profileRevision": REVISION,
            "executionBackend": "MLX_NATIVE",
            "capabilities": ["SCRIPT"],
            "inputRoles": {"SCRIPT": []},
            "supportedOutputs": [],
            "venv": "no-such-venv",
            "runner": "mock_runner.py",
            "modelDir": "org/not-downloaded",
        },
    ]
}

ENV_RUNNER = '''
import argparse, json, os
from pathlib import Path
p = argparse.ArgumentParser(); p.add_argument("--job"); a = p.parse_args()
job = json.loads(Path(a.job).read_text())
out = Path(job["outDir"])
print(json.dumps({"event": "progress", "stage": "LOADING", "progress": 1.0}), flush=True)
print("this is not a protocol line", flush=True)
print(json.dumps({"event": "progress", "stage": "RUNNING", "progress": 0.5}), flush=True)
print(json.dumps({"event": "progress", "stage": "RUNNING", "progress": 0.2}), flush=True)
print(json.dumps({"event": "progress", "stage": "LOADING", "progress": 0.1}), flush=True)
(out / "env.json").write_text(json.dumps({"env": dict(os.environ), "cwd": os.getcwd(), "job": job}))
(out / "runner-result.json").write_text(json.dumps({"artifacts": [{"role": "json", "file": "env.json", "contentType": "application/json"}], "metrics": {"loadSec": 0.25, "inferenceSec": 1.5, "mlxPeakBytes": 4096, "custom": "x"}, "error": None}))
'''


class Client:
    """TestClient plus the helpers the tests need."""

    def __init__(self, env: "Env", settings: Settings) -> None:
        self.env = env
        self.settings = settings
        self.app = create_app(settings, env.probe)
        self.worker = self.app.state.worker
        self.http = TestClient(self.app, headers=AUTH)
        self.http.__enter__()
        self.stopped = False

    def stop(self) -> None:
        if not self.stopped:
            self.stopped = True
            self.http.__exit__(None, None, None)

    def get(self, path: str, **kwargs):
        return self.http.get(path, **kwargs)

    def post(self, path: str, **kwargs):
        return self.http.post(path, **kwargs)

    def submit(self, **overrides):
        return self.http.post("/v1/jobs", json=job_request(**overrides))

    def accept(self, **overrides) -> str:
        response = self.submit(**overrides)
        assert response.status_code == 202, response.text
        body = response.json()
        assert_schema("jobStatus", body)
        return body["workerJobId"]

    def status(self, job_id: str) -> dict:
        response = self.http.get(f"/v1/jobs/{job_id}")
        assert response.status_code == 200, response.text
        body = response.json()
        assert_schema("jobStatus", body)
        return body

    def wait(self, job_id: str, statuses=TERMINAL, timeout: float = 30.0, interval: float = 0.02) -> list[dict]:
        """Poll until the job reaches one of `statuses`. Returns every distinct observation, schema-checked."""
        history: list[dict] = []
        deadline = time.monotonic() + timeout
        while True:
            body = self.status(job_id)
            if not history or history[-1] != body:
                history.append(body)
            if body["status"] in statuses:
                return history
            if body["status"] in TERMINAL:
                raise AssertionError(f"job ended as {body} while waiting for {statuses}")
            if time.monotonic() > deadline:
                raise AssertionError(f"job stuck: {body} (waiting for {statuses})")
            time.sleep(interval)

    def artifact_path(self, artifact: dict) -> Path:
        return self.settings.artifact_dir / artifact["objectKey"]


class Env:
    def __init__(self, tmp_path: Path) -> None:
        self.tmp = tmp_path
        self.home = tmp_path / "AIStudio"
        self.profiles_dir = tmp_path / "profiles.d"
        self.runners_dir = tmp_path / "runners"
        self.probe = FakeProbe()
        self.clients: list[Client] = []

        self.profiles_dir.mkdir()
        shutil.copy(SERVICE_DIR / "profiles.d" / "mock.json", self.profiles_dir / "mock.json")  # the shipped file
        (self.profiles_dir / "test-extra.json").write_text(json.dumps(EXTRA_PROFILES))
        self.runners_dir.mkdir()
        shutil.copy(SERVICE_DIR / "runners" / "mock_runner.py", self.runners_dir / "mock_runner.py")
        (self.runners_dir / "env_runner.py").write_text(ENV_RUNNER)

        venv_bin = self.home / "venvs" / "fake-venv" / "bin"
        venv_bin.mkdir(parents=True)
        (venv_bin / "python").symlink_to(sys.executable)
        (self.home / "models" / "org" / "pack").mkdir(parents=True)
        (self.home / "staging" / "inputs").mkdir(parents=True)

    def settings(self, **overrides) -> Settings:
        values: dict[str, Any] = dict(
            home=self.home,
            token=TOKEN,
            enable_mock=True,
            profiles_dir=self.profiles_dir,
            runners_dir=self.runners_dir,
            ffprobe="/opt/homebrew/bin/ffprobe" if Path("/opt/homebrew/bin/ffprobe").exists() else shutil.which("ffprobe"),
            queue_max=8,
            min_free_disk_bytes=100 * GIB,
            cancel_grace_sec=3.0,
            sample_interval_sec=0.1,
            max_swap_growth_bytes=0,
            critical_sec=0,
            gpu_lock_wait_sec=30.0,
            worker_id="test-worker",
            hardware_profile_id="m1max-64gb",
        )
        values.update(overrides)
        return Settings(**values)

    def start(self, **overrides) -> Client:
        client = Client(self, self.settings(**overrides))
        self.clients.append(client)
        return client

    def stage(self, asset_id: str, data: bytes = b"\x89PNG\r\n\x1a\nfake", ext: str = "png") -> str:
        path = self.home / "staging" / "inputs" / f"{asset_id}.{ext}"
        path.write_bytes(data)
        return hashlib.sha256(data).hexdigest()

    def close(self) -> None:
        for client in self.clients:
            client.stop()


@pytest.fixture
def env(tmp_path, monkeypatch):
    home = tmp_path / "AIStudio"
    monkeypatch.setenv("ACS_LOCAL_HOME", str(home))  # tools/gpu_lock.py reads it; never the real ~/AIStudio
    monkeypatch.delenv("ACS_LOCAL_INFERENCE_TOKEN", raising=False)
    environment = Env(tmp_path)
    try:
        yield environment
    finally:
        environment.close()
    assert Path.home() / "AIStudio" != environment.home


@pytest.fixture
def client(env) -> Client:
    return env.start()


def job_request(**overrides) -> dict:
    body = {
        "attemptId": "attempt-1",
        "idempotencyKey": "attempt-1:" + "0" * 64,
        "profileKey": "mock.script",
        "capability": "SCRIPT",
        "requiredCapabilities": ["SCRIPT"],
        "executionMode": "LOCAL_ONLY",
        "manifestSha256": "0" * 64,
        "inputs": [],
        "output": {},
        "parameters": {"prompt": "hello", "seed": 1},
        "profileRevision": REVISION,
    }
    body.update(overrides)
    if "idempotencyKey" not in overrides:
        digest = hashlib.sha256(json.dumps(body, sort_keys=True).encode()).hexdigest()
        body["idempotencyKey"] = f"{body['attemptId']}:{digest}"
    return body


def video_request(prompt: str = "a cat", **overrides) -> dict:
    values = dict(
        profileKey="mock.video",
        capability="TEXT_TO_VIDEO",
        requiredCapabilities=["TEXT_TO_VIDEO"],
        output={"width": 480, "height": 848, "fps": 24, "durationMs": 1000},
        parameters={"prompt": prompt, "seed": 7},
    )
    values.update(overrides)
    return values


def slow(seconds: float = 60, extra: str = "") -> dict:
    """Parameters for a mock job that runs for `seconds` unless cancelled."""
    return {"prompt": f"slow [[mock: delaySec={seconds} steps=200 {extra}]]", "seed": 1}
