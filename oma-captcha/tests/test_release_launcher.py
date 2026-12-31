"""The command that starts the solver in an installed release."""

import json
import os
import shutil
import subprocess
import sys
from pathlib import Path

LAUNCHER = Path(__file__).parents[1] / "release-launcher.sh"
CLI = """import json, sys

def main():
    import own_library
    print(json.dumps({"args": sys.argv[1:], "library": own_library.NAME}))
    return 2
"""


def test_it_runs_on_the_releases_python_with_the_solvers_own_packages(tmp_path):
    release = tmp_path / "moved release"
    package = release / "captcha" / "lib" / "oma_captcha"
    package.mkdir(parents=True)
    (package / "__init__.py").touch()
    (package / "cli.py").write_text(CLI)
    (package.parent / "own_library.py").write_text("NAME = 'the solver'\n")
    python = release / "tools" / "python-3.14.0-here" / "bin" / "python3"
    python.parent.mkdir(parents=True)
    python.write_text(f'#!/bin/sh\nexec "{sys.executable}" "$@"\n')
    python.chmod(0o755)
    launcher = release / "captcha" / "bin" / "oma-captcha"
    launcher.parent.mkdir()
    shutil.copy(LAUNCHER, launcher)
    launcher.chmod(0o755)
    # An agent's terminal exports the agent's packages, built for another Python.
    agents = tmp_path / "agent packages"
    agents.mkdir()
    (agents / "own_library.py").write_text("NAME = 'the agent'\n")

    done = subprocess.run([launcher, "solve", "--url", "two words"], capture_output=True, text=True, cwd=tmp_path,
                          env={**os.environ, "PYTHONPATH": str(agents)})
    assert (done.returncode, done.stderr) == (2, "")
    assert json.loads(done.stdout) == {"args": ["solve", "--url", "two words"], "library": "the solver"}
    assert not list(release.rglob("__pycache__"))   # a release is read-only


def test_a_release_without_python_says_so(tmp_path):
    launcher = tmp_path / "captcha" / "bin" / "oma-captcha"
    launcher.parent.mkdir(parents=True)
    shutil.copy(LAUNCHER, launcher)
    launcher.chmod(0o755)
    done = subprocess.run([launcher, "doctor"], capture_output=True, text=True)
    assert done.returncode == 1 and "no Python in this release" in done.stderr
