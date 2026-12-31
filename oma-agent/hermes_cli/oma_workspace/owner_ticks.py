"""The owner's ticks for the Console: which checks wait, OMA's page made ready, and the code their own browser brings.

GET answers ``{"ticks": [...]}``: every check that waits, and what became of the ones ticked in the last hour. POST takes
``{"action": "open", "campaign", "task"}`` when the owner opens the site, or ``{"action": "code", "page", "codes"}`` with
what their "Send to OMA" bookmark found there, by kind of check.

OMA's browser needs seconds to a minute for either, so the work runs beside the request and the Console asks how it goes.
A code is used once, kept nowhere and never logged.
"""

from __future__ import annotations

from dataclasses import dataclass, field
import logging
from pathlib import Path
import threading
import time
from urllib.parse import urlsplit

from hermes_cli.oma_campaigns import owner_tick
from hermes_cli.oma_campaigns.directory_live import LiveBrowserError, _same_site

from .errors import WorkspaceError, reply_with

logger = logging.getLogger(__name__)
PATH = "/workspace/ticks"
_KEEP_S = 3600.0
_CODE = (20, 8192)
_OVER = ("sent", "refused", "again")


@dataclass
class _Tick:
    step: dict
    # waiting, opening, ready, sending; then sent, refused (the site asked again) or again (OMA asks once more)
    state: str = "waiting"
    says: str = ""
    tab: str = ""
    at: float = field(default_factory=time.monotonic)
    turn: threading.Lock = field(default_factory=threading.Lock)

    @property
    def campaign(self) -> str:
        return self.step["campaign_id"]

    def now(self, state: str, says: str = "") -> None:
        self.state, self.says, self.at = state, says, time.monotonic()


_lock = threading.Lock()
_ticks: dict[tuple[str, str, str], _Tick] = {}


def _known(home: Path) -> tuple[list[_Tick], list[_Tick]]:
    """The ticks that wait now, and the ones over in the last hour."""
    steps = {(step["campaign_id"], step["task_id"], step["asked_at"]): step for step in owner_tick.waiting(home)}
    with _lock:
        for key, tick in list(_ticks.items()):
            busy = tick.turn.locked() or tick.state == "sending"
            if key not in steps and not busy and (tick.state not in _OVER or time.monotonic() - tick.at > _KEEP_S):
                del _ticks[key]
        open_ticks = [_ticks.setdefault(key, _Tick(step)) for key, step in steps.items()]
        over = [tick for key, tick in _ticks.items() if key not in steps]
    return open_ticks, sorted(over, key=lambda tick: tick.at, reverse=True)


def _view(tick: _Tick) -> dict:
    step = tick.step
    return {"campaign": tick.campaign, "board": step["board"], "task": step["task_id"], "asked_at": step["asked_at"],
            "site": owner_tick.site_of(step["url"]), "state": tick.state, "says": tick.says, **owner_tick.on_site(step)}


def listing(home: Path) -> dict:
    open_ticks, over = _known(home)
    return {"ticks": [_view(tick) for tick in (*open_ticks, *over)]}


def _again(home: Path, tick: _Tick, text: str, says: str) -> None:
    """The publisher fills in the page again and asks once more."""
    tick.tab = ""
    if owner_tick.settle(home, tick.campaign, tick.step["task_id"], text):
        tick.now("again", says)
    else:
        tick.now("waiting", "OMA can't go on with this card now. Its campaign may be paused.")


def _bring_back(home: Path, tick: _Tick) -> None:
    if tick.tab and owner_tick.is_open(home, tick.campaign, tick.tab):
        return
    tick.tab = owner_tick.open_page(home, tick.campaign, tick.step)


def _open(home: Path, tick: _Tick) -> None:
    _bring_back(home, tick)
    if tick.state == "opening":  # the owner's code can be here already
        tick.now("ready")


def _send(home: Path, tick: _Tick, code: str) -> None:
    if owner_tick.paused(home, tick.campaign):
        return tick.now("waiting", "This campaign is paused, so OMA sent nothing. Resume it, then open the page again.")
    _bring_back(home, tick)
    try:
        answer = owner_tick.finish(home, tick.campaign, tick.step, tick.tab, code)
    except (LiveBrowserError, OSError) as error:
        if isinstance(error, LiveBrowserError) and error.status < 500:  # refused before the button was pressed
            return _again(home, tick, f"{owner_tick.passed(tick.step)}, but OMA could not send the form: {error}. Nothing "
                          "was sent. Open the page, fill it in again, make sure its button can be pressed, and ask again the "
                          "same way.", "OMA couldn't send the form with it. It fills in the page again and asks you once more.")
        owner_tick.mark_sent(home, tick.campaign, tick.step)
        return _again(home, tick, f"{owner_tick.passed(tick.step)} {owner_tick.UNSURE}",
                      "OMA got no answer after sending the form. It now looks whether the form went out.")
    owner_tick.settle(home, tick.campaign, tick.step["task_id"], owner_tick.comment(tick.step, answer))
    if answer.get("sent"):
        return tick.now("refused" if answer.get("asked_again") else "sent")
    tick.now("again", "OMA found no button to send the form with. It looks at the page again and asks you once more.")


def _work(home: Path, tick: _Tick, job, *args) -> None:
    with tick.turn:
        try:
            job(home, tick, *args)
        except owner_tick.PageLost:
            _again(home, tick, owner_tick.LOST, "OMA's page had closed. It fills in the form again and asks you here in a few minutes.")
        except Exception as error:  # the owner looks at this tick: it must never stay on "sending"
            logger.warning("The owner's tick was not handled: %s", type(error).__name__, exc_info=True)
            tick.now("waiting", "Something went wrong in OMA. Open the page again in a minute.")


def _beside(work) -> None:
    threading.Thread(target=work, name="owner-tick", daemon=True).start()


def _start(home: Path, tick: _Tick, state: str, job, *args) -> None:
    with _lock:
        if tick.state == "sending" or tick.state in _OVER:
            raise WorkspaceError(409, "OMA has this tick already.")
        if state == "opening" and tick.state in ("opening", "ready"):
            return
        tick.now(state)
    _beside(lambda: _work(home, tick, job, *args))


def _for_page(ticks: list[_Tick], page: object) -> _Tick:
    host = (urlsplit(page).hostname or "") if isinstance(page, str) and len(page) <= 2048 else ""
    here = [tick for tick in ticks if host and any(_same_site(urlsplit(own).hostname or "", host)
                                                   for own in owner_tick.on_site(tick.step)["pages"])]
    if not here:
        raise WorkspaceError(404, f"No check on {host.removeprefix('www.') or 'that page'} waits for you now.")
    # Two campaigns can wait on one site: the one the owner opened is the one they ticked.
    return next((tick for tick in here if tick.state in ("ready", "opening")), here[0])


def update(home: Path, request: object) -> dict:
    ticks = _known(home)[0]
    action = request.get("action") if isinstance(request, dict) else None
    if action == "open" and set(request) == {"action", "campaign", "task"}:
        tick = next((tick for tick in ticks if (tick.campaign, tick.step["task_id"]) == (request["campaign"], request["task"])), None)
        if tick is None:
            raise WorkspaceError(404, "This check isn't waiting for you any more.")
        _start(home, tick, "opening", _open)
        return _view(tick)
    if action != "code" or set(request) != {"action", "page", "codes"} or not isinstance(request["codes"], dict):
        raise WorkspaceError(422, "Invalid tick.")
    tick = _for_page(ticks, request["page"])
    code = request["codes"].get(tick.step["check"]["kind"])
    if not isinstance(code, str) or not _CODE[0] <= len(code) <= _CODE[1]:
        raise WorkspaceError(422, "That page gave OMA nothing. Open it from the card in Approvals, then press Send to OMA there."
                             if owner_tick.only_press(tick.step["check"]) else
                             "That page's check wasn't ticked yet. Tick the box, then press Send to OMA again.")
    _start(home, tick, "sending", _send, code)
    return _view(tick)


def serve(handler) -> None:
    home = handler.server.root.parent

    def change() -> dict:
        if handler.headers.get_content_type() != "application/json":
            raise WorkspaceError(415, "This update requires a JSON request.")
        return update(home, handler.read_update(40 * 1024))

    reply_with(handler, (lambda: listing(home)) if handler.command == "GET" else change)
