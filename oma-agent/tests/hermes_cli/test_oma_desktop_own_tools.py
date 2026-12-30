"""On the owner's own computer OMA hosts nothing, so no agent plans or suggests one of its apps."""

import json

import pytest

from agent import prompt_builder
from hermes_cli.oma_campaigns import install, kickoff
from hermes_cli.oma_campaigns.integrations import brand_candidates, connectable, integration_catalog, offers_sign_in, one_click
from hermes_cli.oma_workspace import app_installs, default_tools, server
from hermes_cli.oma_workspace.errors import WorkspaceError

HOSTED = {"ghost", "listmonk", "openscreen", "shlink", "umami"}


@pytest.fixture(autouse=True)
def on_a_server(monkeypatch):
    monkeypatch.delenv("OMA_DESKTOP", raising=False)


@pytest.fixture
def desktop(monkeypatch):
    monkeypatch.setenv("OMA_DESKTOP", "1")


def _brand(home, **fields):
    path = home / "oma" / "brand" / "config.yaml"
    path.parent.mkdir(parents=True)
    path.write_text(json.dumps({"id": "rotafox", "name": "Rotafox", "description": "Shift plans.", **fields}))
    return home


def _connectable():
    return {key for key, row in integration_catalog().items() if connectable(row)}


def test_only_the_apps_that_oma_would_host_are_left_out(monkeypatch):
    server = _connectable()
    monkeypatch.setenv("OMA_DESKTOP", "1")
    assert server - _connectable() == HOSTED
    assert _connectable() < server and "wordpress" in _connectable()


def test_wordpress_can_be_planned_but_no_one_click_sign_in_is_offered(monkeypatch):
    row = integration_catalog()["wordpress"]
    assert one_click(row) and connectable(row)
    monkeypatch.setenv("OMA_DESKTOP", "1")
    assert connectable(row) and not one_click(row)


def test_the_console_offers_no_sign_in_that_can_only_be_refused(monkeypatch):
    rows = integration_catalog().values()
    assert all(offers_sign_in(row) == connectable(row) for row in rows), "nothing changes on a server"
    monkeypatch.setenv("OMA_DESKTOP", "1")
    assert not offers_sign_in(integration_catalog()["wordpress"])
    assert all(one_click(row) or row.get("external_mcp") for row in rows if offers_sign_in(row))


def test_a_hosted_app_in_a_group_beside_a_connectable_tool_is_refused_too(monkeypatch):
    config = {"id": "rotafox-posts", "integrations": ["google-analytics", "umami"],
              "integration_groups": [{"id": "analytics", "name": "Analytics", "needed": "one",
                                      "integrations": ["google-analytics", "umami"]}]}
    assert install._unconnectable_tools(config) == []
    monkeypatch.setenv("OMA_DESKTOP", "1")
    assert install._unconnectable_tools(config) == ["umami"]


def test_omas_own_tools_page_offers_no_hosted_app(tmp_path, monkeypatch):
    monkeypatch.setattr(default_tools.bindings, "load_inventory", lambda: None)
    monkeypatch.setattr(default_tools.bindings, "local_status", lambda *_: ("missing", []))
    assert HOSTED < {app["id"] for app in default_tools._local_apps(tmp_path, {})}
    monkeypatch.setenv("OMA_DESKTOP", "1")
    assert default_tools._local_apps(tmp_path, {}) == []


def test_no_app_is_suggested_for_a_missing_blog_newsletter_or_analytics(tmp_path, desktop):
    home = _brand(tmp_path, channels={"blog": {"status": "not_found"}, "newsletter": {"status": "not_found"}},
                  integrations={"google_analytics": {"status": "not_detected"}})
    assert brand_candidates(home)["local_apps"] == []
    assert brand_candidates(tmp_path / "nobody")["local_apps"] == []


def test_the_brands_own_wordpress_stays_a_candidate_and_its_umami_has_no_connection(tmp_path, desktop):
    seen = {"status": "observed", "evidence": "research/website-integrations.md"}
    result = brand_candidates(_brand(tmp_path, integrations={"wordpress": seen, "umami": seen}))
    assert result["candidates"] == ["wordpress"] and result["unmapped"] == ["umami"] and result["own_credentials"] == []


def test_a_plan_with_a_hosted_app_is_refused_with_the_reason(tmp_path, monkeypatch):
    config = {"id": "rotafox-posts", "integrations": ["github", "umami", "wordpress"]}
    assert install._unconnectable_tools(config) == []
    monkeypatch.setenv("OMA_DESKTOP", "1")
    assert install._unconnectable_tools(config) == ["umami"]
    monkeypatch.setattr(install, "validate_record", lambda *_: None)
    monkeypatch.setattr(install, "_install", lambda *_args, **_kwargs: pytest.fail("It must not be created."))
    staged = tmp_path / "staged.yaml"
    for more, words in (([], "can't host umami. Remove them"), (["telegram"], "can't host umami. The owner can't connect telegram either")):
        staged.write_text(json.dumps({"id": config["id"], "integrations": [*config["integrations"], *more],
                                      "name": "Rotafox posts", "kickoff": []}))
        with pytest.raises(ValueError, match=words):
            install.create(tmp_path, staged)


@pytest.fixture
def created(tmp_path, monkeypatch):
    """Create a campaign from a definition with these tools and groups, and return what would be saved."""
    monkeypatch.setattr(install, "validate_record", lambda *_: None)
    monkeypatch.setattr(install, "_install", lambda _home, _id, definition: definition)
    monkeypatch.setattr(install.product_analytics, "campaign_created", lambda *_: None)

    def create(tools, *groups, **fields):
        staged = tmp_path / "staged.yaml"
        staged.write_text(json.dumps({"id": "rotafox-posts", "name": "Rotafox posts", "kickoff": [], "integrations": tools, **fields,
                                      **({"integration_groups": [_group(*group) for group in groups]} if groups else {})}))
        return install.create(tmp_path, staged)

    return create


def _group(*tools):
    return {"id": "analytics", "name": "Analytics", "needed": "one", "integrations": list(tools)}


def _play(home):
    path = home / "oma" / "plays" / "rotafox-play" / "play.yaml"
    path.parent.mkdir(parents=True)
    path.write_text(json.dumps({"id": "rotafox-play", "integration_groups": [_group("google-analytics", "umami")]}))


def test_the_reason_leads_to_a_plan_that_can_be_created(created, desktop):
    with pytest.raises(ValueError, match="Remove them from `integrations` and from their `integration_groups` group"):
        created(["google-analytics", "umami"], ["google-analytics", "umami"])
    assert created(["google-analytics"], ["google-analytics"])["integrations"] == ["google-analytics"]


def test_a_plays_group_loses_only_the_app_that_oma_would_host(tmp_path, created, monkeypatch):
    _play(tmp_path)
    assert created(["github"], play="rotafox-play")["integrations"] == ["github", "google-analytics", "umami"]
    monkeypatch.setenv("OMA_DESKTOP", "1")
    left = created(["github"], play="rotafox-play")
    assert left["integrations"] == ["github", "google-analytics"] and left["integration_groups"] == [_group("google-analytics")]
    assert kickoff.play_tools(tmp_path, {"play": "rotafox-play"}) == ["google-analytics"], "also before the plan is written"


def test_the_owner_can_neither_find_nor_add_a_hosted_app(tmp_path, monkeypatch):
    def found():
        return {row["id"] for name in HOSTED for row in server.campaign_integration_catalog(f"q={name}")["results"]}

    assert HOSTED <= found()
    monkeypatch.setenv("OMA_DESKTOP", "1")
    assert not HOSTED & found()
    with pytest.raises(WorkspaceError, match="can’t host Umami on this computer"):
        server.update_campaign_integrations(tmp_path, "rotafox-posts", {"revision": "0" * 64, "integration_id": "umami", "action": "add"}, None)


def test_an_oma_managed_app_is_refused_with_the_reason(tmp_path, desktop):
    with pytest.raises(Exception, match="can’t host Umami on this computer"):
        server.preflight_integration_binding(tmp_path / "oma", "rotafox-posts", "umami", {"source": "oma-managed", "app_id": "umami"}, lambda: None)


def test_oma_never_asks_the_host_to_install_an_app(monkeypatch):
    assert app_installs.self_install_apps() == {"listmonk"}
    monkeypatch.setenv("OMA_DESKTOP", "1")
    assert app_installs.self_install_apps() == set()


def test_every_agent_reads_that_there_are_no_hosted_apps_and_a_server_reads_nothing_new(monkeypatch):
    server = prompt_builder.build_environment_hints()
    assert "OMA runs as an app" not in server
    monkeypatch.setenv("OMA_DESKTOP", "1")
    assert prompt_builder.build_environment_hints().replace(f"\n\n{prompt_builder.OMA_DESKTOP_HINT}", "") == server
    for name in ("WordPress", "Ghost", "Listmonk", "Umami", "Shlink", "OpenScreen"):
        assert name in prompt_builder.OMA_DESKTOP_HINT
