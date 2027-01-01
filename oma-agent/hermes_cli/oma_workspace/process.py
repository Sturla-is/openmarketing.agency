"""Run workspace commands with the owning runtime and a bounded process lifetime."""

import os
from pathlib import Path
import signal
import subprocess
import sys

from hermes_cli._startup_fast import project_root_str
from hermes_cli._subprocess_compat import kill_process_tree, windows_hide_flags
from hermes_cli.oma_broker.protocol import DESKTOP_ENV, SYSTEM_ENV
from pm.environments import selected_venv, venv_command

RUNTIME_ENV = ("PATH", "HOME", "USER", "LOGNAME", "HERMES_HOME", "HERMES_DIR", "PYTHONPATH", "LANG",
               "LC_ALL", "XDG_RUNTIME_DIR", "VIRTUAL_ENV", "OMA_EXTERNAL_MCP_ENDPOINTS_FILE",
               "OMA_SESSION_SANDBOX", "OMA_BROKER_DIR", "OMA_SESSION_IMAGE", "OMA_INSTALL_ID", "OMA_BROKER_GATE_PORT",
               "OMA_BROKER_PROXY_PORT", "OMA_SESSION_MEMORY_MB", *DESKTOP_ENV, *SYSTEM_ENV)


def project_command(*args):
    """The command that runs Python with the agent's own dependencies, also after the gateway strips PYTHONPATH.

    A packaged agent starts its own Python and adds the environment to it: in the Windows app the environment's
    ``python.exe`` still looks for the Python of the computer that built the package, so nothing would run.
    """
    root = Path(project_root_str())
    command = venv_command(root, selected_venv(root))
    return [*(command if Path(command[0]).is_file() else [sys.executable]), *args]


def run_campaign_command(root, command, env, *, payload=None, stdout=subprocess.DEVNULL, returncodes=(0,), timeout=60):
    # Kill the launcher and its worker together before releasing the edit lock on timeout.
    with subprocess.Popen(
        command, cwd=root.parent, start_new_session=True,
        env={**{name: os.environ[name] for name in RUNTIME_ENV if name in os.environ}, **env},
        stdin=subprocess.PIPE if payload is not None else subprocess.DEVNULL,
        stdout=stdout, stderr=subprocess.DEVNULL, creationflags=windows_hide_flags(),
    ) as runner:
        try:
            if payload is None:
                status = runner.wait(timeout=timeout)
            else:
                runner.communicate(input=payload, timeout=timeout)
                status = runner.returncode
        except subprocess.TimeoutExpired:
            if os.name == "nt":
                kill_process_tree(runner)
            else:
                try:
                    os.killpg(runner.pid, signal.SIGKILL)  # windows-footgun: ok — Windows has its own branch above
                except ProcessLookupError:
                    pass
            raise
        if status not in returncodes:
            raise subprocess.CalledProcessError(status, command[0])
