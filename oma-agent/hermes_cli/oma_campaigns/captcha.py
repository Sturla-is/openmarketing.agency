"""Run OMA's CAPTCHA solver (the oma-captcha project) for the calling role.

`hermes --run-module hermes_cli.oma_campaigns captcha solve --url <site>` from a role's terminal. The solver has its
own environment (OCR, speech-to-text and image models stay out of the agent's): an installed release brings it along in
`captcha/`, and a developer's checkout builds it next to the workspace as `<oma>/captcha-venv`. It reads the role's
browser session and model from HERMES_HOME and prints a JSON report.
"""

from __future__ import annotations

import json
import os
import subprocess
from pathlib import Path

from terminal_backends.local import build_subprocess_env

NOT_INSTALLED = ("OMA's CAPTCHA solver isn't installed on this host. Carry on with the CAPTCHA steps without it "
                 "(look again, the checkbox, the puzzle with browser_vision, a later retry, then the person).")
# In an installed release, beside its copy of this source (oma/build-native-agent.sh).
_IN_RELEASE = Path(__file__).resolve().parents[3] / "captcha" / "bin" / "oma-captcha"


def _workspace_dirs() -> list[Path]:
    """Directories that may hold captcha-venv: the parents of HERMES_HOME up to the `.oma` directory."""
    home = os.environ.get("HERMES_HOME", "").strip()
    if not home:
        return []
    found: list[Path] = []
    for parent in [Path(home), *Path(home).parents]:
        found.append(parent)
        if parent.name == ".oma":
            break
    return found


def solver() -> tuple[Path, Path] | None:
    """The solver executable and its models folder."""
    explicit = os.environ.get("OMA_CAPTCHA_BIN", "").strip()
    if explicit and Path(explicit).is_file():
        return Path(explicit), Path(explicit).resolve().parent.parent.parent / "captcha-models"
    directories = _workspace_dirs()
    for directory in directories:
        candidate = directory / "captcha-venv" / "bin" / "oma-captcha"
        if candidate.is_file():
            return candidate, directory / "captcha-models"
    if directories and _IN_RELEASE.is_file():
        # Its models go into the workspace: the release is read-only, and the next one replaces it.
        workspace = next((directory for directory in directories if directory.name == ".oma"), directories[0])
        return _IN_RELEASE, workspace / "captcha-models"
    return None


def _solver_env(models: Path) -> dict[str, str]:
    """The solver runs on a Python of its own. The agents' launcher exports the runtime's packages in PYTHONPATH, built
    for another Python: with it the solver loads those before its own and stops at import."""
    env = build_subprocess_env(scrub_secrets=False, inherit_profile_home=False)
    env = {name: value for name, value in env.items() if not name.startswith("PYTHON")}
    env.setdefault("OMA_CAPTCHA_MODELS", str(models))
    return env


def run(args: list[str]) -> int:
    found = solver()
    if found is None:
        print(json.dumps({"status": "error", "error": NOT_INSTALLED}))
        return 1
    binary, models = found
    return subprocess.run([str(binary), *args], env=_solver_env(models), check=False).returncode
