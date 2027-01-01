"""Every Python of a session on Windows loads this at its start, through ``PYTHONPATH``.

Python makes a temporary folder with mode 0o700, and on Windows that leaves only the person's own account a right to it. A program
in a container needs one for the container too, so it could not use the folder it just made. What such a folder gets without the
mode is right: the rights of the session's ``TEMP``, which no other session has."""

import os

_mkdir = os.mkdir


def mkdir(path, mode=0o777, *, dir_fd=None):
    _mkdir(path, 0o777 if mode == 0o700 else mode, dir_fd=dir_fd)


os.mkdir = mkdir  # ty: ignore[invalid-assignment]  # that is the point of it
