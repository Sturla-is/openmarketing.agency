"""Alternative tools for one job (`integration_groups`) and tools with their own MCP server (`external_mcp`).

The owner chooses among the tools of a group: none is linked by itself, and one connected tool is enough."""

import copy
from hashlib import sha256
import importlib.util
import json
from pathlib import Path
from threading import Lock

from hermes_yaml import safe_dump, safe_load
import pytest

from hermes_cli.config import atomic_config_write
from hermes_cli.oma_campaigns import connect_waits, install, kickoff, plan_review, tool_groups, tool_links
from hermes_cli.oma_campaigns.integrations import brand_candidates, connectable, integration_catalog
from hermes_cli.oma_campaigns.schema import validate_record
from hermes_cli.oma_campaigns.source import read_mapping
from hermes_cli.oma_workspace import external_mcp, onboarding, server
from hermes_cli.oma_workspace.errors import WorkspaceError
from tests import oma_campaign_fixtures
from tools.mcp_approved_http import checked_auth_headers

bundle = oma_campaign_fixtures.bundle
PLAYS = Path(__file__).resolve().parents[2] / "oma-bundle/skills/oma/oma-campaigns/scripts/plays.py"
VIDEO = ["fal-ai", "higgsfield-mcp", "kling", "byte-plus-ark", "openrouter"]
GROUP = {"id": "video-generation", "name": "Video generation", "needed": "one", "integrations": VIDEO}
ENDPOINT = "workspace_" + "a" * 32


@pytest.fixture
def campaign(tmp_path, monkeypatch):
    """A saved campaign with one Instant tool of its own and the video group; Composio has the named accounts."""
    home = tmp_path / "hermes"
    path = home / "oma/campaigns/test/config.yaml"
    path.parent.mkdir(parents=True)
    signed_in = set()
    monkeypatch.setattr(server, "query_campaign_composio",
                        lambda _root, slugs, **_: (True, {slug: slug in signed_in for slug in slugs}, None))

    def save(**fields):
        path.write_text(safe_dump({"id": "test", "name": "Test", "integrations": ["firecrawl", *VIDEO],
                                   "integration_groups": [GROUP], **fields}))

    save()
    return home, path, signed_in, save


def _remove(home, path, tool):
    server.update_campaign_integrations(home / "oma", "test", {
        "revision": sha256(path.read_bytes()).hexdigest(), "integration_id": tool, "action": "remove"}, Lock())
    return safe_load(path.read_text())


def test_nothing_in_a_group_is_linked_until_the_owner_chooses(campaign):
    home, path, signed_in, save = campaign
    signed_in.add("higgsfield_mcp")  # Signed in, but maybe for another campaign.
    result = server.campaign_tool_connections(home / "oma", "test", Lock())
    linked = {row["id"] for row in result["integrations"] if row["binding"]}
    assert linked == {"firecrawl"}, "an Instant tool outside a group still links by itself"
    assert safe_load(path.read_text())["integration_connections"]["composio"]["integrations"] == ["firecrawl"]
    # A caller that names one of them, such as after a concurrent edit put it in a group, links nothing either.
    assert server.default_composio_bindings(home / "oma", "test", ["fal-ai"], Lock()) is False

    save(integration_groups=[])
    result = server.campaign_tool_connections(home / "oma", "test", Lock())
    assert {"fal-ai", "higgsfield-mcp", "openrouter"} <= {row["id"] for row in result["integrations"] if row["binding"]}


def test_the_tools_response_names_the_groups_and_how_a_tool_connects(campaign):
    home, _, _, save = campaign
    result = server.campaign_tool_connections(home / "oma", "test")
    assert result["groups"] == [GROUP]
    rows = {row["id"]: row for row in result["integrations"]}
    assert "group" not in rows["firecrawl"] and "external_mcp" not in rows["firecrawl"]
    assert {rows[tool]["group"] for tool in VIDEO} == {"video-generation"}
    assert rows["kling"]["external_mcp"] == integration_catalog()["kling"]["external_mcp"]
    assert rows["kling"]["connectable"] is True and rows["byte-plus-ark"]["connectable"] is False

    save(integrations=["firecrawl"], integration_groups=[])
    result = server.campaign_tool_connections(home / "oma", "test")
    assert "groups" not in result and all("group" not in row for row in result["integrations"])


def test_one_connected_tool_is_enough_for_a_group(campaign):
    home, _, _, save = campaign
    names = {tool: integration_catalog()[tool]["name"] for tool in VIDEO}
    waiting = tool_links.link_connected_tools(home, "test")
    assert waiting == {"connected": ["Firecrawl"], "not_connected": list(names.values())}

    save(integration_connections={"composio": {"source": "composio", "integrations": ["fal-ai"]}})
    chosen = tool_links.link_connected_tools(home, "test")
    assert chosen["connected"] == ["Firecrawl", names["fal-ai"]] and chosen["not_connected"] == []
    assert chosen["optional"] == [name for tool, name in names.items() if tool != "fal-ai"]

    save(integration_groups=[{**GROUP, "needed": "none"}])
    nobody = tool_links.link_connected_tools(home, "test")
    assert nobody["not_connected"] == [] and nobody["optional"] == list(names.values())


def test_a_chosen_mcp_server_satisfies_the_group_also_where_the_registry_cant_be_read(campaign, monkeypatch):
    home, _, _, save = campaign
    save(integration_connections={"kling": {"source": "external-mcp", "endpoint_id": ENDPOINT}})
    # An agent's process has no access to the owner's registered servers.
    result = tool_links.link_connected_tools(home, "test")
    assert "Kling" in result["connected"] and result["not_connected"] == []
    # Where it can be read, a server that was revoked no longer counts.
    monkeypatch.setattr(external_mcp, "available", lambda _home: True)
    monkeypatch.setattr(external_mcp, "entries", lambda _home: {})
    assert "Kling" in tool_links.link_connected_tools(home, "test")["not_connected"]


def test_removing_tools_updates_the_group_and_the_last_one_ends_it(campaign):
    home, path, _, save = campaign
    save(integrations=["firecrawl", "fal-ai", "kling"], integration_groups=[{**GROUP, "integrations": ["fal-ai", "kling"]}])
    assert _remove(home, path, "firecrawl")["integration_groups"] == [{**GROUP, "integrations": ["fal-ai", "kling"]}]
    left = _remove(home, path, "fal-ai")
    assert left["integrations"] == ["kling"] and left["integration_groups"] == [{**GROUP, "integrations": ["kling"]}]
    assert "integration_groups" not in _remove(home, path, "kling")


def test_adding_a_tool_again_puts_it_back_in_the_group_of_its_play(campaign, monkeypatch):
    """Outside the group it would hold back the start, and an Instant one would link itself to the owner's wallet."""
    home, path, _, _ = campaign
    monkeypatch.setattr(server, "play_groups", lambda home, config: [GROUP])

    def add(tool):
        server.update_campaign_integrations(home / "oma", "test", {
            "revision": sha256(path.read_bytes()).hexdigest(), "integration_id": tool, "action": "add"}, Lock())
        return safe_load(path.read_text())

    for tool in VIDEO:
        _remove(home, path, tool)
    assert add("fal-ai")["integration_groups"] == [{**GROUP, "integrations": ["fal-ai"]}]
    assert add("kling")["integration_groups"] == [{**GROUP, "integrations": ["fal-ai", "kling"]}]
    assert add("slack")["integration_groups"] == [{**GROUP, "integrations": ["fal-ai", "kling"]}]
    rows = {row["id"]: row for row in server.campaign_tool_connections(home / "oma", "test", Lock())["integrations"]}
    assert rows["fal-ai"]["binding"] is None and rows["fal-ai"]["group"] == "video-generation"


def test_a_new_campaign_gets_its_plays_group_when_the_definition_leaves_it_out(bundle, monkeypatch, tmp_path):
    from hermes_cli.oma_campaigns import install

    _, source, main = bundle
    record = source / "campaigns/demo/config.yaml"
    config = {**read_mapping(record), "integrations": ["github", "fal-ai"]}
    record.unlink()
    record.parent.rmdir()
    definition = tmp_path / "demo.yaml"
    definition.write_text(safe_dump(config))
    monkeypatch.setattr(install, "play_groups", lambda home, config: [GROUP])
    assert main(["create", str(definition)]) == 0
    saved = read_mapping(record)
    assert saved["integration_groups"] == [GROUP] and saved["integrations"][0] == "github"
    assert set(saved["integrations"]) == {"github", *VIDEO}


def test_new_campaign_settings_take_dropped_tools_out_of_the_group(campaign):
    home, path, _, _ = campaign
    server.update_campaign_configuration(home / "oma", "test", {
        "revision": sha256(path.read_bytes()).hexdigest(), "provider": "", "modelId": "", "baseUrl": "",
        "setModelKey": False, "integrations": ["fal-ai", "openrouter"]})
    assert safe_load(path.read_text())["integration_groups"] == [{**GROUP, "integrations": ["fal-ai", "openrouter"]}]


def test_a_tool_added_again_in_the_campaign_settings_returns_to_its_group_and_links_nothing(campaign, monkeypatch):
    """The settings save the whole list at once. fal.ai outside its group would link itself to the owner's wallet."""
    home, path, _, _ = campaign
    monkeypatch.setattr(server, "play_groups", lambda home, config: [GROUP])

    def choose(*tools):
        server.update_campaign_configuration(home / "oma", "test", {
            "revision": sha256(path.read_bytes()).hexdigest(), "provider": "", "modelId": "", "baseUrl": "",
            "setModelKey": False, "integrations": list(tools)})
        return safe_load(path.read_text()).get("integration_groups")

    assert choose("firecrawl", "kling") == [{**GROUP, "integrations": ["kling"]}]
    assert choose("firecrawl", "kling", "fal-ai") == [{**GROUP, "integrations": ["kling", "fal-ai"]}]
    assert choose("firecrawl") is None
    assert choose("firecrawl", "fal-ai") == [{**GROUP, "integrations": ["fal-ai"]}]
    rows = {row["id"]: row for row in server.campaign_tool_connections(home / "oma", "test", Lock())["integrations"]}
    assert rows["fal-ai"]["binding"] is None and rows["firecrawl"]["binding"]


def test_a_tool_that_needs_the_owners_key_is_one_choice_of_a_group_and_never_alone(bundle, capsys, tmp_path):
    _, source, main = bundle
    record = source / "campaigns/demo/config.yaml"
    config = read_mapping(record)
    definition = tmp_path / "demo.yaml"

    def create(**fields):
        definition.write_text(safe_dump({**config, **fields}))
        code = main(["create", str(definition)])
        return code, capsys.readouterr()

    code, output = create(integrations=["byte-plus-ark", "github"])
    assert code == 1 and "can't connect byte-plus-ark" in output.err
    own_keys = {**GROUP, "integrations": ["byte-plus-ark", "vercel"]}
    code, output = create(integrations=["byte-plus-ark", "vercel"], integration_groups=[own_keys])
    assert code == 1 and "can't connect byte-plus-ark, vercel" in output.err

    record.unlink()
    record.parent.rmdir()
    code, output = create(integrations=VIDEO, integration_groups=[GROUP])
    assert code == 0, output.err
    assert read_mapping(record)["integration_groups"] == [GROUP]
    assert json.loads(output.out)["integration_groups"] == [GROUP]


@pytest.mark.parametrize(("groups", "problem"), [
    ([{**GROUP, "integrations": ["fal-ai", "github"]}], "add github to `integrations` too"),
    ([GROUP, {**GROUP, "id": "stills", "integrations": ["fal-ai", "firecrawl"]}], "fal-ai is already in"),
    ([GROUP, {**GROUP, "integrations": ["firecrawl", "slack"]}], "already has the id"),
    ([{**GROUP, "integrations": ["fal-ai"]}], "at least 2 tools"),
    ([{**GROUP, "integrations": ["fal-ai", "no-such-tool"]}], "not a tool in the integration catalog"),
    ([{**GROUP, "needed": "two"}], "needed must be"),
    ([{**GROUP, "id": "Video generation"}], "id must be"),
    ([{**GROUP, "name": " "}], "name must be"),
    ([{**GROUP, "note": "x"}], "unknown field 'note'"),
    (["video"], "must be a mapping"),
    ({"video": VIDEO}, "must be a list"),
])
def test_creation_and_plays_refuse_a_group_that_cannot_work(tmp_path, groups, problem):
    definition = tmp_path / "test.yaml"
    definition.write_text(safe_dump({"id": "test", "integrations": ["firecrawl", "slack", *VIDEO], "integration_groups": groups}))
    with pytest.raises(ValueError, match="tool groups need a change") as refused:
        install.create(tmp_path, definition)
    assert problem in str(refused.value)
    if "integrations` too" not in problem:  # A play has no list of its own to declare them in.
        assert any(problem in error for error in _play_errors(groups))


def test_an_alias_is_the_same_tool_in_a_group():
    alias, tool = next((alias, key) for key, row in integration_catalog().items() for alias in row.get("aliases", ()))
    record = {"integrations": [tool, "fal-ai"], "integration_groups": [{**GROUP, "integrations": [alias, "fal-ai"]}]}
    assert tool_groups.problems(record["integration_groups"], selected=record["integrations"]) == []
    assert tool_groups.groups(record)[0]["integrations"] == [tool, "fal-ai"]
    twice = [{**GROUP, "integrations": [alias, tool]}]
    assert any("already in" in problem for problem in tool_groups.problems(twice, selected=[tool]))


def test_a_saved_record_may_keep_a_group_of_one_tool(bundle):
    _, source, _ = bundle
    path = source / "campaigns/demo/config.yaml"
    one = {**GROUP, "integrations": ["kling"]}
    record = {**read_mapping(path), "integrations": ["kling"], "integration_groups": [one]}
    validate_record("campaign", record, path)
    with pytest.raises(ValueError, match="integration_groups"):
        validate_record("campaign", {**record, "integration_groups": [{**one, "integrations": []}]}, path)


def _play_errors(groups) -> list[str]:
    spec = importlib.util.spec_from_file_location("oma_plays_script", PLAYS)
    plays = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(plays)
    report = plays.Report()
    plays._check_integration_groups({"integration_groups": groups}, "play.yaml", report)
    return report.errors


def test_a_play_can_declare_a_group_and_validation_checks_it(tmp_path, capsys, monkeypatch):
    spec = importlib.util.spec_from_file_location("oma_plays_script", PLAYS)
    plays = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(plays)
    home = tmp_path / "home"
    monkeypatch.setattr("sys.argv", ["plays.py", "new", "films", "--from", "product-social", "--home", str(home)])
    assert plays.main() == 0
    path = home / "oma/plays/films/play.yaml"
    data = {key: value for key, value in read_mapping(path).items() if key != "integration_groups"}

    def validate(groups):
        path.write_text(safe_dump({**data, "integration_groups": groups}))
        capsys.readouterr()
        monkeypatch.setattr("sys.argv", ["plays.py", "validate", "films", "--json", "--home", str(home)])
        plays.main()
        return [error for error in json.loads(capsys.readouterr().out)["errors"] if "integration_groups" in error]

    assert validate([GROUP]) == []
    assert validate([{**GROUP, "integrations": ["fal-ai", "no-such-tool"]}])
    assert "without their own key" in validate([{**GROUP, "integrations": ["byte-plus-ark", "vercel"]}])[0]


def test_the_tools_of_the_plays_groups_show_before_the_campaigns_plan_is_written(bundle, monkeypatch):
    home, source, _ = bundle
    atomic_config_write(home / "oma/plays/films/play.yaml", {
        "requires": [{"channel": "youtube", "mode": "write"}], "integration_groups": [GROUP]})
    path = source / "campaigns/demo/config.yaml"
    atomic_config_write(path, {**read_mapping(path), "play": "films"})
    before = path.read_bytes()
    monkeypatch.setattr(onboarding, "setup_states", lambda _home: {"demo": "planning"})
    monkeypatch.setattr(server, "query_campaign_composio", lambda _root, slugs, **_: (True, dict.fromkeys(slugs, False), None))

    early = server.campaign_tool_connections(source, "demo", Lock())
    assert early["early"] is True and early["groups"] == [GROUP]
    assert [row["id"] for row in early["integrations"]] == ["youtube", *VIDEO]
    assert path.read_bytes() == before
    assert tool_links.link_connected_tools(home, "demo")["not_connected"][0] == "YouTube"
    # A play that is out of order never hides the campaign's tools.
    monkeypatch.setattr(kickoff, "_play", lambda *_: {"integration_groups": [3, {"integrations": 4}, {**GROUP, "integrations": ["gone", "kling"]}]})
    assert kickoff.play_tools(home, {}) == ["kling"]


def test_a_card_that_waits_for_a_group_resumes_with_one_of_its_tools(monkeypatch, bundle):
    from hermes_cli import kanban_db as kb
    from hermes_cli.kanban_db_connect import connect_closing

    home, source, main = bundle
    path = source / "campaigns/demo/config.yaml"
    record = {**read_mapping(path), "integrations": ["youtube", *VIDEO], "integration_groups": [GROUP], "model": "provider/test-model"}
    atomic_config_write(path, record)
    assert main(["install", "demo"]) == 0
    assert main(["lifecycle", "demo", "resumed"]) == 0
    board, connections = "campaign-demo", {}
    monkeypatch.setattr(connect_waits, "_connected", lambda _config: connections)

    def blocked(tools):
        with connect_closing(board=board) as conn:
            task = kb.create_task(conn, title="Make the film", assignee="demo__publisher")
            claim = kb.claim_task(conn, task, expect_assignee="demo__publisher")
            assert kb.block_task(conn, task, reason="Connect one.", kind="needs_input", expected_run_id=claim.current_run_id,
                                 tools=dict.fromkeys(tools))
        return task

    film, post, chosen = blocked(["fal-ai", "kling"]), blocked(["youtube", "kling"]), blocked(["fal-ai"])
    connections["kling"] = "fingerprint"
    assert connect_waits.resume_connected(home, board, read_mapping(path)) == [film]
    with connect_closing(board=board) as conn:
        assert kb.list_comments(conn, film)[-1].body.startswith("Kling is connected")
        assert {kb.get_task(conn, task).status for task in (post, chosen)} == {"blocked"}


def test_the_plan_review_knows_which_tools_are_alternatives(bundle):
    home, source, _ = bundle
    path = source / "campaigns/demo/config.yaml"
    assert "groups" not in plan_review.plan_tools(home, "demo")
    atomic_config_write(path, {**read_mapping(path), "integrations": VIDEO, "integration_groups": [GROUP]})
    assert plan_review.plan_tools(home, "demo")["groups"] == [GROUP]


def test_every_tool_with_its_own_mcp_server_has_an_address_and_sign_in_oma_accepts():
    tools = {key: row for key, row in integration_catalog().items() if "external_mcp" in row}
    assert "kling" in tools
    for key, row in tools.items():
        connection = copy.deepcopy(row["external_mcp"])
        assert connection["url"].startswith("https://") and connection["auth"] in ("oauth", "header"), key
        assert connection.keys() == {"url", "auth", *(["header"] if connection["auth"] == "header" else [])}, key
        headers = {connection["header"]: "fixture"} if connection["auth"] == "header" else {}
        assert checked_auth_headers(headers) == headers
        entry = external_mcp._entry(row["name"], connection["url"], headers, auth="oauth" if not headers else "headers")
        assert entry.url == connection["url"] and connectable(row), key


def test_the_catalog_search_and_the_planner_get_a_tools_own_mcp_server(tmp_path):
    found = {row["id"]: row for row in server.campaign_integration_catalog("q=kling")["results"]}
    assert found["kling"]["external_mcp"] == integration_catalog()["kling"]["external_mcp"]
    assert found["kling"]["connectable"] is True and found["kling"]["slug"] is None
    assert "external_mcp" not in server.campaign_integration_catalog("q=slack&limit=1")["results"][0]
    listed = brand_candidates(tmp_path)["external_mcp"]
    assert {"id": "kling", "name": "Kling", "auth": integration_catalog()["kling"]["external_mcp"]["auth"]} in listed


def test_its_own_mcp_server_is_no_composio_sign_in(campaign, monkeypatch):
    """A toolkit that needs the owner's key in Composio stays so there, also when its provider has an MCP server."""
    home, _, _, _ = campaign
    row = {**integration_catalog()["byte-plus-ark"], "external_mcp": {"url": "https://mcp.example.test/mcp", "auth": "oauth"}}
    monkeypatch.setitem(integration_catalog(), "byte-plus-ark", row)
    monkeypatch.setattr(server, "composio_credentials", lambda _root: ({"url": "https://composio.test", "header": "x"}, "key"))
    monkeypatch.setattr(server, "composio_accounts", lambda *_: {})
    monkeypatch.setattr(server, "toolkit_sign_in_link", lambda *_: pytest.fail("no link exists for this toolkit"))
    with pytest.raises(WorkspaceError, match="no one-click sign-in"):
        server.campaign_tool_sign_in(home / "oma", "test", {"integration_id": "byte-plus-ark"})
