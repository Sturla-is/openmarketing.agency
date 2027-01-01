"""A campaign role's run closes its own Camofox tabs when it ends, and no other tab."""

import json
import threading
from http.server import BaseHTTPRequestHandler, HTTPServer
from types import SimpleNamespace
from urllib.parse import parse_qs, urlsplit

import pytest

import hermes_yaml as yaml
from agent.chat_completion_helpers import cleanup_task_resources
from hermes_cli import kanban_db
from hermes_cli.kanban_db_connect import connect_closing
from hermes_constants import reset_hermes_home_override, set_hermes_home_override

RUN = "20270101_113811_ab12cd"
OWN = f"task_{RUN[:16]}"
USER = "oma-demo__writer"


@pytest.fixture
def camofox():
    """Camofox's own tab routes, as its server answers them."""
    tabs = {"t-1": OWN, "t-2": OWN, "t-3": "task_another_run", "t-4": "owner-tick"}

    class Handler(BaseHTTPRequestHandler):
        def _answer(self, body):
            data = json.dumps(body).encode()
            self.send_response(200)
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)

        def _asked(self):
            assert self.headers["Authorization"] == "Bearer fixture-camofox-key"
            url = urlsplit(self.path)
            assert parse_qs(url.query) == {"userId": [USER]}
            return url.path

        def do_GET(self):
            assert self._asked() == "/tabs"
            self._answer({"running": True, "tabs": [{"tabId": tab, "listItemId": run, "url": "https://example.com/"}
                                                    for tab, run in tabs.items()]})

        def do_DELETE(self):
            del tabs[self._asked().removeprefix("/tabs/")]
            self._answer({"ok": True})

        def log_message(self, *_):
            pass

    server = HTTPServer(("127.0.0.1", 0), Handler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    yield SimpleNamespace(tabs=tabs, url=f"http://127.0.0.1:{server.server_port}", stop=server.server_close)
    server.shutdown()
    server.server_close()


@pytest.fixture
def end_run(tmp_path, camofox, monkeypatch):
    """Ends a run of one profile the way a turn does."""
    monkeypatch.setattr("run_agent.cleanup_vm", lambda *_: None)
    monkeypatch.setattr("run_agent.cleanup_browser", lambda *_: None)
    tokens = []

    def end(profile="demo__writer", *, card="", platform="cli"):
        home = tmp_path / "root" / "profiles" / profile
        home.mkdir(parents=True, exist_ok=True)
        (home / "config.yaml").write_text(yaml.safe_dump({"browser": {"camofox": {"user_id": USER}}}), encoding="utf-8")
        (home / ".env").write_text(f"CAMOFOX_URL={camofox.url}\nCAMOFOX_API_KEY=fixture-camofox-key\n", encoding="utf-8")
        tokens.append(set_hermes_home_override(home))
        monkeypatch.setenv("HERMES_KANBAN_TASK", card)
        cleanup_task_resources(SimpleNamespace(platform=platform, verbose_logging=True), RUN)
        return set(camofox.tabs)

    yield end
    for token in reversed(tokens):
        reset_hermes_home_override(token)


def _card(status):
    with connect_closing() as conn:
        card_id = kanban_db.create_task(conn, title="Write a post", assignee="demo__writer")
        conn.execute("UPDATE tasks SET status = ? WHERE id = ?", (status, card_id))
        conn.commit()
    return card_id


@pytest.fixture
def board(tmp_path, monkeypatch):
    monkeypatch.setenv("HERMES_KANBAN_DB", str(tmp_path / "kanban.db"))


@pytest.mark.parametrize("status", ["done", "running", "ready"])
def test_a_finished_card_closes_the_tabs_of_its_run_only(board, end_run, status):
    assert end_run(card=_card(status)) == {"t-3", "t-4"}


def test_a_scheduled_run_closes_its_tabs(end_run):
    assert end_run(platform="cron") == {"t-3", "t-4"}


@pytest.mark.parametrize("status", ["blocked", "review"])
def test_a_card_that_waits_keeps_its_page_for_the_person_and_its_next_run(board, end_run, status):
    assert len(end_run(card=_card(status))) == 4


def test_a_chat_with_a_role_and_any_other_agent_keep_their_pages(board, end_run):
    assert len(end_run()) == 4
    assert len(end_run("default", card=_card("done"))) == 4


def test_a_browser_that_is_off_never_stops_a_run_from_ending(board, end_run, camofox, caplog):
    camofox.url = "http://127.0.0.1:9"
    assert len(end_run(card=_card("done"))) == 4
    assert "Failed to cleanup" not in caplog.text
