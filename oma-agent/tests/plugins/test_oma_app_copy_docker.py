"""A campaign's session opens its own app copy, with the real broker, launcher, gate and session image.

Runs only with ``HERMES_TEST_DOCKER_IMAGE``, like ``test_oma_session_sandbox_e2e.py``, whose world it uses. The copy is a small
server on this machine, and the host service a stand-in that says where it is: ``oma-cli/tests/broker-host-app-copy.docker.test.ts``
checks the real one against a real container.
"""

from __future__ import annotations

from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import threading

import pytest

from tests.plugins.test_oma_session_sandbox_e2e import LEAD, World, pytestmark, run  # pytestmark: the same conditions
from tests.waiting import wait_until

PAGE = b"<title>starting</title><script>fetch('/data').then(r => r.text()).then(t => { document.title = t })</script>"


class _Answers(BaseHTTPRequestHandler):
    def _say(self, data: bytes, kind: str) -> None:
        self.send_response(200)
        self.send_header("Content-Type", kind)
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def log_message(self, *_: object) -> None:
        pass


class _Copy(_Answers):
    def do_GET(self) -> None:
        self._say(PAGE if self.path == "/" else f"copy at {self.headers['Host']}".encode(), "text/html")


@pytest.fixture(scope="module")
def copy():
    server = ThreadingHTTPServer(("127.0.0.1", 0), _Copy)
    threading.Thread(target=server.serve_forever, args=(0.05,), daemon=True).start()
    yield server.server_address[1]
    server.shutdown()
    server.server_close()


@pytest.fixture(scope="module")
def world(copy):
    """The host service knows one running copy, of the campaign ``spring``, until a session stops it."""
    state = {"running": False}

    class Host(_Answers):
        def do_POST(self) -> None:
            body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
            if self.path == "/broker/app-copy":
                state["running"] = body["action"] == "start"
                said = {"message": f"Open it at http://{body['by']['campaign_id']}-app:{copy}" if state["running"] else "It is stopped."}
            else:
                mine = self.path == "/broker/app-copy/addresses" and body == {"campaign_id": "spring"} and state["running"]
                said = {"addresses": [{"host": "spring-app", "port": copy, "ip": "127.0.0.1", "tls": False}] if mine else []}
            self._say(json.dumps(said).encode(), "application/json")

    made = World()
    made.host.RequestHandlerClass = Host
    yield made
    made.close()


def test_a_campaigns_session_opens_its_own_copy_while_it_runs(world, copy):
    env, url = world.open(LEAD, turn="oma"), f"http://spring-app:{copy}"
    code = "curl -s -m 20 -o /dev/null -w '%{http_code}'"
    assert run(env, f"{code} {url}/") == "403"  # not started
    assert run(env, "oma app-copy start") == f"Open it at {url}"
    assert run(env, f"curl -sS {url}/data") == f"copy at spring-app:{copy}"
    assert run(env, f"node -e \"fetch('{url}/data').then(r => r.text()).then(console.log)\"") == f"copy at spring-app:{copy}"
    page = run(env, f"chromium --headless --disable-gpu --virtual-time-budget=5000 --dump-dom {url}/ 2>/dev/null", timeout=120)
    assert f"<title>copy at spring-app:{copy}</title>" in page
    # The same port under another name, and another port under the same one.
    for other in (f"http://127.0.0.1:{copy}/", f"http://localhost:{copy}/", f"http://host.docker.internal:{copy}/", f"http://autumn-app:{copy}/",
                  f"http://spring-app:{world.host.server_address[1]}/"):
        assert run(env, f"{code} --noproxy '' {other}") == "403"
    for profile in ("autumn__orchestrator", "default"):
        assert run(world.open(profile, turn="oma"), f"{code} {url}/") == "403"
    assert run(env, "oma app-copy stop") == "It is stopped."
    assert wait_until(lambda: run(env, f"{code} {url}/") == "403", timeout=10)
