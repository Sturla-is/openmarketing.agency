"""The one list of commands a session may run, and the checks each request passes before its handler runs."""

from __future__ import annotations

from collections.abc import Callable, Iterable, Iterator, Mapping
from dataclasses import dataclass, replace
from difflib import get_close_matches
from functools import lru_cache
from importlib import import_module
import logging
import pkgutil
import re
import shlex
import time
from types import MappingProxyType

from .protocol import Caller, Event, Exit, Need, Output, Refused, Request, Rule
from .stdin_use import STDIN, FromStdin, Unread, reads_stdin

logger = logging.getLogger(__name__)

WAITING = 75  # exit code of a command that waits for the owner's click
HELP = ("--help", "-h")
_NEGATIVE = re.compile(r"-\d+(\.\d+)?")
_REST = re.compile(r"@(\d+)\+")
_SHOWN = 40


class FileArg(str):
    """An argument that names a file of the caller. The runner swaps the path for a copy of what the caller sent."""

    path: str
    prefix: str  # "--file=" when the option and its value are one argument

    def __new__(cls, path: str, prefix: str = ""):
        made = super().__new__(cls, prefix + path)
        made.path, made.prefix = path, prefix
        return made


class OutputArg(FileArg):
    """An argument that names a file the command writes. It goes back to the caller when the command ends."""


class Args(tuple):
    """What a rule's ``check`` gets: the arguments after the command's words, as typed."""

    options: Mapping[str, tuple[str, ...]]  # every value of each option given; () for one without a value
    positionals: tuple[str, ...]

    def __new__(cls, tokens: Iterable[str] = (), options: Mapping[str, tuple[str, ...]] | None = None,
                positionals: Iterable[str] = ()):
        made = super().__new__(cls, tokens)
        made.options, made.positionals = MappingProxyType(dict(options or {})), tuple(positionals)
        return made

    def has(self, option: str) -> bool:
        return option in self.options

    def values(self, option: str) -> tuple[str, ...]:
        return self.options.get(option, ())

    def value(self, option: str, default: str | None = None) -> str | None:
        """The last value given, which is the one argparse keeps. Use ``values`` for an option that adds up."""
        return (self.values(option) or (default,))[-1]


@dataclass(frozen=True, slots=True)
class Parsed:
    argv: tuple[str, ...]  # the whole command without the program; paths are ``FileArg`` and ``OutputArg``
    args: Args
    help: bool = False


# ---------------------------------------------------------------------------- who may run a rule

def everyone(caller: Caller) -> bool:
    return True


def roles(*names: str) -> Callable[[Caller], bool]:
    """Sessions of these kinds: ``default``, ``maintenance``, ``campaign``."""
    return lambda caller: caller.session.role in names


def agent_roles(*names: str, default: bool = False) -> Callable[[Caller], bool]:
    """Campaign agents with one of these roles, and the default agent too with ``default=True``."""
    def allowed(caller: Caller) -> bool:
        session = caller.session
        return (default and session.role == "default") or (session.role == "campaign" and session.agent_role in names)
    return allowed


# ---------------------------------------------------------------------------- the list

def _modules():
    from . import commands
    return [import_module(f"{commands.__name__}.{info.name}")
            for info in sorted(pkgutil.iter_modules(commands.__path__), key=lambda info: info.name)]


@lru_cache(maxsize=1)
def all_rules() -> tuple[Rule, ...]:
    return tuple(rule for module in _modules() if hasattr(module, "rules") for rule in module.rules())


@lru_cache(maxsize=1)
def _summaries() -> dict[tuple[str, ...], Callable[[Caller, Args], str]]:
    return {words: text for module in _modules() if hasattr(module, "summaries")
            for words, text in module.summaries().items()}


def rules_for(caller: Caller | None, program: str | None = None) -> list[Rule]:
    return [rule for rule in all_rules() if (program is None or rule.program == program)
            and (caller is None or rule.allow(caller))]


def name_of(rule: Rule) -> str:
    return f"{rule.program} {' '.join(rule.words)}"


def command_text(request: Request) -> str:
    return shlex.join((request.program, *request.argv))


# ---------------------------------------------------------------------------- reading a command

def _normalised(request: Request, caller: Caller | None) -> list[str]:
    argv = list(request.argv)
    if any("\0" in token for token in argv):
        raise Refused("An argument has a character that can't be used.")
    if request.program != "hermes" or not argv:
        return argv
    name, used = _profile(argv)
    if name is not None:
        rest = argv[used:]
        if caller is not None and name == own_profile(caller):
            argv = rest
        elif any(rule.words[:2] == ("-p", name) for rule in all_rules()):
            argv = ["-p", name, *rest]
        else:
            raise Refused(f"You can't run a command as another agent ({name}). Leave out -p: commands run as you.")
    # ``python -m hermes_cli.x``, when a stand-in passes it on. ``-m`` alone names a model, never one of our modules.
    if len(argv) > 1 and argv[0] == "-m" and argv[1].startswith("hermes_cli."):
        argv[0] = "--run-module"
    return argv


def _profile(argv: list[str]) -> tuple[str | None, int]:
    """The profile named before the command, and how many arguments that took."""
    first = argv[0]
    if first in ("-p", "--profile"):
        if len(argv) < 2:
            raise Refused(f"{first} needs a name.")
        return argv[1].strip().casefold(), 2
    if first.startswith("--profile="):
        return first.partition("=")[2].strip().casefold(), 1
    return None, 0


def own_profile(caller: Caller) -> str:
    home = caller.session.home
    return home.name if home.parent.name == "profiles" else "default"


def _is_option(token: str) -> bool:
    """The same answer as argparse, or yes when a real option might hide in it: text such as ``- first point`` is no
    option, ``--fil=my notes.md`` is one."""
    if len(token) < 2 or not token.startswith("-") or _NEGATIVE.fullmatch(token):
        return False
    if " " not in token:
        return True
    return " " not in token.partition("=")[0] if token.startswith("--") else token[1].isalpha()


def _split(token: str, takes_value: Callable[[str], bool]) -> tuple[str, str | None]:
    """An option and the value inside the same argument: ``--a=b`` or ``-n5``."""
    if token.startswith("--"):
        name, equals, value = token.partition("=")
        return name, value if equals else None
    if len(token) > 2 and takes_value(token[:2]):
        return token[:2], token[2:].removeprefix("=")
    return token, None


def _takes_value(rule: Rule, name: str) -> bool:
    return name in rule.values or f"{name}+" in rule.values


def _match(argv: list[str], rules: list[Rule]) -> tuple[list[Rule], list[int]]:
    """The rules whose words the command has, and where those words stand. Options may stand between them."""
    left, places, i = rules, [], 0
    while i < len(argv):
        token, at = argv[i], len(places)
        longer = [rule for rule in left if len(rule.words) > at]
        if not longer:
            break
        if fits := [rule for rule in longer if rule.words[at] == token]:
            left = fits
            places.append(i)
        elif token != "--" and _is_option(token):
            takes = {name for rule in longer for name in _options(rule) if _takes_value(rule, name)}
            name, value = _split(token, takes.__contains__)
            i += value is None and name in takes
        else:
            break
        i += 1
    return [rule for rule in left if len(rule.words) == len(places)] if places else [], places


def find(request: Request, caller: Caller | None = None) -> tuple[Rule, Parsed]:
    """The rule for a request and its arguments. Raises ``Refused`` when no rule or option fits.

    Two rules may have the same words for different agents: the first that *caller* may use wins.
    """
    argv = _normalised(request, caller)
    found, places = _match(argv, [rule for rule in all_rules() if rule.program == request.program])
    if not found:
        raise Refused(_unknown(request, argv, caller))
    rule = next((rule for rule in found if caller is not None and rule.allow(caller)), found[0])
    return rule, _parse(rule, argv, places)


def _parse(rule: Rule, argv: list[str], places: list[int]) -> Parsed:
    whole: list[str] = []
    tokens: list[str] = []
    options: dict[str, tuple[str, ...]] = {}
    positionals: list[str] = []
    wants_help, plain, i = False, False, 0
    words = set(places)
    while i < len(argv):
        token = argv[i]
        i += 1
        if i - 1 in words:
            whole.append(token)
            continue
        if plain or not _is_option(token):
            positionals.append(token)
            new = [_path(rule, f"@{len(positionals) - 1}", token)]
        elif token == "--":
            plain, new = True, [token]
        elif token in HELP and token not in rule.options:
            wants_help, new = True, []
        else:
            name, value = _split(token, lambda name: _takes_value(rule, name))
            if name not in _options(rule):
                raise Refused(_bad_option(rule, name))
            if not _takes_value(rule, name):
                if value is not None:
                    raise Refused(f"{name} takes no value.\n{usage(rule)}")
                new = [token]
                options.setdefault(name, ())
            elif value is not None:
                new = [_path(rule, name, value, token[:len(token) - len(value)])]
                options[name] = (*options.get(name, ()), value)
            else:
                if i >= len(argv) or (argv[i] != "-" and _is_option(argv[i])):
                    raise Refused(f"{name} needs a value. If the value starts with a dash, write {name}=<value>.\n"
                                  f"{usage(rule)}")
                end = i + 1
                while f"{name}+" in rule.values and end < len(argv) and not _is_option(argv[end]):
                    end += 1
                new = [token, *(_path(rule, name, value) for value in argv[i:end])]
                options[name] = (*options.get(name, ()), *argv[i:end])
                i = end
        whole += new
        tokens += new
    if not wants_help and rule.positionals is not None and len(positionals) > rule.positionals:
        extra = positionals[rule.positionals]
        raise Refused(f"There is one argument too many: {extra!r}.\n{usage(rule)}")
    return Parsed(tuple(whole), Args(tokens, options, positionals), wants_help)


def _path(rule: Rule, slot: str, value: str, prefix: str = "") -> str:
    for listed, kind in ((rule.files, FileArg), (rule.outputs, OutputArg)):
        rest = (_REST.fullmatch(name) for name in listed) if slot.startswith("@") else ()
        if slot in listed or any(found and int(slot[1:]) >= int(found[1]) for found in rest):
            if value == "-":
                return FromStdin(prefix + value) if kind is FileArg else prefix + value
            if not value or any(ord(char) < 32 or ord(char) == 127 for char in value):
                raise Refused("A file name is empty or has a character that can't be used.")
            return kind(value, prefix)
    return prefix + value


# ---------------------------------------------------------------------------- answers

def _options(rule: Rule) -> set[str]:
    return rule.options | {name.removesuffix("+") for name in rule.values}


def usage(rule: Rule) -> str:
    shown = [f"{name} <value>" if _takes_value(rule, name) else name for name in sorted(_options(rule))]
    return f"{name_of(rule)} accepts: {', '.join(shown) if shown else 'no options'}."


def _bad_option(rule: Rule, name: str) -> str:
    close = get_close_matches(name, _options(rule), 1)
    return f"{name} can't be used here.{f' Did you mean {close[0]}?' if close else ''}\n{usage(rule)}"


def suggest(request: Request, caller: Caller | None = None) -> list[str]:
    """The commands *caller* may run, the closest to *request* first."""
    return _closest(request.program, list(request.argv), caller)


def _closest(program: str, argv: list[str], caller: Caller | None) -> list[str]:
    names = list(dict.fromkeys(name_of(rule) for rule in rules_for(caller)))
    typed = " ".join([program, *(token for token in argv if token == "--run-module" or not _is_option(token))][:5])
    # The same area first: the words the command shares with a rule count before how alike the letters are.
    def shared(name: str) -> int:
        count = 0
        for ours, theirs in zip(name.split(), typed.split()):
            if ours != theirs:
                break
            count += 1
        return count
    close = {name: rank for rank, name in enumerate(get_close_matches(typed, names, len(names) or 1, 0.0))}
    return sorted(names, key=lambda name: (-shared(name), close.get(name, len(names))))


def _unknown(request: Request, argv: list[str], caller: Caller | None) -> str:
    names = _closest(request.program, argv, caller)
    typed = shlex.join((request.program, *argv[:4]))
    if not names:
        return f"There is no command {typed} here, and you have no other commands."
    more = f"\n  ... and {len(names) - _SHOWN} more: oma commands" if len(names) > _SHOWN else ""
    return (f"There is no command {typed} here. The closest is: {names[0]}\nYour commands:\n  "
            + "\n  ".join(names[:_SHOWN]) + more)


# ---------------------------------------------------------------------------- running a command

def run(caller: Caller, request: Request) -> Iterator[Event]:
    """Check *request* and run it. Every refusal is a normal answer: its text on stderr, then its exit code."""
    return _audited(caller, request, _run(caller, request, approved=False))


def run_approved(caller: Caller, request: Request) -> Iterator[Event]:
    """Run a saved request after the owner said yes. Everything else is checked again: things may have changed."""
    return _audited(caller, request, _run(caller, request, approved=True))


def _run(caller: Caller, request: Request, *, approved: bool) -> Iterator[Event]:
    if listing := _area_help(caller, request):
        yield Output("stdout", listing.encode())
        yield Exit(0)
        return
    rule, parsed = _checked(caller, request, approved)
    if parsed.help:
        yield from _help(caller, request, rule)
        return
    needed = missing_files(request, parsed.argv)
    if isinstance(request.stdin, Unread) and STDIN not in needed and reads_stdin(rule, parsed):
        needed += (STDIN,)
    if needed:
        yield Need(needed)
        return
    if rule.approval and not approved:
        yield from _ask(caller, request, rule, parsed)
        return
    yield from rule.handler(caller, request)


def _checked(caller: Caller, request: Request, approved: bool) -> tuple[Rule, Parsed]:
    try:
        rule, parsed = find(request, caller)
        late = None
    except Refused as error:
        # Say that a command belongs to someone else before saying what is wrong with its options.
        rule, late = _rule_only(request, caller), error
        if rule is None:
            raise
    if not rule.allow(caller):
        raise Refused(f"{name_of(rule)} isn't one of your commands. Run `oma commands` to see them.")
    if late is None and parsed.help:
        return rule, parsed
    if caller.subagent and (rule.owner_turn or rule.approval):
        raise Refused(f"A subagent can't run {name_of(rule)}. Leave it to the agent that started you.")
    if rule.owner_turn and not approved and not caller.owner_turn:
        raise Refused(f"{name_of(rule)} only works in a chat with the owner, right after they ask for it.")
    if late is not None:
        raise late
    if rule.check is not None:
        rule.check(caller, parsed.args)
    return rule, parsed


def _rule_only(request: Request, caller: Caller) -> Rule | None:
    try:
        found, _ = _match(_normalised(request, caller), [r for r in all_rules() if r.program == request.program])
    except Refused:
        return None
    return next((rule for rule in found if rule.allow(caller)), found[0] if found else None)


def _area_help(caller: Caller, request: Request) -> str | None:
    """``hermes kanban --help``: the caller's commands of that area, when it isn't one command."""
    if not any(token in HELP for token in request.argv):
        return None
    argv = _normalised(request, caller)
    found, places = _match(argv, [rule for rule in all_rules() if rule.program == request.program])
    typed = tuple(argv[i] for i in places)
    if found or any(token not in HELP for i, token in enumerate(argv) if i not in places):
        return None
    lines = [f"  {name_of(rule)}" + (f"  {rule.help}" if rule.help else "")
             for rule in rules_for(caller, request.program) if rule.words[:len(typed)] == typed]
    return "\n".join(("Your commands:", *dict.fromkeys(lines), "Add --help to one of them for its options.", "")) if lines else None


def missing_files(request: Request, argv: Iterable[str]) -> tuple[str, ...]:
    """The files in *argv* whose contents the stand-in hasn't sent yet."""
    return tuple(dict.fromkeys(token.path for token in argv if isinstance(token, FileArg)
                               and not isinstance(token, OutputArg) and token.path not in request.files))


def _help(caller: Caller, request: Request, rule: Rule) -> Iterator[Event]:
    from .runner import run_command, run_hermes

    # A module with a handler of its own may be more than the real module, such as a script only the release may supply.
    if rule.program == "hermes" and (rule.handler is run_command or rule.words[0] != "--run-module"):
        yield from run_hermes(caller, replace(request, stdin=b"", files={}), (*rule.words, "--help"))
        return
    yield Output("stdout", f"{rule.help or name_of(rule)}\n{usage(rule)}\n".encode())
    yield Exit(0)


def _approvals():
    """``approvals.ask(caller, rule, request, summary)`` saves the request and returns something with an ``id``. On the
    owner's yes it calls ``run_approved`` with the saved caller and request."""
    from . import approvals
    return approvals


def _ask(caller: Caller, request: Request, rule: Rule, parsed: Parsed) -> Iterator[Event]:
    describe = _summaries().get(rule.words)
    summary = describe(caller, parsed.args) if describe else f"{rule.help or name_of(rule)}: {command_text(request)}"
    approval = _approvals().ask(caller, rule, request, summary)
    yield Output("stderr", (f"This waits for the owner: {summary}\nThey decide in the Console. Tell them it is there, and "
                            f"don't ask again.\nSee the answer with: oma approval show {approval.id}\n").encode())
    yield Exit(WAITING)


def _audited(caller: Caller, request: Request, events: Iterator[Event]) -> Iterator[Event]:
    from . import audit

    outcome, started = "stopped", time.monotonic()
    try:
        for event in events:
            if isinstance(event, Exit):
                outcome = f"exit {event.code}"
            elif isinstance(event, Need):
                outcome = "needs files"
            elif not isinstance(event, Output) and hasattr(event, "argv"):
                outcome = "runs in the session"
            yield event
    except Refused as refused:
        outcome = f"refused {refused.code}"
        yield Output("stderr", f"{refused}\n".encode())
        yield Exit(refused.code)
    except (Exception, SystemExit):  # an unreadable config ends in SystemExit
        logger.exception("A broker command failed")
        outcome = "failed"
        yield Output("stderr", b"OMA couldn't run this command. The owner can find the reason in OMA's logs.\n")
        yield Exit(70)
    finally:
        close = getattr(events, "close", None)
        if close:
            close()
        audit.log(caller, request, outcome, seconds=time.monotonic() - started)
