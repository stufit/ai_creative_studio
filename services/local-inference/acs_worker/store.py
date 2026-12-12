"""SQLite job store ($ACS_LOCAL_HOME/run/worker.sqlite).

One connection guarded by a lock: the HTTP threads and the single scheduler thread share it. Every state change is a
conditional UPDATE, so a cancel and a completion can never both win.
"""
from __future__ import annotations

import json
import sqlite3
import threading
import uuid
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Iterable

QUEUED = "QUEUED"
LOADING = "LOADING"
RUNNING = "RUNNING"
CANCEL_REQUESTED = "CANCEL_REQUESTED"
CANCELLED = "CANCELLED"
SUCCEEDED = "SUCCEEDED"
FAILED = "FAILED"

ACTIVE = (LOADING, RUNNING, CANCEL_REQUESTED)
OUTSTANDING = (QUEUED, *ACTIVE)
TERMINAL = (CANCELLED, SUCCEEDED, FAILED)

SCHEMA_VERSION = 1

_DDL = """
CREATE TABLE IF NOT EXISTS jobs (
    seq             INTEGER PRIMARY KEY AUTOINCREMENT,
    worker_job_id   TEXT NOT NULL UNIQUE,
    attempt_id      TEXT NOT NULL,
    idempotency_key TEXT NOT NULL UNIQUE,
    request_sha256  TEXT NOT NULL,
    request_json    TEXT NOT NULL,
    inputs_json     TEXT NOT NULL,
    profile_key     TEXT NOT NULL,
    status          TEXT NOT NULL,
    progress        REAL NOT NULL DEFAULT 0,
    artifacts_json  TEXT NOT NULL DEFAULT '[]',
    error_json      TEXT,
    metrics_json    TEXT NOT NULL DEFAULT '{}',
    runner_pid      INTEGER,
    queued_at       TEXT NOT NULL,
    started_at      TEXT,
    finished_at     TEXT
);
CREATE INDEX IF NOT EXISTS jobs_status_seq ON jobs (status, seq);
"""


def now_iso() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def new_worker_job_id() -> str:
    return "wj_" + uuid.uuid4().hex


class DuplicateIdempotencyKey(Exception):
    pass


@dataclass(frozen=True)
class Job:
    seq: int
    worker_job_id: str
    attempt_id: str
    idempotency_key: str
    request_sha256: str
    request: dict[str, Any]
    inputs: list[dict[str, Any]]
    profile_key: str
    status: str
    progress: float
    artifacts: list[dict[str, Any]]
    error: dict[str, Any] | None
    metrics: dict[str, Any]
    runner_pid: int | None
    queued_at: str
    started_at: str | None
    finished_at: str | None

    def to_status(self) -> dict[str, Any]:
        """The `jobStatus` object of local-worker.schema.json, nothing more."""
        succeeded = self.status == SUCCEEDED
        return {
            "workerJobId": self.worker_job_id,
            "attemptId": self.attempt_id,
            "status": self.status,
            "progress": 1 if succeeded else min(1.0, max(0.0, float(self.progress))),
            "artifacts": self.artifacts if succeeded else [],
            "error": None if succeeded else self.error,
        }

    def to_metrics(self, live: dict[str, Any] | None = None) -> dict[str, Any]:
        merged = {**self.metrics, **(live or {})}
        runner = merged.get("runner")
        return {
            "queuedAt": self.queued_at,
            "startedAt": self.started_at,
            "finishedAt": self.finished_at,
            "loadSec": merged.get("loadSec"),
            "inferenceSec": merged.get("inferenceSec"),
            "maxRssBytes": merged.get("maxRssBytes"),
            "mlxPeakBytes": merged.get("mlxPeakBytes"),
            "swapStartBytes": merged.get("swapStartBytes"),
            "swapMaxBytes": merged.get("swapMaxBytes"),
            "memoryPressureMax": merged.get("memoryPressureMax"),
            "runner": runner if isinstance(runner, dict) else {},
        }


def _row_to_job(row: sqlite3.Row) -> Job:
    return Job(
        seq=row["seq"],
        worker_job_id=row["worker_job_id"],
        attempt_id=row["attempt_id"],
        idempotency_key=row["idempotency_key"],
        request_sha256=row["request_sha256"],
        request=json.loads(row["request_json"]),
        inputs=json.loads(row["inputs_json"]),
        profile_key=row["profile_key"],
        status=row["status"],
        progress=row["progress"],
        artifacts=json.loads(row["artifacts_json"]),
        error=json.loads(row["error_json"]) if row["error_json"] else None,
        metrics=json.loads(row["metrics_json"]),
        runner_pid=row["runner_pid"],
        queued_at=row["queued_at"],
        started_at=row["started_at"],
        finished_at=row["finished_at"],
    )


def _marks(values: Iterable[str]) -> str:
    return ",".join("?" for _ in values)


class JobStore:
    def __init__(self, path: Path) -> None:
        path.parent.mkdir(parents=True, exist_ok=True)
        self._lock = threading.RLock()
        self._db = sqlite3.connect(path, check_same_thread=False, isolation_level=None)
        self._db.row_factory = sqlite3.Row
        with self._lock:
            self._db.execute("PRAGMA journal_mode=WAL")
            self._db.execute("PRAGMA synchronous=FULL")  # an accepted job must survive a crash right after the 202
            self._db.execute("PRAGMA busy_timeout=5000")
            self._db.executescript(_DDL)
            self._db.execute(f"PRAGMA user_version={SCHEMA_VERSION}")

    def close(self) -> None:
        with self._lock:
            self._db.close()

    # --- reads ------------------------------------------------------------------------------------------------
    def get(self, worker_job_id: str) -> Job | None:
        with self._lock:
            row = self._db.execute("SELECT * FROM jobs WHERE worker_job_id=?", (worker_job_id,)).fetchone()
        return _row_to_job(row) if row else None

    def get_by_idempotency_key(self, key: str) -> Job | None:
        with self._lock:
            row = self._db.execute("SELECT * FROM jobs WHERE idempotency_key=?", (key,)).fetchone()
        return _row_to_job(row) if row else None

    def count(self, statuses: Iterable[str]) -> int:
        statuses = tuple(statuses)
        with self._lock:
            row = self._db.execute(f"SELECT COUNT(*) FROM jobs WHERE status IN ({_marks(statuses)})", statuses).fetchone()
        return int(row[0])

    def list_by_status(self, statuses: Iterable[str]) -> list[Job]:
        statuses = tuple(statuses)
        with self._lock:
            rows = self._db.execute(
                f"SELECT * FROM jobs WHERE status IN ({_marks(statuses)}) ORDER BY seq", statuses
            ).fetchall()
        return [_row_to_job(r) for r in rows]

    def last_mlx_peak_bytes(self) -> int | None:
        """mlxPeakBytes reported by the runner of the most recently finished job (None when it reported nothing)."""
        with self._lock:
            row = self._db.execute(
                "SELECT metrics_json FROM jobs WHERE finished_at IS NOT NULL AND started_at IS NOT NULL "
                "ORDER BY finished_at DESC, seq DESC LIMIT 1"
            ).fetchone()
        if not row:
            return None
        value = json.loads(row[0]).get("mlxPeakBytes")
        return value if isinstance(value, int) and not isinstance(value, bool) and value >= 0 else None

    # --- writes -----------------------------------------------------------------------------------------------
    def insert(
        self,
        *,
        attempt_id: str,
        idempotency_key: str,
        request_sha256: str,
        request: dict[str, Any],
        inputs: list[dict[str, Any]],
        profile_key: str,
        max_outstanding: int | None = None,
    ) -> Job | None:
        """Persist an accepted job as QUEUED. Returns None when `max_outstanding` jobs are already queued or active.

        Raises DuplicateIdempotencyKey when the key exists (the caller then replays or reports a conflict).
        """
        job_id = new_worker_job_id()
        with self._lock:
            self._db.execute("BEGIN IMMEDIATE")
            try:
                if self._db.execute("SELECT 1 FROM jobs WHERE idempotency_key=?", (idempotency_key,)).fetchone():
                    raise DuplicateIdempotencyKey(idempotency_key)
                if max_outstanding is not None:
                    outstanding = self._db.execute(
                        f"SELECT COUNT(*) FROM jobs WHERE status IN ({_marks(OUTSTANDING)})", OUTSTANDING
                    ).fetchone()[0]
                    if outstanding >= max_outstanding:
                        self._db.execute("ROLLBACK")
                        return None
                self._db.execute(
                    "INSERT INTO jobs (worker_job_id, attempt_id, idempotency_key, request_sha256, request_json,"
                    " inputs_json, profile_key, status, queued_at) VALUES (?,?,?,?,?,?,?,?,?)",
                    (
                        job_id,
                        attempt_id,
                        idempotency_key,
                        request_sha256,
                        json.dumps(request, ensure_ascii=False),
                        json.dumps(inputs, ensure_ascii=False),
                        profile_key,
                        QUEUED,
                        now_iso(),
                    ),
                )
                self._db.execute("COMMIT")
            except DuplicateIdempotencyKey:
                self._db.execute("ROLLBACK")
                raise
            except BaseException:
                if self._db.in_transaction:
                    self._db.execute("ROLLBACK")
                raise
            job = self.get(job_id)
        assert job is not None
        return job

    def claim_next(self) -> Job | None:
        """Oldest QUEUED job → LOADING (FIFO)."""
        with self._lock:
            row = self._db.execute("SELECT worker_job_id FROM jobs WHERE status=? ORDER BY seq LIMIT 1", (QUEUED,)).fetchone()
            if not row:
                return None
            self._db.execute("UPDATE jobs SET status=? WHERE worker_job_id=? AND status=?", (LOADING, row[0], QUEUED))
            return self.get(row[0])

    def transition(self, worker_job_id: str, from_statuses: Iterable[str], to_status: str, **fields: Any) -> bool:
        """Conditional state change. Returns False when the job was not in one of `from_statuses`."""
        columns = {"status": to_status}
        for name, value in fields.items():
            if name in ("artifacts", "error", "metrics"):
                columns[f"{name}_json"] = None if value is None else json.dumps(value, ensure_ascii=False)
            elif name in ("progress", "runner_pid", "started_at", "finished_at"):
                columns[name] = value
            else:
                raise KeyError(name)
        from_statuses = tuple(from_statuses)
        sql = (
            f"UPDATE jobs SET {', '.join(f'{c}=?' for c in columns)} "
            f"WHERE worker_job_id=? AND status IN ({_marks(from_statuses)})"
        )
        with self._lock:
            cursor = self._db.execute(sql, (*columns.values(), worker_job_id, *from_statuses))
            return cursor.rowcount == 1

    def set_runner(self, worker_job_id: str, pid: int | None, started_at: str | None = None) -> None:
        with self._lock:
            if started_at is None:
                self._db.execute("UPDATE jobs SET runner_pid=? WHERE worker_job_id=?", (pid, worker_job_id))
            else:
                self._db.execute(
                    "UPDATE jobs SET runner_pid=?, started_at=? WHERE worker_job_id=?", (pid, started_at, worker_job_id)
                )

    def record_progress(self, worker_job_id: str, stage: str, progress: float | None) -> None:
        """Runner progress event. The stage never moves backwards and progress never decreases."""
        with self._lock:
            if stage == RUNNING:
                self._db.execute(
                    "UPDATE jobs SET status=? WHERE worker_job_id=? AND status=?", (RUNNING, worker_job_id, LOADING)
                )
            if progress is not None:
                self._db.execute(
                    f"UPDATE jobs SET progress=MAX(progress, ?) WHERE worker_job_id=? AND status IN ({_marks(ACTIVE)})",
                    (progress, worker_job_id, *ACTIVE),
                )
