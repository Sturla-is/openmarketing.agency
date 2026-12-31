"""The session launcher: a terminal backend that gives every session its own container.

* ``provider.py``  - the backend Hermes sees; refuses calls that belong to no session
* ``launcher.py``  - one per agent process: broker, Docker, the limit on sessions, leftovers of dead runs
* ``backend.py``   - one per session: starts commands, gives each one a pass, ends the pass, cleans up
* ``container.py`` - the network, gate and container of one session
* ``local_proxy.py`` - runs in Maintenance's containers, where a local address can also be an installed app's
* ``passes.py``    - which passes are still in use, also by programs left running in the background
* ``runs.py``      - lock files that say which runs are alive and how many sessions there are
* ``broker.py``, ``docker_cli.py``, ``settings.py`` - the control socket, the Docker CLI, the supervisor's settings
* ``desktop/``     - the same for OMA Desktop, which has no Docker

It registers nothing unless OMA's supervisor asked for sandboxing, so without it Hermes is unchanged.
"""

from __future__ import annotations

import os


def register(ctx) -> None:
    from hermes_cli.oma_broker.protocol import DESKTOP, ENV_REQUIRED, ENV_SANDBOX

    if os.environ.get(ENV_SANDBOX) == DESKTOP:
        from plugins.oma_session_sandbox.desktop.launcher import launcher
        from plugins.oma_session_sandbox.desktop.provider import DesktopProvider
        from plugins.oma_session_sandbox.launcher import clean_up_once

        ctx.register_terminal_environment_provider(DesktopProvider())
        ctx.register_hook("on_session_start", lambda **_: clean_up_once(launcher))
        return
    if os.environ.get(ENV_REQUIRED) != "required":
        return
    from plugins.oma_session_sandbox.launcher import clean_up_once
    from plugins.oma_session_sandbox.provider import SessionProvider

    ctx.register_terminal_environment_provider(SessionProvider())
    ctx.register_hook("on_session_start", lambda **_: clean_up_once())
