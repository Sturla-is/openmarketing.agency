"""The network, gate and container of one session.

The session container is on one private network with no way out. Only the gate is there too, and it passes bytes to the
broker and web proxy. The network is an ``--internal`` macvlan: Docker puts it on a dummy device, which drops whatever isn't
for one of its containers, so the host never gets a packet, whatever its own settings are.

Where the kernel has no macvlan, it is an internal bridge with an isolated gateway. The host is on the other side of a
bridge, and a session can send it UDP when it accepts packets from addresses it has no route to (``rp_filter`` 0). So that
is checked before each one.
"""

from __future__ import annotations

import csv
import io
import logging
import os
import random
import shlex
import tarfile
import time
from collections.abc import Callable, Mapping
from contextlib import suppress
from dataclasses import dataclass, field
from itertools import islice
from pathlib import Path
from secrets import token_hex
from typing import TYPE_CHECKING

from agent.memory_provider import spawn_context_thread
from hermes_cli.oma_broker.protocol import PROXY_HOST
from plugins.oma_session_sandbox import local_proxy
from plugins.oma_session_sandbox.broker import Mount, Opened
from plugins.oma_session_sandbox.docker_cli import Docker, DockerError, Engine
from plugins.oma_session_sandbox.settings import SandboxError, Settings

if TYPE_CHECKING:
    from terminal_backends.session_origin import Origin

logger = logging.getLogger(__name__)

HOME = "/home/agent"
GATE = "oma-gate"
_GIB = 1024 ** 3
_PROBE = ".oma-check-"
_SUBNETS = 8192  # /29 networks in 10.213.0.0/16
_SUBNET_TRIES = 20


@dataclass(frozen=True, slots=True)
class Box:
    """One session's containers. ``name`` is the start of every name."""

    name: str
    opened: Opened = field(repr=False)

    @property
    def session(self) -> str:
        return f"{self.name}-session"

    @property
    def gate(self) -> str:
        return f"{self.name}-gate"

    @property
    def networks(self) -> tuple[str, str]:
        return f"{self.name}-net", f"{self.name}-out"


def new_name(settings: Settings) -> str:
    return f"{settings.prefix}-{token_hex(6)}"


def web_environment(*, apps: bool = False) -> dict[str, str]:
    """The proxy settings of the tools in the container. ``localhost`` there is the container itself. The gate adds the
    session's token to each request, so nothing in the container has it.

    With *apps* a local address can also be an installed app's, such as ``<app>.localhost``, so ``local_proxy.py`` decides."""
    proxy, direct = f"http://{PROXY_HOST}", f"{GATE},localhost,127.0.0.1,::1"
    if apps:
        proxy, direct = "http://{}:{}".format(*local_proxy.LISTEN), GATE
    names = {"HTTP_PROXY": proxy, "HTTPS_PROXY": proxy, "ALL_PROXY": proxy, "NO_PROXY": direct}
    return {**names, **{name.lower(): value for name, value in names.items()}, "NODE_USE_ENV_PROXY": "1"}


def _system_files(*, apps: bool) -> bytes:
    """``/etc/passwd`` and ``/etc/group`` as a tar file, and with *apps* the program for local addresses. Without a name for
    their user, ``whoami``, Python's ``getpass`` and others fail. They belong to root, so the session can't change them."""
    uid, gid = os.getuid(), os.getgid()  # windows-footgun: ok — OMA runs on Linux and macOS
    users = {0: "root:x:0:0:root:/root:/bin/bash", 65534: "nobody:x:65534:65534:nobody:/nonexistent:/usr/sbin/nologin"}
    groups = {0: "root:x:0:", 65534: "nogroup:x:65534:"}
    users.setdefault(uid, f"agent:x:{uid}:{gid}:OMA agent:{HOME}:/bin/bash")
    groups.setdefault(gid, f"agent:x:{gid}:")
    files = [(name, "".join(f"{row}\n" for row in rows.values()).encode(), 0o644)
             for name, rows in (("passwd", users), ("group", groups))]
    if apps:
        files.append((_LOCAL_PROXY, Path(local_proxy.__file__).read_bytes(), 0o755))
    data = io.BytesIO()
    with tarfile.open(fileobj=data, mode="w") as archive:
        for name, content, mode in files:
            entry = tarfile.TarInfo(name)
            entry.size, entry.mode = len(content), mode
            archive.addfile(entry, io.BytesIO(content))
    return data.getvalue()


def check_mounts(mounts: tuple[Mount, ...], origin: Origin) -> None:
    """The broker chose and checked these. This is the last look before Docker gets them."""
    private = [path.resolve() for path in (Path.home(), origin.home)]
    private += [path for path in origin.home.resolve().parents if path.name in (".oma", ".hermes")]
    for mount in mounts:
        path = Path(mount.path)
        if not path.is_absolute() or str(path.resolve()) != mount.path or not mount.path.isprintable():
            raise SandboxError(f"The folder {mount.path!r} is or goes through a link, so it is not given to the session.")
        if any(home.is_relative_to(path) for home in private) or path.name == ".oma" or (path / ".oma").exists():
            raise SandboxError(f"The folder {mount.path!r} holds OMA's own settings, so it is not given to the session.")


def _bind(source: str, target: str, *, write: bool) -> list[str]:
    row = ["type=bind", f"src={source}", f"dst={target}", *([] if write else ["readonly"])]
    text = io.StringIO()
    csv.writer(text, lineterminator="").writerow(row)  # Docker reads --mount as one CSV line
    return ["--mount", text.getvalue()]


_NOT_SHARED = ("The folder {path} did not arrive in the session container. Docker may not share it: the owner has to add "
               "it to the folders Docker shares.")
# Reserved for examples, so it leads nowhere: a name outside this network can't be looked up, and can't carry data out.
_NO_DNS = "192.0.2.1"
# Keeps the container up. The agent's own `pkill sleep` must not end it, so it ignores the usual signals.
_STAY = "trap '' TERM INT HUP; while :; do sleep 3600 & wait; done"
_LOCAL_PROXY = "oma-local-proxy"
_KEEP_LOCAL_PROXY = f"while :; do /etc/{_LOCAL_PROXY}; sleep 0.2; done & "  # it comes back when the agent ends it
_FAIL = "fail() { printf '%s\\n' \"$*\"; exit 9; }"
_WAIT_FOR_GATE = (f"for _ in {{1..200}}; do (exec 3<>/dev/tcp/{GATE}/8080) 2>/dev/null && exit 0; sleep 0.05; done; "
                  "fail gate")
_WAIT_FOR_LOCAL_PROXY = ("for _ in {{1..200}}; do (exec 3<>/dev/tcp/{}/{}) 2>/dev/null && break; sleep 0.05; done"
                         .format(*local_proxy.LISTEN))
_WEB_TOKEN = "OMA_GATE_WEB_TOKEN"
_RM = ("rm", "--force", "--volumes")
_HARDENED = ("--cap-drop", "ALL", "--security-opt", "no-new-privileges", "--init", "--pull", "never", "--restart", "no",
             "--ipc", "private")


class Builder:
    def __init__(self, docker: Docker, settings: Settings, run: str) -> None:
        self._docker, self._settings, self._run = docker, settings, run
        self._bridge = False  # this kernel has no macvlan

    def _labels(self, box: Box, profile: str, part: str) -> list[str]:
        values = {"oma.sandbox": "1", "oma.install": self._settings.install, "oma.profile": profile,
                  "oma.session": box.opened.session, "oma.run": self._run, "oma.part": part}
        return [word for name, value in values.items() for word in ("--label", f"{name}={value}")]

    def build(self, box: Box, origin: Origin, engine: Engine) -> None:
        """Create everything and check it from inside. The caller removes the box when this raises."""
        try:
            self._build(box, origin, engine)
        except DockerError as error:
            if self._bridge or "not supported" not in error.detail.lower():
                raise
            logger.warning("Docker's kernel has no macvlan, so sessions get a bridge: %s", error)
            self.remove(box.name)
            self._bridge = True
            self._build(box, origin, engine)

    def _build(self, box: Box, origin: Origin, engine: Engine) -> None:
        private, outer = box.networks
        closed = ("--driver", "macvlan", "--internal")
        if self._bridge:
            self._check_host()
            closed = ("--driver", "bridge", "--internal", "--opt", "com.docker.network.bridge.gateway_mode_ipv4=isolated")
        networks = [lambda: self._network(private, self._labels(box, origin.profile, "session"), *closed)]
        if self._settings.gate_port:
            networks.append(lambda: self._network(outer, self._labels(box, origin.profile, "gate"), "--driver", "bridge",
                                                  "--opt", "com.docker.network.bridge.enable_icc=false"))
        _together(*networks)
        _together(lambda: self._gate(box, origin), lambda: self._session(box, origin, engine, private))
        self._check(box)

    def _check_host(self) -> None:
        """The higher of the two values counts for a new bridge."""
        said = self._docker.run(
            "run", "--rm", "--pull", "never", "--network", "host", "--cap-drop", "ALL", "--entrypoint", "cat",
            self._settings.image, *(f"/proc/sys/net/ipv4/conf/{name}/rp_filter" for name in ("all", "default")))
        if not set(said.split()) - {"0"}:
            raise SandboxError("The network settings of this computer would let a session reach the computer itself. "
                               "The owner has to run `oma doctor`, which says how to change them.")

    def _network(self, name: str, labels: list[str], *options: str) -> None:
        """Docker's own address ranges run out after about 30 networks, so each network gets eight addresses here."""
        for _ in range(_SUBNET_TRIES):
            number = random.randrange(_SUBNETS)  # not a secret, only spread out
            subnet = f"10.213.{number // 32}.{number % 32 * 8}/29"
            try:
                self._docker.run("network", "create", "--ipv6=false", "--subnet", subnet,
                                 *options, *labels, name)
                return
            except DockerError as error:
                if "overlap" not in error.detail.lower():
                    raise
        raise SandboxError("Docker has no free address range for another session. Try again when another one has ended.")

    def renew_gate(self, box: Box, origin: Origin) -> None:
        """A new gate for a session that lost its own, or that got a new web token. The session itself goes on."""
        _remove(self._docker, _RM, box.gate)
        self._gate(box, origin)
        try:
            self._docker.run("exec", box.session, "bash", "-c", f"{_FAIL}\n{_WAIT_FOR_GATE}")
        except DockerError as error:
            raise self._explain(box, error) from error

    def _gate(self, box: Box, origin: Origin) -> None:
        settings, (private, outer) = self._settings, box.networks
        labels = self._labels(box, origin.profile, "gate")
        networks = ["--network", f"name={private},alias={GATE}"]
        if settings.gate_port:
            networks += ["--network", f"name={outer},gw-priority=1"]
            networks += ["--add-host", "host.docker.internal:host-gateway"]
            broker, proxy = (f"tcp:host.docker.internal:{port}" for port in (settings.gate_port, settings.proxy_port))
            mount = []
        else:
            broker, proxy = "unix:/gate/broker.sock", "unix:/gate/proxy.sock"
            mount = _bind(str(settings.gate_dir), "/gate", write=False)
        self._docker.run(
            "run", "--detach", "--name", box.gate, *labels, *networks, *mount, *_HARDENED, "--user", _user(),
            "--read-only", "--sysctl", "net.ipv4.ip_forward=0",
            "--sysctl", "net.ipv4.conf.all.arp_ignore=1",  # on each network it has only its address there
            "--pids-limit", "64",
            "--memory", "128m", "--memory-swap", "128m",
            "--log-driver", "json-file", "--log-opt", "max-size=1m",
            "--env", f"OMA_GATE_LISTEN={GATE}",  # its name on the session's network, so no other network can use it
            "--env", f"OMA_GATE_BROKER={broker}", "--env", f"OMA_GATE_PROXY={proxy}", "--env", _WEB_TOKEN,
            "--entrypoint", "oma-gate", settings.image, env=client_environment({_WEB_TOKEN: box.opened.web_token}))

    def _session(self, box: Box, origin: Origin, engine: Engine, private: str) -> None:
        memory = _memory_limit(self._settings.memory_mb, engine)
        mounts = [word for mount in box.opened.mounts for word in _bind(mount.path, mount.path, write=mount.write)]
        command = [
            "create", "--name", box.session, *self._labels(box, origin.profile, "session"),
            "--network", private, "--dns", _NO_DNS, "--hostname", "session", *mounts, *_HARDENED, "--user", _user(),
            "--pids-limit", "2048", "--memory", str(memory), "--memory-swap", str(memory),
            "--cpus", str(min(2, engine.cpus)), "--shm-size", "1g", "--log-driver", "none", "--workdir", HOME,
            "--env", f"HOME={HOME}", "--env", "USER=agent", "--env", "LOGNAME=agent",
            *(word for name, value in web_environment(apps=box.opened.apps).items() for word in ("--env", f"{name}={value}")),
            "--entrypoint", "bash", self._settings.image, "-c", f"{_KEEP_LOCAL_PROXY if box.opened.apps else ''}{_STAY}"]
        try:
            self._docker.run(*command)
            self._docker.run("cp", "-", f"{box.session}:/etc", stdin=_system_files(apps=box.opened.apps))
            self._docker.run("start", box.session)
        except DockerError as error:
            if "bind source path does not exist" not in error.detail:
                raise
            path = error.detail.partition("does not exist:")[2].strip().partition("\n")[0]
            raise SandboxError(_NOT_SHARED.format(path=path)) from error

    def _check(self, box: Box) -> None:
        """Look twice before calling a folder missing: what it held may have been deleted since it was listed."""
        try:
            self._look_inside(box)
        except DockerError as error:
            if error.detail.strip().startswith("missing"):
                with suppress(DockerError):
                    return self._look_inside(box)
            raise self._explain(box, error) from error

    def _look_inside(self, box: Box) -> None:
        """Ask the container what it really has. Docker's virtual machine can show an unshared folder as empty."""
        probes: list[Path] = []
        try:
            script = [_FAIL, f"[ -w {HOME} ] || fail home",
                      "[ -w /tmp ] || fail home"]  # no-tmp: ok — the container's own
            for number, mount in enumerate(box.opened.mounts):
                script += _mount_checks(number, mount, probes)
            if box.opened.apps:
                script.append(_WAIT_FOR_LOCAL_PROXY)
            script.append(_WAIT_FOR_GATE)
            self._docker.run("exec", box.session, "bash", "-c", "\n".join(script))
        finally:
            for probe in probes:
                probe.unlink(missing_ok=True)

    def _explain(self, box: Box, error: DockerError) -> SandboxError:
        what, _, number = error.detail.strip().partition(" ")
        if what == "home":
            return SandboxError("The session container's own folders can't be written to. The session image is broken.")
        if what == "gate":
            with suppress(SandboxError):
                logger.warning("The gate %s did not start: %s", box.gate, self._docker.run("logs", "--tail", "20", box.gate))
            return SandboxError("The session's gate to OMA did not start, so this session can't run commands. Restart OMA.")
        if what in ("missing", "readonly", "writable") and number.isdecimal():
            path = box.opened.mounts[int(number)].path
            return SandboxError({
                "missing": _NOT_SHARED.format(path=path),
                "readonly": f"The session container can't write to {path}. Check who owns that folder.",
                "writable": f"The folder {path} should be read-only in the session container, but isn't.",
            }[what])
        return error

    def running(self, box: Box) -> tuple[bool, bool]:
        """Whether the session container and its gate run. Raises when Docker can't say."""
        def look(*names: str) -> list[bool]:
            try:
                said = self._docker.run("inspect", "--type", "container", "--format", "{{.State.Running}}", *names)
            except DockerError as error:
                if not error.gone:
                    raise
                return [False] if len(names) == 1 else [look(name)[0] for name in names]
            return [line == "true" for line in said.split()]

        session, gate = look(box.session, box.gate)
        return session, gate

    def remove(self, box_name: str) -> None:
        """Remove what is left of a box. Safe to repeat."""
        box = Box(box_name, Opened("", "", ()))
        remove_all(self._docker, (box.session, box.gate), box.networks)


def _together(*steps: Callable[[], None]) -> None:
    """Run the steps at once, wait for all of them, and raise the first problem."""
    problems: list[BaseException] = []

    def work(step: Callable[[], None]) -> None:
        try:
            step()
        except BaseException as error:
            problems.append(error)

    threads = [spawn_context_thread(work, name="oma-session-build", args=(step,)) for step in steps[1:]]
    for thread in threads:
        thread.start()
    work(steps[0])
    for thread in threads:
        thread.join()
    if problems:
        raise problems[0]


def remove_all(docker: Docker, containers: tuple[str, ...], networks: tuple[str, ...]) -> None:
    problem: SandboxError | None = None
    for kind, names in ((_RM, containers), (("network", "rm"), networks)):
        for name in names:
            try:
                _remove(docker, kind, name)
            except SandboxError as error:
                problem = problem or error
    if problem is not None:
        raise problem


def _remove(docker: Docker, kind: tuple[str, ...], name: str) -> None:
    for left in (4, 3, 2, 1, 0):
        try:
            docker.run(*kind, name)
            return
        except DockerError as error:
            if error.gone:
                return
            if not left:  # a network can stay busy for a moment after its last container
                raise
            time.sleep(0.3)


def _mount_checks(number: int, mount: Mount, probes: list[Path]) -> list[str]:
    path, quoted = Path(mount.path), shlex.quote(mount.path)
    if path.is_file():
        full = f" && [ -s {quoted} ]" if path.stat().st_size else ""
        checks = [f"{{ [ -f {quoted} ]{full}; }} || fail missing {number}"]
    else:
        with os.scandir(path) as entries:
            # Not what another session starting now put there: it is gone in a moment.
            seen = [entry.path for entry in islice((e for e in entries if not e.name.startswith(_PROBE)), 3)]
        if not seen and mount.write:  # an empty folder proves nothing, so put something in it for a moment
            probe = path / f"{_PROBE}{token_hex(6)}"
            probe.touch(mode=0o600)
            probes.append(probe)
            seen = [str(probe)]
        tests = " || ".join(f"[ -e {name} ] || [ -L {name} ]" for name in map(shlex.quote, seen)) or f"[ -d {quoted} ]"
        checks = [f"{{ {tests}; }} || fail missing {number}"]
    checks.append(f"[ -w {quoted} ] || fail readonly {number}" if mount.write
                  else f"[ ! -w {quoted} ] || fail writable {number}")
    return checks


def _memory_limit(chosen_mb: int | None, engine: Engine) -> int:
    """In bytes. The owner's own limit counts up to all of Docker's memory, which may have shrunk since it was chosen."""
    if chosen_mb is None:
        return min(4 * _GIB, engine.memory * 3 // 4 or 4 * _GIB)
    chosen = chosen_mb * 1024 ** 2
    return min(chosen, engine.memory or chosen)


def _user() -> str:
    return f"{os.getuid()}:{os.getgid()}"  # windows-footgun: ok — OMA runs on Linux and macOS


def client_environment(values: Mapping[str, str]) -> dict[str, str]:
    """For the Docker client: values it passes on by name, so they aren't in a process list."""
    return {**os.environ, **values}
