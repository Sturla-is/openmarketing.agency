"""What the OMA supervisor tells the launcher, read from the environment it starts the agent with."""

from __future__ import annotations

import os
import re
import sys
from collections.abc import Mapping
from dataclasses import dataclass
from pathlib import Path

from hermes_cli.oma_broker.protocol import (
    CONTROL_SOCKET, ENV_GATE_PORT, ENV_IMAGE, ENV_INSTALL, ENV_MEMORY, ENV_PROXY_PORT, ENV_RUN_DIR, GATE_SOCKET,
)
from terminal_backends.environment import EnvironmentConnectionError

_RETRY = "Nothing ran, on the host or anywhere else. Try the same command again once this is fixed."


class SandboxError(EnvironmentConnectionError):
    """The session container can't be used right now. The text is for the agent and the owner.

    Keep "timeout", "404" and "not found" out of it: Hermes reads those words as a slow command or a finished cleanup.
    """

    def __init__(self, reason: str) -> None:
        super().__init__(reason, retry_hint=_RETRY)


@dataclass(frozen=True, slots=True)
class Settings:
    run_dir: Path
    image: str
    install: str
    gate_port: int | None = None  # both set where a socket can't be mounted into the gate (macOS)
    proxy_port: int | None = None
    memory_mb: int | None = None  # the owner's limit for each session container
    prefix: str = "oma"  # of every container and network name

    @property
    def control_socket(self) -> Path:
        return self.run_dir / CONTROL_SOCKET

    @property
    def gate_dir(self) -> Path:
        return (self.run_dir / GATE_SOCKET).parent


def _port(env: Mapping[str, str], name: str) -> int | None:
    text = env.get(name, "").strip()
    if not text:
        return None
    if not text.isdecimal() or not 0 < int(text) < 65536:
        raise SandboxError(f"The session sandbox is set up wrong: {name} is not a port number. Restart OMA.")
    return int(text)


def _memory(env: Mapping[str, str]) -> int | None:
    text = env.get(ENV_MEMORY, "").strip()
    if not text:
        return None
    if not text.isdecimal() or not int(text):
        raise SandboxError(f"The session sandbox is set up wrong: {ENV_MEMORY} is not a size in MB. Restart OMA.")
    return int(text)


def read_settings(env: Mapping[str, str] | None = None) -> Settings:
    env = os.environ if env is None else env
    missing = [name for name in (ENV_RUN_DIR, ENV_IMAGE, ENV_INSTALL) if not env.get(name, "").strip()]
    gate_port, proxy_port = _port(env, ENV_GATE_PORT), _port(env, ENV_PROXY_PORT)
    if sys.platform == "darwin" or gate_port or proxy_port:
        missing += [name for name, port in ((ENV_GATE_PORT, gate_port), (ENV_PROXY_PORT, proxy_port)) if not port]
    if missing:
        raise SandboxError(f"The session sandbox is on, but OMA did not set {', '.join(missing)}. Restart OMA.")
    install = env[ENV_INSTALL].strip()
    if not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._-]{0,99}", install):
        raise SandboxError(f"The session sandbox is set up wrong: {ENV_INSTALL} is not a valid name. Restart OMA.")
    run_dir = Path(env[ENV_RUN_DIR].strip())
    if not run_dir.is_absolute():
        raise SandboxError(f"The session sandbox is set up wrong: {ENV_RUN_DIR} is not a full path. Restart OMA.")
    return Settings(run_dir, env[ENV_IMAGE].strip(), install, gate_port, proxy_port, _memory(env))
