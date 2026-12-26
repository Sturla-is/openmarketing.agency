"""The Docker commands the launcher runs. Nothing else in OMA's agent uses Docker."""

from __future__ import annotations

import json
import re
import subprocess
from collections.abc import Mapping
from dataclasses import dataclass

from hermes_platform import resolver
from plugins.oma_session_sandbox.settings import SandboxError

MIN_MAJOR = 28  # the first Docker Engine with isolated gateways, which close the way from a container to the host
_KNOWN_DIRS = ("/usr/local/bin", "/opt/homebrew/bin", "/Applications/Docker.app/Contents/Resources/bin")
_DOWN = ("cannot connect to the docker daemon", "is the docker daemon running", "error during connect",
         "failed to connect to the docker api", "connection refused", "docker daemon is not running")
_GONE = ("no such container", "no such network", "no such object", "not found", "is not running")
_ANSWER_S = 60.0


class DockerError(SandboxError):
    """Docker refused a command. ``detail`` is its own message."""

    def __init__(self, reason: str, detail: str = "") -> None:
        super().__init__(reason)
        self.detail = detail

    @property
    def gone(self) -> bool:
        return any(text in self.detail.lower() for text in _GONE)


@dataclass(frozen=True, slots=True)
class Engine:
    cpus: int
    memory: int  # bytes


class Docker:
    def __init__(self, executable: str | None = None) -> None:
        self._executable = executable

    @property
    def executable(self) -> str:
        if self._executable is None:
            command = resolver.locate_command("docker", known_dirs=_KNOWN_DIRS).command
            if not command:
                raise SandboxError("Docker is not installed, or its command is missing, so sessions can't run commands. "
                                   "The owner has to install or repair Docker on this computer.")
            self._executable = command[0]
        return self._executable

    def run(self, *args: str, env: Mapping[str, str] | None = None, within: float = _ANSWER_S, stdin: bytes = b"") -> str:
        try:
            done = subprocess.run([self.executable, *args], capture_output=True, input=stdin, timeout=within, check=False,
                                  env=env)
        except subprocess.TimeoutExpired as error:
            raise SandboxError("Docker is not answering, so sessions can't run commands. "
                               "The owner has to restart Docker.") from error
        except OSError as error:
            raise SandboxError(f"Docker's command could not be started: {error.strerror}.") from error
        said, problem = (data.decode("utf-8", "replace") for data in (done.stdout, done.stderr))
        if done.returncode:
            raise _failed(args, problem.strip() or said.strip())
        return said

    def engine(self) -> Engine:
        """Check that Docker runs and is new enough."""
        raw = self.run("info", "--format", "{{json .}}", within=20)
        try:
            info = json.loads(raw)
        except ValueError:
            info = {}
        version = str(info.get("ServerVersion") or "")
        if not version:
            raise _down(" ".join(map(str, info.get("ServerErrors") or [])))
        major = re.match(r"\d+", version)
        if major is None or int(major[0]) < MIN_MAJOR:
            raise SandboxError(f"Docker {version} is too old for session containers. "
                               f"The owner has to update Docker to version {MIN_MAJOR} or newer.")
        return Engine(int(info.get("NCPU") or 1), int(info.get("MemTotal") or 0))

    def need_image(self, image: str) -> None:
        try:
            self.run("image", "inspect", "--format", "{{.Id}}", image)
        except DockerError as error:
            raise SandboxError(f"The session image {image} is not on this computer, so sessions can't run commands. "
                               "The owner has to run `oma sandbox enable` again.") from error


def _down(detail: str) -> SandboxError:
    if "permission denied" in detail.lower():
        return SandboxError("OMA's agent account is not allowed to use Docker, so sessions can't run commands. "
                            "The owner has to give it access.")
    return SandboxError("Docker is not running, so sessions can't run commands. The owner has to start Docker.")


def _failed(args: tuple[str, ...], detail: str) -> SandboxError:
    detail = detail.partition("\nRun 'docker ")[0].strip()
    lower = detail.lower()
    if any(text in lower for text in _DOWN) or "permission denied while trying to connect" in lower:
        return _down(detail)
    what = " ".join(args[:2] if args[0] in ("network", "image") else args[:1])
    return DockerError(f"Docker could not do `docker {what}`. {_safe(detail)}".strip(), detail)


def _safe(detail: str) -> str:
    """Docker's own words without the ones Hermes would misread (see ``SandboxError``)."""
    detail = re.sub(r"time-?out", "no answer in time", detail[:500], flags=re.IGNORECASE)
    return re.sub(r"not found|\b404\b", "missing", detail, flags=re.IGNORECASE)
