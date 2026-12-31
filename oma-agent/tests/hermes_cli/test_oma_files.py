"""Files below an open folder, links and locks: the same on Linux, macOS and Windows."""

import errno
import os
from pathlib import Path
import stat
import subprocess
import sys

import pytest

from hermes_cli.oma_files import fcntl, files, is_private
from hermes_cli.oma_workspace.errors import WorkspaceError
from hermes_cli.oma_workspace.paths import make_folders, open_directory, open_relative_file, read_file, replace_file

WINDOWS = os.name == "nt"


def _link(link: Path, target: Path) -> None:
    """A link to a folder that needs no rights to make: on Windows a junction."""
    if WINDOWS:
        subprocess.run(["cmd", "/c", "mklink", "/J", str(link), str(target)], check=True, capture_output=True)
    else:
        link.symlink_to(target, target_is_directory=True)


def test_a_record_is_read_and_replaced_through_its_open_folder(tmp_path):
    record = tmp_path / "record"
    record.mkdir()
    (record / "config.yaml").write_bytes(b"one: 1\r\n")
    with open_directory(record) as folder:
        assert files.listdir(folder) == ["config.yaml"]
        source, mode = read_file(folder)
        assert source == b"one: 1\r\n"
        replace_file(folder, "config.yaml", mode, b"two: 2\n", lambda: True)
        assert read_file(folder)[0] == b"two: 2\n"
        with pytest.raises(WorkspaceError):
            replace_file(folder, "config.yaml", mode, b"three: 3\n", lambda: False)
        assert files.listdir(folder) == ["config.yaml"]  # and no temporary file
        assert stat.S_ISREG(files.stat("config.yaml", dir_fd=folder, follow_symlinks=False).st_mode)
        with pytest.raises(FileNotFoundError):
            read_file(folder, "missing.md")
    assert (record / "config.yaml").read_bytes() == b"two: 2\n"


def test_folders_are_made_below_an_open_one(tmp_path):
    with open_directory(tmp_path) as top:
        make_folders(top, ["a", "b"])
        make_folders(top, ["a", "b", "c"])
        with open_relative_file(top, ["a", "b", "note.md"]) as (parent, name):
            replace_file(parent, name, 0o644, b"hello", lambda: True)
    assert (tmp_path / "a" / "b" / "note.md").read_bytes() == b"hello"


def test_a_link_is_never_followed(tmp_path):
    outside, inside = tmp_path / "outside", tmp_path / "inside"
    outside.mkdir()
    inside.mkdir()
    (outside / "secret.md").write_text("secret", encoding="utf-8")
    _link(inside / "link", outside)
    with open_directory(inside) as folder:
        with pytest.raises(OSError) as refused, open_directory("link", folder):
            pass
        assert refused.value.errno in (errno.ELOOP, errno.ENOTDIR)
        with pytest.raises(OSError), open_relative_file(folder, ["link", "secret.md"]):
            pass
    with pytest.raises(OSError), open_directory(inside / "link"):
        pass


def test_a_file_is_not_a_folder_and_a_folder_not_a_file(tmp_path):
    (tmp_path / "file").write_text("x", encoding="utf-8")
    (tmp_path / "folder").mkdir()
    with open_directory(tmp_path) as top:
        with pytest.raises(NotADirectoryError), open_directory("file", top):
            pass
        with pytest.raises((WorkspaceError, IsADirectoryError)):
            read_file(top, "folder")


@pytest.mark.skipif(not WINDOWS, reason="names with a second meaning are a matter of Windows")
@pytest.mark.parametrize("name", ["..", ".", "", "a\\b", "a/b", "C:", "config.yaml:stream", "\\\\?\\C:\\Windows"])
def test_on_windows_a_name_cannot_lead_out_of_the_folder(tmp_path, name):
    record = tmp_path / "record"
    record.mkdir()
    (record / "config.yaml").write_text("x", encoding="utf-8")
    with open_directory(record) as folder:
        for action in (lambda: files.open(name, os.O_RDONLY, dir_fd=folder), lambda: files.unlink(name, dir_fd=folder),
                       lambda: files.stat(name, dir_fd=folder), lambda: files.mkdir(name, dir_fd=folder),
                       lambda: files.replace("config.yaml", name, src_dir_fd=folder, dst_dir_fd=folder)):
            with pytest.raises(OSError) as refused:
                action()
            assert refused.value.errno == errno.EINVAL
    assert os.listdir(record) == ["config.yaml"]


@pytest.mark.skipif(not WINDOWS, reason="elsewhere the descriptor itself stays with the folder")
def test_on_windows_an_open_folder_stays_where_it_is(tmp_path):
    (tmp_path / "a" / "b").mkdir(parents=True)
    with open_directory(tmp_path / "a" / "b"):
        for folder in (tmp_path / "a" / "b", tmp_path / "a"):
            with pytest.raises(PermissionError):
                folder.rename(tmp_path / "elsewhere")
    (tmp_path / "a").rename(tmp_path / "elsewhere")


def test_a_file_is_replaced_while_someone_reads_it(tmp_path):
    (tmp_path / "config.yaml").write_text("old", encoding="utf-8")
    reader = subprocess.Popen([sys.executable, "-c", "import sys, time\nwith open(sys.argv[1]) as file:\n"
                               "    print(file.read(), flush=True)\n    time.sleep(0.6)", str(tmp_path / "config.yaml")],
                              stdout=subprocess.PIPE, text=True)
    assert reader.stdout.readline().strip() == "old"
    with open_directory(tmp_path) as folder:
        replace_file(folder, "config.yaml", 0o644, b"new", lambda: True)
    assert (tmp_path / "config.yaml").read_text(encoding="utf-8") == "new"
    reader.wait(10)
    reader.stdout.close()


def test_reading_at_a_place_and_writing_there(tmp_path):
    fd = files.open(tmp_path / "data", os.O_RDWR | os.O_CREAT | files.O_NOFOLLOW, 0o600)
    try:
        assert files.pwrite(fd, b"0123456789", 0) == 10
        assert files.pwrite(fd, b"\r\n", 4) == 2
        assert files.pread(fd, 4, 3) == b"3\r\n6"
        assert files.pread(fd, 4, 100) == b""
        assert is_private(os.fstat(fd))
    finally:
        os.close(fd)


HOLD = """
import os, sys
from hermes_cli.oma_files import fcntl, files
fd = files.open(sys.argv[1], (os.O_RDONLY | files.O_DIRECTORY) if sys.argv[2] == "folder" else os.O_RDWR)
fcntl.flock(fd, fcntl.LOCK_SH if sys.argv[3] == "shared" else fcntl.LOCK_EX)
print("held", flush=True)
sys.stdin.read()
os._exit(0)
"""


@pytest.mark.parametrize("kind", ["file", "folder"])
def test_a_lock_ends_with_the_process_that_holds_it(tmp_path, kind):
    path = tmp_path / kind
    path.mkdir() if kind == "folder" else path.write_text("readable", encoding="utf-8")
    flags = os.O_RDONLY | files.O_DIRECTORY if kind == "folder" else os.O_RDWR
    other = subprocess.Popen([sys.executable, "-c", HOLD, str(path), kind, "exclusive"], stdin=subprocess.PIPE,
                             stdout=subprocess.PIPE, text=True, cwd=Path(__file__).parents[2],
                             env={**os.environ, "PYTHONPATH": os.pathsep.join([str(Path(__file__).parents[2]), *sys.path])})
    fd = files.open(path, flags)
    try:
        assert other.stdout.readline().strip() == "held"
        with pytest.raises(BlockingIOError):
            fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        if kind == "file":
            assert path.read_text(encoding="utf-8") == "readable"
        other.kill()
        other.wait(10)
        fcntl.flock(fd, fcntl.LOCK_EX)
        second = files.open(path, flags)
        try:
            with pytest.raises(BlockingIOError):
                fcntl.flock(second, fcntl.LOCK_EX | fcntl.LOCK_NB)
        finally:
            files.close(second)
    finally:
        files.close(fd)
        other.stdin.close()
        other.stdout.close()
    again = files.open(path, flags)
    fcntl.flock(again, fcntl.LOCK_EX | fcntl.LOCK_NB)  # closing the file gave it back
    files.close(again)


def test_several_readers_share_a_lock(tmp_path):
    path = tmp_path / "lock"
    path.touch()
    with path.open("rb") as one, path.open("rb") as two, path.open("rb+") as three:
        fcntl.flock(one, fcntl.LOCK_SH | fcntl.LOCK_NB)
        fcntl.flock(two, fcntl.LOCK_SH | fcntl.LOCK_NB)
        with pytest.raises(BlockingIOError):
            fcntl.flock(three, fcntl.LOCK_EX | fcntl.LOCK_NB)
