"""Onboarding starts only when its agents can work: they run commands, the model answered and Composio took the key."""

from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import sys
from threading import Thread
from urllib.error import HTTPError
from urllib.request import Request, urlopen

import pytest

from hermes_cli.config import atomic_config_write
from hermes_cli.oma_broker.protocol import ENV_RUNTIME
from hermes_cli.oma_workspace import custom_mcp, onboarding, onboarding_ready, process, server
from hermes_cli.oma_workspace.errors import WorkspaceError
from terminal_backends import sandbox_required

COMPLETION = {"id": "x", "object": "chat.completion", "created": 1, "model": "m", "choices": [
    {"index": 0, "message": {"role": "assistant", "content": "OK"}, "finish_reason": "stop"}],
    "usage": {"prompt_tokens": 1, "completion_tokens": 1, "total_tokens": 2}}


@pytest.fixture
def provider():
    """A provider on this computer that answers every request with ``answer``."""
    seen = []

    class Handler(BaseHTTPRequestHandler):
        answer = (200, COMPLETION)
        uncapped = None  # the answer to a request without a cap, when that differs

        def do_POST(self):
            asked = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
            seen.append(asked)
            answer = self.uncapped if self.uncapped and not {"max_tokens", "max_completion_tokens"} & asked.keys() else self.answer
            body = json.dumps(answer[1]).encode()
            self.send_response(answer[0])
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def log_message(self, *_args):
            pass

    listener = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    Thread(target=listener.serve_forever, daemon=True).start()
    Handler.url, Handler.seen = f"http://127.0.0.1:{listener.server_port}", seen
    yield Handler
    listener.shutdown()
    listener.server_close()


def error(status, message, code=None):
    return status, {"error": {"message": message, "code": code}}


@pytest.fixture
def chosen(provider, monkeypatch, tmp_path):
    """An agent whose model is the one at ``provider``."""
    home = tmp_path / "home"
    home.mkdir()
    monkeypatch.setenv("HERMES_HOME", str(home))
    atomic_config_write(home / "config.yaml", {"model": {
        "provider": "custom", "default": "m", "api_key": "sk-made-up-for-a-test", "base_url": provider.url + "/v1"}})
    return home


TOO_LOW = error(400, "Invalid parameter: max_tokens is not supported with this model", "unsupported_parameter")


@pytest.mark.parametrize(("answer", "problem"), [
    ((200, COMPLETION), None),
    (error(401, "Incorrect API key provided", "invalid_api_key"), "key"),
    (error(402, "Insufficient credits"), "credit"),
    (error(404, "The model `m` does not exist", "model_not_found"), "model"),
    # The provider knows the key and only asks for a pause.
    (error(429, "Rate limit reached", "rate_limit_exceeded"), None),
    # Nobody said that the key works.
    (error(503, "Overloaded"), "silent"),
    (error(500, "Internal error"), "silent"),
    (TOO_LOW, "silent"),
])
def test_only_a_clear_yes_from_the_model_counts(provider, chosen, answer, problem):
    provider.answer = answer
    assert onboarding_ready.ask_model()[0] == problem
    assert provider.seen[0]["model"] == "m"


def test_a_model_that_takes_no_cap_on_its_answer_is_asked_without(provider, chosen):
    provider.answer, provider.uncapped = TOO_LOW, (200, COMPLETION)
    assert onboarding_ready.ask_model() == (None, "answered")
    provider.uncapped = error(401, "Incorrect API key provided", "invalid_api_key")
    assert onboarding_ready.ask_model()[0] == "key"


@pytest.mark.parametrize(("status", "accepted"), [(200, True), (401, False), (403, False), (404, None), (500, None)])
def test_composio_says_whether_it_takes_a_key(provider, status, accepted):
    provider.answer = (status, {})
    assert custom_mcp.accepts(provider.url, {"x-api-key": "ak_made_up"}, seconds=5) is accepted


def test_nobody_there_is_not_a_yes():
    assert custom_mcp.accepts("http://127.0.0.1:9", {}, seconds=1) is None


@pytest.mark.parametrize(("ran", "problem"), [
    ('{"problem": null, "why": "answered"}', None),
    ('{"problem": "key", "why": "auth"}', "key"),
    pytest.param("a provider's notice\n" * 500 + '{"problem": null, "why": "answered"}', None, id="after much else"),
    ('{"problem": "another", "why": "new"}', "silent"),
    ("", "silent"),
    ("not json", "silent"),
])
def test_a_check_that_fails_is_not_a_yes(monkeypatch, tmp_path, ran, problem):
    (tmp_path / "oma").mkdir()
    monkeypatch.setattr(onboarding_ready, "project_command", lambda *_args: [sys.executable, "-c", f"print({ran!r})"])
    assert onboarding_ready._model_problem(tmp_path) == problem


def test_a_python_that_cannot_start_is_not_a_yes(monkeypatch, tmp_path):
    (tmp_path / "oma").mkdir()
    monkeypatch.setattr(onboarding_ready, "project_command", lambda *_args: [str(tmp_path / "nowhere" / "python.exe")])
    assert onboarding_ready._model_problem(tmp_path) == "silent"


def test_a_packaged_agent_runs_its_own_python(monkeypatch, tmp_path):
    """The environment's own interpreter still looks for the Python of the computer that built the package."""
    repo, venv, python = tmp_path / "oma-agent", tmp_path / "venv", tmp_path / "tools" / "python"
    site = process.venv_command.__globals__["site_packages"](venv)
    for folder in (repo, site, python.parent):
        folder.mkdir(parents=True)
    python.touch()
    (tmp_path / "manifest.json").write_text(json.dumps({"repo": "oma-agent", "venv": "venv", "runtime": {"storePython": "tools/python"}}))
    monkeypatch.setattr(process, "project_root_str", lambda: str(repo))
    monkeypatch.setattr(process, "selected_venv", lambda _root: venv)
    command = process.project_command("-m", "a.module")
    assert (command[0], command[-3:]) == (str(python.resolve()), [str(site), "-m", "a.module"])
    python.unlink()
    assert process.project_command("-m", "a.module") == [sys.executable, "-m", "a.module"]


@pytest.fixture
def ready(monkeypatch, tmp_path):
    """An installation where all works, unless a test says otherwise."""
    said = {"model": None, "accepts": True, "composio": ({"url": "https://composio.example", "header": "x-api-key"}, "ak_made_up")}
    (tmp_path / "oma").mkdir()
    monkeypatch.setattr(sandbox_required, "desktop", lambda: False)
    monkeypatch.setattr(onboarding_ready, "_model_problem", lambda _home: said["model"])
    monkeypatch.setattr(server, "composio_credentials", lambda _root: said["composio"])
    monkeypatch.setattr(custom_mcp, "accepts", lambda *_args, **_options: said["accepts"])
    return tmp_path, said


def test_what_is_wrong_is_said_in_words_for_the_owner(ready):
    home, said = ready
    assert onboarding_ready.problem(home) is None
    said["accepts"] = False
    assert onboarding_ready.problem(home) == {
        "code": "composio", "message": "Composio didn’t accept the API key. Check the key, then try again."}
    said["model"] = "key"  # first what all the agents need
    assert onboarding_ready.problem(home)["code"] == "model"
    said.update(model=None, composio=(None, ""))
    assert onboarding_ready.problem(home) == {"code": "composio", "message": "Add your Composio API key, then try again."}


def test_without_an_answer_nothing_starts_and_no_key_is_blamed(ready):
    home, said = ready
    said["accepts"] = None
    silent = onboarding_ready.problem(home)
    assert (silent["code"], "Composio didn’t answer" in silent["message"]) == ("unchecked", True)
    said["model"] = "silent"
    assert onboarding_ready.problem(home)["code"] == "unchecked"
    said["accepts"] = False
    assert onboarding_ready.problem(home)["code"] == "composio", "a refused key before a silent model"
    with pytest.raises(WorkspaceError) as refused:
        said["accepts"] = True
        onboarding.start_onboarding(home, {"url": "https://example.com"})
    assert (refused.value.status, refused.value.code) == (422, "not_ready_unchecked")


def test_a_hosts_keys_are_not_the_owners_to_check(ready):
    home, said = ready
    (home / "oma" / "host-keys").touch()
    said["composio"] = (None, "")
    assert onboarding_ready.problem(home) is None, "a host may leave Composio out"
    said["model"] = "credit"
    assert "key" not in onboarding_ready.problem(home)["message"]


def test_the_desktop_app_needs_its_sandbox(ready, monkeypatch):
    home, said = ready
    monkeypatch.setattr(sandbox_required, "desktop", lambda: True)
    monkeypatch.delenv(ENV_RUNTIME, raising=False)
    assert onboarding_ready.problem(home)["code"] == "commands"
    said["accepts"] = False
    assert onboarding_ready.problem(home)["code"] == "composio", "a refused key is never hidden behind it"
    said["accepts"] = True
    monkeypatch.setenv(ENV_RUNTIME, str(home))
    assert onboarding_ready.problem(home) is None


def test_the_console_hears_which_key_was_refused(ready):
    home, said = ready
    said["accepts"], key = False, "a" * 64
    with server.WorkspaceHTTPServer(("127.0.0.1", 0), home / "oma", key) as listener:
        Thread(target=listener.serve_forever, daemon=True).start()
        with pytest.raises(HTTPError) as refused:
            urlopen(Request(f"http://127.0.0.1:{listener.server_port}/workspace/onboarding/start", b'{"url": "https://example.com"}',
                            {"Authorization": f"Bearer {key}", "Content-Type": "application/json"}))
        listener.shutdown()
    assert (refused.value.code, json.loads(refused.value.read())["code"]) == (422, "not_ready_composio")


def test_nothing_starts_while_a_key_is_refused_and_a_started_onboarding_goes_on(ready, monkeypatch):
    home, said = ready
    ran = []
    monkeypatch.setattr(onboarding, "_run", lambda _home, *args, **_options: ran.append(args) or {"state": "ready"})
    said["model"] = "key"
    with pytest.raises(WorkspaceError) as refused:
        onboarding.start_onboarding(home, {"url": "https://example.com"})
    assert (refused.value.status, refused.value.code, ran) == (422, "not_ready_model", [])
    monkeypatch.setattr(onboarding, "_state", lambda _home: {"url": "https://example.com/"})
    monkeypatch.setattr(server, "http_url", lambda _url: "https://example.com/")
    onboarding.start_onboarding(home, {"url": "https://example.com"})
    assert ran == [("start", "--url", "https://example.com/")]
