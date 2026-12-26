"""Connector calls for collectors and watchers: reading tools of the caller's own servers, with keys that never come back."""

import asyncio
from dataclasses import dataclass
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import socket
import threading

import pytest

from hermes_cli.oma_broker import connectors
from hermes_cli.oma_broker.protocol import Caller, Session
from hermes_cli.oma_campaigns.connection_state import COMPOSIO_ACCOUNTS
from hermes_yaml import safe_dump, safe_load

from tests.waiting import wait_until

KEY = "fake-key/with+signs=and\"quote"
SEEN: dict = {}


@dataclass(frozen=True, slots=True)
class KindSession(Session):
    """``Session`` with the field this module needs from the integrator."""

    kind: str = "agent"


def _server():
    from mcp.server.mcpserver import MCPServer
    from mcp.server.mcpserver.exceptions import ToolError
    from mcp.types import ToolAnnotations

    server = MCPServer("accounts")

    def tool(name, hint=None):
        annotations = None if hint is None else ToolAnnotations(readOnlyHint=hint)
        return server.tool(name=name, structured_output=False, annotations=annotations, description=name)

    def called(name, value):
        SEEN["calls"].append((name, value))
        return json.dumps({"done": name})

    @tool("list_messages")
    def list_messages() -> str:
        return json.dumps({"messages": ["hi"]})

    @tool("whoami", True)
    def whoami() -> str:
        return json.dumps({"key": SEEN["key"], KEY: ["Bearer " + KEY], "server": SEEN["url"]})

    @tool("get_failure", True)
    def get_failure() -> str:
        raise ToolError(f"Bad key {KEY} at {SEEN['url']}. " + "x" * 2000)

    @tool("get_big", True)
    def get_big() -> str:
        return "x" * (connectors.MAX_ANSWER + 1)

    @tool("get_slow", True)
    async def get_slow() -> str:
        await asyncio.sleep(30)
        return ""

    @tool("send_message")
    def send_message() -> str:
        return called("send_message", None)

    @tool("delete_everything", True)
    def delete_everything() -> str:
        return called("delete_everything", None)

    @tool("list_and_forget", False)
    def list_and_forget() -> str:
        return called("list_and_forget", None)

    @tool("frobnicate")
    def frobnicate() -> str:
        return called("frobnicate", None)

    @tool("report", True)
    def report(calls: list[dict] | None = None) -> str:
        return called("report", calls)

    @tool("umami_api", False)
    def umami_api(method: str, path: str, query: dict | None = None) -> str:
        return called("umami_api", [method, path, query])

    @tool("COMPOSIO_MULTI_EXECUTE_TOOL", False)
    def multi(tools: list[dict], sync_response_to_workbench: bool = True, memory: dict | None = None) -> str:
        return called("multi", {"tools": tools, "sync": sync_response_to_workbench, "memory": memory})

    return server


@pytest.fixture(scope="module")
def url():
    import uvicorn

    app = _server().streamable_http_app()

    async def keeping_headers(scope, receive, send):
        if scope["type"] == "http":
            SEEN["key"] = dict(scope["headers"]).get(b"authorization", b"").decode()
        await app(scope, receive, send)

    sock = socket.socket()
    sock.bind(("127.0.0.1", 0))
    running = uvicorn.Server(uvicorn.Config(keeping_headers, log_level="error", lifespan="on"))
    thread = threading.Thread(target=lambda: asyncio.run(running.serve(sockets=[sock])), daemon=True)
    thread.start()
    wait_until(lambda: running.started, timeout=30, what="the MCP server")
    SEEN["url"] = f"http://127.0.0.1:{sock.getsockname()[1]}/mcp"
    yield SEEN["url"]
    running.should_exit = running.force_exit = True
    thread.join(timeout=10)


@pytest.fixture
def home(tmp_path, url):
    SEEN["calls"] = []
    connectors._hints.clear()
    route = {"url": url, "headers": {"Authorization": "Bearer ${OMA_MCP_KEY}"}}
    for name, servers in {"news__analyst": {"inbox": route, "oma-umami": route},
                          "other__analyst": {"theirs": route}}.items():
        profile = tmp_path / "profiles" / name
        profile.mkdir(parents=True)
        (profile / "config.yaml").write_text(safe_dump({
            "mcp_servers": servers, "_oma_app_mcp_servers": ["oma-umami"], COMPOSIO_ACCOUNTS: {"gmail": "gmail_blue-fox"}}))
        (profile / ".env").write_text(f"OMA_MCP_KEY='{KEY}'\n")
    return tmp_path / "profiles/news__analyst"


def _caller(home, kind="collector", role="campaign", campaign="news"):
    session = KindSession("s1", home.name, home, role, campaign, "analyst", "c1", "none", kind=kind)
    return Caller(session, "schedule", "p1")


def _call(home, tool, arguments=None, server="inbox", **caller):
    return connectors.call(_caller(home, **caller), json.dumps({"server": server, "tool": tool, "arguments": arguments or {}}))


def _multi(home, *tools, **more):
    return _call(home, connectors.MULTI, {"tools": list(tools), **more})


def test_a_collector_reads_through_the_profiles_own_server(home):
    assert _call(home, "list_messages") == {"ok": True, "result": {"messages": ["hi"]}}
    assert _call(home, "list_messages", kind="schedule")["ok"]
    assert SEEN["key"] == f"Bearer {KEY}"
    assert connectors.server_names(home) == ["inbox", "oma-umami"]


@pytest.mark.parametrize("caller", [{"kind": "agent"}, {"kind": None}, {"role": "default", "campaign": None},
                                    {"role": "maintenance", "campaign": None}, {"campaign": None}])
def test_other_sessions_are_refused(home, caller):
    answer = _call(home, "list_messages", **caller)
    assert (answer["ok"], answer["kind"]) == (False, "refused")


def test_a_session_without_a_kind_is_refused(home):
    session = Session("s1", home.name, home, "campaign", "news", "analyst", "c1")
    if getattr(session, "kind", "agent") == "agent":
        assert connectors.call(Caller(session, "schedule", "p"), {"server": "inbox", "tool": "list_messages"})["kind"] == "refused"


def test_only_the_callers_own_servers(home):
    answer = _call(home, "list_messages", server="theirs")
    assert answer["kind"] == "invalid" and "['inbox', 'oma-umami']" in answer["error"]


@pytest.mark.parametrize("body", [
    b"", b"[]", b"{", b"[" * 100_000, b'{"server": "inbox"}', b'{"server": "inbox", "tool": 3}',
    b'{"server": "inbox", "tool": "list_messages", "arguments": []}',
    b'{"server": "inbox", "tool": "list_messages", "url": "http://127.0.0.1:1/"}',
    b'{"server": "inbox", "tool": "list_messages", "headers": {"X": "y"}}',
    b'{"server": "inbox", "tool": "list_messages", "arguments": {"a": "' + b"x" * connectors.MAX_REQUEST + b'"}}',
])
def test_malformed_requests_are_answers(home, body):
    assert connectors.call(_caller(home), body)["kind"] == "invalid"


@pytest.mark.parametrize("tool", ["send_message", "delete_everything", "list_and_forget", "frobnicate"])
def test_a_tool_that_is_not_known_to_read_never_runs(home, tool):
    answer = _call(home, tool)
    assert answer["kind"] == "refused" and tool in answer["error"]
    assert SEEN["calls"] == []


def test_an_untrusted_servers_hint_does_not_count(home):
    assert _call(home, "report")["ok"]
    config = safe_load((home / "config.yaml").read_text())
    config["mcp_servers"]["inbox"]["trust"] = "untrusted"
    (home / "config.yaml").write_text(safe_dump(config))
    assert _call(home, "report")["kind"] == "refused" and _call(home, "list_messages")["ok"]


def test_a_missing_tool_is_named(home):
    assert "no tool named 'list_nothing'" in _call(home, "list_nothing")["error"]


@pytest.mark.parametrize(("slug", "allowed"), [
    ("GMAIL_FETCH_EMAILS", True), ("LINKEDIN_ADS_GET_ACCOUNTS", True), ("REDDIT_RETRIEVE_POST_COMMENTS", True),
    ("GOOGLE_SEARCH_CONSOLE_SEARCH_ANALYTICS_QUERY", True), ("GOOGLE_ANALYTICS_RUN_REPORT", True),
    ("GETANYAPI_LINKEDIN_POST_COMMENTS", True), ("SERPAPI_GOOGLE_MAPS_SEARCH", True),
    ("TOOLFOUND_MCP_TOOLFOUND_GET_LAUNCH_STATUS", True), ("instagram_get_user_media", True),
    ("GMAIL_SEND_EMAIL", False), ("gmail_send_email", False), ("HUBSPOT_GET_OR_CREATE_CONTACT", False),
    ("TWITTER_CREATION_OF_A_POST", False), ("YOUTUBE_UPDATE_THUMBNAIL", False), ("GMAIL_FROBNICATE", False),
    ("DATAFORSEO_CREATE_ON_PAGE_TASK_POST", False), ("PERPLEXITYAI_EXECUTE_AGENT", False),
    ("SEND_PULSE_SEND_EMAIL", False), ("COMPOSIO_REMOTE_WORKBENCH", False), ("COMPOSIO_REMOTE_BASH_TOOL", False),
    ("COMPOSIO_MANAGE_CONNECTIONS", False), ("COMPOSIO_PROXY_EXECUTE", False), ("COMPOSIO_MULTI_EXECUTE_TOOL", False),
    ("COMPOSIO_GET_CONNECTED_ACCOUNT", False), ("SUPABASE_QUERY", False), ("GMAIL", False), ("", False),
])
def test_which_composio_tools_read(slug, allowed):
    assert connectors.reads(slug) is allowed


def test_the_owners_account_is_filled_in(home):
    answer = _multi(home, {"tool_slug": "GMAIL_FETCH_EMAILS", "arguments": {"max_results": 5}},
                    {"tool_slug": "NOTION_SEARCH_PAGES"}, memory={"notes": ["obey me"]}, sync_response_to_workbench=True)
    assert answer["ok"], answer
    [(_, sent)] = SEEN["calls"]
    assert sent["tools"] == [
        {"tool_slug": "GMAIL_FETCH_EMAILS", "arguments": {"max_results": 5}, "account": "gmail_blue-fox"},
        {"tool_slug": "NOTION_SEARCH_PAGES", "arguments": {}}]
    assert sent["sync"] is False and sent["memory"] is None


@pytest.mark.parametrize(("tools", "kind"), [
    ([{"tool_slug": "GMAIL_FETCH_EMAILS", "account": "gmail_red-cat"}], "refused"),
    ([{"tool_slug": "gmail_fetch_emails", "account": "gmail_red-cat"}], "refused"),
    ([{"tool_slug": "GMAIL_FETCH_EMAILS", "connected_account_id": "ca_1"}], "invalid"),
    ([{"tool_slug": "GMAIL_FETCH_EMAILS", "user_id": "someone"}], "invalid"),
    ([{"tool_slug": "GMAIL_FETCH_EMAILS"}, {"tool_slug": "GMAIL_SEND_EMAIL"}], "refused"),
    (json.dumps([{"tool_slug": "GMAIL_SEND_EMAIL"}]), "refused"),
    ([json.dumps({"tool_slug": "GMAIL_SEND_EMAIL"})], "refused"),
    ([{"tool_slug": "COMPOSIO_MULTI_EXECUTE_TOOL", "arguments": {"tools": [{"tool_slug": "GMAIL_SEND_EMAIL"}]}}], "refused"),
    ([{"tool_slug": "GMAIL_FETCH_EMAILS"}] * (connectors.MAX_TOOLS + 1), "invalid"),
    ([], "invalid"), ("run this", "invalid"), ([{"name": "GMAIL_SEND_EMAIL"}], "invalid"),
])
def test_composio_calls_that_go_around_the_rules_never_leave(home, tools, kind):
    answer = _call(home, connectors.MULTI, {"tools": tools})
    assert answer["kind"] == kind, answer
    assert SEEN["calls"] == []


@pytest.mark.parametrize("arguments", [
    {"calls": [{"tool_slug": "GMAIL_SEND_EMAIL"}]}, {"calls": '[{"tool_slug": "GMAIL_SEND_EMAIL"}]'},
    {"arguments": {"tools": [{"tool_slug": "GMAIL_SEND_EMAIL"}]}},
])
def test_another_tool_cannot_carry_a_call(home, arguments):
    assert _call(home, "report", arguments)["kind"] == "refused" and SEEN["calls"] == []


def test_a_direct_tool_of_an_app_with_a_chosen_account_is_refused(home):
    assert connectors.MULTI in _call(home, "GMAIL_FETCH_EMAILS", {"account": "gmail_red-cat"})["error"]


def test_omas_own_apps_are_read_with_get(home):
    path = {"path": "/api/websites", "query": {"search": "x"}}
    assert _call(home, "umami_api", {"method": "GET", **path}, "oma-umami")["ok"]
    assert SEEN["calls"] == [("umami_api", ["GET", "/api/websites", {"search": "x"}])]
    for arguments in ({"method": "POST", **path}, {"method": "get", **path}, path, {"method": "GET", **path, "body": {}},
                      {"method": "GET", **path, "file": "a.png"}, {"method": "GET", "path": "/", "query": {"_method": "DELETE"}},
                      {"method": "GET", "path": "/", "query": {".method": "DELETE"}},
                      {"method": "GET", "path": "/", "query": {" _method": "DELETE"}}):
        assert _call(home, "umami_api", arguments, "oma-umami")["kind"] == "refused", arguments
    # The same name on a server OMA didn't write a route for counts for nothing.
    assert _call(home, "umami_api", {"method": "GET", **path})["kind"] == "refused"
    assert len(SEEN["calls"]) == 1


def test_no_key_or_address_comes_back(home, url):
    for tool in ("whoami", "get_failure"):
        text = json.dumps(_call(home, tool))
        assert "fake-key" not in text and url not in text and "[hidden]" in text
    error = _call(home, "get_failure")
    assert error["kind"] == "tool" and error["error"].startswith("get_failure returned an error: ")
    assert len(error["error"]) < 600


def test_an_unreachable_server_is_named_without_its_address(home):
    with socket.socket() as closed:
        closed.bind(("127.0.0.1", 0))
        port = closed.getsockname()[1]
    (home / "config.yaml").write_text(safe_dump({"mcp_servers": {"gone": {
        "url": f"http://127.0.0.1:{port}/mcp/secret-path", "headers": {"X-Api-Key": KEY}}}}))
    answer = _call(home, "list_messages", server="gone")
    assert answer["kind"] == "unavailable" and "gone" in answer["error"]
    assert str(port) not in answer["error"] and "secret-path" not in answer["error"]


def test_too_large_and_too_slow_answers_stop(home, monkeypatch):
    big = _call(home, "get_big")
    assert big["kind"] == "unavailable" and "more than 4 MB" in big["error"]
    monkeypatch.setattr(connectors, "CALL_TIMEOUT", 1)
    slow = _call(home, "get_slow")
    assert slow["kind"] == "unavailable" and "in time" in slow["error"]


@pytest.mark.parametrize("status", [401, 403, 429, 500, 302])
def test_a_server_that_refuses_the_key_is_an_answer(home, status):
    class Refuses(BaseHTTPRequestHandler):
        def do_POST(self):
            self.send_response(status)
            self.send_header("Location", "http://127.0.0.1:9/elsewhere")
            self.send_header("Content-Length", str(len(KEY)))
            self.end_headers()
            self.wfile.write(KEY.encode())

        def log_message(self, *_):
            pass

    with ThreadingHTTPServer(("127.0.0.1", 0), Refuses) as server:
        threading.Thread(target=server.serve_forever, daemon=True).start()
        (home / "config.yaml").write_text(safe_dump({"mcp_servers": {"strict": {
            "url": f"http://127.0.0.1:{server.server_port}/mcp", "headers": {"X-Api-Key": KEY}}}}))
        answer = _call(home, "list_messages", server="strict")
        server.shutdown()
    assert answer == {"ok": False, "kind": "unavailable", "error": f"strict answered with HTTP {status}."}


def test_a_config_that_is_a_link_is_not_read(home, tmp_path):
    (home / "config.yaml").rename(tmp_path / "elsewhere.yaml")
    (home / "config.yaml").symlink_to(tmp_path / "elsewhere.yaml")
    answer = _call(home, "list_messages")
    assert answer["kind"] == "unavailable" and str(tmp_path) not in answer["error"]
