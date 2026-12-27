"""Cross-platform archive helpers for ZIP metadata normalization and run locking."""

from __future__ import annotations

import sys
import zipfile
from typing import TextIO

if sys.platform == "win32":
    import msvcrt
else:
    import fcntl


def normalized_zip_info(name: str) -> zipfile.ZipInfo:
    """Build a deterministic POSIX-compatible ZipInfo on any host OS."""
    info = zipfile.ZipInfo(name, date_time=(1980, 1, 1, 0, 0, 0))
    info.compress_type = zipfile.ZIP_DEFLATED
    info.create_system = 3
    info.external_attr = 0o600 << 16
    return info


def acquire_run_lock(lock: TextIO) -> None:
    """Acquire a non-blocking exclusive lock on `lock`, raising BlockingIOError if held."""
    if sys.platform == "win32":
        lock.seek(0)
        try:
            msvcrt.locking(lock.fileno(), msvcrt.LK_NBLCK, 1)
        except OSError as error:
            raise BlockingIOError("lock held") from error
    else:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
