"""Which commands the broker asks the stand-in to send its input for. The others leave it for the next command."""

import argparse
import importlib
import json
from pathlib import Path

import pytest

from hermes_cli.oma_broker import stdin_use, table
from hermes_cli.oma_broker.protocol import Exit, FilePart, Need, Refused, Rule, Session, Caller
from hermes_cli.oma_broker.server import parse_run

HOME = Path("/srv/agent")
OWNER = Caller(Session("s1", "default", HOME, "default", None, None, "chat1"), "owner", "p1")
CAMPAIGNS = "--run-module hermes_cli.oma_campaigns"
INPUT = {"/dev/stdin": {"b64": "aGk="}}


def reads(command):
    argv = command.split()
    for rule in table.all_rules():
        words = list(rule.words)
        if argv[:len(words)] == words:
            try:
                return stdin_use.reads_stdin(rule, table._parse(rule, argv, list(range(len(words)))))
            except Refused:
                continue
    raise AssertionError(f"no rule for {command}")


@pytest.mark.parametrize("command, expected", [
    ("kanban show t_1", False), ("kanban create x --body-file -", True), ("kanban create x --body-file a.md", False),
    (f"{CAMPAIGNS} list", False), (f"{CAMPAIGNS} message spring", True),
    (f"{CAMPAIGNS} post edit spring p1", True), (f"{CAMPAIGNS} post edit spring p1 --replace", True),
    (f"{CAMPAIGNS}.publications facts", False), (f"{CAMPAIGNS}.publications facts --save", True),
    ("--run-module hermes_cli.oma_workspace.preferences show", False),
    ("--run-module hermes_cli.oma_workspace.preferences note", True)])
def test_only_a_command_that_reads_input_gets_it(command, expected):
    assert reads(command) is expected


def test_a_module_nobody_looked_at_gets_its_input():
    rule = Rule("hermes", ("--run-module", "hermes_cli.new_thing", "go"), lambda *_: (), table.everyone)
    assert stdin_use.reads_stdin(rule, table._parse(rule, list(rule.words), [0, 1, 2]))


@pytest.mark.parametrize("module", [name for name, readers in stdin_use._READERS.items() if readers])
def test_every_command_that_names_stdin_in_its_help_is_listed(module, monkeypatch):
    """A new command that reads its input and is missing in the list would get none, and say so in a confusing way."""
    made, add = [], argparse._SubParsersAction.add_parser

    def record(self, name, **options):
        parser = add(self, name, **options)
        made.append((parser, str(options.get("help") or "")))
        return parser

    monkeypatch.setattr(argparse._SubParsersAction, "add_parser", record)
    with pytest.raises(SystemExit):
        importlib.import_module(module if module != "hermes_cli.oma_campaigns" else f"{module}.__main__").main(["--help"])
    named = {parser.prog for parser, text in made if "stdin" in f"{text} {parser.format_help()}"}
    ruled = {" ".join(rule.words[2:]) for rule in table.all_rules() if rule.words[:2] == ("--run-module", module)}
    missing = {words for words in ruled - set(stdin_use._READERS[module]) for prog in named if f"{prog} ".endswith(f" {words} ")}
    assert named and not missing


def answer(monkeypatch, body):
    got = []

    def handler(caller, request):
        got.append(request.stdin)
        yield Exit(0)

    rules = (Rule("hermes", ("save",), handler, table.everyone, options=frozenset({"--file"}), values=frozenset({"--file"}),
                  files=frozenset({"--file"})),)
    monkeypatch.setattr(table, "all_rules", lambda: rules)
    events = list(table.run(OWNER, parse_run(json.dumps({"program": "hermes", "cwd": "/w", **body}).encode())))
    return events[-1], got


def test_the_broker_asks_once_and_the_command_gets_the_input(monkeypatch):
    ask = {"argv": ["save", "--file", "-"]}
    assert answer(monkeypatch, ask) == (Need(("/dev/stdin",)), [])
    assert answer(monkeypatch, {**ask, "files": INPUT}) == (Exit(0), [b"hi"])
    assert answer(monkeypatch, {**ask, "files": {"/dev/stdin": {"b64": ""}}}) == (Exit(0), [b""])  # empty isn't unread
    assert answer(monkeypatch, {"argv": ["save"]}) == (Exit(0), [b""])


def test_input_named_as_a_file_is_a_file(monkeypatch):
    ask = {"argv": ["save", "--file", "/dev/stdin"]}
    assert answer(monkeypatch, ask)[0] == Need(("/dev/stdin",))
    assert parse_run(json.dumps({"program": "hermes", "cwd": "/w", **ask, "files": INPUT}).encode()).files == {
        "/dev/stdin": FilePart(data=b"hi")}
