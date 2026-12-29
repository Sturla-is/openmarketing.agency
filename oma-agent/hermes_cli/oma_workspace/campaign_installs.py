"""Install each picked campaign of the onboarding plan as soon as its own plan is written, and go on with a setup that was
cut off before that plan had a card.

The onboarding job installs too, every ten minutes, but here the owner is waiting on the screen. A campaign is installed
paused: only its owner starts it.
"""

import logging
from pathlib import Path
from threading import Event, Thread
import time

from . import onboarding
from .errors import WorkspaceError

_LOG = logging.getLogger(__name__)
_SECONDS = 5
_LATER_SECONDS = 5 * 60
_STOP_SECONDS = 5
_LOOK = Event()
_PICKED = Event()


def look_again(picked: bool = False) -> None:
    """The owner picked a campaign or is on its tools, so look now instead of at the next round. A pick also ends the
    wait after an installation that failed: it may be another campaign, or the same one tried again."""
    if picked:
        _PICKED.set()
    _LOOK.set()


class CampaignInstallWorker:
    def __init__(self, home: Path):
        self._stop = Event()
        self._install_after = 0.0
        self._setup_after: dict[str, float] = {}
        self._thread = Thread(target=self._loop, args=(home,), name="oma-campaign-installs", daemon=True)
        self._thread.start()

    def _finish_a_setup(self, home: Path) -> None:
        """Go on with one setup that was cut off, for a minute at most; the others get their turn in the next rounds, after
        what is ready was installed. Each waits by itself before its next try, so one that can't be finished holds up no
        other campaign."""
        now = time.monotonic()
        for campaign_id in onboarding.cut_off_setups(home):
            if now < self._setup_after.get(campaign_id, 0.0):
                continue
            self._setup_after[campaign_id] = now + _LATER_SECONDS
            try:
                onboarding.finish_setup(home, campaign_id)
            except WorkspaceError:
                _LOG.warning("Could not finish setting up %s yet.", campaign_id)
            return

    def _install_planned(self, home: Path) -> bool:
        """Install the picked campaigns whose plan is done; true while the owner waits for one."""
        if _PICKED.is_set():
            _PICKED.clear()
            self._install_after = 0.0
            self._setup_after.clear()
        self._finish_a_setup(home)
        setups = onboarding.onboarding_progress(home)["setup"]
        if any(entry["state"] == "installing" for entry in setups) and time.monotonic() >= self._install_after:
            try:
                onboarding.install_planned(home)
            except WorkspaceError:
                self._install_after = time.monotonic() + _LATER_SECONDS
                raise
        return any(entry["state"] in ("planning", "installing") for entry in setups)

    def _loop(self, home: Path) -> None:
        while True:
            _LOOK.clear()
            if self._stop.is_set():  # after the clear, so a stop is never missed
                return
            busy = False
            try:
                busy = self._install_planned(home)
            except (OSError, ValueError, WorkspaceError):
                _LOG.warning("Could not install the planned campaigns yet.")
            _LOOK.wait(_SECONDS if busy else _LATER_SECONDS)

    def stop(self) -> None:
        self._stop.set()
        _LOOK.set()
        # An installation takes minutes, so it is not waited for: it goes on in its own process, and if that ends too, the
        # next start finishes it.
        self._thread.join(timeout=_STOP_SECONDS)
