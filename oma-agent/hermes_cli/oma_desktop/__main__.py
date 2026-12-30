"""``hermes --run-module hermes_cli.oma_desktop``: the app starts it beside the agent, and starts it again when it ends."""

from __future__ import annotations

import logging
import os
import signal
import sys
from threading import Event

from hermes_cli.oma_desktop.files import StateFolder
from hermes_cli.oma_desktop.governor import Governor
from hermes_cli.oma_desktop.guard import Guard
from hermes_cli.oma_desktop.limits import on_desktop
from hermes_cli.oma_desktop.machine import this_machine
from pm.filesystem import lock_fd


def main() -> int:
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
    folder, machine = StateFolder.from_environment(), this_machine()
    if not on_desktop() or folder is None or machine is None:
        print("This part runs only inside OMA Desktop.", file=sys.stderr)
        return 2
    folder.path.mkdir(parents=True, exist_ok=True)
    ended, app = Event(), os.getppid()
    for number in (signal.SIGTERM, signal.SIGINT):
        signal.signal(number, lambda *_: ended.set())
    with open(folder.path / "governor.lock", "a+b") as lock:
        if not lock_fd(lock.fileno(), wait=True, timeout=15):
            print("Another governor runs already.", file=sys.stderr)
            return 3
        Governor(folder, machine, Guard(), app=app).run(lambda: ended.is_set() or os.getppid() != app)
    return 0


if __name__ == "__main__":
    sys.exit(main())
