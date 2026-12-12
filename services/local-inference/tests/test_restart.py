"""Restart recovery: LOADING/RUNNING → FAILED WORKER_RESTARTED, QUEUED re-queued, orphan runners killed."""
from __future__ import annotations

import json
import os
import signal
import socket
import subprocess
import sys
import time
import urllib.error
import urllib.request

from acs_worker import store as st
from acs_worker.store import JobStore
from acs_worker.validation import request_sha256

from conftest import SERVICE_DIR, TOKEN, assert_schema, job_request, slow

RESTARTED = {"code": "WORKER_RESTARTED", "retryable": True}


def insert(store: JobStore, status: str, **overrides):
    request = job_request(attemptId=f"attempt-{status.lower()}", **overrides)
    job = store.insert(attempt_id=request["attemptId"], idempotency_key=request["idempotencyKey"], request_sha256=request_sha256(request), request=request, inputs=[], profile_key=request["profileKey"])
    if status != st.QUEUED:
        assert store.transition(job.worker_job_id, (st.QUEUED,), status, progress=0.4)
    return job.worker_job_id, request


def test_recovery_from_a_crashed_worker(env):
    """The database is exactly what a killed worker leaves behind."""
    settings = env.settings()
    store = JobStore(settings.sqlite_path)
    loading, _ = insert(store, st.LOADING)
    running, running_request = insert(store, st.RUNNING)
    cancelling, _ = insert(store, st.CANCEL_REQUESTED)
    queued_first, _ = insert(store, st.QUEUED, parameters={"prompt": "first"})
    queued_second, _ = insert(store, st.QUEUED, parameters={"prompt": "second"})
    store.close()

    # Debris: files published without a SUCCEEDED commit, a half-moved staging directory, a partial out dir.
    orphan_artifacts = settings.artifact_dir / "jobs" / running
    orphan_artifacts.mkdir(parents=True)
    (orphan_artifacts / "video.mp4").write_bytes(b"partial")
    (settings.incoming_dir / loading).mkdir(parents=True)
    (settings.incoming_dir / loading / "image.png").write_bytes(b"partial")
    (settings.cache_jobs_dir / running / "out").mkdir(parents=True)
    (settings.cache_jobs_dir / running / "out" / "video.mp4").write_bytes(b"partial")

    client = env.start()
    for job_id in (loading, running):
        status = client.status(job_id)
        assert status["status"] == "FAILED" and status["artifacts"] == []
        assert {k: status["error"][k] for k in RESTARTED} == RESTARTED
        assert status["progress"] == 0.4  # never reset, never bumped
    cancelled = client.status(cancelling)
    assert cancelled["status"] == "CANCELLED" and cancelled["error"]["code"] == "CANCELLED"
    assert not orphan_artifacts.exists()
    assert not settings.incoming_dir.exists()
    assert not (settings.cache_jobs_dir / running / "out").exists()

    # Queued jobs run again, in their original order.
    first = client.wait(queued_first, ("SUCCEEDED",))[-1]
    second = client.wait(queued_second, ("SUCCEEDED",))[-1]
    assert first["artifacts"] and second["artifacts"]
    metrics = [client.get(f"/v1/jobs/{job_id}/metrics").json() for job_id in (queued_first, queued_second)]
    assert metrics[0]["finishedAt"] <= metrics[1]["startedAt"]

    # The failed attempt is still reachable through its idempotency key; a replay does not start it again.
    replay = client.post("/v1/jobs", json=running_request)
    assert replay.status_code == 200 and replay.json()["workerJobId"] == running and replay.json()["status"] == "FAILED"
    found = client.get("/v1/jobs", params={"idempotencyKey": running_request["idempotencyKey"]})
    assert found.status_code == 200 and found.json()["status"] == "FAILED"


def test_graceful_shutdown_fails_the_running_job_and_keeps_the_queue(env):
    first = env.start()
    running = first.accept(parameters=slow(60))
    first.wait(running, ("RUNNING",))
    queued = first.accept(attemptId="attempt-2", parameters={"prompt": "queued job"})
    cancelled = first.accept(attemptId="attempt-3")
    assert first.post(f"/v1/jobs/{cancelled}/cancel").json()["status"] == "CANCELLED"
    first.stop()

    job_dir = str(first.settings.cache_jobs_dir / running)
    processes = subprocess.run(["/bin/ps", "-axo", "command="], capture_output=True, text=True).stdout
    assert job_dir not in processes  # the runner was terminated with the worker

    second = env.start()
    status = second.status(running)
    assert status["status"] == "FAILED" and {k: status["error"][k] for k in RESTARTED} == RESTARTED
    assert second.status(cancelled)["status"] == "CANCELLED"
    final = second.wait(queued, ("SUCCEEDED",))[-1]
    assert json.loads(second.artifact_path(final["artifacts"][0]).read_text())["text"] == "[mock] queued job"
    assert second.get("/v1/health/ready").json()["status"] == "READY"


def test_succeeded_job_survives_restart_unchanged(env):
    first = env.start()
    job_id = first.accept()
    final = first.wait(job_id, ("SUCCEEDED",))[-1]
    first.stop()
    second = env.start()
    assert second.status(job_id) == final
    assert second.artifact_path(final["artifacts"][0]).is_file()
    response = second.post(f"/v1/jobs/{job_id}/cancel")
    assert response.status_code == 200 and response.json() == final


# --- the real process: `python -m acs_worker`, SIGKILL, restart -------------------------------------------------
def free_port() -> int:
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        return sock.getsockname()[1]


def call(port: int, method: str, path: str, body: dict | None = None, token: str | None = TOKEN):
    request = urllib.request.Request(f"http://127.0.0.1:{port}{path}", method=method, data=json.dumps(body).encode() if body is not None else None)
    if token:
        request.add_header("Authorization", f"Bearer {token}")
    try:
        with urllib.request.urlopen(request, timeout=10) as response:
            return response.status, json.loads(response.read())
    except urllib.error.HTTPError as error:
        return error.code, json.loads(error.read())


def launch(env, port: int) -> subprocess.Popen:
    environment = {
        **os.environ,
        "ACS_LOCAL_HOME": str(env.home),
        "ACS_LOCAL_INFERENCE_TOKEN": TOKEN,
        "ACS_LOCAL_INFERENCE_PORT": str(port),
        "ACS_LOCAL_INFERENCE_ENABLE_MOCK": "true",
        "ACS_LOCAL_INFERENCE_PROFILES_DIR": str(env.profiles_dir),
        "ACS_LOCAL_INFERENCE_RUNNERS_DIR": str(env.runners_dir),
        "ACS_LOCAL_MIN_FREE_DISK_GB": "0",
        "ACS_LOCAL_MEMORY_BLOCK_LEVEL": "OFF",
        "ACS_LOCAL_MAX_SWAP_GROWTH_GB": "0",
        "ACS_LOCAL_CRITICAL_SEC": "0",
    }
    log = open(env.tmp / f"worker-{port}.log", "ab")
    process = subprocess.Popen([sys.executable, "-m", "acs_worker"], env=environment, cwd=SERVICE_DIR, stdout=log, stderr=log)
    deadline = time.monotonic() + 20
    while True:
        try:
            if call(port, "GET", "/v1/health/live", token=None) == (200, {"status": "ok"}):
                return process
        except (urllib.error.URLError, ConnectionError, OSError):
            pass
        assert process.poll() is None, (env.tmp / f"worker-{port}.log").read_text()
        assert time.monotonic() < deadline, "worker did not start"
        time.sleep(0.1)


def alive(pid: int) -> bool:
    try:
        os.kill(pid, 0)
        return True
    except OSError:
        return False


def test_real_process_kill_9_and_restart(env):
    port = free_port()
    worker = launch(env, port)
    runner_pid = None
    try:
        assert call(port, "GET", "/v1/worker", token=None)[0] == 401
        code, ready = call(port, "GET", "/v1/health/ready")
        assert code == 200 and ready["ready"] is True

        code, running = call(port, "POST", "/v1/jobs", job_request(parameters=slow(120)))
        assert code == 202
        code, queued = call(port, "POST", "/v1/jobs", job_request(attemptId="attempt-2", parameters={"prompt": "after restart"}))
        assert code == 202
        deadline = time.monotonic() + 20
        while call(port, "GET", f"/v1/jobs/{running['workerJobId']}")[1]["status"] != "RUNNING":
            assert time.monotonic() < deadline
            time.sleep(0.05)

        job_dir = str(env.home / "cache" / "jobs" / running["workerJobId"])
        listing = subprocess.run(["/bin/ps", "-axo", "pid=,command="], capture_output=True, text=True).stdout
        runner_pid = next(int(line.split()[0]) for line in listing.splitlines() if job_dir in line)

        worker.send_signal(signal.SIGKILL)
        worker.wait(timeout=10)
        assert alive(runner_pid)  # the runner outlived the worker: exactly what recovery has to clean up

        worker = launch(env, port)
        code, status = call(port, "GET", f"/v1/jobs/{running['workerJobId']}")
        assert code == 200
        assert_schema("jobStatus", status)
        assert status["status"] == "FAILED"
        assert status["error"]["code"] == "WORKER_RESTARTED" and status["error"]["retryable"] is True
        assert not alive(runner_pid)  # the orphan no longer holds the GPU

        deadline = time.monotonic() + 20
        while True:
            code, status = call(port, "GET", f"/v1/jobs/{queued['workerJobId']}")
            if status["status"] == "SUCCEEDED":
                break
            assert status["status"] in ("QUEUED", "LOADING", "RUNNING") and time.monotonic() < deadline, status
            time.sleep(0.05)
        assert_schema("jobStatus", status)
        assert (env.home / "artifacts" / status["artifacts"][0]["objectKey"]).is_file()

        # Graceful stop: uvicorn finishes the lifespan shutdown, then re-raises the signal it caught.
        worker.send_signal(signal.SIGTERM)
        assert worker.wait(timeout=20) in (0, -signal.SIGTERM)
        assert "Application shutdown complete" in (env.tmp / f"worker-{port}.log").read_text()
    finally:
        if worker.poll() is None:
            worker.kill()
            worker.wait(timeout=10)
        if runner_pid and alive(runner_pid):
            os.kill(runner_pid, signal.SIGKILL)
