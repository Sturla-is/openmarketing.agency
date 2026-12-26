"""The broker's rules for the campaign modules with their own command: publications, their media, the owner's edits of
drafts, and the owner's time zone.

The publication modules find the campaign from the profile they run in, and look an ID up in that campaign's own data
only. A draft names its media as a published preview of the campaign (``preview``) or a public link, never as a path.
"""

from __future__ import annotations

from ..protocol import Caller, Refused, Rule
from ..table import Args
from .campaigns import DEFAULT, PUBLISHER, TEAM, check_task, command

_PACKAGE = "hermes_cli.oma_campaigns"
PUBLICATIONS = ("--run-module", f"{_PACKAGE}.publications")
MEDIA = ("--run-module", f"{_PACKAGE}.media")
DRAFT_EDITS = ("--run-module", f"{_PACKAGE}.draft_edits")
OWNER_TIMEZONE = ("--run-module", f"{_PACKAGE}.owner_timezone")


def _check_id(value: str) -> None:
    if len(value) != 32 or set(value) - set("0123456789abcdef"):
        raise Refused("Give the publication's ID as OMA wrote it: 32 characters, 0-9 and a-f.")


def publication(caller: Caller, args: Args) -> None:
    for value in args.positionals[:1]:
        _check_id(value)


def _saved_draft(caller: Caller, args: Args) -> None:
    for option in ("--id", "--remake-of", "--planned"):
        for value in args.values(option):
            _check_id(value)


def _own_card(caller: Caller, args: Args) -> None:
    for task in args.positionals:
        check_task(task)
        if caller.task_id and task != caller.task_id:
            raise Refused(f"Ask from your own running card, {caller.task_id}.")


def _timezone(caller: Caller, args: Args) -> None:
    """Anyone in the default profile reads the zone. Saving one changes every campaign, so the owner must have said it."""
    if (args.positionals or args.has("--if-empty")) and not caller.owner_turn:
        raise Refused("The time zone can only be saved in a chat with the owner, right after they say it. Leave out the "
                      "zone to read it.")


def rules() -> list[Rule]:
    return [
        command(PUBLICATIONS, "save", TEAM, "Save a draft", "--id= --revision= --remake-of= --planned=",
                check=_saved_draft),
        command(PUBLICATIONS, "show", TEAM, "Read a publication", positionals=1, check=publication),
        command(PUBLICATIONS, "calendar", TEAM, "List what goes out in the next days", "--days="),
        command(PUBLICATIONS, "facts", TEAM, "Read or save answers for listing forms", "--save"),
        command(PUBLICATIONS, "claim", PUBLISHER, "Claim an approved publication", positionals=2, check=publication,
                secret_output=True),
        command(PUBLICATIONS, "finish", PUBLISHER, "Record how a delivery ended", positionals=2, check=publication),
        command(PUBLICATIONS, "retry", PUBLISHER, "Wait for a platform's limit", positionals=2, check=publication),
        command(PUBLICATIONS, "person-step", PUBLISHER, "Ask the owner to clear a CAPTCHA, and wait", positionals=2,
                check=publication),
        command(PUBLICATIONS, "found", PUBLISHER, "Record the link of a post the owner made", positionals=2,
                check=publication),
        command(PUBLICATIONS, "browser-step", PUBLISHER, "Ask the owner to clear a CAPTCHA for your card", positionals=1,
                check=_own_card),
        command(MEDIA, "upload", PUBLISHER, "Get links for an approved publication's media", "--files --pages", 2,
                check=publication),
        command(DRAFT_EDITS, "", TEAM, "Read what the owner changed in your drafts", "--since= --limit="),
        command(OWNER_TIMEZONE, "", DEFAULT, "Read or save the owner's time zone", "--if-empty", 1, check=_timezone),
    ]
