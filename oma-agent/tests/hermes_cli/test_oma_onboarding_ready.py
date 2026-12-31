"""Onboarding starts only when its agents can work: they run commands, the model answers and Composio takes the key."""

from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
from threading import Thread
from urllib.error import HTTPError
from urllib.request import Request, urlopen

import pytest

from hermes_cli.config import atomic_config_write
from hermes_cli.oma_broker.protocol import ENV_RUNTIME
from hermes_cli.oma_workspace import custom_mcp, onboarding, onboarding_ready, server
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

        def do_POST(self):
            seen.append(json.loads(self.rfile.read(int(self.headers["Content-Length"]))))
            body = json.dumps(self.answer[1]).encode()
            self.send_response(self.answer[0])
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


@pytest.mark.parametrize(("answer", "problem"), [
    ((200, COMPLETION), None),
    (error(401, "Incorrect API key provided", "invalid_api_key"), "key"),
    (error(402, "Insufficient credits"), "credit"),
    (error(404, "The model `m` does not exist", "model_not_found"), "model"),
    # The key may well work: the provider only can't answer now.
    (error(429, "Rate limit reached", "rate_limit_exceeded"), None),
    (error(503, "Overloaded"), None),
])
def test_only_a_clear_no_from_the_model_counts(provider, monkeypatch, tmp_path, answer, problem):
    home = tmp_path / "home"
    home.mkdir()
    monkeypatch.setenv("HERMES_HOME", str(home))
    atomic_config_write(home / "config.yaml", {"model": {
        "provider": "custom", "default": "m", "api_key": "sk-made-up-for-a-test", "base_url": provider.url + "/v1"}})
    provider.answer = answer
    assert onboarding_ready.ask_model() == problem
    assert provider.seen[0]["model"] == "m"


@pytest.mark.parametrize(("status", "refused"), [(200, False), (401, True), (403, True), (500, False)])
def test_composio_refuses_a_key_it_does_not_know(provider, status, refused):
    provider.answer = (status, {})
    assert custom_mcp.refuses(provider.url, {"x-api-key": "ak_made_up"}, seconds=5) is refused


def test_nobody_there_is_not_a_no():
    assert custom_mcp.refuses("http://127.0.0.1:9", {}, seconds=1) is False


@pytest.fixture
def ready(monkeypatch, tmp_path):
    """An installation where all works, unless a test says otherwise."""
    said = {"model": None, "refuses": False, "composio": ({"url": "https://composio.example", "header": "x-api-key"}, "ak_made_up")}
    (tmp_path / "oma").mkdir()
    monkeypatch.setattr(sandbox_required, "desktop", lambda: False)
    monkeypatch.setattr(onboarding_ready, "_model_problem", lambda _home: said["model"])
    monkeypatch.setattr(server, "composio_credentials", lambda _root: said["composio"])
    monkeypatch.setattr(custom_mcp, "refuses", lambda *_args, **_options: said["refuses"])
    return tmp_path, said


def test_what_is_wrong_is_said_in_words_for_the_owner(ready):
    home, said = ready
    assert onboarding_ready.problem(home) is None
    said["refuses"] = True
    assert onboarding_ready.problem(home) == {
        "code": "composio", "message": "Composio didn’t accept the API key. Check the key, then try again."}
    said["model"] = "key"  # first what all the agents need
    assert onboarding_ready.problem(home)["code"] == "model"
    said.update(model=None, composio=(None, ""))
    assert onboarding_ready.problem(home) == {"code": "composio", "message": "Add your Composio API key, then try again."}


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
    said["refuses"] = True
    assert onboarding_ready.problem(home)["code"] == "composio", "a refused key is never hidden behind it"
    said["refuses"] = False
    monkeypatch.setenv(ENV_RUNTIME, str(home))
    assert onboarding_ready.problem(home) is None


def test_the_console_hears_which_key_was_refused(ready):
    home, said = ready
    said["refuses"], key = True, "a" * 64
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
