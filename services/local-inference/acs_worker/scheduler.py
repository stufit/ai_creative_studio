"""Single-slot scheduler: FIFO queue, one runner subprocess at a time, under the host GPU lock (PROTOCOL.md §3, §4).

States: QUEUED → LOADING → RUNNING → SUCCEEDED | FAILED, and CANCEL_REQUESTED → CANCELLED.
LOADING starts when the scheduler picks the job, so it also covers waiting for the host GPU lock.
"""
from __future__ import annotations

import contextlib
import json
import logging
import os
import shutil
import signal
import subprocess
import threading
import time
from pathlib import Path
from typing import Any

from . import artifact_cache
from . import store as st
from .config import Settings
from .host import GpuLockTimeout, ResourceSampler, host_gpu_lock
from .outputs import OutputInvalid, RunnerResult, publish, read_runner_result, stage_outputs
from .profiles import Profile, ProfileRegistry
from .store import Job, JobStore, now_iso
from .validation import file_sha256, is_safe_id

log = logging.getLogger("acs_worker.scheduler")

_RUNNER_ENV_DROP = ("ACS_LOCAL_INFERENCE_TOKEN",)


def _error(code: str, message: str, retryable: bool = False) -> dict[str, Any]:
    return {"code": code, "retryable": retryable, "message": message[:2000] or code}


CANCELLED_ERROR = _error("CANCELLED", "job was cancelled")


def _number(value: Any) -> float | int | None:
    if isinstance(value, bool) or not isinstance(value, (int, float)) or value != value or value < 0:
        return None
    return value


def _int(value: Any) -> int | None:
    value = _number(value)
    return int(value) if value is not None else None


def _tail(path: Path, limit: int = 400) -> str:
    try:
        with open(path, "rb") as handle:
            handle.seek(0, os.SEEK_END)
            handle.seek(max(0, handle.tell() - 4096))
            text = handle.read().decode("utf-8", "replace")
    except OSError:
        return ""
    lines = [line.strip() for line in text.splitlines() if line.strip()]
    return lines[-1][-limit:] if lines else ""


class _Active:
    """The one job that currently owns the slot."""

    def __init__(self, job_id: str) -> None:
        self.job_id = job_id
        self.cancel = threading.Event()
        self.proc: subprocess.Popen | None = None
        self.sampler: ResourceSampler | None = None
        self.watchdog: str | None = None
        self.cache_key: str | None = None


class Scheduler:
    def __init__(self, settings: Settings, store: JobStore, profiles: ProfileRegistry) -> None:
        self.settings = settings
        self.store = store
        self.profiles = profiles
        self._wake = threading.Event()
        self._stop = threading.Event()
        self._thread: threading.Thread | None = None
        self._active: _Active | None = None
        # Serialises "publish artifacts + mark SUCCEEDED" against "cancel", so a succeeded job is never flipped
        # and a cancelled job never has published artifacts.
        self._state_lock = threading.Lock()

    # --- lifecycle --------------------------------------------------------------------------------------------
    def start(self) -> None:
        for directory in (
            self.settings.staging_dir,
            self.settings.artifact_dir / "jobs",
            self.settings.cache_jobs_dir,
            self.settings.run_dir,
        ):
            directory.mkdir(parents=True, exist_ok=True)
        self.recover()
        self._stop.clear()
        self._thread = threading.Thread(target=self._loop, name="acs-scheduler", daemon=True)
        self._thread.start()

    def stop(self) -> None:
        """Stop taking jobs. A running runner is terminated and its job fails with WORKER_RESTARTED (retryable)."""
        self._stop.set()
        self._wake.set()
        thread = self._thread
        if thread and thread.is_alive():
            thread.join(timeout=self.settings.cancel_grace_sec + 15)
        self._thread = None

    @property
    def alive(self) -> bool:
        return bool(self._thread and self._thread.is_alive())

    def notify(self) -> None:
        self._wake.set()

    def slots(self) -> dict[str, int]:
        busy = 1 if self.store.count(st.ACTIVE) else 0
        return {"max": 1, "busy": busy, "queued": self.store.count((st.QUEUED,))}

    # --- restart recovery -------------------------------------------------------------------------------------
    def recover(self) -> None:
        """LOADING/RUNNING → FAILED WORKER_RESTARTED, CANCEL_REQUESTED → CANCELLED, QUEUED stays queued."""
        for job in self.store.list_by_status(st.ACTIVE):
            self._kill_orphan(job)
            finished = now_iso()
            if job.status == st.CANCEL_REQUESTED:
                self.store.transition(job.worker_job_id, (st.CANCEL_REQUESTED,), st.CANCELLED, error=CANCELLED_ERROR, finished_at=finished, runner_pid=None)
            else:
                self.store.transition(
                    job.worker_job_id,
                    (st.LOADING, st.RUNNING),
                    st.FAILED,
                    error=_error("WORKER_RESTARTED", "worker restarted while the job was running", retryable=True),
                    finished_at=finished,
                    runner_pid=None,
                )
            # A crash between publishing and the SUCCEEDED commit leaves files nobody was told about.
            shutil.rmtree(self.settings.artifact_dir / "jobs" / job.worker_job_id, ignore_errors=True)
            shutil.rmtree(self._job_dir(job.worker_job_id) / "out", ignore_errors=True)
            log.warning("recovered job %s from %s", job.worker_job_id, job.status)
        shutil.rmtree(self.settings.incoming_dir, ignore_errors=True)
        queued = self.store.count((st.QUEUED,))
        if queued:
            log.info("re-queued %d job(s) after restart", queued)
            self._wake.set()

    def _kill_orphan(self, job: Job) -> None:
        """A runner outlives a killed worker (own session). Never let it share the GPU with the next job."""
        pid = job.runner_pid
        if not pid or pid <= 1:
            return
        try:
            command = subprocess.run(["/bin/ps", "-o", "command=", "-p", str(pid)], capture_output=True, text=True, timeout=5).stdout
        except (OSError, subprocess.SubprocessError):
            return
        if str(self._job_dir(job.worker_job_id)) not in command:
            return  # pid is gone or was reused by an unrelated process
        log.warning("killing orphan runner %d of job %s", pid, job.worker_job_id)
        self._signal_group(pid, signal.SIGKILL)
        deadline = time.monotonic() + 10
        while time.monotonic() < deadline:
            try:
                os.kill(pid, 0)
            except OSError:
                return
            time.sleep(0.1)

    # --- cancel -----------------------------------------------------------------------------------------------
    def cancel(self, worker_job_id: str) -> tuple[Job | None, bool]:
        """Returns (job, accepted). accepted=False means the job was already terminal and is returned unchanged."""
        with self._state_lock:
            job = self.store.get(worker_job_id)
            if job is None:
                return None, False
            if job.status in st.TERMINAL:
                return job, False
            if job.status == st.CANCEL_REQUESTED:
                return job, True
            if self.store.transition(worker_job_id, (st.QUEUED,), st.CANCELLED, error=CANCELLED_ERROR, finished_at=now_iso()):
                return self.store.get(worker_job_id), True
            requested = self.store.transition(worker_job_id, (st.LOADING, st.RUNNING), st.CANCEL_REQUESTED)
            active = self._active
            if requested and active and active.job_id == worker_job_id:
                active.cancel.set()
            job = self.store.get(worker_job_id)
            return job, bool(job and job.status not in st.TERMINAL)

    # --- live metrics -----------------------------------------------------------------------------------------
    def live_metrics(self, worker_job_id: str) -> dict[str, Any]:
        active = self._active
        if not active or active.job_id != worker_job_id or active.sampler is None:
            return {}
        sampler = active.sampler
        return {
            "maxRssBytes": sampler.max_rss,
            "swapStartBytes": sampler.swap_start,
            "swapMaxBytes": sampler.swap_max,
            "memoryPressureMax": sampler.pressure_max,
        }

    # --- main loop --------------------------------------------------------------------------------------------
    def _loop(self) -> None:
        while not self._stop.is_set():
            try:
                job = self.store.claim_next()
            except Exception:  # noqa: BLE001 - the scheduler thread must not die
                log.exception("could not read the queue")
                job = None
            if job is None:
                self._wake.wait(timeout=1.0)
                self._wake.clear()
                continue
            active = _Active(job.worker_job_id)
            self._active = active
            try:
                self._run(job, active)
            except Exception as exc:  # noqa: BLE001
                log.exception("job %s crashed inside the worker", job.worker_job_id)
                self._reap(active)
                self._finish_failed(job.worker_job_id, _error("RUNNER_FAILED", f"worker error: {type(exc).__name__}: {exc}"), {})
            finally:
                self._active = None

    def _reap(self, active: _Active) -> None:
        """After a worker-side crash: no runner may be left behind holding the GPU."""
        proc = active.proc
        if proc is None:
            return
        self._signal_group(proc.pid, signal.SIGKILL)
        with contextlib.suppress(Exception):
            proc.wait(timeout=10)
        if active.sampler is not None:
            with contextlib.suppress(Exception):
                active.sampler.stop()
        with contextlib.suppress(Exception):
            self.store.set_runner(active.job_id, None)

    def _job_dir(self, worker_job_id: str) -> Path:
        if not is_safe_id(worker_job_id):
            raise ValueError("unsafe worker job id")
        return self.settings.cache_jobs_dir / worker_job_id

    def _run(self, job: Job, active: _Active) -> None:
        job_id = job.worker_job_id
        current = self.store.get(job_id)
        if current is not None and current.status == st.CANCEL_REQUESTED:
            active.cancel.set()  # cancelled in the instant between being claimed and becoming the active job
        profile = self.profiles.get_installed(job.profile_key)
        if profile is None or not profile.enabled:
            self._finish_failed(job_id, _error("MODEL_NOT_INSTALLED", f"profile {job.profile_key} is no longer installed"), {})
            return

        # The staged files were verified at accept time; verify again right before use.
        for item in job.inputs:
            try:
                actual = file_sha256(Path(item["path"]))
            except OSError:
                actual = None
            if actual != item["sha256"]:
                self._finish_failed(job_id, _error("INVALID_ASSET", f"asset {item['assetId']} changed or disappeared after the job was accepted"), {})
                return

        job_dir = self._job_dir(job_id)
        out_dir = job_dir / "out"
        shutil.rmtree(job_dir, ignore_errors=True)
        out_dir.mkdir(parents=True)
        input_path = job_dir / "runner-input.json"
        model_path = self.profiles.model_path(profile)
        request = job.request
        runner_input = {
            "profileKey": profile.key,
            "capability": request["capability"],
            "modelDir": str(model_path) if model_path is not None else None,
            "parameters": request["parameters"],
            "output": request["output"],
            "inputs": [{"role": i["role"], "assetId": i["assetId"], "path": i["path"]} for i in job.inputs],
            "outDir": str(out_dir),
            "options": artifact_cache.runner_options(profile.options),
        }
        input_path.write_text(json.dumps(runner_input, ensure_ascii=False, indent=2), encoding="utf-8")

        if artifact_cache.enabled(profile.options):
            active.cache_key = artifact_cache.cache_key(
                profile.key, request["capability"], profile.options, job.inputs, request["output"], request["parameters"])
            if not active.cancel.is_set() and artifact_cache.lookup(self.settings.artifact_cache_dir, active.cache_key, out_dir):
                self._finish_cached(job_id, out_dir, active.cache_key)
                return

        with contextlib.ExitStack() as stack:
            if active.cancel.is_set():
                self._finish_interrupted(job_id, "cancel", {})
                shutil.rmtree(out_dir, ignore_errors=True)
                return
            if profile.uses_gpu:
                outcome = self._acquire_gpu(stack, job_id, profile, active)
                if outcome is not None:
                    self._finish_interrupted(job_id, outcome, {})
                    shutil.rmtree(out_dir, ignore_errors=True)
                    return
            self._execute(job, profile, active, job_dir, out_dir, input_path)

    def _acquire_gpu(self, stack: contextlib.ExitStack, job_id: str, profile: Profile, active: _Active) -> str | None:
        """Wait for the host GPU lock in short slices so cancel and shutdown stay responsive."""
        deadline = time.monotonic() + self.settings.gpu_lock_wait_sec
        label = f"acs-worker job {job_id} ({profile.key})"
        while True:
            if active.cancel.is_set():
                return "cancel"
            if self._stop.is_set():
                return "shutdown"
            try:
                stack.enter_context(host_gpu_lock(label=label, wait_sec=0.5, poll_sec=0.1))
                return None
            except GpuLockTimeout:
                if time.monotonic() >= deadline:
                    return "lock-timeout"

    def _execute(self, job: Job, profile: Profile, active: _Active, job_dir: Path, out_dir: Path, input_path: Path) -> None:
        job_id = job.worker_job_id
        settings = self.settings
        command = [str(self.profiles.python_path(profile)), str(self.profiles.runner_path(profile)), "--job", str(input_path)]
        env = {k: v for k, v in os.environ.items() if k not in _RUNNER_ENV_DROP}
        env.update(
            HF_HUB_OFFLINE="1",
            TRANSFORMERS_OFFLINE="1",
            HF_DATASETS_OFFLINE="1",
            PYTHONUNBUFFERED="1",
            ACS_LOCAL_HOME=str(settings.home),
        )
        for name in ("VIRTUAL_ENV", "PYTHONHOME", "PYTHONPATH"):  # the runner lives in its own venv, not the worker's
            env.pop(name, None)
        if profile.venv is not None:
            venv_dir = settings.venvs_dir / profile.venv
            env["VIRTUAL_ENV"] = str(venv_dir)
            env["PATH"] = f"{venv_dir / 'bin'}{os.pathsep}{env.get('PATH', '')}"

        stderr_log = open(job_dir / "runner.stderr.log", "wb")
        try:
            proc = subprocess.Popen(
                command,
                cwd=job_dir,
                stdin=subprocess.DEVNULL,
                stdout=subprocess.PIPE,
                stderr=stderr_log,
                env=env,
                start_new_session=True,  # own process group: the whole tree can be killed
            )
        except OSError as exc:
            stderr_log.close()
            self._finish_failed(job_id, _error("RUNNER_FAILED", f"runner could not be started: {exc.strerror or exc}"), {})
            return

        started = time.monotonic()
        active.proc = proc
        self.store.set_runner(job_id, proc.pid, now_iso())

        def on_abort(reason: str) -> None:
            active.watchdog = reason

        sampler = ResourceSampler(
            proc.pid,
            interval_sec=settings.sample_interval_sec,
            max_swap_growth_bytes=settings.max_swap_growth_bytes,
            critical_sec=settings.critical_sec,
            on_abort=on_abort,
        ).start()
        active.sampler = sampler
        reader = threading.Thread(target=self._read_events, args=(job_id, proc, job_dir), name="acs-runner-stdout", daemon=True)
        reader.start()

        timeout = profile.timeout_sec or settings.default_timeout_sec
        deadline = started + timeout
        reason: str | None = None
        signalled_at = 0.0
        killed = False
        while True:
            try:
                proc.wait(timeout=0.05)
                break
            except subprocess.TimeoutExpired:
                pass
            now = time.monotonic()
            if reason is None:
                if active.cancel.is_set():
                    reason = "cancel"
                elif self._stop.is_set():
                    reason = "shutdown"
                elif active.watchdog:
                    reason = "watchdog"
                elif now >= deadline:
                    reason = "timeout"
                if reason:
                    log.info("job %s: terminating runner (%s)", job_id, reason)
                    with contextlib.suppress(OSError):
                        proc.send_signal(signal.SIGTERM)  # the runner stops at its next safe point (exit 143)
                    signalled_at = now
            elif not killed and now - signalled_at >= settings.cancel_grace_sec:
                log.warning("job %s: runner ignored SIGTERM for %.1fs, killing", job_id, settings.cancel_grace_sec)
                self._signal_group(proc.pid, signal.SIGKILL)
                killed = True

        exit_code = proc.returncode
        self._signal_group(proc.pid, signal.SIGKILL)  # nothing of the runner's tree may keep the GPU
        reader.join(timeout=5)
        stderr_log.close()
        sampled = sampler.stop()
        active.sampler = None
        active.proc = None
        self.store.set_runner(job_id, None)

        result: RunnerResult | None = None
        result_problem: str | None = None
        try:
            result = read_runner_result(out_dir)
        except OutputInvalid as exc:
            result_problem = str(exc)
        runner_metrics = result.metrics if result else {}
        metrics = {
            "loadSec": _number(runner_metrics.get("loadSec")),
            "inferenceSec": _number(runner_metrics.get("inferenceSec")),
            "mlxPeakBytes": _int(runner_metrics.get("mlxPeakBytes")),
            "maxRssBytes": sampled.get("maxRssBytes"),
            "swapStartBytes": sampled.get("swapStartBytes"),
            "swapMaxBytes": sampled.get("swapMaxBytes"),
            "memoryPressureMax": sampled.get("memoryPressureMax"),
            "runner": runner_metrics,
            "exitCode": exit_code,
            "wallSec": round(time.monotonic() - started, 3),
        }

        try:
            if reason is None and active.watchdog:
                reason = "watchdog"
            if reason in ("cancel", "shutdown", "watchdog", "timeout"):
                detail = {"watchdog": active.watchdog or "", "timeout": f"{timeout:g}"}.get(reason, "")
                self._finish_interrupted(job_id, reason, metrics, detail)
            elif exit_code != 0:
                error = result.error if result and result.error else None
                if error is None:
                    what = f"signal {-exit_code}" if exit_code < 0 else f"exit code {exit_code}"
                    tail = _tail(job_dir / "runner.stderr.log")
                    error = _error("RUNNER_FAILED", f"runner ended with {what}" + (f": {tail}" if tail else ""))
                self._finish_failed(job_id, error, metrics)
            elif result is None:
                self._finish_failed(job_id, _error("OUTPUT_INVALID", result_problem or "runner wrote no runner-result.json"), metrics)
            elif result.error is not None:
                self._finish_failed(job_id, result.error, metrics)
            else:
                if active.cache_key:
                    metrics["runner"] = {**runner_metrics, "cacheHit": False, "cacheKey": active.cache_key}
                    artifact_cache.store(self.settings.artifact_cache_dir, active.cache_key, out_dir,
                                         [str(a.get("file", "")) for a in result.artifacts])
                self._finish_succeeded(job_id, out_dir, result, metrics)
        finally:
            shutil.rmtree(out_dir, ignore_errors=True)

    def _finish_cached(self, job_id: str, out_dir: Path, key: str) -> None:
        """Publish a stored artifact set for an identical deterministic request (no runner, no GPU)."""
        started = time.monotonic()
        try:
            result = read_runner_result(out_dir)
            if result is None or result.error is not None:
                self._finish_failed(job_id, _error("OUTPUT_INVALID", "cached runner result is unusable"), {"runner": {"cacheHit": True, "cacheKey": key}})
                return
            log.info("job %s: artifact cache hit %s", job_id, key[:16])
            # The worker's own fields describe this (instant) job; the stored runner metrics keep the original run's numbers.
            metrics = {"loadSec": None, "inferenceSec": None, "mlxPeakBytes": None,
                       "runner": {**result.metrics, "cacheHit": True, "cacheKey": key},
                       "exitCode": 0, "wallSec": round(time.monotonic() - started, 3)}
            self._finish_succeeded(job_id, out_dir, result, metrics)
        except OutputInvalid as exc:
            self._finish_failed(job_id, _error("OUTPUT_INVALID", f"cached runner result: {exc}"), {"runner": {"cacheHit": True, "cacheKey": key}})
        finally:
            shutil.rmtree(out_dir, ignore_errors=True)

    def _read_events(self, job_id: str, proc: subprocess.Popen, job_dir: Path) -> None:
        """Runner stdout: JSON progress lines. Everything is kept in runner.stdout.log for debugging."""
        assert proc.stdout is not None
        try:
            with open(job_dir / "runner.stdout.log", "wb") as raw_log:
                for raw in proc.stdout:
                    raw_log.write(raw)
                    line = raw.strip()
                    if not line.startswith(b"{"):
                        continue
                    try:
                        event = json.loads(line)
                    except ValueError:
                        continue
                    if not isinstance(event, dict) or event.get("event") != "progress":
                        continue
                    stage = event.get("stage")
                    if stage not in (st.LOADING, st.RUNNING):
                        continue
                    value = _number(event.get("progress"))
                    # jobStatus.progress follows the RUNNING stage only: runners restart their counter per stage,
                    # and the reported value must never go backwards.
                    progress = min(1.0, float(value)) if stage == st.RUNNING and value is not None else None
                    try:
                        self.store.record_progress(job_id, stage, progress)
                    except Exception:  # noqa: BLE001
                        log.exception("job %s: could not record progress", job_id)
        except (OSError, ValueError):
            pass
        finally:
            with contextlib.suppress(OSError):
                proc.stdout.close()

    @staticmethod
    def _signal_group(pid: int, sig: int) -> None:
        try:
            os.killpg(pid, sig)
        except (ProcessLookupError, PermissionError):
            pass
        except OSError:
            pass

    # --- terminal transitions ---------------------------------------------------------------------------------
    def _finish_failed(self, job_id: str, error: dict[str, Any], metrics: dict[str, Any]) -> None:
        finished = now_iso()
        with self._state_lock:
            if self.store.transition(job_id, (st.LOADING, st.RUNNING), st.FAILED, error=error, metrics=metrics, finished_at=finished, runner_pid=None):
                log.info("job %s FAILED %s", job_id, error["code"])
                return
            # A cancel was requested before the failure was recorded: the cancel wins.
            self.store.transition(job_id, (st.CANCEL_REQUESTED,), st.CANCELLED, error=CANCELLED_ERROR, metrics=metrics, finished_at=finished, runner_pid=None)
            log.info("job %s CANCELLED", job_id)

    def _finish_interrupted(self, job_id: str, reason: str, metrics: dict[str, Any], detail: str = "") -> None:
        if reason == "cancel":
            with self._state_lock:
                self.store.transition(job_id, (st.CANCEL_REQUESTED,), st.CANCELLED, error=CANCELLED_ERROR, metrics=metrics, finished_at=now_iso(), runner_pid=None)
            log.info("job %s CANCELLED", job_id)
            return
        error = {
            "shutdown": _error("WORKER_RESTARTED", "worker shut down while the job was running", retryable=True),
            "watchdog": _error("MEMORY_PRESSURE", f"runner stopped by the memory watchdog: {detail}", retryable=True),
            "timeout": _error("RUNNER_TIMEOUT", f"runner exceeded the profile timeout of {detail}s", retryable=True),
            "lock-timeout": _error("GPU_LOCK_TIMEOUT", "host GPU lock was not released in time", retryable=True),
        }[reason]
        self._finish_failed(job_id, error, metrics)

    def _finish_succeeded(self, job_id: str, out_dir: Path, result: RunnerResult, metrics: dict[str, Any]) -> None:
        try:
            staged_dir, artifacts = stage_outputs(
                out_dir=out_dir,
                result=result,
                incoming_dir=self.settings.incoming_dir,
                worker_job_id=job_id,
                ffprobe=self.settings.ffprobe,
            )
        except OutputInvalid as exc:
            self._finish_failed(job_id, _error("OUTPUT_INVALID", str(exc)), metrics)
            return
        with self._state_lock:
            current = self.store.get(job_id)
            if current is None or current.status not in (st.LOADING, st.RUNNING):
                shutil.rmtree(staged_dir, ignore_errors=True)
                self.store.transition(job_id, (st.CANCEL_REQUESTED,), st.CANCELLED, error=CANCELLED_ERROR, metrics=metrics, finished_at=now_iso(), runner_pid=None)
                log.info("job %s CANCELLED (cancel arrived before the result was published)", job_id)
                return
            try:
                publish(staged_dir, self.settings.artifact_dir, job_id)
            except OSError as exc:
                shutil.rmtree(staged_dir, ignore_errors=True)
                self.store.transition(job_id, (st.LOADING, st.RUNNING), st.FAILED, error=_error("OUTPUT_INVALID", f"could not publish artifacts: {exc.strerror or exc}", retryable=True), metrics=metrics, finished_at=now_iso(), runner_pid=None)
                return
            self.store.transition(
                job_id,
                (st.LOADING, st.RUNNING),
                st.SUCCEEDED,
                progress=1.0,
                artifacts=artifacts,
                error=None,
                metrics=metrics,
                finished_at=now_iso(),
                runner_pid=None,
            )
        log.info("job %s SUCCEEDED (%d artifact(s))", job_id, len(artifacts))
