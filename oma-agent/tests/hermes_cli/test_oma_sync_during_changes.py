"""A sync while something else writes the same profiles, such as the default plugins' install that goes on in the
background after a campaign was created: the sync reads the profile again instead of failing the campaign's setup."""

import pytest

from hermes_cli import default_plugins
from hermes_cli.config import atomic_config_replace, read_user_config_raw
from hermes_cli.oma_campaigns import sync
from hermes_cli.oma_campaigns.source import read_mapping
from tests import oma_campaign_fixtures

bundle = oma_campaign_fixtures.bundle
LEAD, WORKER = "demo__orchestrator", "demo__worker"


@pytest.fixture
def installed_campaign(bundle, monkeypatch):
    """The installed demo campaign, whose roles have a new setting to sync."""
    home, source, main = bundle
    monkeypatch.setattr(sync, "PROFILE_WAITS", (0, 0, 0))
    assert main(["install", "demo"]) == 0
    sync.sync_campaign(home, "demo")
    for agent in (LEAD, WORKER):
        record = source / "agents" / agent / "config.yaml"
        saved = read_mapping(record)
        atomic_config_replace(record, {**saved, "agent": {**saved["agent"], "reasoning_effort": "high"}})
    return home, source


def native(home, agent):
    return read_user_config_raw(home / "profiles" / agent / "config.yaml")


def effort(home, agent):
    return native(home, agent)["agent"].get("reasoning_effort")


def interrupt(monkeypatch, step, write, *, times):
    """Let *write* run right after the sync's *step*, the first *times* times; returns how often the step ran."""
    original, calls = getattr(sync, step), []

    def interrupted(*args, **kwargs):
        result = original(*args, **kwargs)
        calls.append(args)
        if len(calls) <= times:
            write(len(calls))
        return result

    monkeypatch.setattr(sync, step, interrupted)
    return calls


def plugin_install(home, agent):
    """What the background install records in a role's settings, one plugin after another."""
    return lambda count: default_plugins._record(home / "profiles" / agent, {f"plugin-{count}"})


def test_a_campaign_is_synced_although_its_plugins_are_still_being_installed(installed_campaign, monkeypatch):
    home, _ = installed_campaign
    # Once planned, the lead's profile changes, then the one of a role planned after it.
    interrupt(monkeypatch, "_plan_agent", plugin_install(home, LEAD), times=2)
    assert {LEAD, WORKER} <= set(sync.sync_campaign(home, "demo")["updated_agents"])
    assert (effort(home, LEAD), effort(home, WORKER)) == ("high", "high")
    assert {"plugin-1", "plugin-2"} <= set(native(home, LEAD)["_default_plugins_installed"]), "the install's record stays"


def test_a_change_after_the_first_role_was_written_still_reports_every_role(installed_campaign, monkeypatch):
    home, _ = installed_campaign
    interrupt(monkeypatch, "_apply", plugin_install(home, WORKER), times=1)
    assert {LEAD, WORKER} <= set(sync.sync_campaign(home, "demo")["updated_agents"])
    assert (effort(home, LEAD), effort(home, WORKER)) == ("high", "high")


def test_one_role_and_inherited_settings_are_synced_the_same_way(installed_campaign, monkeypatch):
    home, _ = installed_campaign
    with monkeypatch.context() as patch:
        interrupt(patch, "_plan_agent", plugin_install(home, WORKER), times=1)
        assert sync.sync_agent(home, WORKER)["updated"]
    assert effort(home, WORKER) == "high"

    atomic_config_replace(home / "config.yaml", {**read_user_config_raw(home / "config.yaml"), "timezone": "Europe/Berlin"})
    interrupt(monkeypatch, "_plan_inheritance", plugin_install(home, LEAD), times=1)
    assert sync.sync_default_inheritance(home) == ["demo"]
    assert native(home, LEAD)["timezone"] == native(home, WORKER)["timezone"] == "Europe/Berlin"


def test_the_campaign_lists_the_keys_of_the_profile_that_was_synced(installed_campaign, monkeypatch):
    home, source = installed_campaign
    path = home / "profiles" / WORKER / "config.yaml"

    def add_tool(_count):
        saved = read_user_config_raw(path)
        servers = {**saved.get("mcp_servers", {}), "late": {"url": "https://late.example.com/mcp", "headers": {"X-Key": "${LATE_TOOL_TOKEN}"}}}
        atomic_config_replace(path, {**saved, "mcp_servers": servers})

    interrupt(monkeypatch, "_plan_agent", add_tool, times=1)
    sync.sync_agent(home, WORKER)
    assert "late" in native(home, WORKER)["mcp_servers"]
    assert "LATE_TOOL_TOKEN" in read_mapping(source / "campaigns/demo/config.yaml")["all-keys"]


def test_a_change_right_before_the_profile_is_replaced_is_kept(installed_campaign, monkeypatch):
    home, _ = installed_campaign
    interrupt(monkeypatch, "apply_role_skills", plugin_install(home, WORKER), times=1)
    assert sync.sync_agent(home, WORKER)["updated"]
    assert effort(home, WORKER) == "high"
    assert "plugin-1" in native(home, WORKER)["_default_plugins_installed"]


def test_a_profile_that_never_settles_fails_as_before(installed_campaign, monkeypatch):
    home, _ = installed_campaign
    calls = interrupt(monkeypatch, "_plan_agent", plugin_install(home, LEAD), times=10_000)
    with pytest.raises(sync.StaleRecord, match="native profile changed"):
        sync.sync_campaign(home, "demo")
    assert len([args for args in calls if args[1] == LEAD]) == len(sync.PROFILE_WAITS) + 1
    assert effort(home, WORKER) != "high", "nothing was written"


def test_settings_the_owner_saves_during_a_sync_are_never_retried_over(installed_campaign, monkeypatch):
    home, source = installed_campaign
    record = source / "agents" / LEAD / "config.yaml"
    calls = interrupt(monkeypatch, "_plan_agent", lambda _count: atomic_config_replace(
        record, {**read_mapping(record), "description": "Changed by the owner."}), times=1)
    with pytest.raises(sync.StaleRecord, match="saved agent record changed"):
        sync.sync_campaign(home, "demo")
    assert len([args for args in calls if args[1] == LEAD]) == 1
