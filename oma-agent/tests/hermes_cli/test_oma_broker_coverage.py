"""Every ``hermes`` and ``oma`` command that a shipped skill tells an agent to run is allowed, or refused on purpose.

A failure names the command and where it stands. Add a rule in ``oma_broker/commands/``, or a line in ``REFUSED``.
"""

from pathlib import Path
import re
import sys
from types import ModuleType

import pytest

from hermes_cli.oma_broker import table
from hermes_cli.oma_broker.protocol import Caller, Exit, Output, Request, Session

AGENT = Path(table.__file__).resolve().parents[2]
SKILLS = (AGENT / "oma-bundle" / "skills", AGENT / "hermes_cli" / "data")
# Runs on the host as part of the broker's own command, never in a session.
HOST_SCRIPTS = {"oma-onboarding/scripts/board.py"}

# Commands skills name that no agent may run from a session, and why.
REFUSED = {
    ("hermes", "mcp", "add"): "A server in a profile's config is a program or address the agent could choose. "
                              "The owner connects tools in the Console.",
    ("hermes", "pm", "env"): "The session's image has these tools on PATH. The script goes on without this command.",
    ("hermes", "plugins", "validate"): "For people who write plugins, not for an agent.",
    ("oma", "install"): "Only the owner installs OMA, on the host.",
    ("oma", "restart"): "Would end every agent's work, this one's too. The owner does it, on the host.",
    ("oma", "upgrade"): "Only the owner upgrades OMA, on the host.",
    ("oma", "tunnel", "setup"): "Needs the owner's Cloudflare sign-in, on the host.",
    ("oma", "apps", "credentials"): "Prints app passwords.",
    ("oma", "apps", "--home"): "Names another folder on the host.",
    ("oma", "apps", "init"): "Changes the host's app folder. Only the owner does this.",
}

CAMPAIGN_ROLES = ("orchestrator", "analyst", "publisher", "content_marketer", "researcher")

# Where a command can start: a line, a code span, a quoted command, or after a shell operator.
_START = r"(?:^[ \t]*(?:\$ )?|`|sudo |command=\"|= \"|\$\(|&& |\|\| |[|;] )"
_TYPED = re.compile(_START + r"((?:hermes|oma) (?:[a-z-]|\")(?:\\\n|[^`\n])*)", re.MULTILINE)
_LISTED = re.compile(r"\[\s*((?:['\"][^'\"]+['\"],\s*)*)[^\]]*\]")
_ENDS = re.compile(r"\s--\s|<<|\s[|;<>]\s|&&|\|\||\s#\s|\"|\\n|\)\"?$")


def _callers():
    root = Path("/srv/agent")
    for name, role, agent_role in (("default", "default", None), ("maintenance", "maintenance", None),
                                   *((f"spring__{role}", "campaign", role) for role in CAMPAIGN_ROLES)):
        home = root if role == "default" else root / "profiles" / name
        yield Caller(Session("s", name, home, role, "spring" if role == "campaign" else None, agent_role, "c"), "owner", "p")


def _documents():
    for folder in SKILLS:
        for path in sorted(folder.rglob("*")):
            if path.suffix in {".md", ".py", ".sh", ".mjs", ".js", ".ts", ".yaml", ".yml", ".json", ".txt"} and (
                    not any(path.as_posix().endswith(name) for name in HOST_SCRIPTS)):
                yield path.relative_to(AGENT).as_posix(), path.read_text(encoding="utf-8")


def _read(text):
    """One command as (words, options): placeholders and quoted text stand for a value."""
    text = re.sub(r"\\\n\s*", " ", text)
    text = re.sub(r"\"[^\"]*\"|'[^']*'|<[^<>\n]{1,80}>|\[[^\]]*\]", lambda found: " " + " ".join(
        re.findall(r"--[a-z][a-z-]*", found[0]) if found[0].startswith("[") else ["VALUE"]) + " ", text)
    tokens = _ENDS.split(text)[0].split()
    if tokens[1:3] == ["-p", "default"] and tokens[3:5] != ["config", "path"]:
        del tokens[1:3]  # the default agent names itself
    options = {token.partition("=")[0].rstrip(".,)") for token in tokens[1:] if re.match(r"--[a-z]", token)} - {"--run-module", "--help"}
    return tuple(token.rstrip(".,:)") for token in tokens), frozenset(options)


def commands():
    found = {}
    for name, text in _documents():
        for match in _TYPED.finditer(text):
            found.setdefault(_read(match[1]), name)
        for match in _LISTED.finditer(text):
            words = tuple(re.findall(r"['\"]([^'\"]+)['\"]", match[1]))
            if words[:1] in (("hermes",), ("oma",)) and len(words) > 1:
                found.setdefault((words, frozenset()), name)
    return found


def _problem(tokens, options):
    program, *argv = tokens
    for refused in REFUSED:
        if refused == tuple(tokens[:len(refused)]):
            return None
    mine = [rule for rule in table.all_rules() if rule.program == program]
    exact, places = table._match(argv, mine)
    typed = tuple(argv[i] for i in places)
    rest = [token for i, token in enumerate(argv) if i not in places and not token.startswith("-")
            and token not in ("VALUE", "...")]
    if not exact and typed and not rest and any(rule.words[:len(typed)] == typed for rule in mine):
        return None  # only names the group, such as ``oma apps``
    usable = [rule for rule in exact if any(rule.allow(caller) for caller in _callers())]
    if not usable:
        return "no rule"
    unknown = min((options - table._options(rule) for rule in usable), key=len)
    return f"the rule doesn't list {', '.join(sorted(unknown))}" if unknown else None


def test_every_command_in_the_skills_is_allowed_or_refused_on_purpose():
    found = commands()
    assert len(found) > 40, "the search for commands no longer finds them"
    missing = [f"{' '.join(tokens)[:110]}  ({problem}; {where})" for (tokens, options), where in sorted(found.items(), key=str)
               if (problem := _problem(tokens, options))]
    assert not missing, f"{len(missing)} commands are neither allowed nor refused on purpose:\n" + "\n".join(missing)


def test_the_refused_list_is_still_needed_and_really_refused():
    named = [tokens for tokens, _ in commands()]
    for refused in REFUSED:
        assert any(tokens[:len(refused)] == refused for tokens in named), f"no skill names {refused} any more"
        assert not any((rule.program, *rule.words)[:len(refused)] == refused for rule in table.all_rules()), refused


@pytest.mark.parametrize(("text", "words", "options"), [
    ("Run `hermes kanban show <id> --json` now", ("hermes", "kanban", "show", "VALUE", "--json"), {"--json"}),
    ("```\nhermes --run-module m save \\\n  --title \"a --b\" < f.json\n```",
     ("hermes", "--run-module", "m", "save", "--title", "VALUE"), {"--title"}),
    ("terminal(command=\"oma apps logs APP --tail 5\", x=1)", ("oma", "apps", "logs", "APP", "--tail", "5"), {"--tail"}),
])
def test_finds_commands_in_text(text, words, options):
    match = _TYPED.search(text)
    tokens, found = _read(match[1].partition('", ')[0])
    assert (tokens, found) == (words, options)
    assert not _TYPED.search("the hermes command is on PATH, for oma or a person")


def _answer(caller, *argv):
    events = list(table.run(caller, Request("oma", argv, "/work")))
    return events[-1], b"".join(event.data for event in events if isinstance(event, Output)).decode()


def test_oma_commands_lists_only_the_callers_own():
    for caller in _callers():
        end, text = _answer(caller, "commands")
        listed = {line.partition("  - ")[0] for line in text.splitlines()[:-2]}
        assert end == Exit(0) and listed == {table.name_of(rule) for rule in table.all_rules() if rule.allow(caller)}


def test_oma_commands_of_one_area():
    default = next(iter(_callers()))
    end, text = _answer(default, "commands", "kanban")
    assert end == Exit(0) and all(line.startswith("hermes kanban ") for line in text.splitlines()[:-2])
    assert _answer(default, "commands", "nothing")[0] == Exit(2)


def test_oma_approval_show_asks_for_the_callers_own(monkeypatch):
    asked = []
    module = ModuleType("hermes_cli.oma_broker.approvals")
    module.show = lambda caller, name: asked.append((caller, name)) or iter([Exit(0)])
    monkeypatch.setitem(sys.modules, module.__name__, module)
    monkeypatch.setattr("hermes_cli.oma_broker.approvals", module, raising=False)
    default = next(iter(_callers()))
    assert _answer(default, "approval", "show", "a1")[0] == Exit(0) and asked == [(default, "a1")]
    assert _answer(default, "approval", "show")[0] == Exit(2)


def test_every_rule_is_whole():
    seen = {}
    for rule in table.all_rules():
        name = table.name_of(rule)
        assert rule.help, f"{name} has no help"
        assert rule.words and callable(rule.handler), name
        takes_value = {option.removesuffix("+") for option in rule.values}
        named = {slot for slot in rule.files | rule.outputs if not slot.startswith("@")}
        assert named <= takes_value, f"{name}: {named - takes_value} names a file but takes no value"
        assert not {"-p", "--profile"} & table._options(rule), name
        assert not (rule.files & rule.outputs), name
        if rule.approval:
            assert rule.words in table._summaries(), f"{name} waits for the owner but has no summary"
        assert rule.allow not in seen.setdefault((rule.program, rule.words), []), f"{name} is listed twice"
        seen[rule.program, rule.words].append(rule.allow)


def test_no_rule_reaches_what_no_agent_may_do():
    never = [("oma", "sandbox"), ("oma", "tunnel", "token"), ("oma", "maintenance"), ("hermes", "chat"), ("hermes", "login"),
             ("hermes", "auth"), ("hermes", "secrets"), ("hermes", "profile"), ("hermes", "mcp"), ("hermes", "plugins"),
             ("hermes", "gateway", "run"), ("hermes", "--run-module", "hermes_cli.oma_broker"),
             ("hermes", "--run-module", "hermes_cli.oma_workspace.server")]
    listed = [(rule.program, *rule.words) for rule in table.all_rules()]
    assert not [words for words in listed for bad in never if words[:len(bad)] == bad]


def test_a_module_is_always_listed_with_its_name():
    """A rule for ``--run-module`` alone would run any module."""
    for rule in table.all_rules():
        if rule.words[0] == "--run-module":
            assert len(rule.words) > 1 and rule.words[1].startswith("hermes_cli."), rule.words
