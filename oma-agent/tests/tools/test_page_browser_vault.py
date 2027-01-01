"""A session whose only browser is a plugin one (Camofox) still gets ``browser_vault``, and no CDP browser tool.

OMA takes ``browser`` out of a campaign role's toolsets once Camofox is its browser, and ``browser_vault`` lives in
that toolset, so a card that told such a role to sign in with it could not be done.
"""

from __future__ import annotations

from types import SimpleNamespace

import pytest

import hermes_yaml as yaml
from agent.browser_page_backend import BrowserPageBackend
from hermes_constants import reset_hermes_home_override, set_hermes_home_override

CDP_TOOLS = {"browser_exec", "browser_cdp", "browser_dialog"}
# What the installer of the releases before this wrote into a Camofox role's profile.
INSTALLED = ["file", "terminal", "web", "skills", "memory", "session_search", "vision", "camofox"]


class _Camofox(BrowserPageBackend):
    name = "camofox"

    def has_page(self, task_id):
        return False

    def evaluate(self, task_id, expression, *, secret):
        raise AssertionError("no page is open")


@pytest.fixture
def role(tmp_path, monkeypatch):
    """The profile of a role installed before this change, with the Camofox plugin loaded."""
    from agent import browser_page_registry
    import tools.schemas  # loads the built-in tools, as the plugin finds them
    from tools import browser_use_cli
    from tools.registry import registry

    # A host that could start Chromium: only the role's toolsets keep the CDP tools away.
    monkeypatch.setattr(browser_use_cli, "browser_exec_available", lambda: True)
    for name in CDP_TOOLS:
        monkeypatch.setattr(registry.get_entry(name), "check_fn", None)
    home = tmp_path / "root" / "profiles" / "demo__publisher"
    home.mkdir(parents=True)
    config = home / "config.yaml"
    config.write_text(yaml.safe_dump({"agent": {"enabled_toolsets": INSTALLED},
                                      "browser": {"camofox": {"user_id": "oma-demo__publisher"}}}), encoding="utf-8")
    registry.register(name="browser_navigate", toolset="camofox", handler=lambda args, **_: "{}",
                      schema={"name": "browser_navigate", "description": "Open a page.",
                              "parameters": {"type": "object", "properties": {}}})
    browser_page_registry.register_provider(_Camofox())
    token = set_hermes_home_override(home)
    yield config
    reset_hermes_home_override(token)
    browser_page_registry._reset_for_tests()
    registry.deregister("browser_navigate")


def _tools(enabled, disabled=None) -> set[str]:
    from tools.schemas import get_tool_definitions

    return {tool["function"]["name"] for tool in get_tool_definitions(
        enabled, disabled, quiet_mode=True, skip_tool_search_assembly=True)}


def test_an_installed_camofox_role_gets_the_vault_from_the_upgrade_alone(role, monkeypatch):
    from cron.scheduler import _resolve_cron_enabled_toolsets
    from hermes_cli.config import load_config_readonly
    from hermes_cli.tools_config import _get_platform_tools
    from tools import toolsets

    monkeypatch.setattr(toolsets, "_plugin_toolset_view", lambda: ({"camofox"}, {}))
    before, config = role.read_bytes(), load_config_readonly()
    # A Kanban card's run or a chat, a scheduled run of the role's own, and a surface that asks for every tool.
    for selected in (sorted(_get_platform_tools(config, "cli")), _resolve_cron_enabled_toolsets({}, config), None):
        tools = _tools(selected)
        assert {"browser_navigate", "browser_vault"} <= tools and not CDP_TOOLS & tools
    assert "browser_vault" not in _tools(_resolve_cron_enabled_toolsets({"enabled_toolsets": ["terminal"]}, config))
    assert role.read_bytes() == before


def test_the_next_sync_of_the_role_keeps_it_that_way(role):
    from hermes_cli.oma_campaigns.settings import enforce_toolset_baseline

    synced = enforce_toolset_baseline(yaml.safe_load(role.read_text(encoding="utf-8")), "demo__publisher")
    assert synced["agent"]["enabled_toolsets"] == INSTALLED


@pytest.mark.parametrize("toolsets", [["terminal"], ["terminal", "file", "web"], []])
def test_a_job_without_a_browser_gets_no_vault(role, toolsets):
    assert not {name for name in _tools(toolsets) if name.startswith("browser_")}


def test_a_role_without_the_plugins_page_backend_gets_no_vault_it_cannot_use(role):
    from agent import browser_page_registry

    browser_page_registry._reset_for_tests()  # an isolated plugin host is refused one
    assert "browser_vault" not in _tools(INSTALLED)


def test_an_explicit_exclusion_still_wins(role):
    assert "browser_vault" not in _tools(INSTALLED, ["browser"])
    assert not {"browser_vault", "browser_navigate"} & _tools(INSTALLED, ["camofox", "browser"])


def test_turning_camofox_off_leaves_the_vault_with_the_cdp_browser(role):
    role.write_text(yaml.safe_dump({"agent": {"enabled_toolsets": ["terminal", "browser", "camofox"]}}), encoding="utf-8")
    assert CDP_TOOLS | {"browser_vault"} <= _tools(["terminal", "browser", "camofox"], ["camofox"])


def test_a_child_of_the_role_gets_the_vault_and_cannot_ask_for_the_cdp_browser(role):
    from agent.subagents.toolsets import _resolve_child_toolsets

    parent = SimpleNamespace(enabled_toolsets=INSTALLED, disabled_toolsets=None, valid_tool_names=_tools(INSTALLED))
    for asked in (None, ["camofox", "browser"]):
        tools = _tools(*_resolve_child_toolsets(parent, asked, "leaf"))
        assert {"browser_navigate", "browser_vault"} <= tools and not CDP_TOOLS & tools
    assert "browser_vault" not in _tools(*_resolve_child_toolsets(parent, ["terminal"], "leaf"))


BOTH = ["terminal", "browser", "camofox"]


@pytest.fixture
def plugin(role, monkeypatch):
    """Camofox as the plugin offers it: only in a profile that has its address."""
    from tools.registry import invalidate_check_fn_cache, registry

    def switch(on):
        monkeypatch.setattr(registry.get_entry("browser_navigate"), "check_fn", lambda: on)
        invalidate_check_fn_cache()

    switch(True)
    return switch


def test_an_agent_with_both_browsers_gets_camofox_alone_while_it_is_set_up(role, plugin):
    role.write_text(yaml.safe_dump({"agent": {"enabled_toolsets": BOTH}}), encoding="utf-8")
    tools = _tools(BOTH)
    assert {"browser_navigate", "browser_vault", "terminal"} <= tools and not CDP_TOOLS & tools
    plugin(False)
    tools = _tools(BOTH)
    assert CDP_TOOLS | {"browser_vault"} <= tools and "browser_navigate" not in tools


def test_a_session_that_selects_only_the_cdp_browser_keeps_it(role, plugin):
    role.write_text(yaml.safe_dump({"agent": {"enabled_toolsets": BOTH}}), encoding="utf-8")
    assert CDP_TOOLS <= _tools(["terminal", "browser"])


@pytest.mark.parametrize("browser", [
    {"use_real_profile": True}, {"cdp_url": "ws://127.0.0.1:9222"}, {"cloud_provider": "browserbase"}, {"use_gateway": True},
])
def test_whoever_chose_another_browser_keeps_it_beside_camofox(role, plugin, browser):
    role.write_text(yaml.safe_dump({"agent": {"enabled_toolsets": BOTH}, "browser": browser}), encoding="utf-8")
    assert CDP_TOOLS | {"browser_navigate"} <= _tools(BOTH)


def test_a_cloud_browser_found_by_its_credentials_stays_beside_camofox(role, plugin, monkeypatch):
    from browser import session_cloud

    role.write_text(yaml.safe_dump({"agent": {"enabled_toolsets": BOTH}}), encoding="utf-8")
    monkeypatch.setattr(session_cloud, "_autodetect_provider", lambda: SimpleNamespace(name="browserbase"))
    assert CDP_TOOLS | {"browser_navigate"} <= _tools(BOTH)


@pytest.mark.parametrize("provider", ["camofox", "", "local"])
def test_a_provider_that_names_no_cloud_browser_is_no_other_choice(role, plugin, provider):
    role.write_text(yaml.safe_dump({"agent": {"enabled_toolsets": BOTH}, "browser": {"cloud_provider": provider}}), encoding="utf-8")
    assert not CDP_TOOLS & _tools(BOTH)
