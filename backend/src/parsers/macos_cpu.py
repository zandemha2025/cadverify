"""Read a Mac worker's CPU time from libproc when psutil is unavailable."""

import ctypes
from functools import cache

PROC_PIDTASKINFO = 4


class _TaskInfo(ctypes.Structure):
    """The proc_taskinfo layout in the macOS SDK's sys/proc_info.h."""

    _fields_ = [
        ("memory", ctypes.c_uint64 * 2),
        ("total_user", ctypes.c_uint64),
        ("total_system", ctypes.c_uint64),
        ("thread_times", ctypes.c_uint64 * 2),
        ("counters", ctypes.c_int32 * 12),
    ]


@cache
def _reader():
    try:
        system = ctypes.CDLL(None)
        read = system.proc_pidinfo
        timebase = system.mach_timebase_info
    except (AttributeError, OSError):
        return None
    read.argtypes = [ctypes.c_int, ctypes.c_int, ctypes.c_uint64, ctypes.POINTER(_TaskInfo), ctypes.c_int]
    read.restype = ctypes.c_int
    timebase.argtypes = [ctypes.POINTER(ctypes.c_uint32)]
    timebase.restype = ctypes.c_int
    ratio = (ctypes.c_uint32 * 2)()
    if timebase(ratio) or not all(ratio):
        return None
    return read, ratio[0] / ratio[1] / 1_000_000_000


def cpu_seconds(pid: int) -> float | None:
    reader = _reader()
    if reader is None:
        return None
    read, seconds_per_tick = reader
    task = _TaskInfo()
    size = ctypes.sizeof(task)
    if read(pid, PROC_PIDTASKINFO, 0, ctypes.byref(task), size) != size:
        return None
    return (task.total_user + task.total_system) * seconds_per_tick
