"""The owner's answer about a directory's mail, on a publisher card that asked before OMA read such mail itself.

The publisher now decides which mail is the directory's (``directory_web._to_judge``), so no new card asks. One that was
open keeps its question, and the pick is saved here before the publisher runs again: only the owner's own click lets
``directory-inbox`` return that mail. ``directory_name`` and ``publisher_question`` also serve the question about a new
password (``directory_reset_card``).
"""

from pathlib import Path
import sqlite3

from hermes_constants import get_default_hermes_root
from hermes_cli import kanban_db
from hermes_cli.oma_campaigns.board_team import board_team

from .directory_web import answer_mail
from .launch_catalog import get_launch

AUTHOR = "oma-publications"
_NAME_LIMIT = 50

# What the owner's answer tells the publisher, on the card it resumes.
MAIL_ANSWERS = {
    "open": "The owner says the mail from {sender} is real. If that mail holds a sign-in code, ask the site for a new one "
            "first. Then run `directory-inbox` again: it returns the mail now. Use its link or code and carry on with "
            "this card.",
    "confirmed": "The owner confirmed the account themselves. Sign in and carry on with this card.",
}
_STOP = ("The owner does not want OMA to use {name}. Don't sign in there again. Record `directory-existing skip "
         "{directory} --reason not_a_fit --detail \"The owner stopped it\"`, say so on its listing card, and complete "
         "this card.")


def directory_name(directory_id: str) -> str:
    from .directory_catalog import get_directory

    entry = get_directory(directory_id) or get_launch(directory_id) or {}
    return " ".join(str(entry.get("name") or directory_id).split())[:_NAME_LIMIT]


def publisher_question(conn: sqlite3.Connection, task_id: str, value: object, *, field: str, about: str,
                       step: str) -> tuple[Path, str, str]:
    """The home, directory and inbox a publisher's card asks the owner about, in OMA's own words. ``step`` is how a
    listing's own card asks the same thing instead."""
    from .publications import _publisher

    if (not isinstance(value, dict) or set(value) != {"directory_id", "email"}
            or not all(isinstance(item, str) and item.strip() for item in value.values())):
        raise ValueError(f"{field} takes exactly {{directory_id, email}}, as you gave them to directory-inbox")
    home, team, task = get_default_hermes_root().resolve(), board_team(conn), kanban_db.get_task(conn, task_id)
    if team is None or task is None or task.assignee != _publisher(home, team.record)[0]:
        raise ValueError(f"only the campaign publisher's own card asks about {about}")
    if task.created_by == AUTHOR:
        raise ValueError(f"this card delivers a listing: finish it with next_step {step} instead")
    return home, value["directory_id"].strip(), value["email"].strip().lower()


def asked_mail(payload: object) -> dict | None:
    """The mail an open block's event payload asks the owner about."""
    mail = payload.get("mail") if isinstance(payload, dict) else None
    return mail if isinstance(mail, dict) and isinstance(mail.get("answers"), list) else None


def settle_mail(mail: dict, option: int) -> str:
    """Save the owner's pick and say what the publisher does next."""
    answer = mail["answers"][option]
    if answer == "stop":
        return _STOP.format(name=mail["name"], directory=mail["directory"])
    answer_mail(get_default_hermes_root().resolve(), mail["directory"], mail["email"], mail, answer)
    return MAIL_ANSWERS[answer].format(sender=mail["from"])
