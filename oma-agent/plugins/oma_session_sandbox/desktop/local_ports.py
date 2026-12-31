"""The ports of each session for servers of its own: a film's page, a browser's debugging port, a small proxy.

The rules let a session listen on its block, and connect to it. But the kernel's rules only know "this computer" and a port,
and there "this computer" is also 0.0.0.0 and the Mac's address in the local network. So this process holds the ports of
the block on all of those for as long as the session lasts, and the kernel gives the session nothing but 127.0.0.1. No other
session, and no other OMA, gets a port of the block meanwhile.
"""

from __future__ import annotations

import errno
import logging
import random
import resource  # windows-footgun: ok — only Seatbelt reads this module
import socket
import threading
import time
from collections.abc import Callable, Iterable

import psutil

from agent.memory_provider import spawn_context_thread
from plugins.oma_session_sandbox.settings import SandboxError

logger = logging.getLogger(__name__)

SIZE = 16
_FIRST, _END = 20_000, 48_000  # above the ports that browsers refuse, below those that macOS gives to whoever asks for any
_TRIES = 50
_FILES = 4096  # a Mac's app begins with room for 256 open files
_ANY = "0.0.0.0"
_NEW_ADDRESS = 12  # RTM_NEWADDR


class LocalPorts:
    def __init__(self, addresses: Callable[[], set[str]] | None = None) -> None:
        self._addresses = addresses or _addresses
        self._lock = threading.Lock()
        self._held: dict[int, dict[str, socket.socket]] = {}
        self._lost: dict[int, Callable[[], object]] = {}
        self._news: socket.socket | None = None

    def take(self, lost: Callable[[], object]) -> tuple[int, ...]:
        """A block that nobody uses. *lost* is called when a program was faster than OMA on an address that this Mac just got:
        then the session has to end."""
        with self._lock:
            self._listen_for_news()
            for _ in range(_TRIES):
                first = random.randrange(_FIRST, _END, SIZE)
                ports = tuple(range(first, first + SIZE))
                if not self._held.keys() & set(ports) and self._hold(ports):
                    self._lost |= dict.fromkeys(ports, lost)
                    return ports
        raise SandboxError("This session gets no local ports: too many are in use on this Mac.")

    def hold(self, ports: Iterable[int]) -> tuple[int, ...]:
        """The same for the block of a session of an earlier run, whose programs may still listen there. Returns which it holds
        for that one: the others are another session's by now."""
        with self._lock:
            new = tuple(port for port in ports if port not in self._held)
            for port in new:
                self._held[port] = {}
                self._add(port)
            return new

    def free(self, ports: Iterable[int]) -> None:
        with self._lock:
            for port in ports:
                self._lost.pop(port, None)
                for held in self._held.pop(port, {}).values():
                    held.close()

    def _hold(self, ports: tuple[int, ...]) -> bool:
        for port in ports:
            self._held[port] = {}
            if not self._add(port, new=True):
                for held in (held for each in ports for held in self._held.pop(each, {}).values()):
                    held.close()
                return False
        return True

    def _add(self, port: int, *, new: bool = False) -> bool:
        """Hold *port* on every address where it isn't held yet. A *new* one must not be in use anywhere, 127.0.0.1 too."""
        held, whole = self._held[port], True
        for address in (_ANY, *self._addresses()):
            if address in held:
                continue
            taken = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
            if not (new and address == _ANY):  # without this, the kernel refuses a port that is in use on any address
                taken.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
            try:
                taken.bind((address, port))
            except OSError as error:
                taken.close()
                whole = whole and error.errno == errno.EADDRNOTAVAIL  # that address has just gone
            else:
                held[address] = taken
        return whole

    # --- a Mac gets a new address with every other network
    def _listen_for_news(self) -> None:
        if self._news is None:
            soft, hard = resource.getrlimit(resource.RLIMIT_NOFILE)
            if soft != resource.RLIM_INFINITY and soft < _FILES:
                resource.setrlimit(resource.RLIMIT_NOFILE, (_FILES if hard == resource.RLIM_INFINITY else min(_FILES, hard), hard))
            self._news = socket.socket(socket.AF_ROUTE, socket.SOCK_RAW, 0)
            spawn_context_thread(self._hear, name="oma-session-addresses").start()

    def _hear(self) -> None:
        assert self._news is not None
        while True:
            try:
                word = self._news.recv(2048)
            except OSError as error:  # it couldn't keep up, so one may be missing
                logger.debug("News of this Mac's addresses was lost: %s", error)
                time.sleep(1)
                word = b""
            if len(word) < 4 or word[3] == _NEW_ADDRESS:
                self.look_again()

    def look_again(self) -> None:
        with self._lock:
            lost = {self._lost[port] for port in self._held if not self._add(port) and port in self._lost}
        for tell in lost:
            tell()


def _addresses() -> set[str]:
    return {address.address for addresses in psutil.net_if_addrs().values() for address in addresses
            if address.family == socket.AF_INET and not address.address.startswith("127.")}
