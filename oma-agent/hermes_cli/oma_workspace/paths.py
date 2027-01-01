"""Path checks and bounded reads for managed agent state."""

from contextlib import ExitStack, contextmanager
import os
from pathlib import Path
import re
from secrets import token_hex
import stat

from hermes_cli.oma_files import files

from .errors import WorkspaceError


MAX_FILE_SIZE = 256 * 1024


def relative_path(value):
    if not isinstance(value, str) or len(value) > 512:
        return None
    parts = value.split("/")
    if len(parts) > 16 or any(
        not part or part.startswith(".") or re.search(r"[\\:#?%\x00-\x1f\x7f]", part)
        for part in parts
    ):
        return None
    return parts


def managed_path(root: Path, *parts: str) -> Path:
    path = root
    for part in parts:
        path = path / part
        if path.is_symlink() or path.is_junction():
            raise ValueError(f"Refusing symlink in managed agent state: {path}")
    return path


@contextmanager
def open_directory(path, parent=None):
    fd = files.open(path, os.O_RDONLY | files.O_DIRECTORY | files.O_NOFOLLOW, dir_fd=parent)
    try:
        yield fd
    finally:
        os.close(fd)


@contextmanager
def open_relative_file(directory, parts):
    if parts is None:
        raise WorkspaceError(422, "The workspace file has an invalid path.")
    # Open every component relative to the record, with symlinks disabled.
    with ExitStack() as handles:
        for part in parts[:-1]:
            directory = handles.enter_context(open_directory(part, directory))
        yield directory, parts[-1]


def make_folders(folder: int, parts: list[str]) -> None:
    """Make the folders *parts* below the open *folder* where they are missing, without following a link."""
    for depth in range(len(parts)):
        with open_relative_file(folder, parts[:depth + 1]) as (parent, name):
            try:
                files.mkdir(name, 0o755, dir_fd=parent)
            except FileExistsError:
                pass


def read_file(directory, name="config.yaml", *, max_size=MAX_FILE_SIZE):
    flags = os.O_RDONLY | files.O_NOFOLLOW | files.O_NONBLOCK
    fd = files.open(name, flags, dir_fd=directory)
    with os.fdopen(fd, "rb") as file:
        info = os.fstat(file.fileno())
        if not stat.S_ISREG(info.st_mode) or info.st_size > max_size or (name != "config.yaml" and info.st_nlink != 1):
            raise WorkspaceError(422, "This workspace file is unsupported.")
        source = file.read(max_size + 1)
        if len(source) > max_size:
            raise WorkspaceError(422, "This workspace file is too large.")
        return source, stat.S_IMODE(info.st_mode)


def replace_file(directory, name, mode, content, still_current):
    """Atomically replace a record after checking that the caller's snapshot is current."""
    temp = ".workspace-" + token_hex(12) + ".tmp"
    fd = files.open(temp, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600, dir_fd=directory)
    try:
        with os.fdopen(fd, "wb") as file:
            file.write(content)
            file.flush()
            files.fchmod(file.fileno(), mode & 0o666)
            os.fsync(file.fileno())
        if not still_current():
            raise WorkspaceError(409, "This record changed while you were editing. Reopen it and try again.")
        files.replace(temp, name, src_dir_fd=directory, dst_dir_fd=directory)
    finally:
        try:
            files.unlink(temp, dir_fd=directory)
        except FileNotFoundError:
            pass
