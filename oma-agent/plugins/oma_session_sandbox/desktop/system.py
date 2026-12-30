"""What the desktop sandbox needs from an operating system. A Mac has it; Windows gets its own module later."""

from __future__ import annotations

from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from pathlib import Path
from typing import TYPE_CHECKING, Protocol

from hermes_platform.host.facts import os_family
from plugins.oma_session_sandbox.settings import SandboxError

if TYPE_CHECKING:
    from plugins.oma_session_sandbox.desktop.local_ports import LocalPorts
    from plugins.oma_session_sandbox.desktop.session.programs import Table
    from plugins.oma_session_sandbox.desktop.settings import DesktopSettings


@dataclass(frozen=True, slots=True)
class Rules:
    """All that a session may do. What is not here is refused."""

    read: tuple[str, ...]
    write: tuple[str, ...]
    ports: tuple[int, ...]  # of others on 127.0.0.1 that it may connect to, and nothing else on any network
    local: tuple[int, ...]  # its own ones, where it may also listen
    sockets: tuple[str, ...]  # folders in which its programs may talk to each other through a file
    folder: str  # the session's own


class System(Protocol):
    def closed_in(self, settings: DesktopSettings, rules: Rules, argv: Sequence[str]) -> list[str]:
        """The command that runs *argv* and all it starts with these rules. Raises ``SandboxError`` when the system can't do
        exactly what they say."""
        ...

    def holds(self, folder: Path, pid: int) -> bool:
        """Whether the system says that *pid* is closed in, in the session of *folder*. No answer is a no. It is never a
        reason to end a program."""
        ...

    def table(self) -> Table: ...

    def local_ports(self) -> LocalPorts:
        """What gives each session its ``Rules.local``."""
        ...

    def boot(self) -> str:
        """Another text after every start of the computer. Empty when unknown."""
        ...

    def folders(self) -> tuple[str, ...]:
        """The folders of the system itself that programs need."""
        ...

    def link(self, folder: Path, name: str, program: Path, arguments: Sequence[str] = ()) -> None:
        """Make the command *name* in *folder* that runs *program* with *arguments* first."""
        ...

    def repair(self, folder: Path) -> None:
        """Make those commands in *folder* again that the system has, but that don't work in a session."""
        ...

    def environment(self) -> Mapping[str, str]: ...


def system() -> System:
    if os_family() != "darwin":
        raise SandboxError("OMA Desktop can't close commands in on this system yet, so it runs none.")
    from plugins.oma_session_sandbox.desktop import seatbelt

    return seatbelt.Seatbelt()
