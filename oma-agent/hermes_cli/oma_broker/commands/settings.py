"""``hermes config path|get|set`` for a short list of settings, and the other plain ``hermes`` commands skills use.

A setting that isn't listed is refused, whatever it is. That covers every key name of ``.env``, ``terminal``,
``mcp_servers``, ``hooks``, ``plugins``, ``skills.inline_shell``, ``approvals`` and the credentials, which either hold a
secret or decide what runs outside the session container.
"""

from __future__ import annotations

import re

from ..protocol import Caller, Refused, Rule
from ..runner import run_command
from ..table import Args, everyone, roles

#: Settings the default agent may change when the owner asks for it.
CHANGEABLE = frozenset({
    "display.skin", "display.language", "delegation.max_concurrent_children", "cron.catch_up_missed",
})
#: Settings every agent may read. Only single values: a whole section could hold a key.
READABLE = CHANGEABLE | frozenset({
    "timezone", "model.default", "model.provider", "agent.max_turns", "privacy.redact_pii", "security.redact_secrets",
})
_VALUE = re.compile(r"[A-Za-z0-9][A-Za-z0-9 ._/-]{0,63}")  # no ${NAME}, which would read a key from .env

REFUSED = {
    ("config", "show"): "It prints every setting. Read one with `hermes config get <setting>`.",
    ("config", "edit"): "It opens an editor.",
    ("config", "unset"): "Set the value you want instead.",
    ("config", "env-path"): "Agents don't use the file with the keys.",
    ("config", "check"): "OMA keeps the settings up to date.",
    ("config", "migrate"): "OMA keeps the settings up to date.",
    ("gateway", "start"): "OMA runs the gateway.",
    ("gateway", "stop"): "OMA runs the gateway.",
    ("gateway", "restart"): "OMA runs the gateway.",
}


def _key(args: Args) -> str:
    if not args.positionals:
        raise Refused("Name a setting.")
    return args.positionals[0]


def _get(caller: Caller, args: Args) -> None:
    if _key(args) not in READABLE:
        raise Refused(f"You can't read {_key(args)!r}. You can read: {', '.join(sorted(READABLE))}.")


def _set(caller: Caller, args: Args) -> None:
    from hermes_cli.managed_scope import is_key_managed

    key = _key(args)
    if key not in CHANGEABLE or is_key_managed(key):
        raise Refused(f"You can't change {key!r}. You can change: {', '.join(sorted(CHANGEABLE))}. For anything else, "
                      "tell the owner where it is in the Console.")
    if len(args.positionals) != 2 or not _VALUE.fullmatch(args.positionals[1]):
        raise Refused(f"Give one plain value for {key}.")


def rules() -> list[Rule]:
    path = "Show where your settings file is"
    return [
        Rule("hermes", ("config", "path"), run_command, everyone, help=path),
        # Skills find the OMA folder with it, in every agent.
        Rule("hermes", ("-p", "default", "config", "path"), run_command, everyone, help="Show where the OMA folder is"),
        Rule("hermes", ("config", "get"), run_command, everyone, options=frozenset({"--json"}), positionals=1, check=_get,
             help="Show one setting"),
        Rule("hermes", ("config", "set"), run_command, roles("default"), positionals=2, check=_set, owner_turn=True,
             help="Change one setting for the owner"),
        Rule("hermes", ("gateway", "status"), run_command, roles("default", "maintenance"),
             help="Show whether the gateway runs"),
        Rule("hermes", ("--version",), run_command, everyone, help="Show the version"),
    ]
