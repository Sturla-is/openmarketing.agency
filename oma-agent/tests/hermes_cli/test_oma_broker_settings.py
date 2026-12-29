"""Settings through the broker: a short list to read, a shorter one to change, and never a key."""

import argparse

import pytest

from hermes_cli.config_defaults import DEFAULT_CONFIG
from hermes_cli.oma_broker.commands import settings
from hermes_cli.oma_broker.protocol import Exit
from hermes_cli.subcommands.config import build_config_parser
from tests.hermes_cli.test_oma_broker_kanban import ask, leaves, ran, refused, root, who

NEVER = ["OPENAI_API_KEY", "openai_api_key", "TELEGRAM_HOME_CHANNEL", "terminal", "terminal.backend", "mcp_servers",
         "mcp_servers.x.command", "hooks", "hooks.pre", "plugins", "plugins.enabled", "skills.inline_shell", "approvals",
         "approvals.mode", "command_allowlist", "model", "model.api_key", "model.base_url", "security.allow_private_urls",
         "gateway", "kanban", "cron", "display", "DISPLAY.SKIN", "display.skin.x", " display.skin", "", "auxiliary.vision.api_key"]


def test_every_config_command_is_listed_or_refused_on_purpose():
    parser = argparse.ArgumentParser()
    build_config_parser(parser.add_subparsers(), cmd_config=print)
    listed = {rule.words for rule in settings.rules()}
    assert set(leaves(parser)) == {words for words in listed | set(settings.REFUSED) if words[0] == "config"}
    assert not listed & set(settings.REFUSED)


def test_the_listed_settings_exist_and_hold_one_value():
    for key in settings.READABLE - {"model.default", "model.provider"}:
        value = DEFAULT_CONFIG
        for part in key.split("."):
            value = value[part]
        assert not isinstance(value, (dict, list)), key
    assert settings.CHANGEABLE <= settings.READABLE


@pytest.mark.parametrize("key", NEVER)
def test_other_settings_are_refused(root, ran, key):
    refused(ask(who(root), "config", "get", key))
    refused(ask(who(root), "config", "set", key, "x"))
    assert not ran


def test_unmasked_and_forced_are_refused(root, ran):
    refused(ask(who(root), "config", "get", "timezone", "--raw"), "--raw")
    refused(ask(who(root), "config", "set", "display.skin", "mono", "--force"), "--force")
    for words in settings.REFUSED:
        refused(ask(who(root), *words))
    assert not ran


@pytest.mark.parametrize("value", ["${OPENAI_API_KEY}", "$HOME", "a\nb", "", "x" * 65, "{a: b}"])
def test_only_plain_values(root, ran, value):
    refused(ask(who(root), "config", "set", "display.skin", value))
    assert not ran


def test_only_the_owners_word_changes_a_setting(root, ran):
    assert ask(who(root), "config", "set", "display.skin", "mono").last == Exit(0)
    for caller in (who(root, turn="oma"), who(root, turn="schedule"), who(root, subagent=True), who(root, task_id="t_1"),
                   who(root, "spring__orchestrator"), who(root, "maintenance")):
        refused(ask(caller, "config", "set", "display.skin", "mono"))
    assert len(ran) == 1


def test_a_managed_setting_stays(root, ran, monkeypatch):
    monkeypatch.setattr("hermes_cli.managed_scope.is_key_managed", lambda key: key == "display.skin")
    refused(ask(who(root), "config", "set", "display.skin", "mono"))
    assert ask(who(root), "config", "set", "display.language", "de").last == Exit(0)


def test_the_gateway_only_answers(root, ran):
    assert ask(who(root), "-p", "default", "gateway", "status").last == Exit(0)
    assert ask(who(root, "maintenance"), "gateway", "status").last == Exit(0)
    refused(ask(who(root, "spring__writer"), "gateway", "status"))
    refused(ask(who(root), "gateway", "run"))


def test_the_real_commands(root):
    writer = who(root, "spring__writer")
    assert ask(writer, "-p", "default", "config", "path").out.strip() == str(root / "config.yaml")
    assert ask(writer, "config", "path").out.strip() == str(writer.session.home / "config.yaml")
    changed = ask(who(root), "config", "set", "display.skin", "mono")
    assert changed.last == Exit(0), changed
    assert ask(who(root), "config", "get", "display.skin").out.strip() == "mono"
    assert ask(writer, "--version").last == Exit(0)
