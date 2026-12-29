"""`oma_campaigns captcha`: runs OMA's CAPTCHA solver from the role's terminal."""

import json
import os
import stat
import sys

from hermes_cli.oma_campaigns import captcha
from hermes_cli.oma_campaigns.__main__ import main


def _solver(path, report):
    path.parent.mkdir(parents=True)
    path.write_text("#!/bin/sh\n"
                    "printf '%s\\n' \"$*\" > \"$OMA_CAPTCHA_MODELS.args\"\n"
                    f"echo '{json.dumps(report)}'\n"
                    "exit 2\n")
    path.chmod(path.stat().st_mode | stat.S_IXUSR)


def test_the_solver_beside_the_workspace_gets_the_arguments_and_its_exit_code(tmp_path, monkeypatch, capfd):
    oma = tmp_path / "oma-src" / ".oma"
    role = oma / "agent" / "profiles" / "demo__publisher"
    role.mkdir(parents=True)
    _solver(oma / "captcha-venv" / "bin" / "oma-captcha", {"status": "unsolved", "next": "hand it over"})
    monkeypatch.setenv("HERMES_HOME", str(role))
    monkeypatch.delenv("OMA_CAPTCHA_BIN", raising=False)
    monkeypatch.delenv("OMA_CAPTCHA_MODELS", raising=False)

    assert main(["captcha", "solve", "--url", "alternativeto.net", "--timeout", "90"]) == 2
    assert json.loads(capfd.readouterr().out)["status"] == "unsolved"
    assert (oma / "captcha-models.args").read_text().strip() == "solve --url alternativeto.net --timeout 90"


def test_the_solver_never_loads_the_agent_runtimes_packages(tmp_path, monkeypatch, capfd):
    # The installed `hermes` command exports its own packages in PYTHONPATH; the solver has another Python.
    runtime = tmp_path / "runtime" / "site-packages"
    runtime.mkdir(parents=True)
    (runtime / "sitecustomize.py").write_text("raise SystemExit('the runtime packages were loaded')\n")
    binary = tmp_path / ".oma" / "captcha-venv" / "bin" / "oma-captcha"
    binary.parent.mkdir(parents=True)
    binary.write_text(f"#!{sys.executable}\n"
                      "import json, os, sys\n"
                      f"print(json.dumps({{'leaked': {str(runtime)!r} in sys.path,\n"
                      "                  'python_vars': [name for name in os.environ if name.startswith('PYTHON')],\n"
                      "                  'browser': os.environ.get('CAMOFOX_URL')}))\n")
    binary.chmod(binary.stat().st_mode | stat.S_IXUSR)
    monkeypatch.setenv("HERMES_HOME", str(tmp_path / ".oma" / "agent"))
    monkeypatch.setenv("CAMOFOX_URL", "http://127.0.0.1:9377")
    monkeypatch.delenv("OMA_CAPTCHA_BIN", raising=False)
    monkeypatch.setenv("PYTHONPATH", str(runtime))
    monkeypatch.setenv("PYTHONHOME", str(tmp_path / "another-python"))

    assert main(["captcha", "doctor"]) == 0
    assert json.loads(capfd.readouterr().out) == {"leaked": False, "python_vars": [], "browser": "http://127.0.0.1:9377"}


def test_an_installed_release_brings_the_solver(tmp_path, monkeypatch, capfd):
    release, oma = tmp_path / "releases" / "1.2.3", tmp_path / "work" / ".oma"
    role = oma / "agent" / "profiles" / "demo__publisher"
    role.mkdir(parents=True)
    brought = release / "captcha" / "bin" / "oma-captcha"
    _solver(brought, {"status": "unsolved"})
    monkeypatch.setattr(captcha, "_IN_RELEASE", brought)
    monkeypatch.setenv("HERMES_HOME", str(role))
    monkeypatch.delenv("OMA_CAPTCHA_BIN", raising=False)
    monkeypatch.delenv("OMA_CAPTCHA_MODELS", raising=False)

    assert main(["captcha", "solve", "--url", "toolhub.example"]) == 2
    assert json.loads(capfd.readouterr().out)["status"] == "unsolved"
    # Its models go into the workspace: the release is read-only, and the next one replaces it.
    assert (oma / "captcha-models.args").read_text().strip() == "solve --url toolhub.example"
    # One that a developer built beside the workspace comes first.
    built = oma / "captcha-venv" / "bin" / "oma-captcha"
    _solver(built, {})
    assert captcha.solver() == (built, oma / "captcha-models")


def test_without_the_solver_the_agent_is_told_to_carry_on(tmp_path, monkeypatch, capsys):
    monkeypatch.setenv("HERMES_HOME", str(tmp_path / "agent"))
    monkeypatch.delenv("OMA_CAPTCHA_BIN", raising=False)
    assert captcha.solver() is None
    assert main(["captcha", "scan"]) == 1
    report = json.loads(capsys.readouterr().out)
    assert report["status"] == "error" and "Carry on with the CAPTCHA steps" in report["error"]


def test_the_search_stops_at_the_workspace(tmp_path, monkeypatch):
    outside = tmp_path / "captcha-venv" / "bin" / "oma-captcha"
    _solver(outside, {})
    monkeypatch.setenv("HERMES_HOME", str(tmp_path / "work" / ".oma" / "agent"))
    monkeypatch.delenv("OMA_CAPTCHA_BIN", raising=False)
    assert captcha.solver() is None
    assert os.access(outside, os.X_OK)
