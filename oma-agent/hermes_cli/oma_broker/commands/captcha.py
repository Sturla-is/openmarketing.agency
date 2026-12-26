"""``hermes_cli.oma_campaigns captcha``: OMA's own solver, run by the broker in the caller's own browser.

The solver works on the host as it does today, with the model and Camofox key of the caller's profile. Only its arguments
are checked. ``--user``, which names a browser, isn't one of them: the broker sets the caller's own.
"""

from __future__ import annotations

from collections.abc import Iterator
import re

from ..camofox import own_user
from ..http_common import HttpError
from ..protocol import Caller, Event, Refused, Request, Rule
from ..runner import run_hermes
from ..table import Args, find, roles

_COMMAND = ("--run-module", "hermes_cli.oma_campaigns", "captcha")
_TAB = re.compile(r"[A-Za-z0-9_-]{1,128}")
_KIND = re.compile(r"[a-z0-9_-]{1,40}")
_SECONDS = re.compile(r"[0-9]{1,4}(?:\.[0-9]{1,3})?")
MAX_SECONDS = 1500
SPARE_SECONDS = 120  # to start, load its models and write the report after its own time is up


def _check(caller: Caller, args: Args) -> None:
    if any(not _TAB.fullmatch(tab) for tab in args.values("--tab")):
        raise Refused("--tab needs a tab's ID. Leave it out for your newest tab, or use --url with part of the page's address.")
    if any(not text.isprintable() or not 0 < len(text) <= 2000 for text in args.values("--url")):
        raise Refused("--url needs part of the page's address.")
    if any(not _KIND.fullmatch(kind) for kind in args.values("--kind")):
        raise Refused("--kind needs a kind that `captcha scan` shows, such as turnstile.")
    if any(not _SECONDS.fullmatch(text) or not 0 < float(text) <= MAX_SECONDS for text in args.values("--timeout")):
        raise Refused(f"--timeout needs seconds, up to {MAX_SECONDS}.")


def _run(caller: Caller, request: Request) -> Iterator[Event]:
    _, parsed = find(request, caller)
    try:
        user = own_user(caller)
    except HttpError as error:
        raise Refused(str(error), 1) from None
    seconds = max(600.0, float(parsed.args.value("--timeout") or 0) + SPARE_SECONDS)
    yield from run_hermes(caller, request, parsed.argv, env={"OMA_CAPTCHA_USER": user}, timeout=seconds)


def rules() -> list[Rule]:
    def rule(name: str, help: str, *, options: str = "", values: str = "") -> Rule:
        return Rule("hermes", (*_COMMAND, name), _run, roles("default", "campaign"), options=frozenset(options.split()),
                    values=frozenset(values.split()), check=_check, help=help)

    return [
        rule("scan", "Show the CAPTCHAs on a page open in your browser", values="--tab --url"),
        rule("solve", "Clear the CAPTCHAs on a page open in your browser", values="--tab --url --timeout --kind"),
        rule("doctor", "Check that the CAPTCHA solver has all it needs", options="--fetch-models"),
    ]
