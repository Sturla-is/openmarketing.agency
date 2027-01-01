"""What ``oma_files.py`` offers on Windows.

A folder is opened as itself, also where it is a link, and then refused if it is one. While it is open nobody can rename, move
or delete it, or a folder above it. So a path below it stays the same place, which is what ``dir_fd`` is for on other systems.
"""

from __future__ import annotations

import ctypes
from ctypes import wintypes
import errno
import msvcrt
import os
from threading import Lock
import time

_kernel = ctypes.WinDLL("kernel32", use_last_error=True)


class _Overlapped(ctypes.Structure):
    _fields_ = [("internal", ctypes.c_size_t), ("internal_high", ctypes.c_size_t), ("offset", wintypes.DWORD),
                ("offset_high", wintypes.DWORD), ("event", wintypes.HANDLE)]


class _Tag(ctypes.Structure):  # FILE_ATTRIBUTE_TAG_INFO
    _fields_ = [("attributes", wintypes.DWORD), ("tag", wintypes.DWORD)]


def _function(name: str, result: type, *arguments: type):
    function = getattr(_kernel, name)
    function.restype, function.argtypes = result, arguments
    return function


_CreateFile = _function("CreateFileW", wintypes.HANDLE, wintypes.LPCWSTR, wintypes.DWORD, wintypes.DWORD, wintypes.LPVOID,
                        wintypes.DWORD, wintypes.DWORD, wintypes.HANDLE)
_CloseHandle = _function("CloseHandle", wintypes.BOOL, wintypes.HANDLE)
_GetInfo = _function("GetFileInformationByHandleEx", wintypes.BOOL, wintypes.HANDLE, ctypes.c_int, wintypes.LPVOID, wintypes.DWORD)
_GetPath = _function("GetFinalPathNameByHandleW", wintypes.DWORD, wintypes.HANDLE, wintypes.LPWSTR, wintypes.DWORD, wintypes.DWORD)
_LockFile = _function("LockFileEx", wintypes.BOOL, wintypes.HANDLE, wintypes.DWORD, wintypes.DWORD, wintypes.DWORD, wintypes.DWORD,
                      ctypes.POINTER(_Overlapped))
_UnlockFile = _function("UnlockFileEx", wintypes.BOOL, wintypes.HANDLE, wintypes.DWORD, wintypes.DWORD, wintypes.DWORD,
                        ctypes.POINTER(_Overlapped))
_ReadFile = _function("ReadFile", wintypes.BOOL, wintypes.HANDLE, wintypes.LPVOID, wintypes.DWORD, wintypes.LPDWORD,
                      ctypes.POINTER(_Overlapped))
_WriteFile = _function("WriteFile", wintypes.BOOL, wintypes.HANDLE, wintypes.LPCVOID, wintypes.DWORD, wintypes.LPDWORD,
                       ctypes.POINTER(_Overlapped))
_CreateEvent = _function("CreateEventW", wintypes.HANDLE, wintypes.LPVOID, wintypes.BOOL, wintypes.BOOL, wintypes.LPCWSTR)

_INVALID = wintypes.HANDLE(-1).value
_READ, _WRITE, _LIST = 0x80000000, 0x40000000, 0x80 | 0x1  # GENERIC_READ, GENERIC_WRITE, FILE_READ_ATTRIBUTES | FILE_LIST_DIRECTORY
_SHARE_READ_WRITE, _SHARE_DELETE = 0x3, 0x4
_CREATE_NEW, _CREATE_ALWAYS, _OPEN_EXISTING, _OPEN_ALWAYS, _TRUNCATE = 1, 2, 3, 4, 5
_FOLDERS_TOO, _THE_LINK_ITSELF = 0x02000000, 0x00200000  # FILE_FLAG_BACKUP_SEMANTICS, FILE_FLAG_OPEN_REPARSE_POINT
_DIRECTORY, _REPARSE, _STANDS_FOR_ANOTHER = 0x10, 0x400, 0x20000000  # the last one: a link or a mounted folder, not a cloud file
_ALREADY_EXISTS, _LOCKED = 183, 33
# Another program has the file open, or a virus scanner looks at it. On other systems that never stops a rename or a delete.
_BUSY = (5, 32, 33)
_PATIENCE = 2.0


def _error(path: object = None) -> OSError:
    return ctypes.WinError(ctypes.get_last_error()) if path is None else OSError(None, ctypes.FormatError(ctypes.get_last_error()).strip(),
                                                                                 str(path), ctypes.get_last_error())


def _patient(action):
    ends = time.monotonic() + _PATIENCE
    while True:
        try:
            return action()
        except PermissionError as error:
            if error.winerror not in _BUSY or time.monotonic() >= ends:
                raise
            time.sleep(0.02)


def path_of(fd: int) -> str:
    """Where the open file or folder *fd* is, as ``\\\\?\\C:\\…``: Windows then takes every name after it as it is written."""
    size = 1024
    while True:
        buffer = ctypes.create_unicode_buffer(size)
        length = _GetPath(msvcrt.get_osfhandle(fd), buffer, size, 0)
        if not length:
            raise _error()
        if length < size:
            return buffer.value
        size = length + 1


def _below(path, folder: int | None):
    """One name in the open *folder*. Another way out of it than a link would be a name that Windows reads as more than a name."""
    if folder is None:
        return os.fspath(path)
    name = os.fspath(path)
    if not name or name in (".", "..") or any(letter in name for letter in '/\\:\0'):
        raise OSError(errno.EINVAL, "Not the name of one file", name)
    return f"{path_of(folder)}\\{name}"


def hold_name(name: str, *, inherit: bool = False) -> int | None:
    """Something only one holder can have at a time: a handle to it, or None while another one has it. It is free again when
    the last handle is closed, also by the end of a process, and a child that inherits the handle holds it too."""

    class Security(ctypes.Structure):
        _fields_ = [("length", wintypes.DWORD), ("descriptor", wintypes.LPVOID), ("inherit", wintypes.BOOL)]

    security = Security(ctypes.sizeof(Security), None, inherit)
    ctypes.set_last_error(0)
    handle = _CreateEvent(ctypes.byref(security), True, False, f"Local\\{name}")
    if not handle:
        raise _error()
    if ctypes.get_last_error() == _ALREADY_EXISTS:
        _CloseHandle(handle)
        return None
    return handle


def let_go(handle: int) -> None:
    _CloseHandle(handle)


class Passed:
    """A lock that a child process can take over: what a ``flock`` on an inherited file is elsewhere."""

    def __init__(self, name: str) -> None:
        self._handle = hold_name(name, inherit=True)
        self.taken = self._handle is not None

    def fileno(self) -> int:
        if self._handle is None:
            raise ValueError("Another one has this lock")
        return self._handle

    def close(self) -> None:
        handle, self._handle = self._handle, None
        if handle is not None:
            let_go(handle)

    def __enter__(self) -> Passed:
        return self

    def __exit__(self, *_error) -> None:
        self.close()


class _Files:
    """``os``, with the calls and flags that Windows' own ``os`` doesn't have. Files are always binary."""

    # Bits that no flag of Windows' own `open` uses.
    O_NOFOLLOW, O_DIRECTORY, O_NONBLOCK, O_CLOEXEC = 0x1000000, 0x2000000, 0x4000000, 0x8000000

    def __getattr__(self, name: str):
        return getattr(os, name)

    def open(self, path, flags: int, mode: int = 0o777, *, dir_fd: int | None = None) -> int:
        full = _below(path, dir_fd)
        folder = bool(flags & self.O_DIRECTORY)
        writes = flags & (os.O_WRONLY | os.O_RDWR)
        access = _LIST if folder else _WRITE if flags & os.O_WRONLY else _READ | _WRITE if flags & os.O_RDWR else _READ
        if flags & os.O_CREAT:
            how = _CREATE_NEW if flags & os.O_EXCL else _CREATE_ALWAYS if flags & os.O_TRUNC else _OPEN_ALWAYS
        else:
            how = _TRUNCATE if flags & os.O_TRUNC else _OPEN_EXISTING
        share = _SHARE_READ_WRITE | (0 if folder else _SHARE_DELETE)

        def opened(more: int) -> int:
            handle = _CreateFile(full, access, share, None, how, more | (0 if writes else _FOLDERS_TOO), None)
            if handle in (None, _INVALID):
                raise _error(path)
            return handle

        handle: int | None = opened(_THE_LINK_ITSELF if flags & self.O_NOFOLLOW else 0)
        try:
            info = _Tag()
            if not _GetInfo(handle, 9, ctypes.byref(info), ctypes.sizeof(info)):  # FileAttributeTagInfo
                raise _error(path)
            if flags & self.O_NOFOLLOW and info.attributes & _REPARSE:
                if info.tag & _STANDS_FOR_ANOTHER:
                    raise OSError(errno.ELOOP, "This is a link", str(path))
                closed, handle = handle, None  # its number can be another file's from here on
                _CloseHandle(closed)  # a file that a cloud drive has yet to bring, for example
                handle = opened(0)
            if folder and not info.attributes & _DIRECTORY:
                raise NotADirectoryError(errno.ENOTDIR, "Not a folder", str(path))
            return msvcrt.open_osfhandle(handle, flags & os.O_APPEND | (0 if writes else os.O_RDONLY))
        except BaseException:
            if handle is not None:
                _CloseHandle(handle)
            raise

    def close(self, fd: int) -> None:
        locks.forget(fd)
        os.close(fd)

    def mkdir(self, path, mode: int = 0o777, *, dir_fd: int | None = None) -> None:
        os.mkdir(_below(path, dir_fd))  # It inherits who may use it. A mode of 0700 would write a list of its own.

    def stat(self, path, *, dir_fd: int | None = None, follow_symlinks: bool = True) -> os.stat_result:
        return os.stat(_below(path, dir_fd) if dir_fd is not None else path, follow_symlinks=follow_symlinks)

    def listdir(self, path=".") -> list[str]:
        return os.listdir(path_of(path) if isinstance(path, int) else path)

    def replace(self, source, target, *, src_dir_fd: int | None = None, dst_dir_fd: int | None = None) -> None:
        start, end = _below(source, src_dir_fd), _below(target, dst_dir_fd)
        _patient(lambda: os.replace(start, end))

    rename = replace

    def unlink(self, path, *, dir_fd: int | None = None) -> None:
        full = _below(path, dir_fd)
        _patient(lambda: os.unlink(full))

    def fsync(self, fd: int) -> None:
        try:
            os.fsync(fd)
        except PermissionError:
            pass  # a folder: Windows writes its changes down by itself

    def fchmod(self, fd: int, mode: int) -> None:
        """Nothing: a mode is only the read-only mark here, and that would stop the next replacement."""

    @staticmethod
    def _at(fd: int, function, buffer, size: int, offset: int) -> int:
        done, place = wintypes.DWORD(), _Overlapped(offset=offset & 0xFFFFFFFF, offset_high=offset >> 32)
        if not function(msvcrt.get_osfhandle(fd), buffer, size, ctypes.byref(done), ctypes.byref(place)):
            if ctypes.get_last_error() == 38:  # ERROR_HANDLE_EOF
                return 0
            raise _error()
        return done.value

    def pread(self, fd: int, size: int, offset: int) -> bytes:
        buffer = ctypes.create_string_buffer(size)
        done = self._at(fd, _ReadFile, buffer, size, offset)
        return buffer.raw[:done]

    def pwrite(self, fd: int, data: bytes, offset: int) -> int:
        return self._at(fd, _WriteFile, bytes(data), len(data), offset)


class _Locks:
    """``fcntl.flock``. Files get a lock of Windows, on a place far behind their end so that everyone can still read them. A
    folder can't have one, so it gets a name that only one can hold, until ``files.close``."""

    LOCK_SH, LOCK_EX, LOCK_NB, LOCK_UN = 1, 2, 4, 8

    def __init__(self) -> None:
        self._folders: dict[int, int] = {}
        self._guard = Lock()

    def flock(self, file, how: int) -> None:
        fd = file if isinstance(file, int) else file.fileno()
        info = os.fstat(fd)
        take = self._folder if info.st_mode & 0o170000 == 0o040000 else self._file
        if how & self.LOCK_UN:
            self.forget(fd)
            if take == self._file:
                _UnlockFile(msvcrt.get_osfhandle(fd), 0, 1, 0, ctypes.byref(self._place()))
            return
        while not take(fd, info, how):
            if how & self.LOCK_NB:
                # The number that Linux gives. Windows has another one for EWOULDBLOCK, which nobody who asks for this lock expects.
                raise BlockingIOError(errno.EAGAIN, "Another one has this lock")
            time.sleep(0.02)

    @staticmethod
    def _place() -> _Overlapped:
        return _Overlapped(offset=0, offset_high=0x7FFFFFFF)

    def _file(self, fd: int, _info: os.stat_result, how: int) -> bool:
        if _LockFile(msvcrt.get_osfhandle(fd), 1 | (2 if how & self.LOCK_EX else 0), 0, 1, 0, ctypes.byref(self._place())):
            return True
        if ctypes.get_last_error() == _LOCKED:
            return False
        raise _error()

    def _folder(self, fd: int, info: os.stat_result, _how: int) -> bool:
        handle = hold_name(f"oma-folder-{info.st_dev:x}-{info.st_ino:x}")
        if handle is None:
            return False
        with self._guard:
            self._folders[fd] = handle
        return True

    def forget(self, fd: int) -> None:
        with self._guard:
            handle = self._folders.pop(fd, None)
        if handle is not None:
            let_go(handle)


files, locks = _Files(), _Locks()
