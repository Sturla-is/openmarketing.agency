"""Camofox through the broker: a session's scripts use their own agent's browser, and only public pages come back."""

from base64 import b64encode
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from ipaddress import ip_address
import json
from pathlib import Path
import runpy
import socket
import sys
from threading import Thread
from types import SimpleNamespace
from urllib.parse import parse_qs, urlsplit

import pytest
import requests

from hermes_cli.oma_broker import camofox
from hermes_cli.oma_broker.protocol import Caller, Session
from hermes_cli.oma_broker.server import Broker
from tests.hermes_cli.test_oma_broker_server import FakeProxy, fake, folder, new_pass

KEY = "real-camofox-key-3f9c"
MINE, THEIRS = "oma-spring__publisher", "oma-spring__writer"
PUBLIC = "93.184.216.34"
NAMES = {"shop.example": [PUBLIC], "xn--mnchen-3ya.example": [PUBLIC], "inside.example": ["10.0.0.5"],
         "both.example": [PUBLIC, "127.0.0.1"], "six.example": ["fd00::1"], "nat.example": ["64:ff9b::a9fe:a9fe"]}
SCRIPTS = Path(camofox.__file__).resolve().parents[2] / "oma-bundle/skills/oma"


class FakeCamofox(ThreadingHTTPServer):
    """Tabs per user, as in Camofox 1.19. ``leads`` says where an address redirects to."""

    daemon_threads = True

    def __init__(self):
        super().__init__(("127.0.0.1", 0), _Handler)
        self.tabs, self.leads, self.seen, self.answers = {}, {}, [], {}

    @property
    def url(self):
        return f"http://127.0.0.1:{self.server_address[1]}"

    def add(self, user, url="https://shop.example/", group="g"):
        tab = f"tab-{len(self.tabs) + 1}"
        self.tabs[tab] = {"user": user, "group": group, "url": url}
        return tab

    def asked(self, *but):
        """What reached Camofox, without the broker's own looks at a tab's address."""
        return [entry for entry in self.seen if not entry.path.endswith(("/stats", *but))]


class _Handler(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def _send(self, status, value, kind="application/json; charset=utf-8"):
        data = value if isinstance(value, bytes) else json.dumps(value).encode()
        self.send_response(status)
        self.send_header("Content-Type", kind)
        self.send_header("Content-Length", str(len(data)))
        self.send_header("X-Internal", KEY)
        self.end_headers()
        self.wfile.write(data)

    def _answer(self):
        fox, parts = self.server, urlsplit(self.path)
        query = {name: values[-1] for name, values in parse_qs(parts.query).items()}
        body = json.loads(self.rfile.read(int(self.headers.get("Content-Length") or 0)) or b"{}")
        fox.seen.append(SimpleNamespace(method=self.command, path=parts.path, query=query, body=body, headers=dict(self.headers)))
        words = parts.path.strip("/").split("/")
        if words == ["health"]:
            return self._send(200, {"ok": True, "memory": {"rssMb": 1}})
        if self.headers.get("Authorization") != f"Bearer {KEY}":
            return self._send(401, {"error": "Unauthorized"})
        user = query.get("userId") if self.command == "GET" else query.get("userId") or body.get("userId")
        if words == ["tabs"] and self.command == "GET":
            return self._send(200, {"running": True, "tabs": [
                {"tabId": tab, "url": it["url"], "title": f"title of {it['url']}", "listItemId": it["group"]}
                for tab, it in fox.tabs.items() if it["user"] == user]})
        if words == ["tabs"]:
            url = body.get("url", "about:blank")
            tab = fox.add(body["userId"], fox.leads.get(url, url), body["sessionKey"])
            return self._send(200, {"tabId": tab, "url": fox.tabs[tab]["url"]})
        if words[:2] == ["tabs", "group"]:
            for tab in [tab for tab, it in fox.tabs.items() if (it["user"], it["group"]) == (user, words[2])]:
                del fox.tabs[tab]
            return self._send(200, {"ok": True})
        tab = fox.tabs.get(words[1])
        if tab is None or tab["user"] != user:
            return self._send(200 if self.command == "DELETE" else 404, {"error": "Tab not found"})
        if self.command == "DELETE":
            del fox.tabs[words[1]]
            return self._send(200, {"ok": True})
        if words[2] == "stats":
            return self._send(200, {"tabId": words[1], "url": tab["url"]})
        if words[2] == "navigate" and body.get("url"):
            tab["url"] = fox.leads.get(body["url"], body["url"])
        if words[2] == "evaluate" and body["expression"].startswith("go "):
            tab["url"] = body["expression"][3:]
        if words[2] in fox.answers:
            return self._send(*fox.answers[words[2]])
        return self._send(200, {"ok": True, "result": f"content of {tab['url']}"})

    do_GET = do_POST = do_DELETE = _answer


@pytest.fixture
def fox():
    server = FakeCamofox()
    thread = Thread(target=server.serve_forever, kwargs={"poll_interval": 0.02}, daemon=True)
    thread.start()
    yield server
    server.shutdown()
    server.server_close()
    thread.join()


@pytest.fixture(autouse=True)
def names(monkeypatch):
    monkeypatch.setattr(camofox, "_lookup", lambda host, port: [ip_address(text) for text in NAMES.get(host, [])])
    monkeypatch.setattr(camofox, "_checked", {})


@pytest.fixture
def home(tmp_path, fox):
    for role in ("publisher", "writer"):
        folder = tmp_path / "profiles" / f"spring__{role}"
        folder.mkdir(parents=True)
        (folder / "config.yaml").write_text(f"browser:\n  camofox:\n    user_id: oma-spring__{role}\n")
        (folder / ".env").write_text(f"CAMOFOX_URL={fox.url}\nCAMOFOX_API_KEY={KEY}\n")
    return tmp_path


def who(home, role="publisher", **session):
    name = f"spring__{role}"
    return Caller(Session("s1", name, home / "profiles" / name, "campaign", "spring", role, "c", **session), "task", "p1")


def ask(caller, method, path, value=None):
    status, headers, pieces = camofox.handle(caller, method, path, {}, b"" if value is None else json.dumps(value).encode())
    data = b"".join(pieces)
    assert KEY.encode() not in data and KEY not in str(headers)
    return SimpleNamespace(status=status, headers=headers, data=data,
                           value=json.loads(data) if headers["Content-Type"].startswith("application/json") else None)


# ---------------------------------------------------------------------------- whose browser

def test_the_user_is_always_the_callers_own(home, fox):
    caller = who(home)
    tab = ask(caller, "POST", f"/tabs?userId={THEIRS}", {"userId": THEIRS, "sessionKey": "g", "listItemId": "g",
                                                          "url": "https://shop.example/a"}).value["tabId"]
    assert fox.tabs[tab] == {"user": MINE, "group": "oma_s1", "url": "https://shop.example/a"}
    assert ask(caller, "GET", f"/tabs/{tab}/snapshot?userId={THEIRS}&offset=3").status == 200
    assert ask(caller, "POST", f"/tabs/{tab}/click?userId={THEIRS}", {"userId": THEIRS, "selector": "#a"}).status == 200
    assert [entry["tabId"] for entry in ask(caller, "GET", f"/tabs?userId={THEIRS}").value["tabs"]] == [tab]
    for entry in fox.seen:
        assert entry.query["userId"] == MINE and entry.body.get("userId", MINE) == MINE
        assert entry.headers["Authorization"] == f"Bearer {KEY}" and THEIRS not in str((entry.path, entry.query, entry.body))
    assert fox.asked()[1].query == {"offset": "3", "userId": MINE}
    assert fox.asked()[2].body == {"selector": "#a", "userId": MINE}


def test_another_roles_tab_leads_nowhere(home, fox):
    tab = fox.add(THEIRS, "https://shop.example/their-inbox", "oma_s1")
    for name in camofox._READ:
        assert ask(who(home), "GET", f"/tabs/{tab}/{name}?userId={THEIRS}").status == 404
    for name in camofox._ACT:
        assert ask(who(home), "POST", f"/tabs/{tab}/{name}", {"userId": THEIRS}).status == 404
    upload = {"userId": THEIRS, "files": [{"name": "a", "b64": ""}]}
    assert ask(who(home), "POST", f"/tabs/{tab}/upload", upload).status == 404
    assert not fox.asked(), "Camofox was asked for more than whose tab it is"
    ask(who(home), "DELETE", f"/tabs/{tab}?userId={THEIRS}")
    ask(who(home), "DELETE", f"/sessions/{THEIRS}")
    assert tab in fox.tabs and ask(who(home), "GET", "/tabs").value["tabs"] == []
    assert ask(who(home, "writer"), "GET", f"/tabs/{tab}/snapshot").status == 200


def test_settings_that_name_another_agents_browser_are_refused(home, fox):
    settings = home / "profiles/spring__publisher/config.yaml"
    for text in (f"browser: {{camofox: {{user_id: {THEIRS}}}}}", "browser: {camofox: {user_id: 'a/../b'}}"):
        settings.write_text(text)
        assert ask(who(home), "GET", "/tabs").status == 403
    assert not fox.seen
    settings.write_text("model: {}\n")  # an agent without the setting gets the name its installer would give it
    ask(who(home), "GET", "/tabs")
    assert fox.seen[-1].query == {"userId": MINE}


def test_closing_the_session_closes_only_what_its_scripts_opened(home, fox):
    agents_own = fox.add(MINE, group="task_1")
    mine = ask(who(home), "POST", "/tabs", {"userId": "x", "sessionKey": "x"}).value["tabId"]
    assert ask(who(home), "DELETE", "/sessions/x").value == {"ok": True}
    assert agents_own in fox.tabs and mine not in fox.tabs


def test_no_browser_without_settings_or_for_collectors(home, fox):
    assert ask(who(home, web="none"), "GET", "/tabs").status == 403
    (home / "profiles/spring__publisher/.env").write_text("OTHER=1\n")
    answer = ask(who(home), "GET", "/tabs")
    assert answer.status == 503 and "isn't set up" in answer.value["error"] and not fox.seen


# ---------------------------------------------------------------------------- addresses

@pytest.mark.parametrize("url", [
    "http://127.0.0.1:9377/", "http://localhost/", "http://10.1.2.3/", "http://192.168.0.1", "http://169.254.169.254/latest/meta-data",
    "http://[::1]/", "http://[::ffff:127.0.0.1]/", "http://[fd00::1]/", "http://metadata.google.internal/", "http://console:3000/",
    "http://host.docker.internal:18642/", "http://2130706433/", "http://127.1/", "http://0x7f.1/", "http://0/", "http://127.0.0.1./",
    "http://１２７.0.0.1/", "http://127。0。0。1/", "https://inside.example/", "https://both.example/", "https://six.example/",
    "https://nat.example/",
])
def test_private_addresses_never_reach_camofox(home, fox, url):
    tab = fox.add(MINE)
    for path in ("/tabs", f"/tabs/{tab}/navigate"):
        answer = ask(who(home), "POST", path, {"url": url})
        assert answer.status == 403 and "can't open" in answer.value["error"], answer.value
    assert not fox.seen


@pytest.mark.parametrize("url", ["file:///etc/passwd", "javascript:alert(1)", "about:config", "http:/127.0.0.1", "http:127.0.0.1",
                                 "http:\\\\127.0.0.1", "https://shop.example\\@127.0.0.1/", "https://shop.example@127.0.0.1/",
                                 "https://127.0.0.1%2f@shop.example/", "http://%31%32%37.0.0.1/", "http://127.0.0.1\t/",
                                 " http://127.0.0.1", "http://shop.example:0/", "http://shop.example:99999/", "http:///x", 5, ["a"]])
def test_an_address_with_two_readings_is_refused(home, fox, url):
    assert ask(who(home), "POST", "/tabs", {"url": url}).status == 400
    assert not fox.seen


def test_a_public_address_is_passed_on_in_its_plain_form(home, fox):
    for given, sent in {"HTTPS://Shop.Example/A?b=http://127.0.0.1#ü": "https://shop.example/A?b=http://127.0.0.1#ü",
                        "https://München.example:8443/ß": "https://xn--mnchen-3ya.example:8443/ß",
                        f"http://{PUBLIC}": f"http://{PUBLIC}"}.items():
        assert ask(who(home), "POST", "/tabs", {"url": given}).status == 200
        assert fox.asked()[-1].body["url"] == sent


def test_this_machines_public_address_shows_only_its_websites(monkeypatch):
    monkeypatch.setattr(camofox, "_own", {ip_address(PUBLIC)})
    assert camofox.public_url("https://shop.example/") and camofox.public_url("http://shop.example/")
    with pytest.raises(camofox.HttpError, match="an address of this machine"):
        camofox.public_url("http://shop.example:18643/")


def test_a_redirect_to_a_private_address_gives_nothing(home, fox):
    fox.leads["https://shop.example/r"] = "http://169.254.169.254/latest"
    tab = fox.add(MINE)
    for path in ("/tabs", f"/tabs/{tab}/navigate"):
        answer = ask(who(home), "POST", path, {"url": "https://shop.example/r"})
        assert answer.status == 403 and "closed the tab" in answer.value["error"] and "content" not in answer.value["error"]
    assert not fox.tabs


@pytest.mark.parametrize("url", ["http://127.0.0.1:9377/", "https://inside.example/", "file:///etc/passwd", "view-source:http://a/"])
def test_a_page_a_script_led_there_gives_nothing(home, fox, url):
    tab = fox.add(MINE)
    answer = ask(who(home), "POST", f"/tabs/{tab}/evaluate", {"expression": f"go {url}"})
    assert answer.status == 403 and "content of" not in str(answer.value) and tab not in fox.tabs
    # Later, by itself: the next request finds out before it reads anything.
    for method, name in (("GET", "screenshot"), ("GET", "snapshot"), ("POST", "evaluate"), ("POST", "back")):
        tab, before = fox.add(MINE, url), len(fox.asked())
        listed = ask(who(home), "GET", "/tabs").value["tabs"]
        assert listed == [{"tabId": tab, "targetId": tab, "url": "", "title": ""}]
        assert ask(who(home), method, f"/tabs/{tab}/{name}", {"expression": "1"} if name == "evaluate" else None).status == 403
        assert [entry.method for entry in fox.asked()[before:]] == ["GET", "DELETE"] and tab not in fox.tabs


def test_a_name_nobody_can_look_up_keeps_the_tab(home, fox):
    tab = fox.add(MINE, "https://gone.example/")
    assert ask(who(home), "GET", f"/tabs/{tab}/snapshot").status == 502 and tab in fox.tabs
    tab = fox.add(MINE, "about:blank")
    assert ask(who(home), "GET", f"/tabs/{tab}/snapshot").status == 200


# ---------------------------------------------------------------------------- routes, fields and answers

@pytest.mark.parametrize(("method", "path"), [
    ("GET", f"/sessions/{MINE}/storage_state"), ("POST", f"/sessions/{MINE}/cookies"), ("DELETE", f"/sessions/{MINE}/storage_state"),
    ("POST", f"/sessions/{MINE}/local-storage"), ("GET", f"/sessions/{MINE}/traces"), ("GET", f"/sessions/{MINE}"),
    ("POST", "/tabs/t/init-script"), ("GET", "/tabs/t/captcha/scan"), ("POST", "/tabs/t/captcha/fetch"), ("GET", "/tabs/t/stats"),
    ("POST", "/tabs/t/fetch-current-resource"), ("POST", "/tabs/open"), ("DELETE", f"/tabs/group/{THEIRS}"), ("PUT", "/tabs"),
    ("GET", "/tabs/t/navigate"), ("POST", "/tabs/t/snapshot"), ("DELETE", "/tabs"), ("POST", "/navigate"), ("POST", "/act"),
    ("GET", "/snapshot"), ("POST", "/stop"), ("POST", "/start"), ("GET", "/metrics"), ("GET", "/vnc/status"), ("GET", "/"),
    ("POST", "/youtube/transcript"), ("GET", "/openapi.json"), ("GET", "/tabs/a%2Fb/snapshot"), ("GET", "/tabs/t/downloads/x"),
])
def test_other_routes_are_refused(home, fox, method, path):
    assert ask(who(home), method, path, {} if method == "POST" else None).status == 403
    assert not fox.seen


@pytest.mark.parametrize(("method", "path", "value"), [
    ("POST", "/tabs", {"trace": True}), ("POST", "/tabs/t/navigate", {"url": "https://shop.example", "proxy": "x"}),
    ("POST", "/tabs/t/click", {"path": "/etc/passwd"}), ("GET", "/tabs/t/snapshot?path=x", None),
    ("GET", "/tabs/t/snapshot?userId=a&userId=b", None), ("GET", "/tabs/t/snapshot?userId[]=a", None),
    ("POST", "/tabs/t/evaluate?expression=1", {"expression": "1"}),
])
def test_other_fields_are_refused(home, fox, method, path, value):
    assert ask(who(home), method, path, value).status == 400
    assert not fox.seen


@pytest.mark.parametrize("body", [b"[]", b"{", b'{"userId":"a","userId":"b"}', b"userId=a"])
def test_a_body_that_is_no_plain_object_is_refused(home, fox, body):
    assert camofox.handle(who(home), "POST", "/tabs", {}, body)[0] == 400 and not fox.seen


def test_a_large_answer_and_the_key_stay_behind(home, fox, monkeypatch):
    tab = fox.add(MINE)
    monkeypatch.setattr(camofox, "MAX_ANSWER", 5000)
    fox.answers["screenshot"] = (200, b"\x89PNG" + bytes(4000), "image/png")
    answer = ask(who(home), "GET", f"/tabs/{tab}/screenshot?fullPage=true")
    assert (answer.status, answer.headers, len(answer.data)) == (200, {"Content-Type": "image/png"}, 4004)
    fox.answers["screenshot"] = (200, bytes(5001), "image/png")
    assert ask(who(home), "GET", f"/tabs/{tab}/screenshot").status == 413
    fox.answers["snapshot"] = (500, {"error": f"failed with Bearer {KEY}"})
    assert ask(who(home), "GET", f"/tabs/{tab}/snapshot").value == {"error": "failed with Bearer [hidden]"}
    fox.answers["evaluate"] = (302, {})
    assert ask(who(home), "POST", f"/tabs/{tab}/evaluate", {"expression": "1"}).status == 502


def test_a_browser_that_is_off_says_so(home, fox):
    with socket.create_server(("127.0.0.1", 0)) as unused:
        port = unused.getsockname()[1]
    (home / "profiles/spring__publisher/.env").write_text(f"CAMOFOX_URL=http://127.0.0.1:{port}\nCAMOFOX_API_KEY={KEY}\n")
    assert ask(who(home), "GET", "/health").status == 503
    assert ask(who(home, "writer"), "GET", "/health").value == {"ok": True}


# ---------------------------------------------------------------------------- uploads

def test_an_upload_sends_contents_in_pieces(home, fox, monkeypatch):
    monkeypatch.setattr(camofox, "_CHUNK", 8)
    fox.answers["evaluate"] = (200, {"ok": True, "result": ""})
    tab, files = fox.add(MINE), {"a.png": b"0123456789abcdef", 'b".txt': b"hi"}
    sent = {"selector": "#file", "files": [{"name": name, "type": "image/png", "b64": b64encode(data).decode()}
                                           for name, data in files.items()]}
    assert ask(who(home), "POST", f"/tabs/{tab}/upload", sent).value == {"ok": True, "attached": list(files)}
    scripts = [entry.body["expression"] for entry in fox.asked()]
    assert {entry.path for entry in fox.asked()} == {f"/tabs/{tab}/evaluate"} and len(scripts) == 5
    given = "".join(script.rpartition(', "')[2][:-2] for script in scripts[:-1])
    assert given == "".join(b64encode(data).decode() for data in files.values())
    assert '"#file", [{"name": "a.png", "type": "image/png", "parts": 3}, {"name": "b\\".txt"' in scripts[-1]
    fox.answers["evaluate"] = (200, {"ok": True, "result": "This field takes one file."})
    answer = ask(who(home), "POST", f"/tabs/{tab}/upload", sent)
    assert (answer.status, answer.value) == (422, {"error": "This field takes one file."})


@pytest.mark.parametrize("value", [
    {"path": "/etc/passwd"}, {"path": ["/root/.camofox/uploads/a"], "selector": "#f"}, {}, {"files": []}, {"files": ["/etc/passwd"]},
    {"files": [{"name": "/etc/passwd", "b64": ""}]}, {"files": [{"name": "a", "path": "/etc/passwd"}]}, {"files": [{"name": "a"}]},
    {"files": [{"name": "a", "b64": "no base64"}]}, {"files": [{"name": "a", "b64": "", "type": "x\"y"}]},
])
def test_an_upload_never_names_a_file_on_the_host(home, fox, value):
    assert ask(who(home), "POST", f"/tabs/{fox.add(MINE)}/upload", value).status == 400
    assert not fox.seen


# ---------------------------------------------------------------------------- today's scripts

@pytest.fixture
def gate(folder, tmp_path, fox, fake, monkeypatch):
    """A real broker, and what a session container has: an address and its command's pass."""
    root = tmp_path / ".oma" / "agent"
    root.mkdir(parents=True)
    (root / "config.yaml").write_text("{}\n")
    (root / ".env").write_text(f"CAMOFOX_URL={fox.url}\nCAMOFOX_API_KEY={KEY}\n")
    monkeypatch.setenv("HERMES_HOME", str(root))
    monkeypatch.setattr(Path, "home", lambda: tmp_path)
    fake("webproxy", serve=FakeProxy().serve)
    with socket.create_server(("127.0.0.1", 0)) as unused:
        port = unused.getsockname()[1]
    broker = Broker(folder, root=root, gate_port=port)
    broker.start()
    client = requests.Session()
    client.trust_env = False
    client.headers["Authorization"] = f"Bearer {new_pass(broker).token}"
    yield SimpleNamespace(url=f"http://127.0.0.1:{port}/camofox", client=client)
    client.close()
    broker.stop()


def test_the_creatives_browser_works_unchanged(gate, fox, monkeypatch):
    monkeypatch.syspath_prepend(str(SCRIPTS / "oma-creatives/scripts"))
    from oma_collect.browser import CamofoxBrowser

    browser = CamofoxBrowser(gate.client, gate.url)
    assert browser._navigate("https://shop.example/") == 0
    assert browser.js("document.title") == "content of https://shop.example/" and browser.click("#a")
    fox.answers["screenshot"] = (200, b"\x89PNG", "image/png")
    assert browser._png() == b"\x89PNG"
    assert {tab["user"] for tab in fox.tabs.values()} == {"oma-default"}
    browser.close()
    assert not fox.tabs
    for name in [name for name in sys.modules if name.startswith("oma_collect")]:
        monkeypatch.delitem(sys.modules, name)


def test_the_brand_browser_works_unchanged(gate, fox):
    script = runpy.run_path(str(SCRIPTS / "oma-brand/scripts/camofox_visual_reference.py"))
    tab = script["CamofoxTab"](gate.client, gate.url)
    fox.leads["https://shop.example/r"] = "http://10.0.0.1/"
    with pytest.raises(script["PageBlocked"]):
        tab.open("https://shop.example/r", 1280, 900, lambda url: None)
    tab.settle = lambda: None
    fox.answers["navigate"] = (200, {"ok": True, "url": "https://shop.example/", "httpStatus": 200, "navigationOk": True})
    assert tab.open("https://shop.example/", 1280, 900, lambda url: None) == "https://shop.example/"
    tab.close()
    assert not fox.tabs


def test_a_bad_pass_never_reaches_the_browser(gate, fox):
    answer = requests.get(f"{gate.url}/tabs", headers={"Authorization": f"Bearer {KEY}"}, timeout=10,
                          proxies={"http": "", "https": ""})
    assert answer.status_code == 401 and not fox.seen
