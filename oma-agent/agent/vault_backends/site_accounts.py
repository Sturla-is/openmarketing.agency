"""The passwords OMA keeps for accounts on other sites, in one encrypted store, and the backend that fills some of them.

The store lives in the workspace's root home, beside the product test accounts (``app_logins``). What it holds is told
apart by the start of an item's ID:

- ``directory_``  a directory or launch board, on one listing inbox
- ``azn8_``       the AZN8 account, with its API key
- ``mailbox_``    a listing inbox read over IMAP
- ``app_``        the admin login of an app OMA installed on this host

Only a campaign's publisher gets a backend, and only for the ``directory_`` items. The rest is never listed or filled for
an agent, whatever handle it names.
"""

from __future__ import annotations

from collections.abc import Generator, Mapping
from contextlib import contextmanager
from dataclasses import dataclass, field, replace
from datetime import UTC, datetime
from hashlib import sha256
import logging
from pathlib import Path
import re
from typing import Any, Literal, Optional

from agent.vault_backends.app_logins import owner_only
from agent.vault_backends.base import LoginBackend
from agent.vault_store import VaultError, VaultItemMeta, VaultStore

logger = logging.getLogger(__name__)

Kind = Literal["directory", "azn8", "mailbox", "app"]
_FOLDER = ("vault", "accounts")
_DIRECTORY_ITEM = re.compile(r"directory_[0-9a-f]{32}")


@dataclass(frozen=True, slots=True)
class SavedLogin:
    """One saved account. ``previous_password`` is the one a reset replaces, until the site has the new one."""

    label: str
    identifier: str
    password: str = field(repr=False)
    previous_password: str | None = field(default=None, repr=False)
    origins: tuple[str, ...] = ()
    extra: Mapping[str, Any] = field(default_factory=dict, repr=False)  # AZN8's own state, an app's address
    created_at: str = ""


def store_dir(home: Path | str | None = None) -> Path:
    """Where the workspace keeps its accounts, for a root home or any profile under it."""
    from hermes_constants import get_default_hermes_root, get_hermes_home
    return get_default_hermes_root(home=home or get_hermes_home()).joinpath(*_FOLDER)


def has_store(home: Path | str | None = None) -> bool:
    """Whether an account was ever saved. Reading the vault creates its folder, so a workspace without one is left alone."""
    return (store_dir(home) / "vault.json.enc").is_file()


def item_id(kind: Kind, key: str) -> str:
    """The one ID an account has, made from what names it, so saving it again never makes a second copy."""
    return f"{kind}_{sha256(key.encode()).hexdigest()[:32]}"


# Reading and writing ------------------------------------------------------------------------------

def _login(record: dict) -> SavedLogin:
    secret = record.get("secret") or {}
    return SavedLogin(
        label=str(record.get("label") or ""), identifier=str(record.get("identifier") or ""),
        password=str(secret.get("password") or ""), previous_password=secret.get("previous_password"),
        origins=tuple(record.get("allowed_origins") or ()), extra=dict(secret.get("extra") or {}),
        created_at=str(record.get("created_at") or ""))


def _record(item: str, login: SavedLogin, old: dict | None) -> dict:
    now = datetime.now(UTC).isoformat()
    if not login.password:
        raise VaultError("a saved account needs a password")
    return {
        "id": item, "kind": "login", "label": login.label, "origin": login.origins[0] if login.origins else None,
        "allowed_origins": list(login.origins),
        "identifier_type": "email" if "@" in login.identifier else "username", "identifier": login.identifier,
        "secret": {"password": login.password,
                   **({"previous_password": login.previous_password} if login.previous_password else {}),
                   **({"extra": dict(login.extra)} if login.extra else {})},
        "created_at": (old or {}).get("created_at") or now,
        **({"revision": old.get("revision", 0) + 1, "updated_at": now} if old else {}),
    }


def read_all(home: Path | str | None = None) -> dict[str, SavedLogin]:
    """Every saved account by its ID, passwords included: for OMA's own code, never for a tool result."""
    if not has_store(home):
        return {}
    with VaultStore(store_dir(home)).edit_records() as records:
        return {str(record["id"]): _login(record) for record in records}


def read(home: Path | str | None, item: str) -> SavedLogin | None:
    return read_all(home).get(item)


@contextmanager
def edit(home: Path | str | None = None) -> Generator[dict[str, SavedLogin]]:
    """Every saved account, to change in place: add, replace or delete by ID. It is one locked read-modify-write, and
    ``VaultError`` when the vault can't be opened or didn't keep the change. Don't open the vault again inside it."""
    with VaultStore(owner_only(store_dir(home))).edit_records() as records:
        old = {str(record["id"]): record for record in records}
        before = {item: _login(record) for item, record in old.items()}
        logins = dict(before)
        yield logins
        records[:] = [old[item] if login == before.get(item) else _record(item, login, old.get(item))
                      for item, login in logins.items()]


# What an agent gets -------------------------------------------------------------------------------

def _for_publisher() -> bool:
    """Whether this process works for a campaign's publisher, going by OMA's own records of the bound profile."""
    from hermes_cli.oma_broker.sessions import is_publisher
    from hermes_constants import get_hermes_home
    return is_publisher(get_hermes_home())


def available() -> bool:
    return has_store() and _for_publisher()


class SiteAccountBackend(LoginBackend):
    name = "oma_account"
    display_name = "OMA directory accounts"
    prefix = "oma_account_"
    #: OMA made these passwords, so it also sets them on a sign-up or reset form.
    fills_new_password = True

    def _records(self) -> dict[str, tuple[VaultItemMeta, dict[str, Any]]]:
        """What this agent may use. Every way in asks again who is asking, so a backend kept from before says no too."""
        if not available():
            return {}
        return {self.prefix + item: (replace(meta, id=self.prefix + item), secret)
                for item, (meta, secret) in VaultStore(store_dir()).snapshot().items() if _DIRECTORY_ITEM.fullmatch(item)}

    def list_items(self) -> list[VaultItemMeta]:
        return [meta for meta, _ in self._records().values()]

    def get_meta(self, handle: str) -> Optional[VaultItemMeta]:
        found = self._records().get(handle)
        return found[0] if found else None

    def resolve_password(self, handle: str) -> str:
        found = self._records().get(handle)
        if found is None:
            raise VaultError(f"no vault item with id {handle!r}")
        return str(found[1].get("password") or "")
