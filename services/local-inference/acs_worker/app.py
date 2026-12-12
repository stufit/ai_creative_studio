"""HTTP API of the local inference worker (PROTOCOL.md §2)."""
from __future__ import annotations

import contextlib
import fcntl
import hmac
import json
import logging
import os
import re
import time
import uuid
from typing import Any

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from starlette.concurrency import run_in_threadpool
from starlette.exceptions import HTTPException as StarletteHTTPException
from starlette.responses import JSONResponse, Response

from . import PROTOCOL_VERSION, __version__
from . import store as st
from .config import Settings
from .errors import ApiError, not_found, unprocessable
from .host import PRESSURE_RANK, HostProbe
from .profiles import ProfileRegistry
from .scheduler import Scheduler
from .store import DuplicateIdempotencyKey, Job, JobStore, now_iso
from .validation import RequestValidator, check_profile, is_safe_id, request_sha256, resolve_inputs

log = logging.getLogger("acs_worker.http")

CORRELATION_HEADER = "X-Correlation-Id"
_CORRELATION_RE = re.compile(r"^[A-Za-z0-9._:-]{1,128}$")
MAX_BODY_BYTES = 1024 * 1024
LIVE_PATH = "/v1/health/live"


def _reject_constant(name: str) -> Any:
    raise ValueError(f"{name} is not valid JSON")


class Worker:
    """Everything one worker process owns. `create_app` wires it to HTTP."""

    def __init__(self, settings: Settings, probe: HostProbe | None = None) -> None:
        self.settings = settings
        self.probe = probe or HostProbe()
        self.validator = RequestValidator(settings.schema_path)
        self.profiles = ProfileRegistry(settings)
        self.store = JobStore(settings.sqlite_path)
        self.scheduler = Scheduler(settings, self.store, self.profiles)
        self.shutting_down = False
        self.started = False
        self._instance_lock: int | None = None

    # --- lifecycle --------------------------------------------------------------------------------------------
    def start(self) -> None:
        # tools/gpu_lock.py derives the lock path from this variable; keep it equal to the worker's home.
        os.environ["ACS_LOCAL_HOME"] = str(self.settings.home)
        self._take_instance_lock()
        self.scheduler.start()
        self.started = True
        installed = [p.key for p in self.profiles.installed()]
        log.info("worker %s ready: home=%s installed profiles=%s", self.settings.worker_id, self.settings.home, installed)

    def stop(self) -> None:
        self.shutting_down = True
        self.scheduler.stop()
        self.store.close()
        if self._instance_lock is not None:
            os.close(self._instance_lock)  # closing the descriptor releases the flock
            self._instance_lock = None

    def _take_instance_lock(self) -> None:
        """Two workers on one home would both run the queue and double-book the single GPU slot."""
        self.settings.run_dir.mkdir(parents=True, exist_ok=True)
        fd = os.open(self.settings.run_dir / "worker.lock", os.O_RDWR | os.O_CREAT, 0o600)
        try:
            fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            os.close(fd)
            raise RuntimeError(f"another acs-worker already runs on {self.settings.home}") from None
        self._instance_lock = fd

    # --- health -----------------------------------------------------------------------------------------------
    def draining(self) -> bool:
        return self.shutting_down or self.settings.drain_file.exists()

    def _free_disk(self) -> int | None:
        values = [self.probe.free_disk_bytes(p) for p in (self.settings.artifact_dir, self.settings.cache_jobs_dir)]
        known = [v for v in values if v is not None]
        return min(known) if known else None

    def _disk_ok(self) -> bool:
        free = self._free_disk()
        return free is None or free >= self.settings.min_free_disk_bytes

    def _memory_ok(self, pressure: str | None = None) -> bool:
        level = self.settings.memory_block_level
        if level == "OFF":
            return True
        pressure = pressure or self.probe.memory_pressure()
        return PRESSURE_RANK.get(pressure, 0) < PRESSURE_RANK[level]

    def _asset_paths_ok(self) -> bool:
        for path in (self.settings.staging_dir, self.settings.artifact_dir, self.settings.cache_jobs_dir):
            if not path.is_dir() or not os.access(path, os.R_OK | os.W_OK | os.X_OK):
                return False
        return True

    def health(self) -> dict[str, Any]:
        draining = self.draining()
        slots = self.scheduler.slots()
        checks = {
            "assetPaths": self._asset_paths_ok(),
            "disk": self._disk_ok(),
            "memory": self._memory_ok(),
            "metal": self.probe.metal_available(),
        }
        reasons: list[str] = []
        if draining:
            reasons.append("DRAINING")
        if not checks["assetPaths"]:
            reasons.append("ASSET_PATHS_UNAVAILABLE")
        if not checks["disk"]:
            reasons.append("DISK_LOW")
        if not checks["memory"]:
            reasons.append("MEMORY_PRESSURE")
        if not checks["metal"]:
            reasons.append("DEVICE_UNSUPPORTED")
        if not self.scheduler.alive:
            reasons.append("SCHEDULER_NOT_RUNNING")
        if not self.settings.ffprobe or not os.path.isfile(self.settings.ffprobe):
            reasons.append("FFPROBE_MISSING")
        if draining:
            status = "DRAINING"
        elif reasons:
            status = "UNHEALTHY"
        elif slots["busy"] or slots["queued"]:
            status = "BUSY"
        else:
            status = "READY"
        return {
            "ready": not reasons,
            "protocolVersion": PROTOCOL_VERSION,
            "status": status,
            "draining": draining,
            "slots": slots,
            "checks": checks,
            "reasons": reasons,
        }

    def resources(self) -> dict[str, Any]:
        return {
            "unifiedMemoryBytes": self.probe.unified_memory_bytes(),
            "processResidentBytes": self.probe.process_resident_bytes(),
            "mlxPeakBytes": self.store.last_mlx_peak_bytes(),
            "swapBytes": self.probe.swap_used_bytes(),
            "memoryPressure": self.probe.memory_pressure(),
            "availableDiskBytes": self._free_disk(),
        }

    def worker(self) -> dict[str, Any]:
        installed = self.profiles.installed()
        backends = list(dict.fromkeys(p.backend for p in installed)) or ["MLX_NATIVE"]
        return {
            "workerId": self.settings.worker_id,
            "workerVersion": __version__,
            "protocolVersion": PROTOCOL_VERSION,
            "platform": "macOS",
            "architecture": "arm64",
            "hardwareProfileId": self.settings.hardware_profile_id,
            "device": "Metal",
            "executionBackends": backends,
            "maxConcurrency": 1,
            "status": self.health()["status"] if self.started else "STARTING",
            "heartbeatAt": now_iso(),
            "installedProfileKeys": [p.key for p in installed],
            "resources": self.resources(),
        }

    # --- jobs -------------------------------------------------------------------------------------------------
    def _busy(self, status: int, code: str, message: str) -> ApiError:
        return ApiError(status, code, message, retryable=True, retry_after=self.settings.retry_after_sec)

    def _replay(self, existing: Job, digest: str) -> tuple[int, dict[str, Any]]:
        if existing.request_sha256 != digest:
            raise ApiError(409, "IDEMPOTENCY_CONFLICT", "idempotencyKey was already used with a different request")
        return 200, existing.to_status()

    def submit(self, raw: bytes) -> tuple[int, dict[str, Any]]:
        try:
            body = json.loads(raw.decode("utf-8"), parse_constant=_reject_constant)
        except (ValueError, RecursionError):
            raise unprocessable("INVALID_REQUEST", "request body is not valid JSON") from None
        self.validator.validate_job_request(body)
        digest = request_sha256(body)

        # A replay must get its answer even when the worker would refuse new work or the staged files are gone.
        existing = self.store.get_by_idempotency_key(body["idempotencyKey"])
        if existing is not None:
            return self._replay(existing, digest)

        if self.draining():
            raise self._busy(503, "DRAINING", "worker is draining and accepts no new jobs")

        profile = check_profile(self.profiles.get_installed(body["profileKey"]), body)
        inputs = resolve_inputs(self.settings.staging_dir, body["inputs"])

        if not self._disk_ok():
            raise self._busy(503, "DISK_LOW", "free disk space is below the worker's floor")
        if not self._memory_ok():
            raise self._busy(503, "MEMORY_PRESSURE", "host memory pressure is too high to accept a job")

        try:
            job = self.store.insert(
                attempt_id=body["attemptId"],
                idempotency_key=body["idempotencyKey"],
                request_sha256=digest,
                request=body,
                inputs=inputs,
                profile_key=profile.key,
                max_outstanding=1 + self.settings.queue_max,
            )
        except DuplicateIdempotencyKey:  # two submissions of the same key raced
            existing = self.store.get_by_idempotency_key(body["idempotencyKey"])
            assert existing is not None
            return self._replay(existing, digest)
        if job is None:
            raise self._busy(429, "QUEUE_FULL", "the worker queue is full")
        self.scheduler.notify()
        return 202, job.to_status()

    def get_job(self, worker_job_id: str) -> Job:
        job = self.store.get(worker_job_id) if is_safe_id(worker_job_id) else None
        if job is None:
            raise not_found("JOB_NOT_FOUND", "no such job on this worker")
        return job


def _correlation_id(request: Request) -> str:
    value = getattr(request.state, "correlation_id", None)
    if not value:
        header = request.headers.get(CORRELATION_HEADER, "")
        value = header if _CORRELATION_RE.fullmatch(header) else uuid.uuid4().hex
        request.state.correlation_id = value
    return value


def error_response(request: Request, status: int, code: str, message: str, retryable: bool = False, retry_after: int | None = None) -> JSONResponse:
    correlation_id = _correlation_id(request)
    headers = {CORRELATION_HEADER: correlation_id}
    if retry_after is not None:
        headers["Retry-After"] = str(retry_after)
    if status == 401:
        headers["WWW-Authenticate"] = "Bearer"
    body = {"error": {"code": code, "retryable": retryable, "message": message, "correlationId": correlation_id}}
    return JSONResponse(body, status_code=status, headers=headers)


def create_app(settings: Settings, probe: HostProbe | None = None) -> FastAPI:
    worker = Worker(settings, probe)

    @contextlib.asynccontextmanager
    async def lifespan(_app: FastAPI):
        await run_in_threadpool(worker.start)
        try:
            yield
        finally:
            await run_in_threadpool(worker.stop)

    app = FastAPI(title="ACS local inference worker", version=__version__, lifespan=lifespan, docs_url=None, redoc_url=None, openapi_url=None)
    app.state.worker = worker

    @app.middleware("http")
    async def envelope(request: Request, call_next) -> Response:
        correlation_id = _correlation_id(request)
        started = time.monotonic()
        response: Response
        if request.url.path != LIVE_PATH and not _authorised(request, settings):
            response = error_response(request, 401, "UNAUTHORIZED", "missing or invalid bearer token")
        else:
            try:
                response = await call_next(request)
            except Exception:  # noqa: BLE001
                log.exception("unhandled error cid=%s", correlation_id)
                response = error_response(request, 500, "INTERNAL_ERROR", "internal worker error", retryable=True)
        response.headers[CORRELATION_HEADER] = correlation_id
        log.info("%s %s -> %d %.0fms cid=%s", request.method, request.url.path, response.status_code, (time.monotonic() - started) * 1000, correlation_id)
        return response

    @app.exception_handler(ApiError)
    async def on_api_error(request: Request, exc: ApiError) -> JSONResponse:
        return error_response(request, exc.status, exc.code, exc.message, exc.retryable, exc.retry_after)

    @app.exception_handler(StarletteHTTPException)
    async def on_http_error(request: Request, exc: StarletteHTTPException) -> JSONResponse:
        code = {404: "NOT_FOUND", 405: "METHOD_NOT_ALLOWED"}.get(exc.status_code, "HTTP_ERROR")
        return error_response(request, exc.status_code, code, str(exc.detail))

    @app.exception_handler(RequestValidationError)
    async def on_validation_error(request: Request, _exc: RequestValidationError) -> JSONResponse:
        return error_response(request, 422, "INVALID_REQUEST", "request is not valid")

    # --- health, inventory ------------------------------------------------------------------------------------
    @app.get(LIVE_PATH)
    def live() -> dict[str, str]:
        return {"status": "ok"}

    @app.get("/v1/health/ready")
    def ready() -> JSONResponse:
        body = worker.health()
        return JSONResponse(body, status_code=200 if body["ready"] else 503)

    @app.get("/v1/worker")
    def get_worker() -> dict[str, Any]:
        return worker.worker()

    @app.get("/v1/resources")
    def get_resources() -> dict[str, Any]:
        return worker.resources()

    @app.get("/v1/models")
    def get_models() -> dict[str, Any]:
        return {"models": [p.to_model() for p in worker.profiles.installed()]}

    @app.get("/v1/models/{profile_key}/capabilities")
    def get_model(profile_key: str) -> dict[str, Any]:
        profile = worker.profiles.get_installed(profile_key)
        if profile is None:
            raise not_found("MODEL_NOT_INSTALLED", "profile is not installed on this worker")
        return profile.to_model()

    # --- jobs -------------------------------------------------------------------------------------------------
    @app.post("/v1/jobs")
    async def post_job(request: Request) -> JSONResponse:
        declared = request.headers.get("content-length", "")
        if declared.isdigit() and int(declared) > MAX_BODY_BYTES:
            raise ApiError(413, "PAYLOAD_TOO_LARGE", "request body is too large")
        chunks: list[bytes] = []
        size = 0
        async for chunk in request.stream():
            size += len(chunk)
            if size > MAX_BODY_BYTES:
                raise ApiError(413, "PAYLOAD_TOO_LARGE", "request body is too large")
            chunks.append(chunk)
        status, body = await run_in_threadpool(worker.submit, b"".join(chunks))
        return JSONResponse(body, status_code=status)

    @app.get("/v1/jobs")
    def find_job(request: Request) -> dict[str, Any]:
        key = request.query_params.get("idempotencyKey")
        if not key:
            raise unprocessable("INVALID_REQUEST", "idempotencyKey query parameter is required")
        job = worker.store.get_by_idempotency_key(key)
        if job is None:
            raise not_found("JOB_NOT_FOUND", "no job with this idempotencyKey")
        return job.to_status()

    @app.get("/v1/jobs/{worker_job_id}")
    def get_job(worker_job_id: str) -> dict[str, Any]:
        return worker.get_job(worker_job_id).to_status()

    @app.get("/v1/jobs/{worker_job_id}/metrics")
    def get_job_metrics(worker_job_id: str) -> dict[str, Any]:
        job = worker.get_job(worker_job_id)
        live = worker.scheduler.live_metrics(worker_job_id) if job.status in st.ACTIVE else None
        return job.to_metrics(live)

    @app.post("/v1/jobs/{worker_job_id}/cancel")
    def cancel_job(worker_job_id: str) -> JSONResponse:
        worker.get_job(worker_job_id)
        job, accepted = worker.scheduler.cancel(worker_job_id)
        if job is None:
            raise not_found("JOB_NOT_FOUND", "no such job on this worker")
        return JSONResponse(job.to_status(), status_code=202 if accepted else 200)

    return app


def _authorised(request: Request, settings: Settings) -> bool:
    if not settings.token:
        return True  # only reachable with ACS_LOCAL_INFERENCE_ALLOW_NO_TOKEN=true
    scheme, _, provided = request.headers.get("authorization", "").partition(" ")
    if scheme.lower() != "bearer" or not provided:
        return False
    return hmac.compare_digest(provided.strip().encode("utf-8"), settings.token.encode("utf-8"))
