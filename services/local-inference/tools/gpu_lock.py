#!/usr/bin/env python3
"""Host-wide GPU lock for Apple Silicon inference (PROTOCOL.md §4). Standard library only.

CLI:      gpu_lock.py [--label TEXT] [--wait-sec N] [--max-swap-growth-gb G] [--critical-sec S] -- <command> [args...]
Library:  with host_gpu_lock(label="job 123"): ...

One process at a time may hold Metal for model inference on this machine. The lock is an exclusive flock on
$ACS_LOCAL_HOME/run/gpu.lock, so it is released by the kernel even if the holder is killed.
"""
from __future__ import annotations

import argparse
import contextlib
import fcntl
import json
import os
import re
import signal
import subprocess
import sys
import threading
import time
from pathlib import Path
from typing import Iterator

DEFAULT_WAIT_SEC = 2 * 3600
PRESSURE = {1: "NORMAL", 2: "WARN", 4: "CRITICAL"}
PRESSURE_RANK = {"UNKNOWN": 0, "NORMAL": 1, "WARN": 2, "CRITICAL": 3}


def local_home() -> Path:
    return Path(os.environ.get("ACS_LOCAL_HOME") or Path.home() / "AIStudio").expanduser()


def lock_path() -> Path:
    return local_home() / "run" / "gpu.lock"


class GpuLockTimeout(TimeoutError):
    pass


@contextlib.contextmanager
def host_gpu_lock(label: str = "", wait_sec: float = DEFAULT_WAIT_SEC, poll_sec: float = 1.0) -> Iterator[None]:
    """Block until this process holds the host GPU lock. Raises GpuLockTimeout after wait_sec."""
    path = lock_path()
    path.parent.mkdir(parents=True, exist_ok=True)
    info = path.with_suffix(".lock.json")
    deadline = time.monotonic() + wait_sec
    fd = os.open(path, os.O_RDWR | os.O_CREAT, 0o600)
    try:
        while True:
            try:
                fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
                break
            except BlockingIOError:
                if time.monotonic() >= deadline:
                    raise GpuLockTimeout(f"GPU lock still held after {wait_sec:.0f}s: {holder()}") from None
                time.sleep(poll_sec)
        info.write_text(json.dumps({"pid": os.getpid(), "label": label, "acquiredAt": time.strftime("%Y-%m-%dT%H:%M:%S%z")}))
        try:
            yield
        finally:
            with contextlib.suppress(OSError):
                info.unlink()
            fcntl.flock(fd, fcntl.LOCK_UN)
    finally:
        os.close(fd)


def holder() -> dict | None:
    """Best-effort description of the current holder (the JSON may be stale if a holder was SIGKILLed)."""
    try:
        return json.loads(lock_path().with_suffix(".lock.json").read_text())
    except (OSError, ValueError):
        return None


def swap_used_bytes() -> int | None:
    try:
        out = subprocess.run(["/usr/sbin/sysctl", "-n", "vm.swapusage"], capture_output=True, text=True, timeout=5).stdout
        m = re.search(r"used = ([\d.]+)([MGK])", out)
        return int(float(m.group(1)) * {"K": 1024, "M": 1024**2, "G": 1024**3}[m.group(2)]) if m else None
    except (OSError, subprocess.SubprocessError):
        return None


def memory_pressure() -> str:
    try:
        out = subprocess.run(["/usr/sbin/sysctl", "-n", "kern.memorystatus_vm_pressure_level"], capture_output=True, text=True, timeout=5).stdout
        return PRESSURE.get(int(out.strip()), "UNKNOWN")
    except (OSError, ValueError, subprocess.SubprocessError):
        return "UNKNOWN"


def tree_rss_bytes(root_pid: int) -> int | None:
    """Resident memory of a process and all of its descendants."""
    try:
        out = subprocess.run(["/bin/ps", "-axo", "pid=,ppid=,rss="], capture_output=True, text=True, timeout=5).stdout
    except (OSError, subprocess.SubprocessError):
        return None
    rows = [tuple(map(int, line.split())) for line in out.splitlines() if len(line.split()) == 3]
    children: dict[int, list[int]] = {}
    rss = {}
    for pid, ppid, kb in rows:
        children.setdefault(ppid, []).append(pid)
        rss[pid] = kb * 1024
    if root_pid not in rss:
        return None
    total, stack = 0, [root_pid]
    while stack:
        pid = stack.pop()
        total += rss.get(pid, 0)
        stack.extend(children.get(pid, []))
    return total


class ResourceSampler:
    """Samples RSS of a process tree, swap and memory pressure on a background thread."""

    def __init__(self, pid: int, interval_sec: float = 1.0, max_swap_growth_bytes: int = 0, critical_sec: float = 0, on_abort=None) -> None:
        self.pid, self.interval = pid, interval_sec
        self.max_swap_growth, self.critical_sec, self.on_abort = max_swap_growth_bytes, critical_sec, on_abort
        self.aborted: str | None = None
        self._critical_since: float | None = None
        self.max_rss: int | None = None
        self.swap_start = swap_used_bytes()
        self.swap_max = self.swap_start
        self.pressure_max = memory_pressure()
        self._stop = threading.Event()
        self._thread = threading.Thread(target=self._run, daemon=True)

    def start(self) -> "ResourceSampler":
        self._thread.start()
        return self

    def _run(self) -> None:
        while not self._stop.wait(self.interval):
            rss = tree_rss_bytes(self.pid)
            if rss is not None:
                self.max_rss = max(self.max_rss or 0, rss)
            swap = swap_used_bytes()
            if swap is not None:
                self.swap_max = max(self.swap_max or 0, swap)
            p = memory_pressure()
            if PRESSURE_RANK[p] > PRESSURE_RANK[self.pressure_max]:
                self.pressure_max = p
            self._watchdog(swap, p)

    def _watchdog(self, swap: int | None, pressure: str) -> None:
        """Abort the run when it pushes the host into swap or sustained critical pressure (design: GPU scheduler)."""
        if self.aborted:
            return
        now = time.monotonic()
        self._critical_since = (self._critical_since or now) if pressure == "CRITICAL" else None
        reason = None
        if self.max_swap_growth and swap is not None and self.swap_start is not None and swap - self.swap_start > self.max_swap_growth:
            reason = f"swap grew {(swap - self.swap_start) / 1024**3:.1f} GiB"
        elif self.critical_sec and self._critical_since is not None and now - self._critical_since >= self.critical_sec:
            reason = f"memory pressure CRITICAL for {self.critical_sec:.0f}s"
        if reason:
            self.aborted = reason
            if self.on_abort:
                self.on_abort(reason)

    def stop(self) -> dict:
        self._stop.set()
        self._thread.join(timeout=5)
        return {"maxRssBytes": self.max_rss, "swapStartBytes": self.swap_start, "swapMaxBytes": self.swap_max, "memoryPressureMax": self.pressure_max, "abortedBy": self.aborted}


def main(argv: list[str]) -> int:
    ap = argparse.ArgumentParser(description="Run a command while holding the host GPU lock.")
    ap.add_argument("--label", default="")
    ap.add_argument("--wait-sec", type=float, default=DEFAULT_WAIT_SEC)
    ap.add_argument("--max-swap-growth-gb", type=float, default=12.0, help="terminate the command when swap grows by more than this (0 disables)")
    ap.add_argument("--critical-sec", type=float, default=45.0, help="terminate after this many seconds of CRITICAL memory pressure (0 disables)")
    ap.add_argument("command", nargs=argparse.REMAINDER)
    args = ap.parse_args(argv)
    cmd = args.command[1:] if args.command[:1] == ["--"] else args.command
    if not cmd:
        ap.error("no command given")
    waited = time.monotonic()
    try:
        with host_gpu_lock(label=args.label or " ".join(cmd)[:120], wait_sec=args.wait_sec):
            waited = time.monotonic() - waited
            started = time.monotonic()
            proc = subprocess.Popen(cmd)
            def abort(reason: str) -> None:
                print(json.dumps({"gpuLock": True, "watchdog": reason}), file=sys.stderr)
                proc.terminate()
                threading.Timer(20, lambda: proc.poll() is None and proc.kill()).start()

            sampler = ResourceSampler(proc.pid, max_swap_growth_bytes=int(args.max_swap_growth_gb * 1024**3), critical_sec=args.critical_sec, on_abort=abort).start()
            for sig in (signal.SIGINT, signal.SIGTERM):
                signal.signal(sig, lambda s, _f: proc.send_signal(s))
            code = proc.wait()
            summary = {"gpuLock": True, "exitCode": code, "lockWaitSec": round(waited, 1), "wallSec": round(time.monotonic() - started, 1), **sampler.stop()}
            print(json.dumps(summary), file=sys.stderr)
            return code
    except GpuLockTimeout as e:
        print(json.dumps({"gpuLock": False, "error": str(e)}), file=sys.stderr)
        return 75


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
