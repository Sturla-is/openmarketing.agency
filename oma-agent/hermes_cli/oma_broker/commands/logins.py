"""``app-login``: the test account of the caller's own campaign product.

The broker never starts the program of ``app-login run``. It sends the stand-in the program, the account for that
program's environment, and every form of the password to hide in its output.
"""

from __future__ import annotations

from collections.abc import Iterator
import json
from pathlib import Path

from hermes_constants import get_default_hermes_root

from ..protocol import Caller, Event, Exec, Exit, Output, Refused, Request, Rule
from ..table import Args, find, roles

_COMMAND = ("--run-module", "hermes_cli.oma_campaigns", "app-login")
_STATES = ("works", "failed")


def _product(caller: Caller) -> tuple[Path, dict]:
    """The workspace home and the product the caller's campaign says it signs in to."""
    from hermes_cli.oma_campaigns import app_logins

    home = get_default_hermes_root(home=caller.session.home)
    if not caller.session.campaign_id:
        raise Refused("Only a campaign's own agents can use its test account.")
    wanted = app_logins.product(app_logins._campaign(home, caller.session.campaign_id))
    if wanted is None:
        raise app_logins.AppLoginError("This campaign names no product to sign in to. Its app_login setting does.")
    return home, wanted


def _login(caller: Caller, url: str) -> tuple[Path, str, dict]:
    """The home, the product and its saved account, when *url* is that product or the page it signs in on."""
    from hermes_cli.oma_campaigns import app_logins

    home, wanted = _product(caller)
    asked, own = app_logins.page_origin(url), wanted["origin"]
    login = app_logins.find(home, own)
    if asked != own and (login is None or not app_logins._matches(login, asked)):
        raise Refused(f"Your campaign signs in to {own} only.")
    if login is None:
        raise app_logins.AppLoginError("No sign-in is saved for this site. The owner adds it on the campaign's Setup tab.")
    return home, own, login


def _answers(handler):
    """Say what ``app_logins`` refuses in the words and with the exit code of the real command."""
    def run(caller: Caller, request: Request) -> Iterator[Event]:
        _rule, parsed = find(request, caller)
        try:
            yield from handler(caller, parsed.args)
        except (ValueError, OSError) as error:
            text = str(error) if isinstance(error, ValueError) else "The saved sign-ins can't be read."
            raise Refused(f"OMA campaigns: {text}", 1) from None
    return run


def _print(result: dict) -> Output:
    return Output("stdout", (json.dumps(result, indent=2, ensure_ascii=False) + "\n").encode())


@_answers
def _list(caller: Caller, args: Args) -> Iterator[Event]:
    from hermes_cli.oma_campaigns import app_logins

    home, wanted = _product(caller)
    yield _print({"logins": [login for login in app_logins.list_logins(home) if app_logins._matches(login, wanted["origin"])],
                  "no_sign_in_needed": [origin for origin in app_logins.open_apps(home) if origin == wanted["origin"]]})
    yield Exit(0)


@_answers
def _checked(caller: Caller, args: Args) -> Iterator[Event]:
    from hermes_cli.oma_campaigns import app_logins

    if len(args.positionals) != 2 or args.positionals[1] not in _STATES:
        raise Refused("Use: app-login checked <app url> works, or failed with --note.")
    url, state = args.positionals
    home, own, _ = _login(caller, url)
    yield _print(app_logins.record_check(home, own, state, args.value("--note", "") or ""))
    yield Exit(0)


@_answers
def _run(caller: Caller, args: Args) -> Iterator[Event]:
    from hermes_cli.oma_campaigns import app_logins

    if len(args.positionals) < 2 or not args.positionals[1]:
        raise app_logins.AppLoginError("Name the program to run after `--`.")
    url, *program = args.positionals
    home, _, login = _login(caller, url)
    with app_logins._readable():
        password = str(app_logins.store(home).resolve_secret(login["id"]).get("password") or "")
    yield Exec(tuple(program), {"APP_EMAIL": login["identifier"], "APP_USERNAME": login["identifier"],
                                "APP_PASSWORD": password, "APP_LOGIN_ORIGIN": login["origin"]},
               tuple(app_logins._masks(password)))


def rules() -> list[Rule]:
    allowed = roles("campaign")
    return [
        Rule("hermes", (*_COMMAND, "list"), _list, allowed,
             help="Your campaign's saved test account and whether it works; never the password"),
        Rule("hermes", (*_COMMAND, "checked"), _checked, allowed, options=frozenset({"--note"}),
             values=frozenset({"--note"}), positionals=2, help="Keep what happened when you signed in"),
        Rule("hermes", (*_COMMAND, "run"), _run, allowed, positionals=None, secret_output=True,
             help="Run a program with the test account in its environment: app-login run <app url> -- <program>"),
    ]
