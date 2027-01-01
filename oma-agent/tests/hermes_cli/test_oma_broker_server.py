"""The broker's two listeners, with fakes for the parts that run commands."""

from base64 import b64encode
import http.client
import json
import os
from pathlib import Path
import shutil
import signal
import socket
import stat
import subprocess
import sys
import tempfile
import threading
import time
from types import SimpleNamespace

from hypothesis import given, strategies as st
import pytest

import hermes_cli.oma_broker as package
from hermes_cli.oma_broker import audit, http_common, local_socket, server
from hermes_cli.oma_broker.http_common import HttpError, parse_head
from hermes_cli.oma_broker.protocol import Exec, Exit, FilePart, Need, Output, Refused, WriteFile
from hermes_cli.oma_broker.server import Broker, BrokerError, parse_run
from tests.waiting import wait_until

RUN = {"program": "hermes", "argv": ["kanban", "list"], "cwd": "/work"}


class FakeProxy:
    alive = True

    def __init__(self):
        self.ended, self.sockets = [], []

    def serve(self, sockets, session_for_web_token, *, app_addresses):
        self.sockets, self.lookup = sockets, session_for_web_token
        return self

    def end_session(self, session_id):
        self.ended.append(session_id)

    def close(self):
        for sock in self.sockets:
            sock.close()


@pytest.fixture
def fake(monkeypatch):
    """Put a fake part in place of a module of the broker."""
    def put(name, **functions):
        module = SimpleNamespace(**functions)
        monkeypatch.setitem(sys.modules, f"{package.__name__}.{name}", module)
        monkeypatch.setattr(package, name, module, raising=False)
        return module
    return put


@pytest.fixture
def folder():
    # A Unix socket's path may have about 100 bytes, less than pytest's folders.
    path = Path(tempfile.mkdtemp(prefix="oma-b-", dir=None if local_socket.WINDOWS else "/tmp")).resolve()
    yield path
    shutil.rmtree(path, ignore_errors=True)


@pytest.fixture
def root(tmp_path, monkeypatch):
    home = tmp_path / ".oma" / "agent"
    home.mkdir(parents=True)
    monkeypatch.setenv("HERMES_HOME", str(home))
    monkeypatch.setattr(Path, "home", lambda: tmp_path)
    return home.resolve()


@pytest.fixture
def broker(folder, root, fake):
    proxy = FakeProxy()
    fake("webproxy", serve=proxy.serve)
    fake("table", run=lambda caller, request: iter([Output("stdout", b"hi\n"), Exit(0)]))
    # Windows has no Unix sockets, so there the gate has only its port.
    port = _free_port() if local_socket.WINDOWS else None
    broker = Broker(folder, root=root, gate_port=port)
    broker.start()
    broker.proxy, broker.port = proxy, port
    yield broker
    broker.stop()
    audit.configure(None)


def connect(path, port=None):
    """A connection to the socket at *path*, or on Windows to the gate's *port*."""
    if port and Path(path).parent.name == "gate":
        return SimpleNamespace(sock=socket.create_connection(("127.0.0.1", port), 20), headers={})
    return local_socket.Client(path, 20)


def client_of(way):
    client = http.client.HTTPConnection("localhost", timeout=20)
    client.sock = way.sock
    return client


def ask(path, method, target, value=None, headers=None, *, port=None):
    client = client_of(way := connect(path, port))
    try:
        client.request(method, target, None if value is None else json.dumps(value), {**way.headers, **(headers or {})})
        response = client.getresponse()
        return response.status, response.read()
    finally:
        client.close()


def control(broker, method, target, value=None):
    status, body = ask(broker.directory / "control.sock", method, target, value)
    return status, json.loads(body)


def new_pass(broker, kind="agent", turn="oma"):
    session = control(broker, "POST", "/v1/sessions", {"profile": "default", "chat_session_id": "c", "kind": kind})[1]
    made = control(broker, "POST", "/v1/passes", {"session": session["session"], "turn": turn})[1]
    return SimpleNamespace(session=session["session"], id=made["id"], token=made["pass"], web=session["web_token"])


def gate(broker, holder, target="/v1/run", value=RUN, method="POST"):
    return ask(broker.directory / "gate" / "broker.sock", method, target, value,
               {"Authorization": f"Bearer {getattr(holder, 'token', holder)}"}, port=broker.port)


def lines(body):
    return [json.loads(line) for line in body.splitlines()]


def raw(broker, data, *, path="gate/broker.sock"):
    """Send bytes as they are and read the whole answer."""
    with connect(broker.directory / path, broker.port).sock as sock:
        sock.sendall(data)
        answer = b""
        while piece := sock.recv(65536):
            answer += piece
        return answer


# ---------------------------------------------------------------------------- control socket

def test_a_session_from_opening_to_its_end(broker):
    assert control(broker, "GET", "/health") == (200, {"status": "ok"})
    status, opened = control(broker, "POST", "/v1/sessions", {"profile": "default", "chat_session_id": "c", "kind": "agent"})
    assert status == 200 and opened["role"] == "default" and opened["campaign_id"] is None
    assert opened["mounts"][0] == {"path": str(broker.store.root / "oma/agents/default/tmp"), "write": True}
    assert control(broker, "GET", "/v1/sessions")[1] == {"sessions": [opened["session"]]}
    made = control(broker, "POST", "/v1/passes", {"session": opened["session"], "turn": "owner", "task_id": None,
                                                  "subagent": False, "actor": "Ines (Telegram)"})[1]
    assert lines(gate(broker, made["pass"])[1]) == [{"stdout": b64encode(b"hi\n").decode()}, {"exit": 0}]
    assert control(broker, "DELETE", f"/v1/sessions/{opened['session']}") == (200, {"ended": True})
    assert control(broker, "DELETE", f"/v1/sessions/{opened['session']}") == (200, {"ended": False})
    assert gate(broker, made["pass"])[0] == 401
    assert broker.proxy.lookup(opened["web_token"]) is None and broker.proxy.ended == [opened["session"]]


def test_a_cards_session_may_write_only_that_cards_folder(broker, monkeypatch):
    asked = []
    monkeypatch.setattr("hermes_cli.oma_broker.sessions.mounts_for", lambda root, who, task_id=None: asked.append(task_id) or ())
    ask = {"profile": "default", "chat_session_id": "c", "kind": "agent"}
    assert [control(broker, "POST", "/v1/sessions", {**ask, **card})[0] for card in ({"task_id": "t_1"}, {"task_id": None}, {})] == [200] * 3
    assert asked == ["t_1", None, None]
    assert control(broker, "POST", "/v1/sessions", {**ask, "task_id": "../t"})[0] == 400


def test_a_pass_ends_with_its_command(broker):
    holder = new_pass(broker)
    assert control(broker, "DELETE", f"/v1/passes/{holder.id}") == (200, {"ended": True})
    assert gate(broker, holder)[0] == 401


@pytest.mark.parametrize(("method", "path", "value", "status"), [
    ("POST", "/v1/sessions", {"profile": "ghost", "chat_session_id": "c", "kind": "agent"}, 403),
    ("POST", "/v1/sessions", {"profile": "default", "chat_session_id": "c", "kind": "agent", "role": "maintenance"}, 400),
    ("POST", "/v1/sessions", {"profile": "default"}, 400),
    ("POST", "/v1/sessions", ["default"], 400),
    ("POST", "/v1/passes", {"session": "s0", "turn": "oma"}, 404),
    ("POST", "/v1/passes", {"session": {"a": 1}, "turn": "oma"}, 404),
    ("GET", "/v1/passes", None, 404),
    ("GET", "/v1/sessions/", None, 404),
    ("GET", "/health?x=1", None, 404),
    ("POST", "/v1/run", RUN, 404),
])
def test_control_refuses(broker, method, path, value, status):
    assert control(broker, method, path, value)[0] == status


def test_files_are_private(broker):
    modes = {name: stat.S_IMODE((broker.directory / name).lstat().st_mode)
             for name in ("", "gate", "control.sock", "gate/broker.sock", "gate/proxy.sock", "audit.jsonl")}
    assert modes == {"": 0o700, "gate": 0o700, "control.sock": 0o600, "gate/broker.sock": 0o600, "gate/proxy.sock": 0o600,
                     "audit.jsonl": 0o600}


def test_camofox_gets_the_web_proxy_with_a_token_of_its_own_and_nothing_else(folder, root, monkeypatch):
    from hermes_cli.oma_broker import webproxy

    browser, tokens = folder / "camofox", []
    monkeypatch.setattr(webproxy, "serve", (proxy := FakeProxy()).serve)
    for _ in range(2):
        broker = Broker(folder / "run", root=root, proxy_port=None, camofox=browser)
        broker.start()
        try:
            assert {path.name: stat.S_IMODE(path.lstat().st_mode) for path in browser.iterdir()} == {"access.json": 0o600, "proxy.sock": 0o600}
            access = json.loads((browser / "access.json").read_text())
            assert access["port"] is None and proxy.lookup(access["token"]) is webproxy.BROWSER
            assert proxy.lookup("0" * 64) is None and proxy.lookup(new_pass(broker).web).profile == "default"
            assert broker.store.caller(access["token"]) is None  # no pass: it opens nothing at the gate
            tokens.append(access["token"])
        finally:
            broker.stop()
            audit.configure(None)
        assert not list(browser.iterdir())
    assert tokens[0] != tokens[1]
    browser.chmod(0o755)
    with pytest.raises(BrokerError, match="0700"):
        Broker(folder / "run", root=root, camofox=browser).start()


def test_another_account_is_refused_on_the_control_socket(broker, monkeypatch):
    from hermes_cli import gateway_runtime_discovery

    monkeypatch.setattr(gateway_runtime_discovery, "socket_peer_uid", lambda sock: os.getuid() + 1)  # windows-footgun: ok — Unix sockets
    assert control(broker, "GET", "/v1/sessions")[0] == 403


def test_the_kernel_names_the_process_that_opened_a_session(broker):
    new_pass(broker)
    assert [entry.pid for entry in broker.store._sessions.values()] == [os.getpid()]


def test_approvals_are_reached_only_from_the_control_socket(broker, fake):
    decided = []

    def decide(approval, approved):
        if approval == "gone":
            raise KeyError(approval)
        if decided:
            raise Refused("This was already decided.")
        decided.append((approval, approved))
        return {"id": approval, "state": "done"}

    fake("approvals", pending=lambda: [{"id": "a1"}], decide=decide)
    assert control(broker, "GET", "/v1/approvals") == (200, {"approvals": [{"id": "a1"}]})
    assert control(broker, "POST", "/v1/approvals/a1", {"approve": "yes"})[0] == 400
    assert control(broker, "POST", "/v1/approvals/a1", {"approve": True}) == (200, {"id": "a1", "state": "done"})
    assert control(broker, "POST", "/v1/approvals/a1", {"approve": True})[0] == 409
    assert control(broker, "POST", "/v1/approvals/gone", {"approve": True})[0] == 404
    assert control(broker, "POST", "/v1/approvals/../x", {"approve": True})[0] == 404
    holder = new_pass(broker)
    for method, path in (("GET", "/v1/approvals"), ("POST", "/v1/approvals/a1"), ("POST", "/v1/passes"),
                         ("POST", "/v1/sessions"), ("GET", "/v1/sessions"), ("GET", "/health")):
        assert gate(broker, holder, path, {"approve": True}, method)[0] == 404
    assert decided == [("a1", True)]


# ---------------------------------------------------------------------------- who may use the gate

def test_only_a_live_pass_gets_in(broker):
    holder = new_pass(broker)
    good = f"Bearer {holder.token}"
    for value in ("", holder.token, f"Basic {holder.token}", f"Bearer {'0' * 64}", f"Bearer {holder.web}", f"Bearer  {holder.token}",
                  f"{good}, {good}", f"Bearer {holder.token.upper()}x", f"Bearer {holder.id}"):
        status, body = ask(broker.directory / "gate/broker.sock", "POST", "/v1/run", RUN, {"Authorization": value})
        assert status == 401 and "error" in json.loads(body)
    assert ask(broker.directory / "gate/broker.sock", "POST", "/v1/run", RUN)[0] == 401
    assert gate(broker, holder)[0] == 200


def test_an_unknown_address_isnt_told_to_someone_without_a_pass(broker):
    assert gate(broker, "0" * 64, "/v1/nothing")[0] == 401
    assert gate(broker, new_pass(broker), "/v1/nothing")[0] == 404


def test_a_big_body_is_not_read_without_a_pass(broker):
    head = b"POST /v1/run HTTP/1.1\r\nHost: x\r\nAuthorization: Bearer %b\r\nContent-Length: 200000000\r\n\r\n" % (b"0" * 64)
    assert raw(broker, head + b"x" * 1000).startswith(b"HTTP/1.1 401 ")


def test_a_collector_can_only_call_connectors(broker, fake):
    fake("connectors", call=lambda caller, body: {"ok": True, "result": [caller.session.web, json.loads(body)]})
    fake("camofox", handle=lambda *args: pytest.fail("reached"))
    holder = new_pass(broker, kind="collector")
    assert gate(broker, holder)[0] == 403
    assert gate(broker, holder, "/camofox/tabs", None, "GET")[0] == 403
    status, body = gate(broker, holder, "/v1/connector", {"server": "a"})
    assert (status, json.loads(body)) == (200, {"ok": True, "result": ["none", {"server": "a"}]})


# ---------------------------------------------------------------------------- strict parsing

HEAD = b"POST /v1/run HTTP/1.1\r\nHost: oma-gate:8080\r\n"


@pytest.mark.parametrize("head", [
    b"POST /v1/run HTTP/1.0\r\nHost: a", b"POST /v1/run HTTP/1.1\r\n", b"post /v1/run HTTP/1.1\r\nHost: a",
    b"POST  /v1/run HTTP/1.1\r\nHost: a", b"POST http://x/v1/run HTTP/1.1\r\nHost: a", b"POST * HTTP/1.1\r\nHost: a",
    b"POST /v1/run#x HTTP/1.1\r\nHost: a", b"POST /v1\\run HTTP/1.1\r\nHost: a", b"POST /v1/\xc3\xa9 HTTP/1.1\r\nHost: a",
    b"\r\nPOST /v1/run HTTP/1.1\r\nHost: a", HEAD + b"Content-Length: 1\r\nContent-Length: 1", HEAD + b"Host: b",
    HEAD + b"Content-Length: +1", HEAD + b"Content-Length: 1,1", HEAD + b"Content-Length: 0x1", HEAD + b"Content-Length: -1",
    HEAD + b"Content-Length: 01", HEAD + b"Content-Length: ", HEAD + b"Transfer-Encoding: chunked",
    HEAD + b"transfer-encoding: identity\r\nContent-Length: 1", HEAD + b"Content-Length : 1", HEAD + b" folded: 1",
    HEAD + b"A: 1\r\n folded", HEAD + b"A: 1\nContent-Length: 5", HEAD + b"A: 1\rB: 2", HEAD + b"A: \x00",
    HEAD + b"no colon", HEAD + b": empty", HEAD + b"Authorization: Bearer a\r\nauthorization: Bearer b",
    HEAD + b"\r\n".join(b"H%d: 1" % number for number in range(80)),
])
def test_an_ambiguous_head_is_refused(head):
    with pytest.raises(HttpError) as refused:
        parse_head(head)
    assert 400 <= refused.value.status < 500


@given(st.binary(max_size=200))
def test_parsing_never_fails_in_another_way(data):
    try:
        head = parse_head(HEAD + data)
    except HttpError:
        return
    assert head.method == "POST" and head.path == "/v1/run" and head.headers["host"] == "oma-gate:8080"


def test_nothing_may_follow_the_request(broker):
    holder = new_pass(broker)
    body = json.dumps(RUN).encode()
    head = HEAD + b"Authorization: Bearer %b\r\nContent-Length: %d\r\n\r\n" % (holder.token.encode(), len(body))
    answer = raw(broker, head + body + b"POST /v1/run HTTP/1.1\r\n")
    assert answer.startswith(b"HTTP/1.1 400 ") and answer.count(b"HTTP/1.1") == 1
    assert raw(broker, head + body).startswith(b"HTTP/1.1 200 ")


def test_a_slow_or_huge_head_is_cut(broker, monkeypatch):
    monkeypatch.setattr(http_common, "HEAD_SECONDS", 0.2)
    assert raw(broker, HEAD).startswith(b"HTTP/1.1 408 ")
    assert raw(broker, HEAD + b"A: " + b"x" * 40_000).startswith(b"HTTP/1.1 431 ")


def test_curl_may_wait_before_it_sends_a_body(broker):
    holder = new_pass(broker)
    body = json.dumps(RUN).encode()
    with connect(broker.directory / "gate/broker.sock", broker.port).sock as sock:
        sock.sendall(HEAD + b"Authorization: Bearer %b\r\nExpect: 100-continue\r\nContent-Length: %d\r\n\r\n"
                     % (holder.token.encode(), len(body)))
        assert sock.recv(100) == b"HTTP/1.1 100 Continue\r\n\r\n"
        sock.sendall(body)
        assert sock.recv(100).startswith(b"HTTP/1.1 200 ")


def test_idle_connections_cannot_keep_others_out(broker, monkeypatch):
    monkeypatch.setattr(server, "WAITING", 3)
    idle = []
    for _ in range(10):
        idle.append(connect(broker.directory / "gate/broker.sock", broker.port).sock)
    assert gate(broker, new_pass(broker))[0] == 200
    for sock in idle:
        sock.close()


# ---------------------------------------------------------------------------- the command

def test_the_command_arrives_as_sent():
    request = parse_run(json.dumps({**RUN, "argv": ["a", "", "\udcff", "é"], "stdin_b64": "aGk=", "files": {
        "a.md": {"b64": "aGk="}, "../b": {"missing": True}, "dir": {"entries": {"x/y": ""}}}}).encode())
    assert request.argv == ("a", "", "\udcff", "é") and request.stdin == b"hi" and request.cwd == "/work"
    assert request.files == {"a.md": FilePart(data=b"hi"), "../b": FilePart(missing=True), "dir": FilePart(entries={"x/y": b""})}


@pytest.mark.parametrize("change", [
    {"program": "bash"}, {"program": ["hermes"]}, {"argv": "kanban list"}, {"argv": [1]}, {"argv": ["a\0b"]}, {"argv": ["\ud800"]},
    {"argv": ["x"] * 1001}, {"argv": ["x" * 600_000] * 2}, {"cwd": "work"}, {"cwd": ""}, {"cwd": None}, {"cwd": "/a\0"},
    {"cwd": "/" + "x" * 5000}, {"stdin_b64": "%%"}, {"stdin_b64": "aGk"}, {"stdin_b64": 5}, {"files": []}, {"files": {"a": "text"}},
    {"files": {"a": {}}}, {"files": {"a": {"missing": False}}}, {"files": {"a": {"b64": "", "missing": True}}},
    {"files": {"a": {"b64": None}}}, {"files": {"a\0": {"b64": ""}}}, {"files": {"a": {"entries": {"../x": ""}}}},
    {"files": {"a": {"entries": {"/x": ""}}}}, {"files": {"a": {"entries": {"x//y": ""}}}}, {"files": {"a": {"entries": {"": ""}}}},
    {"files": {"a": {"entries": []}}}, {"profile": "default"}, {"turn": "owner"},
])
def test_an_odd_command_is_refused(change):
    with pytest.raises(HttpError) as refused:
        parse_run(json.dumps({**RUN, **change}).encode())
    assert refused.value.status in (400, 413)


@pytest.mark.parametrize("body", [
    b"", b"[]", b"null", b"{", b'{"program":"oma","program":"hermes","argv":[],"cwd":"/"}', b"\xff", b'{"argv":[]}',
    b'{"program":"oma","argv":[],"cwd":"/","files":NaN}', b"[" * 100_000, b'\xef\xbb\xbf{}'])
def test_a_body_that_isnt_one_plain_object_is_refused(body):
    with pytest.raises(HttpError):
        parse_run(body)


def test_every_kind_of_answer(broker, fake):
    holder, big = new_pass(broker), os.urandom(200_000)
    answers = {
        "out": [Output("stdout", big), Output("stderr", b"\xff"), Output("stdout", b""), WriteFile("a b", b"x", 0o755), Exit(3)],
        "need": [Need(("a", "b")), Exit(9)],
        "exec": [Exec(("tool",), {"PASSWORD": "s"}, ("s",))],
        "none": [Output("stdout", b"x")],
    }
    fake("table", run=lambda caller, request: iter(answers[request.argv[0]]))
    got = {name: lines(gate(broker, holder, value={**RUN, "argv": [name]})[1]) for name in answers}
    from base64 import b64decode
    assert b"".join(b64decode(line["stdout"]) for line in got["out"] if "stdout" in line) == big
    assert got["out"][-3:] == [{"stderr": "/w=="}, {"write": {"path": "a b", "b64": "eA==", "mode": 0o755}}, {"exit": 3}]
    assert got["need"] == [{"need": ["a", "b"]}]
    assert got["exec"] == [{"exec": {"argv": ["tool"], "env": {"PASSWORD": "s"}, "mask": ["s"]}}]
    assert got["none"][-1] == {"exit": 70}


def test_a_refusal_is_an_answer_and_a_fault_says_nothing(broker, fake):
    def run(caller, request):
        yield Output("stdout", b"")
        raise Refused("Not yours.", 2) if request.argv == ("no",) else RuntimeError("the key is hunter2")

    fake("table", run=run)
    holder = new_pass(broker)
    assert lines(gate(broker, holder, value={**RUN, "argv": ["no"]})[1]) == [
        {"stderr": b64encode(b"Not yours.\n").decode()}, {"exit": 2}]
    status, body = gate(broker, holder)
    assert status == 200 and lines(body)[-1] == {"exit": 70} and b64encode(b"hunter2")[:8] not in body


def test_output_arrives_while_the_command_runs(broker, fake):
    go = threading.Event()

    def run(caller, request):
        yield Output("stdout", b"first")
        go.wait(20)
        yield Exit(0)

    fake("table", run=run)
    client = _start(broker, new_pass(broker))
    response = client.getresponse()
    assert json.loads(response.readline()) == {"stdout": b64encode(b"first").decode()}
    go.set()
    assert json.loads(response.readline()) == {"exit": 0}
    client.close()


def test_too_much_output_ends_the_command(broker, fake, monkeypatch):
    monkeypatch.setattr(server, "MAX_OUTPUT", 1000)
    closed = threading.Event()

    def run(caller, request):
        try:
            while True:
                yield Output("stdout", b"x" * 400)
        finally:
            closed.set()

    fake("table", run=run)
    assert lines(gate(broker, new_pass(broker))[1])[-1] == {"exit": 1}
    assert closed.wait(20)


@pytest.fixture
def endless(fake):
    """A command that runs until its generator is closed."""
    state = SimpleNamespace(started=threading.Semaphore(0), closed=threading.Semaphore(0))

    def run(caller, request):
        state.started.release()
        try:
            while True:
                threading.Event().wait(0.02)
                yield Output("stdout", b"")
        finally:
            state.closed.release()

    fake("table", run=run)
    return state


def _start(broker, holder):
    client = client_of(connect(broker.directory / "gate/broker.sock", broker.port))
    client.request("POST", "/v1/run", json.dumps(RUN), {"Authorization": f"Bearer {holder.token}"})
    return client


def test_a_caller_that_leaves_stops_its_command(broker, endless):
    client = _start(broker, new_pass(broker))
    assert endless.started.acquire(timeout=20)
    client.close()
    assert endless.closed.acquire(timeout=20)
    assert wait_until(lambda: not broker._running and not broker._requests)


@pytest.mark.parametrize("end", ["pass", "session"])
def test_a_command_stops_when_its_pass_or_session_ends(broker, endless, end):
    holder, other = new_pass(broker), new_pass(broker)
    client, stays = _start(broker, holder), _start(broker, other)
    assert endless.started.acquire(timeout=20) and endless.started.acquire(timeout=20)
    control(broker, "DELETE", f"/v1/passes/{holder.id}" if end == "pass" else f"/v1/sessions/{holder.session}")
    assert endless.closed.acquire(timeout=20)
    assert lines(client.getresponse().read())[-1] == {"exit": 130}
    assert [running.caller.pass_id for running in broker._running] == [other.id]
    client.close(), stays.close()


def test_a_command_has_a_last_time_limit(broker, endless, monkeypatch):
    monkeypatch.setattr(server, "RUN_SECONDS", 0.1)
    assert lines(gate(broker, new_pass(broker))[1])[-1] == {"exit": 124}


def test_one_session_cannot_use_every_place(broker, endless, monkeypatch):
    monkeypatch.setattr(server, "SESSION_REQUESTS", 2)
    holder, other = new_pass(broker), new_pass(broker)
    clients = [_start(broker, holder), _start(broker, holder)]
    assert endless.started.acquire(timeout=20) and endless.started.acquire(timeout=20)
    assert gate(broker, holder)[0] == 429
    clients.append(_start(broker, other))
    assert endless.started.acquire(timeout=20)
    for client in clients:
        client.close()


def test_large_requests_share_a_memory_limit(broker, monkeypatch):
    monkeypatch.setattr(server, "SMALL", 10)
    monkeypatch.setattr(server, "MAX_REQUEST", 1000)
    monkeypatch.setattr(server, "MEMORY", 1500)
    with broker._memory("s1", 900):
        with pytest.raises(HttpError), broker._memory("s1", 200):
            pass
        with pytest.raises(HttpError), broker._memory("s2", 900):
            pass
        with broker._memory("s2", 500), broker._memory("s1", 5):
            pass
    assert not broker._held
    assert gate(broker, new_pass(broker), value={**RUN, "argv": ["x" * 2000]})[0] == 413


# ---------------------------------------------------------------------------- Camofox

def test_camofox_gets_the_path_and_body_but_not_the_pass(broker, fake):
    seen = []

    def handle(caller, method, path, headers, body):
        seen.append((caller.session.profile, method, path, headers, body))
        return 201, {"Content-Type": "image/png", "Connection": "keep-alive", "Transfer-Encoding": "x"}, iter([b"ab", b"", b"c"])

    fake("camofox", handle=handle)
    holder = new_pass(broker)
    assert gate(broker, holder, "/camofox/tabs/a%20b/open?userId=x", {"url": "https://a"}) == (201, b"abc")
    (profile, method, path, headers, body), = seen
    assert (profile, method, path, json.loads(body)) == ("default", "POST", "/tabs/a%20b/open?userId=x", {"url": "https://a"})
    assert holder.token not in repr(headers) and "authorization" not in headers


@pytest.mark.parametrize("path", ["/camofox/../v1/run", "/camofox/tabs/%2e%2e/x", "/camofox/a%2fb", "/camofox/a%5cb",
                                  "/camofox//x", "/camofox/a%00", "/camofox/a%0d%0aX:1", "/camofox/./x"])
def test_a_path_with_two_readings_never_reaches_camofox(broker, fake, path):
    fake("camofox", handle=lambda *args: pytest.fail("reached"))
    assert gate(broker, new_pass(broker), path, None, "GET")[0] == 400


def test_an_answer_cannot_add_headers(broker, fake):
    fake("camofox", handle=lambda *args: (200, {"X-A": "1\r\nSet-Cookie: a=b"}, iter([b""])))
    assert gate(broker, new_pass(broker), "/camofox/tabs", None, "GET")[0] == 502


def test_a_cut_answer_is_noticed(broker, fake):
    def pieces():
        yield b"half"
        raise RuntimeError

    fake("camofox", handle=lambda *args: (200, {}, pieces()))
    with pytest.raises(http.client.IncompleteRead):
        gate(broker, new_pass(broker), "/camofox/tabs", None, "GET")


# ---------------------------------------------------------------------------- audit

def test_the_log_has_no_pass_and_isnt_flooded(broker):
    holder = new_pass(broker)
    for _ in range(20):
        gate(broker, "f" * 64)
    gate(broker, holder)
    text = (broker.directory / "audit.jsonl").read_text(encoding="utf-8-sig")
    assert holder.token not in text and holder.web not in text and "f" * 64 not in text
    assert text.count("pass refused") == 1 and holder.session in text


# ---------------------------------------------------------------------------- start and stop

def test_one_broker_per_folder_and_a_clean_stop(broker, root):
    with pytest.raises(BrokerError):
        Broker(broker.directory, root=root).start()
    assert control(broker, "GET", "/health")[0] == 200  # the first one still works
    broker.stop()
    broker.stop()
    assert not [path for path in broker.directory.rglob("*") if stat.S_ISSOCK(path.lstat().st_mode)]


def test_stopping_ends_running_commands(broker, endless):
    client = _start(broker, new_pass(broker))
    assert endless.started.acquire(timeout=20)
    broker.stop()
    assert endless.closed.acquire(timeout=20) and broker.store.ids() == []
    client.close()


@pytest.mark.parametrize("prepare", [
    lambda path: path.chmod(0o755),
    lambda path: (path / "gate").symlink_to("/tmp"),
    lambda path: (path / "gate").write_text("", encoding="utf-8"),
    lambda path: (path / "control.sock").write_text("a file", encoding="utf-8"),
])
def test_an_unsafe_folder_is_refused(folder, root, fake, prepare):
    fake("webproxy", serve=FakeProxy().serve)
    prepare(folder)
    with pytest.raises(BrokerError):
        Broker(folder, root=root).start()
    audit.configure(None)


def test_a_path_too_long_for_a_socket_says_so(tmp_path, root, fake):
    deep = tmp_path / ("x" * 100)
    deep.mkdir(mode=0o700)
    with pytest.raises(BrokerError, match="too long"):
        Broker(deep, root=root).start()
    audit.configure(None)


@pytest.mark.parametrize("value", ["80", "0", "70000", "x", "-1", "8080 1"])
def test_a_port_must_be_a_port(value):
    with pytest.raises(BrokerError):
        server._port({"P": value}, "P")
    assert server._port({}, "P") is None and server._port({"P": "8080"}, "P") == 8080


def _free_port():
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        return sock.getsockname()[1]


def test_the_real_process_serves_and_stops(folder, root):
    """As the supervisor starts it, with the loopback port, after a broker that was killed left its sockets."""
    (folder / "gate").mkdir(mode=0o700)
    for name in ("control.sock", "gate/broker.sock"):
        with socket.socket(socket.AF_UNIX) as sock:
            sock.bind(str(folder / name))
    port = _free_port()
    code = ("import sys, types; import hermes_cli.oma_broker as p; m = types.ModuleType('w');"
            "m.serve = lambda sockets, lookup, *, app_addresses: types.SimpleNamespace(alive=True, close=lambda: None,"
            " end_session=print); sys.modules[p.__name__ + '.webproxy'] = p.webproxy = m;"
            "from hermes_cli.oma_broker.__main__ import main; sys.exit(main(['serve']))")
    env = {**os.environ, "OMA_BROKER_DIR": str(folder), "OMA_BROKER_GATE_PORT": str(port), "HERMES_HOME": str(root)}
    process = subprocess.Popen([sys.executable, "-c", code], env=env)
    broker = SimpleNamespace(directory=folder)
    try:
        def ready():
            try:
                return control(broker, "GET", "/health")[0] == 200
            except OSError:
                return False

        assert wait_until(ready, timeout=60)
        holder = new_pass(broker)
        client = http.client.HTTPConnection("127.0.0.1", port, timeout=60)
        client.request("GET", "/v1/nothing", headers={"Authorization": f"Bearer {holder.token}"})
        assert client.getresponse().status == 404
        client.close()
        process.send_signal(signal.SIGTERM)
        assert process.wait(30) == 0
        assert not (folder / "control.sock").exists()
    finally:
        process.kill()
        process.wait()


def test_starting_without_a_folder_says_why():
    env = {name: value for name, value in os.environ.items() if name != "OMA_BROKER_DIR"}
    done = subprocess.run([sys.executable, "-m", "hermes_cli.oma_broker", "serve"], env=env, capture_output=True,
                          timeout=120, check=False)
    assert done.returncode == 78 and b"OMA_BROKER_DIR" in done.stderr
