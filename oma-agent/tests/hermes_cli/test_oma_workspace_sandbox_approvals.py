"""The owner's side of sandbox approvals: the Workspace API, down to the broker's real control socket."""

import json
from pathlib import Path
import shutil
import sys
import tempfile
from threading import Thread
from types import SimpleNamespace
from urllib.error import HTTPError
from urllib.request import Request, urlopen

import pytest

import hermes_cli.oma_broker as package
from hermes_cli.oma_broker import approvals, audit
from hermes_cli.oma_broker.protocol import Exit, Output, Refused, Rule
from hermes_cli.oma_broker.server import Broker
from hermes_cli.oma_workspace import sandbox_approvals, server

KEY = "a" * 64
PATH = sandbox_approvals.PATH


@pytest.fixture
def home(tmp_path, monkeypatch):
    home = tmp_path / ".oma" / "agent"
    home.mkdir(parents=True)
    monkeypatch.setenv("HERMES_HOME", str(home))
    monkeypatch.delenv("OMA_BROKER_DIR", raising=False)
    return home.resolve()


@pytest.fixture
def workspace(home):
    with server.WorkspaceHTTPServer(("127.0.0.1", 0), home / "oma", KEY) as http:
        Thread(target=http.serve_forever, daemon=True).start()
        yield f"http://127.0.0.1:{http.server_address[1]}"
        http.shutdown()


@pytest.fixture
def broker(home, monkeypatch):
    """The real broker, with a web proxy that does nothing."""
    # A Unix socket's path may have about 100 bytes, less than pytest's folders.
    folder = Path(tempfile.mkdtemp(prefix="oma-a-", dir="/tmp")).resolve()
    monkeypatch.setenv("OMA_BROKER_DIR", str(folder))
    proxy = SimpleNamespace(serve=lambda *_, **__: SimpleNamespace(alive=True, close=lambda: None))
    monkeypatch.setitem(sys.modules, f"{package.__name__}.webproxy", proxy)
    monkeypatch.setattr(package, "webproxy", proxy, raising=False)
    broker = Broker(folder, root=home)
    broker.start()
    yield broker
    broker.stop()
    audit.configure(None)
    shutil.rmtree(folder, ignore_errors=True)


@pytest.fixture
def asked(broker, monkeypatch):
    """One request that waits, asked with a real pass."""
    from hermes_cli.oma_broker import table
    from hermes_cli.oma_broker.protocol import Request as Sent

    def handler(caller, request):
        yield Output("stdout", b"deleted")
        yield Exit(0)

    rule = Rule("hermes", ("x", "delete"), handler, table.everyone, positionals=1, approval=True, help="Delete")
    monkeypatch.setattr(table, "all_rules", lambda: (rule,))
    monkeypatch.setattr(table, "_summaries", dict)
    opened = broker.store.open("default", "chat")
    caller = broker.store.caller(broker.store.add_pass(opened.session.id, "owner")[0])
    assert list(table.run(caller, Sent("hermes", ("x", "delete", "spring"), "/work")))[-1] == Exit(75)
    return approvals.pending()[0]["id"]


def call(url, method="GET", value=None, *, key=KEY, kind="application/json"):
    headers = {"Content-Type": kind} | ({"Authorization": f"Bearer {key}"} if key else {})
    data = None if value is None else value if isinstance(value, bytes) else json.dumps(value).encode()
    try:
        with urlopen(Request(url, data, headers, method=method), timeout=30) as response:
            return response.status, json.load(response)
    except HTTPError as error:
        return error.code, json.load(error)


def test_without_the_sandbox_nothing_waits(workspace):
    assert call(workspace + PATH) == (200, {"approvals": []})
    assert call(f"{workspace}{PATH}/a1", "POST", {"approve": True})[0] == 404


def test_the_owner_sees_a_request_and_says_yes_once(workspace, asked):
    status, answer = call(workspace + PATH)
    assert status == 200 and [(item["id"], item["state"]) for item in answer["approvals"]] == [(asked, "pending")]
    assert set(answer["approvals"][0]) == {"id", "agent", "campaign_id", "target", "action", "summary", "details",
                                           "irreversible", "created_at", "expires_at", "state", "result"}
    status, decided = call(f"{workspace}{PATH}/{asked}", "POST", {"approve": True})
    assert (status, decided["state"], decided["result"]) == (200, "done", "deleted")
    status, again = call(f"{workspace}{PATH}/{asked}", "POST", {"approve": True})
    assert status == 409 and "approved" in again["message"]
    assert call(f"{workspace}{PATH}/a0", "POST", {"approve": False})[0] == 404


@pytest.mark.parametrize("value", [{}, {"approve": 1}, {"approve": "true"}, {"approve": True, "id": "x"}, [True], b"{", b"[" * 900])
def test_anything_but_a_clear_answer_changes_nothing(workspace, asked, value):
    assert call(f"{workspace}{PATH}/{asked}", "POST", value)[0] in (400, 422)
    assert approvals.pending()[0]["state"] == "pending"


def test_other_methods_types_and_addresses_are_refused(workspace, asked):
    one = f"{workspace}{PATH}/{asked}"
    assert call(one, "POST", {"approve": True}, kind="text/plain")[0] == 415
    assert call(one)[0] == 405 and call(workspace + PATH, "POST", {"approve": True})[0] == 405
    for path in (f"{one}?approve=true", f"{one}/", f"{workspace}{PATH}/../x", f"{one}%2f"):
        assert call(path, "POST", {"approve": True})[0] == 404
    assert approvals.pending()[0]["state"] == "pending"


@pytest.mark.parametrize("key", [None, "b" * 64, KEY.upper(), KEY[:-1]])
def test_only_the_workspace_key_gets_in(workspace, asked, key):
    """An agent's OMA_MCP_KEY has the same form as the second one. It opens /mcp/managed/..., never this."""
    assert call(workspace + PATH, key=key)[0] == 401
    assert call(f"{workspace}{PATH}/{asked}", "POST", {"approve": True}, key=key)[0] == 401
    assert approvals.pending()[0]["state"] == "pending"


def test_a_session_cant_reach_it_through_the_gate(broker, asked):
    from tests.hermes_cli.test_oma_broker_server import ask, new_pass

    holder = new_pass(broker, turn="owner")
    for method, path in (("GET", "/v1/approvals"), ("POST", f"/v1/approvals/{asked}"), ("POST", f"{PATH}/{asked}")):
        status, _ = ask(broker.directory / "gate/broker.sock", method, path, {"approve": True},
                        {"Authorization": f"Bearer {holder.token}"})
        assert status == 404
    assert approvals.pending()[0]["state"] == "pending"


def test_a_stopped_or_broken_broker_is_said_plainly(workspace, broker, asked, monkeypatch):
    def broken(*_):
        raise RuntimeError("secret detail")

    monkeypatch.setattr(approvals, "decide", broken)
    status, answer = call(f"{workspace}{PATH}/{asked}", "POST", {"approve": True})
    assert status == 503 and "secret detail" not in answer["message"]
    broker.stop()
    for method, path, value in (("GET", PATH, None), ("POST", f"{PATH}/{asked}", {"approve": True})):
        status, answer = call(workspace + path, method, value)
        assert status == 503 and "isn't running" in answer["message"]


def test_the_brokers_refusal_reaches_the_owner(workspace, asked, monkeypatch):
    def refuse(*_):
        raise Refused("This was refused.")

    monkeypatch.setattr(approvals, "decide", refuse)
    assert call(f"{workspace}{PATH}/{asked}", "POST", {"approve": True}) == (409, {"message": "This was refused."})
