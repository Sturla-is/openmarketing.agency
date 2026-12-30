"""On the owner's own computer OMA hosts nothing, so no agent plans or suggests one of its apps."""

import json

import pytest

from agent import prompt_builder
from hermes_cli.oma_campaigns import install
from hermes_cli.oma_campaigns.integrations import brand_candidates, connectable, integration_catalog
from hermes_cli.oma_workspace import app_installs

HOSTED = {"ghost", "listmonk", "openscreen", "shlink", "umami"}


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
    staged.write_text(json.dumps({**config, "name": "Rotafox posts", "kickoff": []}))
    with pytest.raises(ValueError, match="can't host umami. Remove them from `integrations`"):
        install.create(tmp_path, staged)


def test_oma_never_asks_the_host_to_install_an_app(monkeypatch):
    assert app_installs.self_install_apps() == {"listmonk"}
    monkeypatch.setenv("OMA_DESKTOP", "1")
    assert app_installs.self_install_apps() == set()


def test_every_agent_reads_that_there_are_no_hosted_apps_and_a_server_reads_nothing_new(monkeypatch):
    monkeypatch.delenv("OMA_DESKTOP", raising=False)
    server = prompt_builder.build_environment_hints()
    assert "OMA runs as an app" not in server
    monkeypatch.setenv("OMA_DESKTOP", "1")
    assert prompt_builder.build_environment_hints().replace(f"\n\n{prompt_builder.OMA_DESKTOP_HINT}", "") == server
    for name in ("WordPress", "Ghost", "Listmonk", "Umami", "Shlink", "OpenScreen"):
        assert name in prompt_builder.OMA_DESKTOP_HINT
