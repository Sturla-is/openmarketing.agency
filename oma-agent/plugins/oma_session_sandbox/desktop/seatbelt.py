"""The desktop sandbox on a Mac: Seatbelt, with the profile that ``@anthropic-ai/sandbox-runtime`` writes.

The kernel keeps a sandbox for a program and all it starts, for as long as they run.
"""

from __future__ import annotations

import ctypes
import functools
import json
import os
import shlex
import subprocess
import tempfile
from collections.abc import Mapping, Sequence
from pathlib import Path

from plugins.oma_session_sandbox.desktop.local_ports import LocalPorts
from plugins.oma_session_sandbox.desktop.session.table import MacTable
from plugins.oma_session_sandbox.desktop.settings import DesktopSettings
from plugins.oma_session_sandbox.desktop.system import Rules
from plugins.oma_session_sandbox.settings import SandboxError

RUNTIME_VERSION = "0.0.84"
_SANDBOX_EXEC = "/usr/bin/sandbox-exec"
# What programs need of macOS itself. Left out on purpose: /usr/local and /opt (the owner's own programs and their data),
# /System/Volumes/Data (another way to every file) and the terminals in /dev.
_SYSTEM = ("/usr/bin", "/usr/lib", "/usr/libexec", "/usr/sbin", "/usr/share", "/bin", "/sbin", "/System/Library",
           "/System/Cryptexes", "/System/Volumes/Preboot/Cryptexes", "/Library/Apple", "/Library/Preferences/Logging",
           "/private/etc/ssl", "/private/etc/hosts", "/private/etc/resolv.conf", "/private/var/select",
           "/private/var/db/timezone", "/private/var/db/dyld")
_DEVICES = ("/dev/null", "/dev/zero", "/dev/random", "/dev/urandom", "/dev/fd", "/dev/stdin", "/dev/stdout", "/dev/stderr",
            "/dev/tty", "/dev/dtracehelper", "/dev/autofs_nowait")
_SHARED_TEMP = ("/tmp/claude", "/private/tmp/claude")  # no-tmp: ok — the package's own default, refused here
# Added after the package's own rules, and the last word counts. All but the last line take away.
_OWN_RULES = """
; The environment, open files and folders of other programs. The package only allows this for the session's own, but macOS
; doesn't count "deny default" as a no here. Their names and numbers too: only the bare list of numbers stays.
(deny process-info*)
(allow process-info* (target same-sandbox))
(allow process-info-listpids)
(deny sysctl-read (sysctl-name-prefix "kern.proc."))
; Services that act for the owner: the keychain, starting apps, sound, messages between apps, sleep
(deny mach-lookup
  (global-name "com.apple.SecurityServer")
  (global-name "com.apple.securityd.xpc")
  (global-name "com.apple.coreservices.launchservicesd")
  (global-name "com.apple.audio.systemsoundserver")
  (global-name "com.apple.distributed_notifications@Uv3")
  (global-name "com.apple.PowerManagement.control"))
(deny iokit-open (iokit-registry-entry-class "RootDomainUserClient"))
(deny lsopen)
(deny user-preference-read)
; Memory that programs share by name, whoever made it
(deny ipc-posix-shm*)
(allow ipc-posix-shm-read* (ipc-posix-name "apple.shm.notification_center"))
; Chromium's processes find each other by this name and the number of the first one, which checks who asks. It can't be
; started without it, and nothing else has names like this.
(allow mach-register mach-lookup (global-name-prefix "org.chromium.Chromium.MachPortRendezvousServer."))
"""
# Its own servers. "localhost" is every address of this Mac to the kernel, so ``local_ports.py`` holds the others.
_LOCAL_RULES = """(allow network-bind network-inbound (local tcp4 "localhost:{port}"))
(allow network-outbound (remote tcp4 "localhost:{port}"))
"""
_REPAIRED = {
    # Apple's asks about the system's first program, and a session may not ask about programs outside it.
    "nohup": """trap '' HUP; exec "$@\"""",
    # Apple's takes the owner's temporary folder, whatever TMPDIR says, unless it is given a whole path.
    "mktemp": """
flags= name=
while [ $# -gt 0 ]; do
  case $1 in
    -t) name=${2-tmp}; shift ;;
    -t*) name=${1#-t} ;;
    -*t) flags="$flags ${1%t}"; name=${2-tmp}; shift ;;
    -*) flags="$flags $1" ;;
    *) exec /usr/bin/mktemp $flags "$@" ;;
  esac
  [ $# -eq 0 ] || shift
done
case $name in *XXX) ;; *) name=${name:-tmp}.XXXXXXXXXX ;; esac
exec /usr/bin/mktemp $flags "${TMPDIR%/}/$name"
""",
}
_OURS, _NOBODY = "of-this-session", "of-nobody"  # two empty files: the session may read one, and nobody closed in the other
_BY_PATH, _QUIET = 1, 0x40000000  # SANDBOX_FILTER_PATH, SANDBOX_CHECK_NO_REPORT


class Seatbelt:
    def closed_in(self, settings: DesktopSettings, rules: Rules, argv: Sequence[str]) -> list[str]:
        for name in (_OURS, _NOBODY):  # the kernel only answers for files that are there
            (Path(rules.folder) / name).touch(mode=0o400)
        return [_SANDBOX_EXEC, "-p", _profile(settings, rules), *argv]

    def holds(self, folder: Path, pid: int) -> bool:
        """A program that isn't closed in, or only loosely, may read every path, so it must also be refused one. A file that
        is gone is refused to everyone, so both have to be there, before and after the question."""
        ours, nobody = folder / _OURS, folder / _NOBODY
        if pid <= 1 or not (ours.is_file() and nobody.is_file()):
            return False
        answer = _asked(pid, None) == 1 and _asked(pid, ours) == 0 and _asked(pid, nobody) == 1
        return answer and ours.is_file() and nobody.is_file()

    def table(self) -> MacTable:
        return _table()

    def local_ports(self) -> LocalPorts:
        return LocalPorts()

    def boot(self) -> str:
        return MacTable.boot()

    def folders(self) -> tuple[str, ...]:
        return _SYSTEM + _DEVICES

    def link(self, folder: Path, name: str, program: Path, arguments: Sequence[str] = ()) -> None:
        # A path may have spaces, which the first line of a script can't have. So the shell starts the program.
        path = folder / name
        path.write_text(f'#!/bin/sh\nexec {shlex.join([str(program), *arguments])} "$@"\n', encoding="utf-8")
        path.chmod(0o500)

    def repair(self, folder: Path) -> None:
        for name, script in _REPAIRED.items():
            self.link(folder, name, Path("/bin/sh"), ("-c", script, name))

    def environment(self) -> Mapping[str, str]:
        return {"LANG": "en_US.UTF-8", "SHELL": "/bin/bash", "BASH_SILENCE_DEPRECATION_WARNING": "1"}


@functools.cache
def _table() -> MacTable:
    try:
        return MacTable()
    except (OSError, AttributeError) as error:
        raise SandboxError("This version of macOS doesn't say which programs run, so OMA runs none.") from error


@functools.cache
def _library() -> ctypes.CDLL:
    try:
        library = ctypes.CDLL("/usr/lib/system/libsystem_sandbox.dylib")
        library.sandbox_check.argtypes = [ctypes.c_int, ctypes.c_char_p, ctypes.c_int]
    except (OSError, AttributeError) as error:
        raise SandboxError("This version of macOS doesn't say which programs are closed in, so OMA runs none.") from error
    return library


def _asked(pid: int, path: Path | None) -> int:
    """The kernel's answer: 0 is yes and 1 is no, to reading *path*, or without one to being free of any sandbox."""
    if path is None:
        return _library().sandbox_check(pid, None, 0)
    return _library().sandbox_check(pid, b"file-read-data", _BY_PATH | _QUIET, ctypes.c_char_p(os.fsencode(path)))


def _quoted(path: Path) -> str:
    return json.dumps(str(path), ensure_ascii=False)


def _profile(settings: DesktopSettings, rules: Rules) -> str:
    ours = Path(rules.folder) / _OURS
    ask = {"package": str(settings.runtime), "version": RUNTIME_VERSION, "read": [*rules.read, str(ours)],
           "write": [*rules.write, *_DEVICES], "deny": _SHARED_TEMP, "ports": rules.ports,
           "sockets": rules.sockets}
    program = Path(__file__).with_suffix(".mjs")
    try:
        with tempfile.TemporaryDirectory() as empty:  # the package guards files such as .gitconfig below where it runs
            ran = subprocess.run([str(settings.node), str(program)], input=json.dumps(ask), capture_output=True, text=True,
                                 encoding="utf-8", timeout=30, cwd=empty, check=False,
                                 env={"HOME": empty, "PATH": "/usr/bin:/bin", "ELECTRON_RUN_AS_NODE": "1"})
        words = shlex.split(json.loads(ran.stdout)["command"]) if ran.returncode == 0 else []
    except (OSError, subprocess.SubprocessError, ValueError, KeyError, TypeError) as error:
        raise SandboxError(f"The rules for this session's commands could not be written ({type(error).__name__}).") from error
    if _SANDBOX_EXEC not in words:
        lines = ran.stderr.strip().splitlines() or ["no answer"]
        said = next((line for line in lines if "Error:" in line), lines[-1])
        raise SandboxError(f"The rules for this session's commands could not be written: {said[:300]}")
    words = words[words.index(_SANDBOX_EXEC):]
    profile = words[2] if len(words) == 6 else ""
    network = {line for line in profile.splitlines() if line.startswith("(allow network")}
    wanted = {f'(allow network-outbound (remote ip "localhost:{port}"))' for port in rules.ports}
    for folder in rules.sockets:
        at = f"unix-socket (subpath {_quoted(Path(folder))})"
        wanted |= {f"(allow network-bind (local {at}))", f"(allow network-outbound (remote {at}))"}
    if (words[1] != "-p" or words[3:] != ["/bin/bash", "-c", "oma"] or "(deny default" not in profile
            or network != wanted or profile.count(_quoted(ours)) != 1):
        raise SandboxError("The rules for this session's commands are not the ones OMA asked for, so nothing runs.")
    return profile + _OWN_RULES + "".join(_LOCAL_RULES.format(port=port) for port in rules.local)
