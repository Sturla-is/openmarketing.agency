"""``hermes kanban ...``: each agent works on its own board, a card's worker changes only its own card, and a subagent
changes nothing.

Boards. A campaign agent has ``campaign-<id>``, Maintenance has ``maintenance``. The default agent has ``default`` and
``oma-onboarding``, reads every board, and helps a blocked card on a campaign's board (``comment``, ``unblock``) as OMA
asks it to; anything else there needs the owner's word. The board is always named to the real command, so a saved
"current board" can't change which one it is.

The runner keeps today's fence: a card's worker still changes cards with its ``kanban_*`` tools, and the real command
answers it as it does today. The checks here hold with or without that fence.
"""

from __future__ import annotations

from collections.abc import Callable, Iterator
from dataclasses import dataclass
from functools import partial
import re
from typing import Any

from ..protocol import Caller, Event, Refused, Request, Rule
from ..runner import run_hermes
from ..table import Args, everyone, find, own_profile, roles

DEFAULT, ONBOARDING, MAINTENANCE = "default", "oma-onboarding", "maintenance"
_FOLLOW_SECONDS = 600.0  # ``tail`` and ``watch`` never end by themselves
_SLUG = re.compile(r"[a-z0-9][a-z0-9_-]{0,63}")
_ID = re.compile(r"[A-Za-z0-9][A-Za-z0-9_-]{0,63}")
_NOBODY = {"none", "-", "null"}

#: Subcommands no agent gets, and why. ``tests/hermes_cli/test_oma_broker_kanban.py`` checks that none is forgotten.
REFUSED = {
    ("init",): "OMA creates the boards.",
    ("claim",): "The gateway claims a card when it starts its worker.",
    ("decompose",): "It may give cards to agents of other campaigns. Create the cards yourself.",
    ("daemon",): "The gateway runs the dispatcher.",
    ("gc",): "OMA cleans up the boards.",
    ("repair",): "OMA repairs the boards.",
    ("notify-subscribe",): "It names any chat to write to. OMA tells the owner about cards by itself.",
    ("notify-unsubscribe",): "It names any chat. OMA tells the owner about cards by itself.",
    ("notify-list",): "It shows the owner's chats.",
    ("boards", "create"): "OMA creates a board with its campaign.",
    ("boards", "rm"): "OMA removes a board with its campaign.",
    ("boards", "switch"): "Every command names its own board.",
    ("boards", "rename"): "OMA names the boards.",
    ("boards", "set-default-workdir"): "It names a folder on the host.",
    ("boards", "export"): "OMA's backup keeps the boards.",
    ("boards", "import"): "OMA's backup restores the boards.",
}


@dataclass(frozen=True, slots=True)
class _Change:
    """What a changing command touches. ``cards`` gives the existing cards it changes."""

    cards: Callable[[Args], tuple[str, ...]]
    worker: bool = True  # a card's worker may use it, on its own card
    helps: bool = False  # the default agent may use it on a campaign's board without the owner


# ---------------------------------------------------------------------------- boards

def own_board(caller: Caller) -> str:
    session = caller.session
    if session.role == "campaign":
        return f"campaign-{session.campaign_id}"
    return MAINTENANCE if session.role == "maintenance" else DEFAULT


def _board(caller: Caller, args: Args) -> str:
    """The board this command works on; ``Refused`` for one the caller has no part in."""
    named = args.value("--board")
    if named is None:
        return own_board(caller)
    board = named.strip().lower()
    if not _SLUG.fullmatch(board):
        raise Refused(f"{named!r} isn't the name of a board.")
    if caller.session.role != "default" and board != own_board(caller):
        raise Refused(f"You can only use your own board, {own_board(caller)}. Leave out --board.")
    return board


def _check(caller: Caller, args: Args, *, change: _Change | None = None, cards: slice | None = None) -> None:
    board = _board(caller, args)
    touched = change.cards(args) if change else args.positionals[cards] if cards else ()
    for card in touched:
        if not _ID.fullmatch(card):
            raise Refused(f"{card!r} isn't the ID of a card.")
    if change is None:
        return
    if caller.subagent:
        raise Refused("A subagent can't change Kanban cards. Give your result to the agent that started you.")
    _may_change(caller, board, change)
    if caller.task_id:
        _own_card(caller, args, change, touched)
    _names(caller, board, args)


def _may_change(caller: Caller, board: str, change: _Change) -> None:
    if caller.session.role != "default" or board in (DEFAULT, ONBOARDING):
        return
    if board.startswith("campaign-") and (change.helps or caller.owner_turn):
        return
    if board.startswith("campaign-"):
        raise Refused(f"On {board} you can comment on a card or unblock it. Change anything else there only when the "
                      "owner asks for it in this chat.")
    raise Refused(f"You can read {board}, but not change it.")


def _own_card(caller: Caller, args: Args, change: _Change, touched: tuple[str, ...]) -> None:
    if not change.worker or args.has("--force"):
        raise Refused(f"You work on card {caller.task_id}, so you can't do this. Say on your card what is needed.")
    if foreign := [card for card in touched if card != caller.task_id]:
        raise Refused(f"You work on card {caller.task_id}, so you can't change {foreign[0]}. Leave a comment on it, or "
                      "create a new card.")


# ---------------------------------------------------------------------------- what the arguments name

def _names(caller: Caller, board: str, args: Args) -> None:
    me = own_profile(caller)
    for option in ("--author", "--created-by"):
        if any(name.strip().lower() != me for name in args.values(option)):
            raise Refused(f"{option} can only be you, {me}. Leave it out.")
    for option in ("--assignee", "--reviewer", "--verifier", "--synthesizer"):
        for name in args.values(option):
            _teammate(board, name)
    for worker in args.values("--worker"):
        _teammate(board, worker.partition(":")[0])
    for skill in args.values("--skill"):
        if skill.startswith(("/", "~")) or ".." in skill:
            raise Refused(f"Name a skill, not a file: {skill!r}")
    # Another folder isn't in the worker's container, and a Git worktree would run Git on the host in a folder agents write.
    if any(value.strip() != "scratch" for value in args.values("--workspace")):
        raise Refused("A card works in its own new folder. Leave out --workspace.")


def _teammate(board: str, name: str) -> None:
    """A card starts a run of the agent it is given to, so it stays within the board's own team."""
    name = name.strip().lower()
    if name in _NOBODY:
        return
    if board.startswith("campaign-"):
        campaign = board.removeprefix("campaign-")
        if not name.startswith(f"{campaign}__"):
            raise Refused(f"Give cards on {board} only to the campaign's own agents, named {campaign}__<role>.")
    elif board == MAINTENANCE:
        if name != MAINTENANCE:
            raise Refused("Cards on the maintenance board are for the maintenance agent.")
    elif "__" in name:
        raise Refused(f"{name} works on its campaign's board: use --board campaign-{name.partition('__')[0]}.")


def _assigned(caller: Caller, args: Args, **known) -> None:
    _check(caller, args, **known)
    if len(args.positionals) > 1:
        _teammate(_board(caller, args), args.positionals[1])


def _dry_run(caller: Caller, args: Args) -> None:
    _board(caller, args)
    if not args.has("--dry-run"):
        raise Refused("The gateway starts ready cards by itself, every minute. If none starts, look at `hermes gateway "
                      "status`; when the gateway isn't running, ask the owner to restart OMA. To see what would start "
                      "now, add --dry-run.")


# ---------------------------------------------------------------------------- running

def _run(caller: Caller, request: Request, *, author: str = "", timeout: float | None = None) -> Iterator[Event]:
    """The command as typed, with its board and its author filled in."""
    _, parsed = find(request, caller)
    argv = list(parsed.argv)
    at = 1  # where the subcommand stands: only --board may come before it
    while argv[at].startswith("--board"):
        at += 1 if "=" in argv[at] else 2
    if author and not parsed.args.has(author):
        argv[at + 1:at + 1] = [author, own_profile(caller)]
    env = None
    if not caller.task_id:  # a worker's board comes from its card, see runner._card
        board = _board(caller, parsed.args)
        env = {"HERMES_KANBAN_BOARD": board}  # what ``boards show`` prints
        if not parsed.args.has("--board"):
            argv[1:1] = ["--board", board]
    yield from run_hermes(caller, request, argv, env=env, timeout=timeout)


# ---------------------------------------------------------------------------- the list

def _none(args: Args) -> tuple[str, ...]:
    return ()


def _first(args: Args) -> tuple[str, ...]:
    return args.positionals[:1]


def _all(args: Args) -> tuple[str, ...]:
    return args.positionals


def _with_ids(args: Args) -> tuple[str, ...]:
    return (*args.positionals[:1], *args.values("--ids"))


def _rule(words: str, help: str, *, flags: str = "", values: str = "", positionals: int | None = 0, check,
          allow=everyone, files: frozenset[str] = frozenset(), **handler) -> Rule:
    return Rule("hermes", ("kanban", *words.split()), partial(_run, **handler) if handler else _run, allow,
                options=frozenset(flags.split()), values=frozenset(("--board", *values.split())), files=files,
                positionals=positionals, check=check, help=help)


def _reads() -> list[Rule]:
    card = partial(_check, cards=slice(1))
    listing: dict[str, Any] = {"flags": "--mine --archived --json", "check": _check,
                               "values": "--assignee --status --tenant --session --sort --workflow-template-id --step-key"}
    problems: dict[str, Any] = {"flags": "--json", "values": "--severity --task", "check": _check}
    owner_side = roles("default")
    return [
        _rule("list", "List the cards", **listing),
        _rule("ls", "List the cards", **listing),
        _rule("show", "Show one card", flags="--json", values="--state-type --state-name", positionals=1, check=card),
        _rule("context", "Show what a card's worker is told", positionals=1, check=card),
        _rule("runs", "Show a card's runs", flags="--json", values="--state-type --state-name", positionals=1, check=card),
        _rule("log", "Show a card's worker log", values="--tail", positionals=1, check=card),
        _rule("attachments", "List a card's files", flags="--json", positionals=1, check=card),
        _rule("diagnostics", "List problems on the board", **problems),
        _rule("diag", "List problems on the board", **problems),
        _rule("stats", "Count the cards", flags="--json", check=_check),
        _rule("tail", "Follow a card for up to ten minutes", values="--interval", positionals=1, check=card,
              timeout=_FOLLOW_SECONDS),
        _rule("watch", "Follow the board for up to ten minutes", values="--assignee --tenant --kinds --interval",
              check=_check, timeout=_FOLLOW_SECONDS),
        _rule("assignees", "List the agents and their cards", flags="--json", check=_check, allow=owner_side),
        _rule("boards list", "List the boards", flags="--json --all", check=_check, allow=owner_side),
        _rule("boards ls", "List the boards", flags="--json --all", check=_check, allow=owner_side),
        _rule("boards show", "Show the name of your board", check=_check),
        _rule("boards current", "Show the name of your board", check=_check),
        _rule("dispatch", "Show which cards would start now (--dry-run)", flags="--dry-run --json",
              values="--max --failure-limit", check=_dry_run, allow=owner_side),
    ]


def _changes() -> list[Rule]:
    def on(cards=_first, **known):
        return partial(_check, change=_Change(cards, **known))

    routes: dict[str, Any] = {"worker": False}
    create = ("--body --body-file --user-summary --assignee --parent --workspace --tenant --priority --idempotency-key "
              "--max-runtime --created-by --skill --max-retries --model --provider --completion-contract "
              "--goal-max-turns --initial-status")
    return [
        _rule("create", "Create a card", flags="--triage --goal --json", values=create, positionals=1,
              files=frozenset({"--body-file"}), check=on(_none), author="--created-by"),
        _rule("comment", "Comment on a card", values="--user-summary --author --max-len", positionals=None,
              check=on(_none, helps=True), author="--author"),
        _rule("attach", "Add a file to a card", values="--content-type --name --author", positionals=2,
              files=frozenset({"@1"}), check=on(), author="--author"),
        _rule("heartbeat", "Say that a card is still being worked on", values="--note", positionals=1, check=on()),
        _rule("complete", "Finish cards", flags="--force", values="--result --summary --metadata", positionals=None,
              check=on(_all)),
        _rule("edit", "Change a card's text", values="--title --body --priority --result --summary --metadata",
              positionals=1, check=on()),
        _rule("block", "Block cards", values="--ids+ --kind", positionals=None, check=on(_with_ids)),
        _rule("schedule", "Park cards until a time", values="--until --ids+", positionals=None, check=on(_with_ids)),
        _rule("request-review", "Ask for a review", flags="--force", values="--summary --reviewer --metadata",
              positionals=1, check=on()),
        _rule("request-changes", "Send a reviewed card back", positionals=None, check=on()),
        _rule("link", "Make a card wait for another", positionals=2, check=on(lambda args: args.positionals[1:2])),
        _rule("unlink", "Stop a card waiting for another", positionals=2, check=on(_all, **routes)),
        _rule("unblock", "Return blocked cards to the queue", values="--reason", positionals=None,
              check=on(_all, helps=True, **routes)),
        _rule("assign", "Give a card to an agent", positionals=2,
              check=partial(_assigned, change=_Change(_first, **routes))),
        _rule("reassign", "Give a card to another agent", flags="--reclaim", values="--reason", positionals=2,
              check=partial(_assigned, change=_Change(_first, **routes))),
        _rule("reclaim", "Take a card from its worker", values="--reason", positionals=1, check=on(**routes)),
        _rule("set-model", "Choose a card's model", values="--provider", positionals=2, check=on(**routes)),
        _rule("promote", "Move cards to ready", flags="--dry-run --json", values="--ids+", positionals=None,
              check=on(_with_ids, **routes)),
        _rule("reopen-review", "Send reviewed cards back", values="--reason", positionals=None, check=on(_all, **routes)),
        _rule("archive", "Archive cards", positionals=None, check=on(_all, **routes)),
        _rule("attach-rm", "Delete a card's file", positionals=1, check=on(**routes)),
        _rule("specify", "Write out a rough card", flags="--all --json", values="--tenant --author", positionals=1,
              check=on(**routes), author="--author"),
        _rule("swarm", "Create parallel cards with a check at the end", flags="--json", positionals=1,
              values="--worker --verifier --synthesizer --tenant --priority --created-by --idempotency-key",
              check=on(_none, **routes), author="--created-by"),
    ]


def rules() -> list[Rule]:
    return [*_reads(), *_changes()]
