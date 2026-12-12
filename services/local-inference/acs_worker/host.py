"""Host probes (memory, swap, disk, Metal) and access to tools/gpu_lock.py.

The worker never imports MLX. `gpu_lock.py` is a stand-alone stdlib script shared with manual smoke runs, so it is
loaded by path instead of being copied into this package.
"""
from __future__ import annotations

import importlib.util
import os
import platform
import shutil
import subprocess
import sys
from pathlib import Path
from types import ModuleType

from .config import SERVICE_DIR


def _load_gpu_lock() -> ModuleType:
    path = SERVICE_DIR / "tools" / "gpu_lock.py"
    spec = importlib.util.spec_from_file_location("acs_gpu_lock", path)
    if spec is None or spec.loader is None:
        raise ImportError(f"cannot load {path}")
    module = importlib.util.module_from_spec(spec)
    sys.modules.setdefault("acs_gpu_lock", module)
    spec.loader.exec_module(module)
    return module


gpu_lock = _load_gpu_lock()
host_gpu_lock = gpu_lock.host_gpu_lock
GpuLockTimeout = gpu_lock.GpuLockTimeout
ResourceSampler = gpu_lock.ResourceSampler
swap_used_bytes = gpu_lock.swap_used_bytes
memory_pressure = gpu_lock.memory_pressure
tree_rss_bytes = gpu_lock.tree_rss_bytes
PRESSURE_RANK = gpu_lock.PRESSURE_RANK


class HostProbe:
    """Live host measurements. Tests replace this with a deterministic fake."""

    def __init__(self) -> None:
        self._unified: int | None = None

    def memory_pressure(self) -> str:
        return memory_pressure()

    def swap_used_bytes(self) -> int | None:
        return swap_used_bytes()

    def free_disk_bytes(self, path: Path) -> int | None:
        try:
            probe = path
            while not probe.exists() and probe != probe.parent:
                probe = probe.parent
            return shutil.disk_usage(probe).free
        except OSError:
            return None

    def unified_memory_bytes(self) -> int:
        if self._unified is None:
            self._unified = self._read_memsize()
        return self._unified

    @staticmethod
    def _read_memsize() -> int:
        try:
            out = subprocess.run(["/usr/sbin/sysctl", "-n", "hw.memsize"], capture_output=True, text=True, timeout=5).stdout
            return int(out.strip())
        except (OSError, ValueError, subprocess.SubprocessError):
            pass
        try:
            return int(os.sysconf("SC_PAGE_SIZE") * os.sysconf("SC_PHYS_PAGES"))
        except (OSError, ValueError):
            return 0

    def process_resident_bytes(self) -> int | None:
        """RSS of the worker and every runner below it."""
        return tree_rss_bytes(os.getpid())

    def metal_available(self) -> bool:
        # Every Apple Silicon Mac has Metal; probing the GPU itself would mean importing MLX into the worker.
        return sys.platform == "darwin" and platform.machine() == "arm64"
