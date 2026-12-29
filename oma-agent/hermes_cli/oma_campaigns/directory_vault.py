"""The passwords behind listings, in the workspace's account vault (``agent.vault_backends.site_accounts``).

``web-accounts.json`` and AZN8's own file used to hold them in plain text. Whenever one is still there, after an upgrade
or a restored backup, it moves here: written, read back, and only then taken out of the old file. A move that fails leaves
the old file as it is, and the next one tries again.

A vault that can't be opened is always a refusal. OMA never makes a new password because it can't read the old one: that
would lose the account.
"""

from __future__ import annotations

from collections.abc import Callable, Generator
from contextlib import contextmanager
from dataclasses import replace
from pathlib import Path

from agent.vault_backends import site_accounts
from agent.vault_backends.site_accounts import SavedLogin, item_id
from agent.vault_store import VaultError

HANDLE = site_accounts.SiteAccountBackend.prefix


class AccountVaultError(ValueError):
    """A saved password OMA can't get at, in words to show as they are."""


@contextmanager
def _opened() -> Generator[None]:
    try:
        yield
    except (VaultError, OSError) as error:
        raise AccountVaultError("OMA can't open its saved passwords, so nothing was changed. Their key may be missing: "
                                "restore it from a backup.") from error


def read_all(home: Path) -> dict[str, SavedLogin]:
    with _opened():
        return site_accounts.read_all(home)


def read(home: Path, item: str) -> SavedLogin | None:
    return read_all(home).get(item)


@contextmanager
def edit(home: Path) -> Generator[dict[str, SavedLogin]]:
    with _opened(), site_accounts.edit(home) as logins:
        yield logins


def directory_item(directory_id: str, email: str) -> str:
    return item_id("directory", f"{directory_id}:{email}")


def mailbox_item(email: str) -> str:
    return item_id("mailbox", email)


def changed(old: SavedLogin | None, new: SavedLogin, *, reset: bool) -> SavedLogin:
    """*new* in place of *old*. A reset keeps the password the site may still have, and a second one before the site
    took the first keeps the oldest. A password the owner entered leaves nothing to go back to."""
    return replace(new, previous_password=(old.previous_password or old.password) if reset and old else None)


def restored(old: SavedLogin | None, found: SavedLogin) -> SavedLogin:
    """What to keep when *found* stood in plain text in an old file. The same password means an earlier move stopped
    before it cleaned up. Another one comes from a restored backup: it counts, and the vault's stays readable."""
    if old is None:
        return found
    if old.password == found.password:
        return old
    known = {None, found.password}
    return replace(found, previous_password=old.password if old.previous_password in known else old.previous_password)


def take_passwords(home: Path, accounts: dict, describe: Callable[[str, dict], tuple[str, SavedLogin]]) -> bool:
    """Move the plain-text passwords in *accounts* here. True when there were any, and the state must be saved."""
    found = {key: describe(key, value) for key, value in accounts.items()
             if isinstance(value, dict) and isinstance(value.get("password"), str) and value["password"]}
    if not found:
        return False
    with edit(home) as logins:  # its end proves that the vault has them
        for item, login in found.values():
            logins[item] = restored(logins.get(item), login)
    for key in found:
        del accounts[key]["password"]
    return True


def forget_previous(home: Path, item: str) -> None:
    """The site has the new password now."""
    with edit(home) as logins:
        if item in logins:
            logins[item] = replace(logins[item], previous_password=None)


def can_fill(profile: Path) -> bool:
    """Whether ``browser_vault`` reaches this agent's browser. With the session sandbox on it reaches only Camofox: a
    browser the agent starts itself runs inside its container."""
    from hermes_cli.oma_campaigns.settings import _set_up_for_camofox, camofox_is_browser
    from hermes_cli.oma_campaigns.source import read_mapping
    from hermes_cli.profile_env import load_env_file
    from terminal_backends.sandbox_required import required

    if not required():
        return True
    try:
        config, saved = read_mapping(profile / "config.yaml"), load_env_file(profile / ".env")
    except (OSError, ValueError):
        return True  # unclear, so no password is shown
    return (camofox_is_browser(config) and _set_up_for_camofox(config)
            and all((saved.get(name) or "").strip() for name in ("CAMOFOX_URL", "CAMOFOX_API_KEY")))
