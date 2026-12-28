"""The broker's audit log and how it hides secrets."""

import base64
import html
import json
import os
from pathlib import Path
import stat
from urllib.parse import quote, quote_plus

from hypothesis import given, strategies as st
import pytest

from hermes_cli.oma_broker import audit
from hermes_cli.oma_broker.protocol import Caller, FilePart, Request, Session

SECRET = 'p@ss/"w+rd" & <key>'


@pytest.fixture
def folder(tmp_path):
    audit.configure(tmp_path)
    yield tmp_path
    audit.configure(None)


def _caller():
    session = Session("s1", "seo__writer", Path("/h"), "campaign", "seo", "writer", "chat-1")
    return Caller(session, "owner", "p1", task_id="t_1", actor="Ines (Telegram)")


def _lines(folder):
    return [json.loads(line) for line in (folder / audit.FILE).read_text(encoding="utf-8-sig").splitlines()]


def test_a_line_says_who_ran_what_and_how_it_ended(folder):
    audit.log(_caller(), Request("hermes", ("kanban", "show", "t_12"), "/w"), "exit 0", seconds=1.23456)
    line, = _lines(folder)
    assert line.pop("at")
    assert line == {"agent": "seo__writer", "campaign": "seo", "session": "s1", "pass": "p1", "turn": "owner", "task": "t_1",
                    "subagent": False, "actor": "Ines (Telegram)", "command": "hermes kanban show t_12",
                    "outcome": "exit 0", "seconds": 1.235}
    assert stat.S_IMODE((folder / audit.FILE).stat().st_mode) == 0o600


def test_nothing_the_command_was_given_is_logged(folder):
    token = "ab" * 32
    argv = ("--run-module", "hermes_cli.oma_campaigns", "plan-save", "seo", "hunter2", "--note", "hunter2",
            "--key=hunter2", "--json", "hunter2", token, "a b hunter2")
    audit.log(_caller(), Request("hermes", argv, "/w", stdin=b"hunter2", files={"/hunter2": FilePart(b"hunter2")}),
              f"exit 1 {token}")
    text = (folder / audit.FILE).read_text(encoding="utf-8-sig")
    assert "hunter2" not in text and token not in text
    assert "hermes_cli.oma_campaigns plan-save seo" in text and "--note" in text


def test_a_value_cannot_add_a_line_or_terminal_codes(folder):
    audit.log(_caller(), Request("oma", ('x\n{"agent":"default"}', "\x1b[2J"), "/w"), 'exit 0\n{"agent":"default"}\x1b')
    raw = (folder / audit.FILE).read_bytes()
    assert raw.count(b"\n") == 1 and b"\x1b" not in raw
    assert _lines(folder)[0]["agent"] == "seo__writer"


def test_it_rotates_and_keeps_a_few_files(tmp_path):
    folder = tmp_path / "log"
    folder.mkdir()
    log = audit.AuditLog(folder / "a.jsonl", max_bytes=200, keep=2)
    for number in range(40):
        log.write({"number": number, "pad": "x" * 40})
    names = sorted(path.name for path in folder.iterdir())
    assert names == ["a.jsonl", "a.jsonl.1", "a.jsonl.2"]
    assert json.loads((folder / "a.jsonl").read_text(encoding="utf-8-sig").splitlines()[-1])["number"] == 39
    assert all(path.stat().st_size <= 200 and stat.S_IMODE(path.stat().st_mode) == 0o600 for path in folder.iterdir())


def test_a_link_in_place_of_the_log_is_not_followed(folder, tmp_path_factory):
    other = tmp_path_factory.mktemp("other") / "file"
    other.write_text("kept", encoding="utf-8")
    os.symlink(other, folder / audit.FILE)
    audit.event("broker started")  # doesn't raise: the log must never stop a command
    assert other.read_text(encoding="utf-8-sig") == "kept"


@pytest.mark.parametrize("shown", [
    SECRET, quote(SECRET, safe=""), quote(SECRET), quote_plus(SECRET), quote(SECRET, safe="").lower(),
    json.dumps(SECRET), json.dumps(json.dumps(SECRET)), html.escape(SECRET), SECRET.encode().hex(),
    SECRET.encode().hex().upper(), base64.b64encode(SECRET.encode()).decode(),
    base64.urlsafe_b64encode(SECRET.encode()).decode().rstrip("="), "".join(f"%{byte:02x}" for byte in SECRET.encode()),
])
def test_redact_finds_the_secret_in_common_forms(shown):
    hidden = audit.redact(f"before {shown} after".encode(), [SECRET])
    assert hidden.startswith(b"before ") and hidden.endswith(b" after") and audit.HIDDEN in hidden
    assert shown.encode() not in hidden


@pytest.mark.parametrize("user", ["", "a", "ab", "abc", "someone"])
def test_redact_finds_the_secret_inside_a_basic_header(user):
    header = base64.b64encode(f"{user}:{SECRET}:end".encode())
    hidden = audit.redact(b"Authorization: Basic " + header, [SECRET])
    left = hidden.removeprefix(b"Authorization: Basic ").replace(audit.HIDDEN, b"")
    assert audit.HIDDEN in hidden and len(left) <= len(header) - len(SECRET)


def test_redact_leaves_ordinary_text_and_very_short_values():
    assert audit.redact(b"a cat sat", ["a", "", "cat"]) == b"a cat sat"
    assert audit.redact(b"nothing here", []) == b"nothing here"
    assert audit.redact(b"\xff\xfekey\x00\x01", [b"\xfekey\x00"]) == b"\xff[hidden]\x01"


@given(st.data())
def test_a_secret_split_between_pieces_is_still_hidden(data):
    secrets = ["abab-secret", "abab-secret-longer", "secret"]
    parts = data.draw(st.lists(st.sampled_from([*secrets, "ab", "abab-", " ", "sec", "x"]), max_size=12))
    text = "".join(parts).encode()
    cuts = sorted(data.draw(st.lists(st.integers(0, len(text)), max_size=6)))
    redactor = audit.Redactor(secrets)
    out = b"".join(redactor.feed(text[start:end]) for start, end in zip([0, *cuts], [*cuts, len(text)], strict=True))
    assert out + redactor.finish() == audit.redact(text, secrets)
