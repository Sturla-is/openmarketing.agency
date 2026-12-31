"""Run workspace commands with the owning runtime and a bounded process lifetime."""

import os
from signal import SIGKILL
import subprocess

from hermes_cli.oma_broker.protocol import DESKTOP_ENV

RUNTIME_ENV = ("PATH", "HOME", "USER", "LOGNAME", "HERMES_HOME", "HERMES_DIR", "PYTHONPATH", "LANG",
               "LC_ALL", "XDG_RUNTIME_DIR", "VIRTUAL_ENV", "OMA_EXTERNAL_MCP_ENDPOINTS_FILE",
               "OMA_SESSION_SANDBOX", "OMA_BROKER_DIR", "OMA_SESSION_IMAGE", "OMA_INSTALL_ID", "OMA_BROKER_GATE_PORT",
               "OMA_BROKER_PROXY_PORT", "OMA_SESSION_MEMORY_MB", *DESKTOP_ENV)


def run_campaign_command(root, command, env, *, payload=None, stdout=subprocess.DEVNULL, returncodes=(0,), timeout=60):
    # Kill the launcher and its worker together before releasing the edit lock on timeout.
    with subprocess.Popen(
        command, cwd=root.parent, start_new_session=True,
        env={**{name: os.environ[name] for name in RUNTIME_ENV if name in os.environ}, **env},
        stdin=subprocess.PIPE if payload is not None else subprocess.DEVNULL,
        stdout=stdout, stderr=subprocess.DEVNULL,
    ) as runner:
        try:
            if payload is None:
                status = runner.wait(timeout=timeout)
            else:
                runner.communicate(input=payload, timeout=timeout)
                status = runner.returncode
        except subprocess.TimeoutExpired:
            try:
                os.killpg(runner.pid, SIGKILL)  # windows-footgun: ok — the workspace service uses POSIX process groups
            except ProcessLookupError:
                pass
            raise
        if status not in returncodes:
            raise subprocess.CalledProcessError(status, command[0])
