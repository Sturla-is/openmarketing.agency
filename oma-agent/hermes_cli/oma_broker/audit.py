"""The broker's own record of who ran what, and hiding secrets in output.

``log(caller, request, outcome)`` adds one JSON line to ``audit.jsonl`` in ``OMA_BROKER_DIR``. A line names the agent, its
command words and how it ended. It never holds option values, input, file contents, output or passes.

``redact(data, secrets)`` hides secrets in bytes, also in the forms programs commonly print them in. For output that
arrives in pieces, use one ``Redactor``: it also finds a secret that is split between two pieces.
"""

from __future__ import annotations

import base64
from collections.abc import Iterable
from datetime import UTC, datetime
from functools import lru_cache
import html
import json
import logging
import os
from pathlib import Path
import re
import shlex
from threading import Lock
from urllib.parse import quote, quote_plus

from hermes_cli.oma_broker.protocol import ENV_RUN_DIR, Caller, Request
from hermes_cli.oma_files import files

logger = logging.getLogger(__name__)

FILE = "audit.jsonl"
MAX_BYTES = 5 * 1024 * 1024
KEEP = 5
HIDDEN = b"[hidden]"
_MIN_SECRET = 4  # a shorter value would hide ordinary text everywhere
_MIN_BASE64 = 8
_MAX_TOKENS = 24
_WORD = re.compile(r"[A-Za-z0-9_][A-Za-z0-9_.:/-]{0,63}")
_OPTION = re.compile(r"--?[A-Za-z][A-Za-z0-9-]{0,39}")
_PASS = re.compile(r"[0-9a-fA-F]{64}")


class AuditLog:
    """A private JSON-lines file that keeps ``KEEP`` older files of ``MAX_BYTES`` each."""

    def __init__(self, path: Path, *, max_bytes: int = MAX_BYTES, keep: int = KEEP) -> None:
        self.path, self._max, self._keep, self._lock = path, max_bytes, keep, Lock()

    def write(self, entry: dict) -> None:
        # ASCII only, so no value can add a line or terminal codes.
        line = (json.dumps(entry, ensure_ascii=True, separators=(",", ":")) + "\n").encode()
        with self._lock:
            fd = self._open()
            try:
                if (size := os.fstat(fd).st_size) and size + len(line) > self._max:
                    os.close(fd)
                    fd = -1
                    self._rotate()
                    fd = self._open()
                os.write(fd, line)
            finally:
                if fd >= 0:
                    os.close(fd)

    def _open(self) -> int:
        return files.open(self.path, os.O_WRONLY | os.O_APPEND | os.O_CREAT | files.O_NOFOLLOW | files.O_CLOEXEC, 0o600)

    def _rotate(self) -> None:
        for number in range(self._keep - 1, 0, -1):
            older = self.path.with_name(f"{self.path.name}.{number}")
            if older.exists():
                os.replace(older, self.path.with_name(f"{self.path.name}.{number + 1}"))
        os.replace(self.path, self.path.with_name(f"{self.path.name}.1"))


_log: AuditLog | None = None


def configure(directory: Path | None) -> None:
    """Where this process writes its audit log. The server calls it before it listens."""
    global _log
    _log = AuditLog(directory / FILE) if directory is not None else None


def command_words(request: Request | str) -> str:
    """The command without anything it was given: its first words and the names of its options."""
    if isinstance(request, str):
        return _PASS.sub("…", request)[:200]
    shown, words, value_next = [request.program], 3, False
    for token in request.argv[:_MAX_TOKENS]:
        name = token.partition("=")[0]
        if value_next or not _OPTION.fullmatch(name):
            hide = value_next or words <= 0 or not _WORD.fullmatch(token) or _PASS.search(token)
            shown.append("…" if hide else token)
            words, value_next = words - (not value_next), False
        elif token == "--run-module":
            shown.append(token)
            words = 3  # the module, its subcommand and one name
        else:
            shown.append(name if name == token else f"{name}=…")
            # What follows an option may be its value, so it isn't shown.
            value_next = name == token
    if len(request.argv) > _MAX_TOKENS:
        shown.append(f"(+{len(request.argv) - _MAX_TOKENS})")
    return " ".join(shown)


def log(caller: Caller | None, request: Request | str, outcome: str, *, seconds: float | None = None) -> None:
    """Record one request. *outcome* is a few words such as ``exit 0`` or ``refused: role``, never the command's output."""
    entry: dict = {"at": datetime.now(UTC).isoformat(timespec="milliseconds")}
    if caller is not None:
        session = caller.session
        entry |= {"agent": session.profile, "campaign": session.campaign_id, "session": session.id, "pass": caller.pass_id,
                  "turn": caller.turn, "task": caller.task_id, "subagent": caller.subagent, "actor": caller.actor}
    entry |= {"command": command_words(request), "outcome": _PASS.sub("…", str(outcome))[:200]}
    if seconds is not None:
        entry["seconds"] = round(seconds, 3)
    _write(entry)


def event(name: str, **fields: str | int | bool | None) -> None:
    """Record something that isn't a request, such as a session that opened."""
    _write({"at": datetime.now(UTC).isoformat(timespec="milliseconds"), "event": name, **fields})


def _write(entry: dict) -> None:
    if _log is None and (directory := os.environ.get(ENV_RUN_DIR)):
        configure(Path(directory))
    if _log is None:
        return
    try:
        _log.write(entry)
    except OSError as error:  # A full disk must not stop every campaign.
        logger.error("Could not write the broker's audit log: %s", error.strerror)


def _base64_forms(secret: bytes) -> set[bytes]:
    """*secret* in base64, on its own and inside a longer value, where it can start at three positions."""
    forms = {base64.b64encode(secret), base64.b64encode(secret).rstrip(b"=")}
    for before in range(3):
        encoded = base64.b64encode(bytes(before) + secret)
        # Only the characters that hold nothing but this secret's bits.
        forms.add(encoded[-(-8 * before // 6):(before + len(secret)) * 8 // 6])
    return {variant for form in forms if len(form) >= _MIN_BASE64
            for variant in (form, form.replace(b"+", b"-").replace(b"/", b"_"))}


def _text_forms(secret: str) -> set[str]:
    escaped = {json.dumps(secret, ensure_ascii=ascii_only)[1:-1] for ascii_only in (True, False)}
    percent = {quote(secret, safe=""), quote(secret), quote_plus(secret), "".join(f"%{byte:02X}" for byte in secret.encode())}
    return {*escaped, *(json.dumps(form)[1:-1] for form in escaped), *(form.replace("/", r"\/") for form in escaped),
            *percent, *(re.sub(r"%[0-9A-F]{2}", lambda found: found[0].lower(), form) for form in percent),
            html.escape(secret), html.escape(secret, quote=False), html.escape(secret).replace("&#x27;", "&#39;"),
            repr(secret)[1:-1], shlex.quote(secret).strip("'")}


@lru_cache(maxsize=64)
def _forms(secrets: frozenset[bytes]) -> tuple[bytes, ...]:
    found: set[bytes] = set()
    for secret in {part for value in secrets for part in (value, value.strip())}:
        if len(secret) < _MIN_SECRET:
            continue
        found |= {secret, secret.hex().encode(), secret.hex().upper().encode(), *_base64_forms(secret)}
        try:
            found |= {form.encode() for form in _text_forms(secret.decode())}
        except UnicodeDecodeError:
            pass  # A binary key has no text forms.
    return tuple(sorted((form for form in found if len(form) >= _MIN_SECRET), key=len, reverse=True))


def _known(secrets: Iterable[bytes | str]) -> tuple[bytes, ...]:
    return _forms(frozenset(value if isinstance(value, bytes) else value.encode("utf-8", "surrogateescape")
                            for value in secrets))


@lru_cache(maxsize=64)
def _pattern(forms: tuple[bytes, ...]) -> re.Pattern[bytes]:
    return re.compile(b"|".join(map(re.escape, forms)))


def redact(data: bytes, secrets: Iterable[bytes | str]) -> bytes:
    """*data* without the *secrets*, also as JSON, URL, HTML, shell, hex or base64 text. Values under 4 bytes stay."""
    forms = _known(secrets)
    return _pattern(forms).sub(HIDDEN, data) if forms else data


class Redactor:
    """``redact`` for output that arrives in pieces: ``feed`` each piece, then ``finish``."""

    def __init__(self, secrets: Iterable[bytes | str]) -> None:
        self._forms, self._held = _known(secrets), b""

    def feed(self, data: bytes) -> bytes:
        if not self._forms:
            return data
        data = self._held + data
        # Hold back an ending that could be the start of a secret.
        longest = len(self._forms[0])
        keep = next((at for at in range(max(0, len(data) - longest + 1), len(data))
                     if any(len(form) > len(data) - at and form.startswith(data[at:]) for form in self._forms)), len(data))
        shown, at = [], 0
        for match in _pattern(self._forms).finditer(data):
            if match.start() >= keep:
                break
            shown += [data[at:match.start()], HIDDEN]
            at = match.end()
        keep = max(keep, at)
        self._held = data[keep:]
        return b"".join([*shown, data[at:keep]])

    def finish(self) -> bytes:
        held, self._held = self._held, b""
        return _pattern(self._forms).sub(HIDDEN, held) if held else b""
