"""One desktop session: its folders, its rules, its environment and the sandbox its commands run in."""

from __future__ import annotations

import json
import logging
import os
import shutil
import sys
import threading
import time
from collections.abc import Mapping
from contextlib import suppress
from dataclasses import dataclass, field
from pathlib import Path

from plugins.oma_session_sandbox.broker import Opened
from plugins.oma_session_sandbox.container import GATE
from plugins.oma_session_sandbox.desktop.bounds import Bounds
from plugins.oma_session_sandbox.desktop.channel import Channel
from plugins.oma_session_sandbox.desktop.gate import Gate, Gates
from plugins.oma_session_sandbox.desktop.saved import Ports, Watch, load
from plugins.oma_session_sandbox.desktop.session.programs import NoAnswer, Program, Record, end
from plugins.oma_session_sandbox.desktop.settings import DesktopSettings
from plugins.oma_session_sandbox.desktop.system import Rules, System
from plugins.oma_session_sandbox.settings import SandboxError

logger = logging.getLogger(__name__)

BROKER_ADDRESS = "OMA_BROKER_ADDRESS"  # host:port of this session's way to the broker
LOCAL_PORTS = "OMA_LOCAL_PORTS"  # the first and the last one, as in 20000-20015
_INSIDE = Path(__file__).with_name("session")  # all of OMA's code that a session can read
_TOOLS = ("python", "node", "npm", "pnpm", "ripgrep", "ffmpeg")  # what the session image has too
_HURRY_S = 0.01  # twenty of these between asking a program to end and forcing it
_SAVES = "OMA_SAVES"  # the skills' oma_session.py reads it
_HEADLESS = "chrome-headless-shell"  # Chromium for programs only. It comes in a folder of OMA_DESKTOP_TOOLS


@dataclass(slots=True)
class Box:
    folder: Path
    opened: Opened = field(repr=False)
    gate: Gate = field(repr=False)
    ports: Ports
    environment: Mapping[str, str] = field(repr=False)
    channel: Channel = field(repr=False)
    watch: Watch = field(repr=False)

    @property
    def session(self) -> str:
        return str(self.folder)

    @property
    def home(self) -> Path:
        return self.folder / "home"

    @property
    def temp(self) -> Path:
        return self.folder / "tmp"


class Builder:
    """Makes and removes boxes. ``running`` and ``renew_gate`` are what ``SessionBackend`` asks of the Docker one too."""

    def __init__(self, settings: DesktopSettings, system: System) -> None:
        self._settings, self._system = settings, system
        self._gates = Gates(settings.session_files / "bin" / "oma-gate", settings.gate_port, settings.proxy_port)
        self._local = system.local_ports()
        self._left: dict[Path, Ports] = {}  # held for what still runs of a session that has ended, by its folder

    def build(self, folder: Path, opened: Opened) -> Box:
        gate, channel, box, ports = self._gates.open(opened.web_token), None, None, Ports()
        lost = threading.Event()

        def lose() -> None:
            lost.set()
            if box is not None:
                box.channel.close()

        try:
            ports = Ports(gate.ports, self._local.take(lose))
            for part in (folder, folder / "bin", folder / "home", folder / "tmp"):
                part.mkdir(mode=0o700, parents=True, exist_ok=True)
            tools, places = self._tools()
            chromium = self._commands(folder / "bin", tools, gate)
            rules = Rules(
                read=(*self._system.folders(), *map(str, places), str(folder / "bin"), str(folder / "home"),
                      str(folder / "tmp"), str(self._settings.ca_file), str(_INSIDE),
                      str(self._settings.session_files / "lib"), *(mount.path for mount in opened.mounts)),
                write=(str(folder / "home"), str(folder / "tmp"), *(mount.path for mount in opened.mounts if mount.write)),
                ports=ports.gate, local=ports.local, sockets=(str(folder / "home"), str(folder / "tmp")), folder=str(folder))
            environment = self._environment(folder, opened, ports, tools, chromium)
            argv = self._system.closed_in(self._settings, rules, [str(tools["python"]), "-I", "-S", str(_INSIDE / "inside.py")])
            channel = Channel(argv, environment, folder / "home")
            box = Box(folder, opened, gate, ports, environment, channel,
                      Watch(self._system.table(), channel.pid, folder, ports, self._system.boot(), Bounds.of_this_mac(),
                            lambda commands, why: self._stop(box, commands, why) if box is not None else None))
            channel.wait_ready()
            if lost.is_set():  # maybe before there was a box to close
                raise SandboxError("The network of this Mac changed while this session started. Try again.")
            if box.watch.record is None or not self._system.holds(folder, channel.pid):  # before the first command
                raise SandboxError("The system doesn't confirm that this session is closed in, so nothing runs.")
        except BaseException as error:
            if box is not None:
                self.remove(box)
            else:
                self._gates.close(gate)
                if channel is not None:  # it runs already
                    channel.close()
                    channel.reap()
                self._forget(folder, ports._replace(gate=gate.ports))
            if isinstance(error, OSError):
                raise SandboxError(f"This session's folders could not be made: {error.strerror}.") from error
            raise
        return box

    def running(self, box: Box) -> tuple[bool, bool]:
        """Whether the sandbox still works, and whether its way out does. A lost way out can't come back on the same ports."""
        works = box.gate.alive() and box.channel.alive() and box.temp.is_dir() and box.home.is_dir()
        return works, works

    def _stop(self, box: Box, commands: set[str], why: str) -> None:
        """End *commands* and all they started, as the session uses too much. It gets worse meanwhile, so they hear it and have
        far less than the usual second."""
        box.channel.explain(commands, why)
        assert box.watch.record is not None  # it is what counted them
        for command in commands:
            try:
                end(box.watch.record, command, confirm=lambda pid: self._system.holds(box.folder, pid), pause=lambda _: time.sleep(_HURRY_S))
            except NoAnswer:
                logger.warning("The system doesn't say what runs, so no program of session %s was ended", box.folder.name)
                return

    def renew_gate(self, box: Box, _origin: object) -> None:
        box.gate.renew(box.opened.web_token)

    def known(self, box: Box, command: str, pid: int) -> Program | None:
        """The program with that number, when the system says itself that this session started it and that it is closed in."""
        program = box.watch.start(command, pid)
        return program if program is not None and self._system.holds(box.folder, pid) else None

    def remove(self, box: Box) -> bool:
        """End the session and all of it that is proven to be ours. False when something still runs: then its folder stays,
        nobody answers on its ports, and nobody else gets them."""
        self._gates.close(box.gate)
        box.channel.close()  # it ends its own programs, and itself. The rest is for when it couldn't
        box.watch.close()
        if box.watch.record is not None:
            self._end(box.folder, box.watch.record, look=True)
        box.channel.reap()
        ports, box.ports = box.ports, Ports()  # a renewal that failed comes here again, and then they can be another session's
        return self._forget(box.folder, ports)

    def remove_left(self, folder: Path) -> bool:
        """The same for a session of a run that has died. Its record says which programs were its own."""
        record, ports = load(folder, self._system.table(), self._system.boot())
        ports = Ports(self._gates.hold(ports.gate), self._local.hold(ports.local))
        if record is not None:
            self._end(folder, record, look=False)
        return self._forget(folder, ports)

    def _end(self, folder: Path, record: Record, *, look: bool) -> None:
        try:
            end(record, look=look, confirm=lambda pid: self._system.holds(folder, pid))
        except NoAnswer:
            logger.warning("The system doesn't say what runs, so no program of session %s was ended", folder.name)

    def _forget(self, folder: Path, ports: Ports) -> bool:
        kept = self._left.pop(folder, Ports())
        ports = Ports(ports.gate + kept.gate, ports.local + kept.local)
        # Only a question: whoever is closed in there without being in our record is never ended.
        left = [program.pid for program in self._system.table().programs() if self._system.holds(folder, program.pid)]
        if left:
            logger.warning("Session %s has ended, but %d of its programs can't be proven to be OMA's or can't be ended, so "
                           "they still run, closed in and without a way out: %s", folder.name, len(left), left)
            self._left[folder] = ports
            return False
        self._gates.free(ports.gate)
        self._local.free(ports.local)
        shutil.rmtree(folder, ignore_errors=True)
        if folder.exists():  # a program may have taken its own rights to a folder away
            for path, _, _ in os.walk(folder):
                with suppress(OSError):
                    os.chmod(path, 0o700)
            shutil.rmtree(folder, ignore_errors=True)
        return True

    # --- what a session finds in it
    def _tools(self) -> tuple[dict[str, Path], list[Path]]:
        """OMA's own programs by name, and the folders a session may read for them."""
        from pm import installed_package  # health: allow PLC0415 -- PM reads its lock file on import
        from pm.install import uv_launcher

        tools, places = {}, list(self._settings.tools)
        for name in _TOOLS:
            package = installed_package(name, allow_outdated=True)
            if package is not None and package.binary is not None:
                tools[name] = package.binary
                places.append(package.path)
        # The full Chromium must sign in with the system as an app, and no session may talk to the service for that: it starts
        # programs outside the sandbox. The headless build of the same version doesn't need it.
        if (headless := next((folder / _HEADLESS for folder in self._settings.tools if (folder / _HEADLESS).is_file()), None)):
            tools["chromium"] = headless
        if (uv := uv_launcher("uv")) is not None:
            tools["uv"] = uv
            places.append(uv.parent)
        if "python" not in tools:
            base = Path(sys._base_executable).resolve()  # ty: ignore[unresolved-attribute]
            tools["python"] = base
            places.append(base.parents[1])
        if "node" not in tools:
            tools["node"] = self._settings.node
            places.append(self._settings.node.parent)
        return tools, [path.resolve() for path in places]

    def _commands(self, folder: Path, tools: Mapping[str, Path], gate: Gate) -> Path | None:
        """``hermes``, ``oma`` and the programs that need words of ours first. They come before all others."""
        for path in folder.iterdir():
            path.unlink()
        client = _INSIDE / "client.py"
        for name in ("hermes", "oma"):
            self._system.link(folder, name, tools["python"], ("-I", str(client), str(self._settings.session_files / "lib"), name))
        self._system.repair(folder)
        self._system.link(folder, "python3", tools["python"])
        self._system.link(folder, "python", tools["python"])
        if "chromium" not in tools:
            return None
        # Its own sandbox can't be made in ours, and ours is the stricter one for files and the network. On a Mac it takes the
        # proxy only from the system's settings or from here.
        self._system.link(folder, "chromium", tools["python"], (
            "-I", "-S", str(_INSIDE / "chromium.py"), str(tools["chromium"]), "--no-sandbox", "--use-mock-keychain", "--password-store=basic", f"--proxy-server=http://127.0.0.1:{gate.proxy_port}"))
        return folder / "chromium"

    def _environment(self, folder: Path, opened: Opened, ports: Ports, tools: Mapping[str, Path], chromium: Path | None) -> dict[str, str]:
        """All of it: nothing comes from this process, which has keys in its own."""
        broker, web_proxy = ports.gate
        home, proxy, first = folder / "home", f"http://127.0.0.1:{web_proxy}", _INSIDE / "preload"
        places = [folder / "bin", home / ".local" / "bin", *(tool / "bin" if (tool / "bin").is_dir() else tool for tool in self._settings.tools),
                  *(program.parent for name, program in tools.items() if name != "chromium")]
        # The skills know a session by this name in NO_PROXY, and take the proxy from the other one.
        direct = f"{GATE},localhost,127.0.0.1,::1"
        web = {"HTTP_PROXY": proxy, "HTTPS_PROXY": proxy, "ALL_PROXY": proxy, "NO_PROXY": direct}
        trust = ("CURL_CA_BUNDLE", "SSL_CERT_FILE", "NODE_EXTRA_CA_CERTS", "REQUESTS_CA_BUNDLE", "GIT_SSL_CAINFO")
        browser = {"CHROME_PATH": str(chromium), "PUPPETEER_EXECUTABLE_PATH": str(chromium)} if chromium else {}
        # In a container the skills find the agent's lasting folder in the list of mounts. A Mac has no such list.
        lasting = next((Path(mount.path) for mount in opened.mounts if mount.write and Path(mount.path).name == "saves"), None)
        return {
            **self._system.environment(), "HOME": str(home), "TMPDIR": f"{folder / 'tmp'}/", "USER": "agent", "LOGNAME": "agent",
            "PATH": os.pathsep.join([*map(str, dict.fromkeys(places)), "/usr/bin", "/bin", "/usr/sbin", "/sbin"]),
            **web, **{name.lower(): value for name, value in web.items()}, "NODE_USE_ENV_PROXY": "1",
            **dict.fromkeys(trust, str(self._settings.ca_file)), **browser, **({_SAVES: str(lasting)} if lasting else {}),
            "NPM_CONFIG_PREFIX": str(home / ".local"), "NPM_CONFIG_UPDATE_NOTIFIER": "false",
            "PIP_DISABLE_PIP_VERSION_CHECK": "1",
            # Both would ask macOS itself about certificates, and that service is closed here.
            "PIP_USE_DEPRECATED": "legacy-certs", "HF_HUB_DISABLE_XET": "1",
            "SEO_CHROMIUM_NO_SANDBOX": "1",  # they start a Chromium of their own, and its sandbox can't be made in ours
            "CINETIC_GL": "swangle",  # a session has no graphics chip, as a container has none. On a Mac the kit would count on one
            # HyperFrames starts a browser for each 3 GB of memory. A container tells it its limit, a Mac names all it has.
            "PRODUCER_MAX_WORKERS": "2",
            BROKER_ADDRESS: f"127.0.0.1:{broker}",
            # What a program needs to know to listen on a port of the session. Node takes a path with spaces only in quotes.
            LOCAL_PORTS: f"{ports.local[0]}-{ports.local[-1]}", "PYTHONPATH": str(first),
            "NODE_OPTIONS": f"--require {json.dumps(str(first / 'ports.cjs'), ensure_ascii=False)}",
        }
