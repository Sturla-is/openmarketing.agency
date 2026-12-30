"""``os.getcwd`` for a folder that a session may enter but not list, such as the agent's home around its work folders. macOS
opens the folder to find its path, and one right covers opening and listing, so it refuses. The shell says where it is in
PWD, and that counts only when it is the same folder.
"""

import os

_getcwd = os.getcwd


def getcwd() -> str:
    try:
        return _getcwd()
    except PermissionError:
        named = os.environ.get("PWD", "")
        try:
            here = os.path.isabs(named) and os.path.samefile(named, ".")
        except OSError:
            here = False
        if here:
            return os.path.realpath(named)
        raise


os.getcwd = getcwd  # ty: ignore[invalid-assignment]  # that is the point of it
