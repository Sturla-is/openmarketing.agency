"""One per agent process: what all its sessions share."""

from __future__ import annotations

import logging
import threading
from collections.abc import Callable
from contextlib import suppress
from typing import TYPE_CHECKING

from agent.memory_provider import spawn_context_thread
from plugins.oma_session_sandbox.broker import Broker, Opened
from plugins.oma_session_sandbox.container import Box, Builder, check_mounts, new_name, remove_all
from plugins.oma_session_sandbox.docker_cli import Docker, Engine
from plugins.oma_session_sandbox.runs import Lock, Runs
from plugins.oma_session_sandbox.settings import SandboxError, Settings, read_settings

if TYPE_CHECKING:
    from terminal_backends.session_origin import Origin

logger = logging.getLogger(__name__)

MAX_SESSIONS = 8  # at once on one install; an idle session needs little, so a small computer still gets two
SLOT_WAIT_S = 60.0
IDLE_S = 45.0  # shorter than the wait, so a new chat gets the place of one that nobody uses
_GIB = 1024 ** 3


class Launcher:
    def __init__(self, settings: Settings, docker: Docker | None = None, *, slot_wait: float = SLOT_WAIT_S) -> None:
        self.settings, self.docker = settings, docker or Docker()
        self.broker = Broker(settings.control_socket)
        self.runs = Runs(settings.run_dir / "launcher")
        self.builder = Builder(self.docker, settings, self.runs.id)
        self._slot_wait = slot_wait
        self._lock = threading.Lock()  # guards the names in use
        self._names: set[str] = set()
        self._cleaning = threading.Lock()
        self._cleaned = False
        self._engine: Engine | None = None

    def slot(self, *, card: bool = False) -> Lock:
        """Check Docker first: with Docker down there is nothing to wait for."""
        engine = self._engine = self.docker.engine()
        self.docker.need_image(self.settings.image)
        return self.runs.slot(_limit(engine), self._slot_wait, card=card, make_room=_end_an_idle_session)

    def card_places(self) -> int:
        """How many cards may run at once now. The last place is never for a card, also while no chat has it."""
        usable = _limit(self._engine or self.docker.engine()) - 1
        return usable - self.runs.others(usable)

    def open(self, origin: Origin, kind: str) -> Opened:
        return self.broker.open_session(origin, kind)

    def build(self, opened: Opened, origin: Origin) -> Box:
        self.clean_up()
        check_mounts(opened.mounts, origin)
        engine = self._engine or self.docker.engine()
        box = Box(new_name(self.settings), opened)
        with self._lock:
            self._names.add(box.name)
        try:
            self.builder.build(box, origin, engine)
        except BaseException:
            with suppress(SandboxError):
                self.remove(box)
            raise
        logger.info("Session container %s is ready", box.session)
        return box

    def remove(self, box: Box) -> None:
        """What can't be removed now is a leftover, and the next cleanup tries again."""
        with self._lock:
            self._names.discard(box.name)
        try:
            self.builder.remove(box.name)
        except SandboxError:
            self._cleaned = False
            raise

    def clean_up(self) -> None:
        """Remove containers and networks of runs that are dead, and this run's own that no session uses."""
        with self._cleaning:
            if self._cleaned:
                return
            containers = self._leftovers("ps", "--all", "--no-trunc", name="{{.Names}}")
            networks = self._leftovers("network", "ls", name="{{.Name}}")
            if containers or networks:
                logger.info("Removing %d containers and %d networks left by earlier runs", len(containers), len(networks))
            try:
                remove_all(self.docker, containers, networks)
            except SandboxError as error:
                logger.warning("Some leftover session containers could not be removed: %s", error)
                return
            self._cleaned = True

    def _leftovers(self, *command: str, name: str) -> tuple[str, ...]:
        rows = self.docker.run(
            *command, "--filter", "label=oma.sandbox=1", "--filter", f"label=oma.install={self.settings.install}",
            "--format", f'{name}\t{{{{.Label "oma.run"}}}}')
        found = []
        for row in rows.splitlines():
            item, _, run = row.partition("\t")
            if run != self.runs.id:
                if not self.runs.alive(run):
                    found.append(item)
                continue
            with self._lock:
                if item.rpartition("-")[0] not in self._names:
                    found.append(item)
        return tuple(found)


def _end_an_idle_session() -> None:
    """Only one of this process, which has all the owner's chats. Its next command gets a new container and says so."""
    from terminal_backends.lifecycle import _cleanup_inactive_envs  # health: allow PLC0415 -- it imports the backends, and they load this plugin

    _cleanup_inactive_envs(IDLE_S, at_most=1)


def _limit(engine: Engine) -> int:
    return max(2, min(MAX_SESSIONS, engine.memory // _GIB))


_shared: Launcher | None = None
_shared_lock = threading.Lock()


def launcher() -> Launcher:
    global _shared
    with _shared_lock:
        settings = read_settings()
        if _shared is None or _shared.settings != settings:
            _shared = Launcher(settings)
        return _shared


_started = threading.Event()


def clean_up_once(get: Callable[[], Launcher] = launcher) -> None:
    """At the first chat of this process, so leftovers of a crash don't wait for the first command."""
    if _started.is_set():
        return
    _started.set()

    def work() -> None:
        try:
            get().clean_up()
        except SandboxError as error:
            logger.warning("Leftover session containers were not checked: %s", error)

    spawn_context_thread(work, name="oma-session-cleanup").start()
