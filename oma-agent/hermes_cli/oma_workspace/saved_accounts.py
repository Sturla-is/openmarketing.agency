"""The accounts whose passwords OMA keeps, for the owner's Passwords page::

    GET  /workspace/accounts               {"accounts": [...], "unavailable": [...]}, never a password
    POST /workspace/accounts/<id>/reveal   {} -> {"password": "...", "previous_password": "..." or null}

The Workspace key, which only the Console sends, is checked before any route: an agent's own key opens nothing but its
tools under ``/mcp/``. Every source is read by itself, so one that fails goes to ``unavailable`` and hides no other.
"""

from collections.abc import Callable
from dataclasses import replace
from pathlib import Path
import re
from urllib.parse import urlsplit

from agent.vault_backends.site_accounts import has_store
from hermes_cli.oma_campaigns import app_logins, directory_accounts, directory_vault as vault

from . import integration_bindings as bindings
from .errors import WorkspaceError, reply_with

PATH = "/workspace/accounts"
_REVEAL = re.compile(rf"{PATH}/([A-Za-z0-9_-]{{1,80}})/reveal")
_PRODUCT = "product_"
_APP = "app_"


def _app(item: str, name: str, site: str | None, identifier: str, *, revealable: bool = True) -> dict:
    return {"id": item, "kind": "app", "name": name, "site": site, "identifier": identifier, "made_by": "install",
            "created_at": None, "changed_at": None, "reset_pending": False, "has_previous": False, "revealable": revealable}


def _copied_apps(home: Path) -> list[dict]:
    try:
        logins = vault.read_all(home)
    except vault.AccountVaultError:
        return []  # said once, with the accounts
    return [_app(item, login.label, login.extra.get("url"), login.identifier) for item, login in logins.items()
            if item.startswith(_APP)]


def _installed_apps() -> set[str] | None:
    """The items of the apps that are installed now, or None when that can't be told."""
    try:
        apps = bindings.load_inventory()["apps"]
    except ConnectionError:
        return None
    return {vault.item_id("app", app["app_id"]) for app in apps if app["deployment"]}


def _copy_apps(home: Path, found: dict[str, bindings.AppLogin]) -> bool:
    """Bring the vault's copy up to what the apps say now. Their own settings stay the source. False when it couldn't.

    The app manager leaves out an app whose settings it can't read, and then this copy is the only one. So a copy goes
    only when its app is known to be gone."""
    if not found and not has_store(home):
        return True
    try:
        # Asked before the vault is locked: a slow app manager must not hold up a sign-in that needs it.
        left_out = [item for item in vault.read_all(home) if item.startswith(_APP) and item not in found]
        installed = _installed_apps() if left_out else None
        with vault.edit(home) as logins:
            for item in left_out:
                if installed is not None and item not in installed:
                    logins.pop(item, None)
            for item, app in found.items():
                fresh = vault.SavedLogin(app.name, app.identifier, app.password, extra={"url": app.url} if app.url else {})
                old = logins.get(item)
                logins[item] = replace(fresh, created_at=old.created_at) if old else fresh
    except vault.AccountVaultError:
        return False
    return True


def _products(home: Path) -> list[dict]:
    return [{"id": _PRODUCT + login["id"], "kind": "product", "name": urlsplit(login["app"]).netloc or login["app"],
             "site": login["origin"], "identifier": login["identifier"] or "", "made_by": "you",
             "created_at": login["saved_at"] or None, "changed_at": None, "reset_pending": False, "has_previous": False,
             "revealable": False} for login in app_logins.list_logins(home)]


def listing(home: Path) -> dict:
    accounts, unavailable = [], []

    def missing(source: str, message: str) -> None:
        unavailable.append({"source": source, "message": message})

    try:
        accounts += directory_accounts.saved_accounts(home)
    except (OSError, ValueError) as error:
        missing("accounts", str(error) if isinstance(error, vault.AccountVaultError)
                else "OMA can't read its saved accounts right now.")
    try:
        found = {vault.item_id("app", app.app_id): app for app in bindings.load_app_logins()}
    except ConnectionError:
        accounts += _copied_apps(home)
        missing("apps", "OMA can't reach your apps right now, so their sign-ins may be missing or out of date.")
    else:
        copied = _copy_apps(home, found)  # what Show reads
        accounts += [_app(item, app.name, app.url, app.identifier, revealable=copied) for item, app in found.items()]
        if not copied and not unavailable:  # else it is said already, with the accounts
            missing("apps", "OMA can't open its saved passwords right now, so it can't show the ones of your apps.")
        if kept := [app for app in _copied_apps(home) if app["id"] not in found]:
            accounts += kept
            missing("apps", f"OMA can't read the sign-in of {', '.join(sorted(app['name'] for app in kept))} right now, "
                            "so it shows the last one it saved.")
    try:
        accounts += _products(home)
    except (OSError, ValueError) as error:
        missing("product", str(error) if isinstance(error, app_logins.AppLoginError)
                else "OMA can't read the test accounts for your product right now.")
    return {"accounts": sorted(accounts, key=lambda account: (account["name"].casefold(), account["identifier"], account["id"])),
            "unavailable": unavailable}


def reveal(home: Path, account_id: str, request: object) -> dict:
    if request != {}:
        raise WorkspaceError(422, "Ask for one password without any settings.")
    try:
        if account_id.startswith(_PRODUCT):
            known, login = any(account["id"] == account_id for account in _products(home)), None
        else:
            login = vault.read(home, account_id)
            known = login is None and any(account["id"] == account_id for account in directory_accounts.saved_accounts(home))
    except (OSError, ValueError) as error:
        shown = isinstance(error, (vault.AccountVaultError, app_logins.AppLoginError))
        raise WorkspaceError(503, str(error) if shown else "OMA can't read its saved accounts right now.") from None
    if login is not None:
        return {"password": login.password, "previous_password": login.previous_password}
    if known:
        raise WorkspaceError(403, "OMA can't show this password.")
    raise WorkspaceError(404, "This account doesn't exist any more.")


def route(path: str) -> Callable | None:
    if path == PATH:
        return lambda handler: _serve(handler, None)
    match = _REVEAL.fullmatch(path)
    return (lambda handler: _serve(handler, match[1])) if match else None


def _serve(handler, account_id: str | None) -> None:
    home = handler.server.root.parent

    def answer(account_id: str) -> dict:
        if handler.headers.get_content_type() != "application/json" or handler.headers.get("Transfer-Encoding"):
            raise WorkspaceError(415, "Ask with JSON and a content length.")
        return reveal(home, account_id, handler.read_update(1024))

    if handler.command == "GET" and account_id is None:
        reply_with(handler, lambda: listing(home))
    elif handler.command == "POST" and account_id is not None:
        reply_with(handler, lambda: answer(account_id))
    else:
        handler.reply(405, {"message": "This request isn't supported."})
