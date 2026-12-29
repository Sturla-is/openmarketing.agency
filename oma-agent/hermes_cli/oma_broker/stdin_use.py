"""Which commands read what was piped into them.

A real program that doesn't read its input leaves it for the next one, as in ``... | while read id; do hermes ... $id;
done``. The stand-in can't know, so it sends none, and the broker asks for ``/dev/stdin`` when the command reads it.
"""

from __future__ import annotations

from collections.abc import Callable
from typing import TYPE_CHECKING

from .protocol import Rule

if TYPE_CHECKING:
    from .table import Args, Parsed

STDIN = "/dev/stdin"


class Unread(bytes):
    """The input of a request whose stand-in hasn't read it yet. To everyone else it is empty."""


class FromStdin(str):
    """A ``-`` in place of a file's name."""


def _always(args: Args) -> bool:
    return True


def _without(positionals: int) -> Callable[[Args], bool]:
    """The text may also be the last argument."""
    return lambda args: len(args.positionals) < positionals


_CAMPAIGNS = "hermes_cli.oma_campaigns"
_READERS: dict[str, dict[str, Callable[[Args], bool]]] = {
    _CAMPAIGNS: {
        **dict.fromkeys(("answer", "message", "message-reply", "plan-save", "soul-save", "planned-posts-add",
                         "planned-posts-update", "analytics-plan-save", "analytics-save", "analytics-collector-save",
                         "activity-watcher-save", "play-numbers-save", "work-save", "directory-imap",
                         "directory-saas-page-key"), _always),
        "launch-saas-page-key": lambda args: not args.has("--check"),
        "post edit": _without(3),
        "change brand": _without(1),
        "change campaign": _without(2),
    },
    f"{_CAMPAIGNS}.publications": {
        **dict.fromkeys(("save", "finish", "retry", "person-step", "browser-step", "found"), _always),
        "facts": lambda args: args.has("--save"),
    },
    "hermes_cli.oma_workspace.preferences": {"note": _always},
    # Known to read nothing. A module that isn't listed at all may read, so it gets its input.
    **{f"hermes_cli.{name}": {} for name in (
        "oma_campaigns.media", "oma_campaigns.records", "oma_campaigns.draft_edits", "oma_campaigns.owner_timezone",
        "oma_workspace.previews", "oma_workspace.public_files", "oma_workspace.links",
        "oma_workspace.chat_desk", "oma_workspace.skill_script")},
}


def reads_stdin(rule: Rule, parsed: Parsed) -> bool:
    if any(isinstance(token, FromStdin) for token in parsed.argv):
        return True
    if rule.words[0] != "--run-module":
        return False
    readers = _READERS.get(rule.words[1])
    if readers is None:
        return True
    reads = readers.get(" ".join(rule.words[2:]))
    return reads is not None and reads(parsed.args)
