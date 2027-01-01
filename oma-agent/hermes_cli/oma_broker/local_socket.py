"""A socket in the broker's folder that only this account can use.

That is a Unix socket: its file has mode 0600 in a folder with mode 0700. Python has none on Windows. There the broker listens on
a loopback port instead, which every program on the computer can reach, and the file at the same place says which port it is and the
key of this run: ``{"port", "key"}``. Only this account can read it, and a request without the key gets no answer. The app's helper
reads the same file (``oma-cli/src/sandbox-runtime.ts``, ``brokerReady``).
"""

from __future__ import annotations

from collections.abc import Mapping
from hmac import compare_digest
import json
import os
from pathlib import Path
from secrets import token_hex
import socket
import sys

KEY_HEADER = "X-OMA-Control-Key"
WINDOWS = sys.platform == "win32"


class Client:
    """One end of a connection to the socket at *path*. Refused and missing ones raise what a Unix socket would."""

    def __init__(self, path: str | os.PathLike[str], timeout: float | None) -> None:
        self.headers: dict[str, str] = {}
        if not WINDOWS:
            self.sock = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
            self.sock.settimeout(timeout)
            self.sock.connect(str(path))
            return
        try:
            place = json.loads(Path(path).read_text(encoding="ascii"))
            port, self.headers = int(place["port"]), {KEY_HEADER: str(place["key"])}
        except (ValueError, KeyError, TypeError):  # a file of something else, or half of one
            raise ConnectionRefusedError(f"{path} doesn't say where the broker listens.") from None
        self.sock = socket.create_connection(("127.0.0.1", port), timeout)


def listen_with_key(path: Path) -> tuple[socket.socket, str]:
    """Windows only: a loopback port, with the file at *path* that leads to it, and the key that a request must have."""
    sock, key, stage = socket.socket(socket.AF_INET, socket.SOCK_STREAM), token_hex(32), path.with_name(f"{path.name}.new")
    try:
        # Without this another program could listen on the same port and be asked instead, with the key.
        sock.setsockopt(socket.SOL_SOCKET, socket.SO_EXCLUSIVEADDRUSE, 1)
        sock.bind(("127.0.0.1", 0))
        sock.listen(128)
        stage.write_text(json.dumps({"port": sock.getsockname()[1], "key": key}), encoding="ascii")
        os.replace(stage, path)  # Whole or not at all: somebody may be reading it.
    except BaseException:
        sock.close()
        raise
    return sock, key


def allowed(headers: Mapping[str, str], key: str | None) -> bool:
    """Whether a request may use the socket. Without a *key* the file's mode has decided that already."""
    return key is None or compare_digest(headers.get(KEY_HEADER.lower(), "").encode(), key.encode())
