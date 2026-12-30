"""On the owner's own computer OMA hosts nothing, so no agent plans or suggests one of its apps."""

import json
from hashlib import sha256
from threading import Lock

import pytest

from agent import prompt_builder
from hermes_cli.oma_campaigns import install, kickoff
from hermes_cli.oma_campaigns.integrations import brand_candidates, connectable, hosted_only, integration_catalog
from hermes_cli.oma_workspace import app_installs, default_tools, server
from hermes_cli.oma_workspace.errors import WorkspaceError

HOSTED = {"ghost", "listmonk", "openscreen", "shlink", "umami", "wordpress"}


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


def test_only_the_apps_that_oma_would_host_lose_their_connection(monkeypatch):
    on_server = _connectable()
    monkeypatch.setenv("OMA_DESKTOP", "1")
    assert on_server - _connectable() == HOSTED and _connectable() < on_server
    assert {key for key, row in integration_catalog().items() if hosted_only(row)} == HOSTED


def test_nothing_waits_for_a_wordpress_that_the_owner_cant_connect(monkeypatch):
    alone, choice = {"id": "rotafox-posts", "integrations": ["github", "wordpress"]}, _group("github", "wordpress")
    assert install._unconnectable_tools(alone) == []
    monkeypatch.setenv("OMA_DESKTOP", "1")
    assert install._unconnectable_tools(alone) == ["wordpress"]
    assert install._unconnectable_tools({**alone, "integration_groups": [choice]}) == ["wordpress"], "nor as one of several choices"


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
    assert HOSTED == {app["id"] for app in default_tools._local_apps(tmp_path, {})}
    monkeypatch.setenv("OMA_DESKTOP", "1")
    assert default_tools._local_apps(tmp_path, {}) == []


def test_no_app_is_suggested_for_a_missing_blog_newsletter_or_analytics(tmp_path, desktop):
    home = _brand(tmp_path, channels={"blog": {"status": "not_found"}, "newsletter": {"status": "not_found"}},
                  integrations={"google_analytics": {"status": "not_detected"}})
    assert brand_candidates(home)["local_apps"] == []
    assert brand_candidates(tmp_path / "nobody")["local_apps"] == []


def test_the_brands_own_wordpress_and_umami_have_no_connection(tmp_path, desktop):
    seen = {"status": "observed", "evidence": "research/website-integrations.md"}
    result = brand_candidates(_brand(tmp_path, integrations={"wordpress": seen, "umami": seen}))
    assert result["candidates"] == result["own_credentials"] == [] and result["unmapped"] == ["umami", "wordpress"]


def test_a_plan_with_a_hosted_app_is_refused_with_the_reason(tmp_path, monkeypatch):
    config = {"id": "rotafox-posts", "integrations": ["github", "umami", "gemini"]}
    assert install._unconnectable_tools(config) == []
    monkeypatch.setenv("OMA_DESKTOP", "1")
    assert install._unconnectable_tools(config) == ["umami"]
    managed = {**config, "connections": {"umami": {"source": "oma-managed", "app_id": "umami"}}}
    assert install._unconnectable_tools(managed) == ["umami"], "nor with the connection it had on a server"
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


def _play(home, *group):
    path = home / "oma" / "plays" / "rotafox-play" / "play.yaml"
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps({"id": "rotafox-play", "integration_groups": [_group(*group)]}))


def test_a_play_with_a_misspelled_tool_in_a_group_is_still_refused_on_a_server(created, tmp_path):
    _play(tmp_path, "google-analytics", "no-such-tool")
    with pytest.raises(ValueError, match="at least 2 tools"):
        created([], play="rotafox-play")


def test_the_reason_leads_to_a_plan_that_can_be_created(created, desktop):
    with pytest.raises(ValueError, match="Remove them from `integrations` and from their `integration_groups` group"):
        created(["google-analytics", "umami"], ["google-analytics", "umami"])
    with pytest.raises(ValueError, match="at least 2 tools"):
        created(["google-analytics"], ["google-analytics"])
    assert created(["google-analytics"])["integrations"] == ["google-analytics"]


def test_a_plays_group_loses_only_the_app_that_oma_would_host(tmp_path, created, monkeypatch):
    _play(tmp_path, "google-analytics", "umami")
    assert created(["github"], play="rotafox-play")["integrations"] == ["github", "google-analytics", "umami"]
    monkeypatch.setenv("OMA_DESKTOP", "1")
    left = created(["github"], play="rotafox-play")
    assert left["integrations"] == ["github", "google-analytics"] and left["integration_groups"] == [_group("google-analytics")]
    assert kickoff.play_tools(tmp_path, {"play": "rotafox-play"}) == ["google-analytics"], "also before the plan is written"
    _play(tmp_path, "wordpress", "ghost")
    assert "integration_groups" not in created(["github"], play="rotafox-play"), "nothing of it can be connected there"


def test_the_owner_finds_no_hosted_app(monkeypatch):
    def found():
        full = {row["id"] for row in server.campaign_integration_catalog()}
        return full | {row["id"] for name in HOSTED for row in server.campaign_integration_catalog(f"q={name}")["results"]}

    assert HOSTED <= found()
    monkeypatch.setenv("OMA_DESKTOP", "1")
    assert not HOSTED & found()


def test_the_campaigns_settings_add_no_hosted_app_and_keep_an_old_one(tmp_path, desktop):
    home = tmp_path / "campaigns" / "rotafox-posts"
    home.mkdir(parents=True)
    (home / "config.yaml").write_text("id: rotafox-posts\nname: Rotafox posts\nintegrations: [github, ghost]\n")

    def save(*tools):
        revision = server.campaign_configuration((home / "config.yaml").read_bytes())["revision"]
        return server.update_campaign_configuration(tmp_path, "rotafox-posts", {
            "revision": revision, "provider": "", "modelId": "", "baseUrl": "", "setModelKey": False,
            "integrations": list(tools)})

    with pytest.raises(WorkspaceError, match="can’t host Umami, WordPress on"):
        save("github", "ghost", "umami", "wordpress")
    save("github", "ghost", "linkedin")
    assert "umami" not in (text := (home / "config.yaml").read_text()) and "linkedin" in text

    def add(tool):
        source = (home / "config.yaml").read_bytes()
        server.update_campaign_integrations(tmp_path, "rotafox-posts", {
            "revision": sha256(source).hexdigest(), "integration_id": tool, "action": "add"}, Lock())

    for tool, reason in (("umami", "can’t host Umami on this computer"), ("ghost", "already part of the campaign")):
        with pytest.raises(WorkspaceError, match=reason):
            add(tool)


def test_an_oma_managed_app_is_refused_with_the_reason(tmp_path, desktop):
    with pytest.raises(Exception, match="can’t host Umami on this computer"):
        server.preflight_integration_binding(tmp_path / "oma", "rotafox-posts", "umami", {"source": "oma-managed", "app_id": "umami"}, lambda: None)


def test_oma_never_asks_the_host_to_install_an_app(monkeypatch):
    assert app_installs.self_install_apps() == {"listmonk"}
    monkeypatch.setenv("OMA_DESKTOP", "1")
    assert app_installs.self_install_apps() == set()


def test_every_agent_reads_that_there_are_no_hosted_apps_and_a_server_reads_nothing_new(monkeypatch):
    on_server = prompt_builder.build_environment_hints()
    assert "OMA runs as an app" not in on_server
    monkeypatch.setenv("OMA_DESKTOP", "1")
    assert prompt_builder.build_environment_hints().replace(f"\n\n{prompt_builder.OMA_DESKTOP_HINT}", "") == on_server
    for name in ("WordPress", "Ghost", "Listmonk", "Umami", "Shlink", "OpenScreen"):
        assert name in prompt_builder.OMA_DESKTOP_HINT
