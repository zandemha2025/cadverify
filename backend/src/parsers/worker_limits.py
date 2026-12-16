"""Isolation applied before a dedicated parser receives its first CAD bytes."""
from __future__ import annotations

import ctypes
import errno
import os
from pathlib import Path
import sys
import tempfile


def _deny_network() -> None:
    if sys.platform == "darwin":
        sandbox = ctypes.CDLL("/usr/lib/libsandbox.dylib")
        error = ctypes.c_char_p()
        if sandbox.sandbox_init(b"(version 1) (allow default) (deny network*)", 0, ctypes.byref(error)):
            raise PermissionError("Unable to restrict CAD reader networking")
        return
    if sys.platform != "linux":
        raise PermissionError("A restricted CAD reader requires Linux or macOS")
    lib = ctypes.CDLL("libseccomp.so.2")
    lib.seccomp_init.argtypes = [ctypes.c_uint32]
    lib.seccomp_init.restype = ctypes.c_void_p
    lib.seccomp_rule_add.argtypes = [ctypes.c_void_p, ctypes.c_uint32, ctypes.c_int, ctypes.c_uint]
    lib.seccomp_load.argtypes = [ctypes.c_void_p]
    lib.seccomp_release.argtypes = [ctypes.c_void_p]
    allow, deny = 0x7FFF0000, 0x00050000 | errno.EPERM  # SCMP_ACT_ALLOW and SCMP_ACT_ERRNO(EPERM)
    ctx = lib.seccomp_init(allow)
    if not ctx:
        raise PermissionError("Unable to initialize parser isolation")
    try:
        for name in (b"socket", b"connect", b"bind", b"listen", b"accept", b"accept4"):
            number = lib.seccomp_syscall_resolve_name(name)
            if number < 0 or lib.seccomp_rule_add(ctx, deny, number, 0):
                raise PermissionError("Unable to enforce CAD reader network policy")
        if lib.seccomp_load(ctx):
            raise PermissionError("Unable to apply CAD reader network policy")
    finally:
        lib.seccomp_release(ctx)


def isolate(folder: str, memory: int) -> None:
    import resource

    if os.geteuid() == 0:
        raise PermissionError("Run a restricted CAD reader without root privileges")
    os.umask(0o077)
    os.chdir(folder)
    os.environ.clear()
    os.environ.update(HOME=folder, TMPDIR=folder, LANG="C.UTF-8", OPENBLAS_NUM_THREADS="1", OMP_NUM_THREADS="1")
    tempfile.tempdir = folder
    resource.setrlimit(resource.RLIMIT_CORE, (0, 0))
    cap = min(memory, 512 * 1024 * 1024)
    resource.setrlimit(resource.RLIMIT_FSIZE, (cap, cap))
    if sys.platform == "linux":
        # Bound further native allocations beyond the already mapped interpreter and libraries.
        pages = int(Path("/proc/self/statm").read_text().split()[0])
        limit = pages * os.sysconf("SC_PAGE_SIZE") + memory
        resource.setrlimit(resource.RLIMIT_AS, (limit, limit))
    _deny_network()
