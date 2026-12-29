"""The owner's question about a new password for a directory account, on a publisher card that delivers no listing (such
as reading a form behind a sign-in, or correcting a listing).

A listing's own card asks through its publication (``finish`` with ``account_password``). Any other card asks with
``kanban_block(password_reset={directory_id, email})``. OMA writes the question and its answers, not the agent. Only the
owner's own click on the yes lets ``directory-inbox`` return the site's reset mail.
"""

import sqlite3

from hermes_constants import get_default_hermes_root

from .directory_accounts import reset_pending, save_password, supports_account
from .directory_mail_card import directory_name, publisher_question

_RESET = ("The owner says yes: set a new password for {name}. Run `directory-account {directory} {email}`: it returns "
          "`reset_password: true` and the `handle` of the new password. Use the site's \"Forgot password\" link, read "
          "the mail with `directory-inbox`, fill the new password on the reset form with `browser_vault` (action fill, "
          "the handle, new_password true) and submit it. Sign in with `browser_vault` fill and the same handle, then run "
          "`directory-account {directory} {email} --mark reset`. Type the password yourself only when the result has "
          "`vault_fill: false`. Then carry on with this card.")
_STOP = ("The owner does not want a new password at {name}. Don't reset it and don't sign in there again. When this card "
         "reads the form for a new listing, record `directory-existing skip {directory} --reason not_a_fit --detail "
         "\"The owner stopped it\"` and say so on its listing card. Then finish what else this card holds.")


def ask_to_reset(conn: sqlite3.Connection, task_id: str, value: object) -> dict:
    """The question whether OMA may set a new password: ``reason``, ``options`` and the ``password_reset`` its answer
    settles. Raises ``ValueError`` for the worker when this card can't ask it."""
    home, directory, email = publisher_question(conn, task_id, value, field="password_reset",
                                                about="a directory's password", step="account_password")
    if not supports_account(directory):
        raise ValueError(f"OMA keeps no account for {directory}, so there is no password to reset")
    if reset_pending(home, directory, email):
        raise ValueError("the owner said yes to this already: run directory-account and reset it")
    name = directory_name(directory)
    return {"reason": f"Can OMA set a new password for your {name} account?\n\n"
                      f"OMA can't sign in to {name} with {email}. A new password lets OMA in. The old one stops working.",
            "options": ["Yes, set a new one", f"No, skip {name}"],
            "password_reset": {"directory": directory, "email": email, "name": name, "answers": ["reset", "stop"]}}


def asked_reset(payload: object) -> dict | None:
    """The account an open block's event payload asks the owner about."""
    asked = payload.get("password_reset") if isinstance(payload, dict) else None
    return asked if isinstance(asked, dict) and isinstance(asked.get("answers"), list) else None


def settle_reset(asked: dict, option: int) -> str:
    """Save the owner's pick and say what the publisher does next."""
    words = {key: asked[key] for key in ("name", "directory", "email")}
    if asked["answers"][option] == "stop":
        return _STOP.format(**words)
    save_password(get_default_hermes_root().resolve(), asked["directory"], asked["email"], None, reset=True)
    return _RESET.format(**words)
