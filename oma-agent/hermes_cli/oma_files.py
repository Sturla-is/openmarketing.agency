"""``os`` and ``fcntl`` for code that opens files relative to an open folder, never follows a link, or locks a file.

On Linux and macOS ``files`` is ``os`` and ``fcntl`` is ``fcntl``: nothing in between. Windows has none of these calls, so there
both are small stand-ins that do the same with what Windows offers (``oma_files_windows.py``). Every name they don't have
themselves is still the one of ``os``.
"""

import os
import stat

if os.name == "nt":
    from hermes_cli.oma_files_windows import files, locks as fcntl
else:
    import fcntl

    files = os

__all__ = ["fcntl", "files", "is_private"]


def is_private(info: os.stat_result) -> bool:
    """Whether only this account can use this file or folder.

    A mode says nothing on Windows. There OMA Desktop closes its whole folder before anything starts, and every file in it
    inherits that (``oma-cli/src/windows.ts``, ``claimFolder``)."""
    if os.name == "nt":
        return True
    return info.st_uid == os.geteuid() and not stat.S_IMODE(info.st_mode) & 0o077
