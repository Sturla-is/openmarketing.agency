"""For the checks: runs commands in a session of the OMA that runs, as its own agent does.

    python3 session.py <process number of its gateway>

It takes the settings that the gateway was started with, so OMA's own broker, web proxy and limits are used. Each line on stdin
is a command ({"command", "seconds"}), each line on stdout its answer ({"code", "output"}). When stdin closes, the session ends.
"""

import json
import os
import sys
from pathlib import Path

from plugins.oma_session_sandbox.desktop.session.table import MacTable

told = MacTable.environment(int(sys.argv[1]))
if not told:
    sys.exit("macOS doesn't say what the gateway was started with.")
os.environ.clear()
os.environ.update(os.fsdecode(word).split("=", 1) for word in told if b"=" in word)

# Only now: they read these settings.
from plugins.oma_session_sandbox.desktop.provider import DesktopProvider  # noqa: E402
from terminal_backends.session_origin import Origin  # noqa: E402

origin = Origin("default", Path(os.environ["HERMES_HOME"]).resolve(), "oma-check", "owner", actor="Check (console)")
shell = DesktopProvider().create_environment(cwd="/", timeout=60, task_id="oma-check", origin=origin)
try:
    print(json.dumps({"home": str(origin.home), "tools": os.environ["OMA_DESKTOP_TOOLS"]}), flush=True)
    for line in sys.stdin:
        asked = json.loads(line)
        answer = shell.execute(asked["command"], timeout=asked["seconds"])
        print(json.dumps({"code": answer["returncode"], "output": answer["output"]}), flush=True)
finally:
    shell.cleanup()
