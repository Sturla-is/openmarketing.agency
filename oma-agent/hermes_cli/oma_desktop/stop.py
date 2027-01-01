"""How OMA Desktop asks one of its parts to stop on Windows, which has no signal that a program can hear.

The app's helper makes an event for each part it starts and names it in ``OMA_STOP_EVENT`` (``oma-cli/src/owned-process-group.ts``).
``listen()`` waits for that and then does what SIGTERM does elsewhere. The bundled launcher calls it before anything else runs.
"""

from __future__ import annotations

import os
import signal

ENV_STOP = "OMA_STOP_EVENT"


def listen() -> bool:
    """Start to wait, once per process. Programs that this one starts don't get the name: they are its own to stop."""
    name = os.environ.pop(ENV_STOP, "")
    if os.name != "nt" or not name:
        return False
    import ctypes
    from ctypes import wintypes
    from threading import Thread

    kernel = ctypes.WinDLL("kernel32", use_last_error=True)
    kernel.OpenEventW.restype, kernel.OpenEventW.argtypes = wintypes.HANDLE, (wintypes.DWORD, wintypes.BOOL, wintypes.LPCWSTR)
    kernel.WaitForSingleObject.argtypes = wintypes.HANDLE, wintypes.DWORD
    event = kernel.OpenEventW(0x00100000, False, name)  # SYNCHRONIZE
    if not event:
        return False

    def wait() -> None:
        if kernel.WaitForSingleObject(event, 0xFFFFFFFF) == 0:
            _terminate()

    Thread(target=wait, name="oma-stop", daemon=True).start()
    return True


def _terminate() -> None:
    import _thread

    if signal.getsignal(signal.SIGTERM) in (signal.SIG_DFL, None):
        os._exit(128 + signal.SIGTERM)  # What the signal does to a program that doesn't handle it.
    _thread.interrupt_main(signal.SIGTERM)
