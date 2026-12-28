"""``oma ...`` for this machine: Maintenance looks at OMA and its apps, does the few safe fixes, and asks the owner for the rest.

Every command here is answered by the host service, which has a list of its own and builds the real command itself. The rules
decide who may ask. A change is only ever asked for: the owner answers in the Console, and the host runs it.

Not here on purpose: ``oma apps credentials``, ``exec``, ``overrides`` and ``backup init``, everything that turns OMA, the
sandbox or the Maintenance agent on or off, and the Cloudflare token.
"""

from __future__ import annotations

from collections.abc import Callable, Iterator
from contextlib import closing
from functools import partial
import json
import re

from agent.redact import redact_credential_shapes

from .. import host_client
from ..protocol import Caller, Event, Exit, Output, Refused, Request, Rule
from ..table import WAITING, Args, find, roles

_UUID = re.compile(r"[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}", re.IGNORECASE)
_MAINTENANCE = roles("maintenance")
_BOTH = roles("maintenance", "default")
_CAMPAIGN = roles("campaign")
_ASKERS = roles("maintenance", "campaign")
Fields = Callable[[Args], dict]


def _named(args: Args, *names: str) -> dict:
    """The arguments under the names the host uses. One that is missing is a refusal with the names in plain sight."""
    if len(args.positionals) != len(names):
        raise Refused(f"This command needs: {' '.join(f'<{name}>' for name in names)}.")
    return dict(zip(names, args.positionals, strict=True))


def _maybe(args: Args, **options: str) -> dict:
    return {name: value for name, option in options.items() if (value := args.value(option)) is not None}


def _number(args: Args, name: str, option: str) -> dict:
    value = args.value(option)
    if value is None:
        return {}
    if not value.isascii() or not value.isdigit() or len(value) > 6:
        raise Refused(f"{option} takes a number.")
    return {name: int(value)}


def _none(args: Args) -> dict:
    return {}


def _app(args: Args) -> dict:
    if len(args.positionals) != 1:
        raise Refused("Name one app. `oma apps status` lists them.")
    return {"app": args.positionals[0]}


def _app_or_all(args: Args) -> dict:
    return {"app": args.positionals[0]} if args.positionals else {}


# ---------------------------------------------------------------------------- answering

def _json(args: Args) -> bool:
    return args.value("--output", "text") == "json"


def _say(text: str, stream: str = "stdout") -> Output:
    return Output(stream, f"{text}\n".encode("utf-8", "replace"))


def _printed(answer: dict, *, logs: bool = False) -> Iterator[Event]:
    """The host has hidden the keys it knows. In a log, anything else that looks like one is hidden here too."""
    for stream in ("stdout", "stderr"):
        if text := answer.get(stream):
            yield Output(stream, (redact_credential_shapes(text) if logs else text).encode("utf-8", "replace"))
    code = answer.get("exit")
    yield Exit(code if type(code) is int else 1)


def _look(caller: Caller, request: Request, *, command: str, fields: Fields) -> Iterator[Event]:
    _, parsed = find(request, caller)
    yield from _printed((yield from host_client.call("look", {"command": command, "input": fields(parsed.args),
                                                              "json": _json(parsed.args)})), logs=command.endswith("logs"))


def _waits(caller: Caller, approval: dict, as_json: bool) -> Iterator[Event]:
    if as_json:
        yield _say(json.dumps({"approval": approval}, indent=2, ensure_ascii=False))
    steps = "".join(f"\n  - {step}" for step in approval["details"])
    yield _say(f"This waits for the owner: {approval['summary']}{steps}\nThey decide in the Console, and OMA does it then. Tell "
               f"them it is there, and don't ask again.\nSee the answer with: oma approval show {approval['id']}", "stderr")
    yield Exit(WAITING)


def _change(caller: Caller, request: Request, *, command: str, fields: Fields) -> Iterator[Event]:
    _, parsed = find(request, caller)
    preview = parsed.args.has("--plan")
    answer = yield from host_client.call("changes", {"command": command, "input": fields(parsed.args),
                                                     "by": host_client.asker(caller), "preview": preview})
    if not preview:
        yield from _waits(caller, answer["approval"], _json(parsed.args))
        return
    if _json(parsed.args):
        yield _say(json.dumps({"ok": True, "plan": answer}, indent=2, ensure_ascii=False))
    else:
        yield _say("\n".join((answer["title"], *(f"  - {step}" for step in answer["steps"]),
                              "Nothing was changed. Without --plan, OMA asks the owner.")))
    yield Exit(0)


def _verify(caller: Caller, request: Request) -> Iterator[Event]:
    _, parsed = find(request, caller)
    if parsed.args.has("--repair"):
        yield from _change(caller, request, command="apps verify repair", fields=_app)
        return
    if parsed.args.has("--plan"):
        raise Refused("A check changes nothing, so it has no plan. Leave out --plan, or add --repair.")
    yield from _printed((yield from host_client.call("verify", _app(parsed.args))))


def _update(caller: Caller, request: Request) -> Iterator[Event]:
    _, parsed = find(request, caller)
    args = parsed.args
    if args.has("--check"):
        if args.has("--to") or args.has("--plan"):
            raise Refused("Use --check on its own: it only looks for an update.")
        yield from _look(caller, request, command="apps update check", fields=_app_or_all)
    else:
        yield from _change(caller, request, command="apps update", fields=lambda args: {**_app(args), **_maybe(args, to="--to")})


def _reconnect(caller: Caller, request: Request) -> Iterator[Event]:
    find(request, caller)
    answer = yield from host_client.call("tunnel/reconnect", {})
    yield _say(answer["message"])
    yield Exit(1 if answer["status"] == "down" else 0)


def _app_copy(caller: Caller, request: Request, *, action: str) -> Iterator[Event]:
    """The campaign comes from the session, never from the command. The host starts only a copy the owner allowed, and says
    where the session can open it."""
    find(request, caller)
    try:
        answer = yield from host_client.call("app-copy", {"action": action, "by": host_client.asker(caller)})
    finally:
        host_client.forget_copy(caller.session.campaign_id or "")
    if "approval" in answer:
        yield from _waits(caller, answer["approval"], False)
        return
    yield _say(answer["message"])
    yield Exit(0)


def _approval(caller: Caller, request: Request) -> Iterator[Event]:
    """``oma approval show`` for a change of the host, which keeps its own approvals. Other IDs go to ``approvals.py``."""
    _, parsed = find(request, caller)
    name = parsed.args.positionals[0] if parsed.args.positionals else ""
    if not host_client.CHANGE.fullmatch(name):
        from .self_help import _approval as show
        yield from show(caller, request)
        return
    approval = (yield from host_client.call(f"changes/{name}"))["approval"]
    if approval["agent"] != caller.session.profile:
        raise Refused("You have no approval with this ID.")
    told, code = {
        "pending": ("The owner hasn't answered yet. Don't ask again.", WAITING),
        "running": ("The owner said yes. It is running now.", WAITING),
        "done": ("The owner said yes, and it was done.", 0),
        "refused": ("The owner said no. Don't ask again unless they bring it up.", 1),
        "expired": ("This is too old to answer.", 1),
    }.get(approval["state"], ("This didn't work.", 1))
    yield _say(f"{approval['summary']}\n{told}", "stderr")
    if approval["result"] and approval["state"] in ("done", "failed", "expired"):
        yield _say(approval["result"])
    yield Exit(code)


# ---------------------------------------------------------------------------- the guarded start of a stopped app

def _incident_card(incident_id: str, task_id: str) -> str | None:
    """The incident's own card when *task_id* works on that incident right now: it is the card, or a "fix" card older OMA
    versions made for it."""
    from hermes_cli import kanban_db as kb
    from hermes_cli.oma_maintenance import BOARD, OWNER, PROFILE, board_ready
    from hermes_cli.sqlite_safe_read import connect_tracked

    board = kb.board_dir(BOARD)
    path = board / "kanban.db"
    if any(item.is_symlink() for item in (board, kb.board_metadata_path(BOARD), path)) or not path.is_file():
        return None
    board_ready()
    with closing(connect_tracked(path.as_uri() + "?mode=ro", uri=True, timeout=2, tracking_path=path)) as conn:
        if not conn.execute("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'oma_incidents'").fetchone():
            return None
        row = conn.execute("""
            SELECT original.id FROM oma_incidents AS i JOIN tasks AS original ON original.id = i.task_id
            JOIN tasks AS active ON active.id = original.id OR active.idempotency_key GLOB i.incident_id || ':fix:[0-9]*'
            WHERE i.incident_id = ? AND original.created_by = ? AND original.idempotency_key = i.incident_id
              AND active.id = ? AND active.created_by = ? AND active.assignee = ? AND active.status = 'running' LIMIT 1
        """, (incident_id, OWNER, task_id, OWNER, PROFILE)).fetchone()
    return row[0] if row else None


def _recover(caller: Caller, request: Request) -> Iterator[Event]:
    """What ``oma_maintenance recover`` does on the host, without its ticket: the ticket is a secret of the worker's process and
    never enters a container. The pass says which card this is, and the board says whether it works on the incident."""
    from hermes_cli.oma_maintenance import MaintenanceError

    _, parsed = find(request, caller)
    incident = parsed.args.positionals[0] if parsed.args.positionals else ""
    if not _UUID.fullmatch(incident):
        raise Refused("Pass the incident's ID exactly as it stands on the Maintenance card.", 1)
    try:
        card = _incident_card(incident, caller.task_id) if caller.task_id and not caller.subagent else None
    except MaintenanceError as error:
        raise Refused(str(error), 1) from None
    if card is None:
        raise Refused("Only the Maintenance card of this incident can recover it, while it is being worked on.", 1)
    answer = yield from host_client.call("recover", {"incident_id": incident, "task_id": card})
    yield _say(json.dumps({"status": answer["status"]}, separators=(",", ":")))
    yield Exit(0)


# ---------------------------------------------------------------------------- the list

def _output(caller: Caller, args: Args) -> None:
    if args.value("--output", "text") not in ("text", "json"):
        raise Refused("Use --output text or --output json.")


def _asks(caller: Caller, args: Args) -> None:
    _output(caller, args)
    if caller.subagent and not args.has("--plan") and not args.has("--check"):
        raise Refused("A subagent can't ask for changes. Give your result to the agent that started you.")


def _own_copy(caller: Caller, args: Args) -> None:
    if caller.subagent:
        raise Refused("A subagent can't start or stop the app copy. Leave it to the agent that started you.")


def _repairs(caller: Caller, args: Args) -> None:
    (_asks if args.has("--repair") else _output)(caller, args)


def _restores(caller: Caller, args: Args) -> None:
    _asks(caller, args)
    if not args.has("--snapshot"):
        raise Refused("Name the backup with --snapshot <id>. `oma apps backup list --app <app>` lists them.")
    if args.has("--confirm") and args.value("--confirm") not in args.positionals[:1]:
        raise Refused("--confirm names the app you restore. The owner's yes in the Console is what counts.")


def _rule(words: str, help: str, handler, *, allow=_MAINTENANCE, flags: str = "", values: str = "", positionals: int = 0,
          check=_output, output: bool = True) -> Rule:
    takes = frozenset(values.split()) | ({"--output"} if output else set())
    return Rule("oma", tuple(words.split()), handler, allow, options=frozenset(flags.split()) | takes, values=takes,
                positionals=positionals, check=check, help=help)


def _reads(words: str, help: str, fields: Fields = _none, **rule) -> Rule:
    return _rule(words, help, partial(_look, command=words, fields=fields), **rule)


def _changes(words: str, help: str, fields: Fields = _app, *, flags: str = "", positionals: int = 1, check=_asks, **rule) -> Rule:
    return _rule(words, f"{help}; the owner has to say yes", partial(_change, command=words, fields=fields),
                 flags=f"--plan {flags}", positionals=positionals, check=check, **rule)


def _settings(args: Args) -> dict:
    found = {}
    for item in args.values("--set"):
        name, equals, value = item.partition("=")
        if not equals:
            raise Refused("--set takes NAME=value.")
        found[name] = value
    return {**_app(args), "settings": found}


def rules() -> list[Rule]:
    route = {"values": "--route"}
    link = {"values": "--capability", "positionals": 2}
    return [
        _reads("status", "Whether OMA's services run", allow=_BOTH),
        _reads("doctor", "Check OMA's services, keys, tunnel and incidents", allow=_BOTH),
        _reads("versions", "The released OMA versions", allow=_BOTH),
        _reads("updates", "Whether a newer OMA is out", allow=_BOTH),
        _reads("cli status", "The version of the oma command", allow=_BOTH),
        _reads("cli updates", "Whether a newer oma command is out", allow=_BOTH),
        _reads("incidents list", "What broke on this machine and when", lambda args: {"cursor": args.positionals[0]} if args.positionals else {},
               positionals=1),
        _reads("logs", "The last lines of one OMA service's log", lambda args: _named(args, "target"), positionals=1, output=False),
        _reads("service status", "Whether OMA starts with the machine"),
        _reads("camofox status", "Whether the agents' browser runs"),
        _reads("hosting status", "How the Console is reached from outside"),
        _reads("tunnel status", "The tunnel, its addresses and their DNS"),
        _reads("mcp status", "Whether the MCP server is on"),
        _reads("console domain show", "The Console's address"),
        _reads("backup list", "The backups of OMA's own data"),
        _reads("apps status", "The installed apps and whether they run", _app_or_all, positionals=1, allow=_BOTH),
        _reads("apps doctor", "Check Docker, disk space and the app setup"),
        _reads("apps version", "The version of the app manager and its catalog"),
        _reads("apps logs", "The last lines of one app's log", lambda args: {**_app(args), **_number(args, "tail", "--tail"),
               **_maybe(args, since="--since", service="--service")}, values="--tail --since --service", positionals=1),
        _reads("apps history", "What was done to the apps", lambda args: {**_number(args, "limit", "--limit"), **_maybe(args, op="--op")},
               values="--limit --op"),
        _reads("apps catalog list", "The apps that can be installed", allow=_BOTH),
        _reads("apps catalog show", "One app of the catalog", _app, positionals=1, allow=_BOTH),
        _reads("apps domain list", "The addresses of one app", lambda args: {**_app(args), **_maybe(args, route="--route")}, positionals=1,
               allow=_BOTH, **route),
        _reads("apps backup list", "The backups of the apps", lambda args: _maybe(args, app="--app", reason="--reason"), values="--app --reason"),
        _reads("apps backup check", "Check that the app backups can be read"),
        _reads("apps schedule status", "Whether app backups and checks run on a schedule"),

        _rule("apps verify", "Check that one app works; --repair waits for the owner", _verify, flags="--repair --plan", positionals=1, check=_repairs),
        _rule("tunnel reconnect", "Restart the tunnel connector while the tunnel is down", _reconnect, output=False, check=None),

        _changes("apps install", "Install an app", _settings, values="--set"),
        _changes("apps setup", "Run an app's setup again"),
        _changes("apps start", "Start an app"),
        _changes("apps stop", "Stop an app"),
        _changes("apps restart", "Restart an app"),
        _changes("apps remove", "Remove an app and keep its data"),
        _rule("apps update", "Look for an app update with --check; updating waits for the owner", _update, flags="--check --plan",
              values="--to", positionals=1, check=_asks),
        _changes("apps link", "Connect one app to another", lambda args: {**_named(args, "consumer", "provider"), **_maybe(args, capability="--capability")}, **link),
        _changes("apps unlink", "Disconnect one app from another", lambda args: {**_named(args, "consumer", "provider"),
                 **_maybe(args, capability="--capability")}, **link),
        _changes("apps tunnel", "Give an app a temporary public address"),
        _changes("apps domain add", "Add an address to an app", lambda args: {**_named(args, "app", "host"), **_maybe(args, route="--route")},
                 positionals=2, **route),
        _changes("apps domain remove", "Remove an address from an app", lambda args: {**_named(args, "app", "host"),
                 **_maybe(args, route="--route")}, positionals=2, **route),
        _changes("apps domain refresh", "Save an app's current address in the app"),
        _changes("apps backup run", "Back up one app", lambda args: _app(Args(positionals=args.values("--app"))), values="--app", positionals=0),
        _changes("apps restore", "Replace an app's data with a backup", lambda args: {**_app(args), **_maybe(args, snapshot="--snapshot"),
                 "with_config": args.has("--with-config")}, flags="--with-config", values="--snapshot --confirm",
                 check=_restores),
        _changes("apps schedule install", "Back up and check the apps on a schedule", _none, positionals=0),
        _changes("apps schedule remove", "Stop the app schedule", _none, positionals=0),
        _changes("console domain set", "Change the Console's address", lambda args: _named(args, "url")),
        _changes("tunnel sync", "Update the tunnel's public addresses", lambda args: {"publish": list(args.values("--publish")),
                 "unpublish": list(args.values("--unpublish"))}, flags="--apply", values="--publish --unpublish", positionals=0),

        _rule("app-copy start", "Start your campaign's own copy of the app and print its address", partial(_app_copy, action="start"), allow=_CAMPAIGN, output=False, check=_own_copy),
        _rule("app-copy stop", "Stop your campaign's own copy of the app", partial(_app_copy, action="stop"), allow=_CAMPAIGN, output=False, check=_own_copy),
        _rule("approval show", "See what the owner answered", _approval, allow=_ASKERS, positionals=1, output=False, check=None),

        Rule("hermes", ("--run-module", "hermes_cli.oma_maintenance", "recover"), _recover, _MAINTENANCE, positionals=1,
             help="Check the app of your incident, and start it again if it stopped by itself"),
    ]
