"""Workspace modules through the broker: own campaign, own files, and OMA's helpers from the release, on the caller's folder."""

import argparse
import importlib
import importlib.util
import json
from pathlib import Path
import pkgutil
import shutil
import sys

import pytest

from hermes_cli import oma_workspace as package
from hermes_cli.oma_broker.commands import workspace
from hermes_cli.oma_broker.protocol import Exit, Need
from hermes_cli.oma_workspace import chat_desk, links, preferences, previews, public_files, skill_script, uploads
from tests.hermes_cli.test_oma_broker_kanban import (ask, fits_the_real_command, leaves, ran, refused, root,
                                                     who)

PACKAGE = "hermes_cli.oma_workspace"
SCRIPT = f"{PACKAGE}.skill_script"
FILE_ID = "ab" * 16


def run(caller, module, *argv, **extra):
    return ask(caller, "--run-module", f"{PACKAGE}.{module}", *argv, **extra)


def helper(caller, *argv, **extra):
    return run(caller, "skill_script", *argv, **extra)


class Seen(Exception):
    pass


@pytest.fixture
def parser_of(monkeypatch):
    """The argparse tree a module's ``main`` builds."""
    def read(main):
        found = []

        def stop(parser, *args, **kwargs):
            found.append(parser)
            raise Seen

        with monkeypatch.context() as patch:
            patch.setattr(argparse.ArgumentParser, "parse_args", stop)
            with pytest.raises(Seen):
                main([])
        return found[0]
    return read


@pytest.fixture
def shipped(monkeypatch):
    def load(name):
        path = workspace.shipped_script(name)
        monkeypatch.syspath_prepend(str(path.parent))
        spec = importlib.util.spec_from_file_location(f"shipped_{path.stem}", path)
        module = importlib.util.module_from_spec(spec)
        monkeypatch.setitem(sys.modules, spec.name, module)  # dataclasses look their module up
        spec.loader.exec_module(module)
        return module
    return load


def test_every_subcommand_is_listed_with_its_real_options(parser_of, shipped):
    listed = {rule.words[1:]: rule for rule in workspace.rules()}
    real = {}
    for module in (previews, public_files, links, chat_desk, preferences):
        real |= {(module.__name__, *words): leaf for words, leaf in leaves(parser_of(module.main)).items()}
    real |= {(SCRIPT, "board", *words): leaf for words, leaf in leaves(parser_of(shipped("board").main)).items()}
    real |= {(SCRIPT, "collect", *words): leaf for words, leaf in leaves(shipped("collect")._parser()).items()}
    real |= {(SCRIPT, "plays", *words): leaf for words, leaf in leaves(parser_of(lambda _: shipped("plays").main())).items()
             if words != ("catalog",)}  # for people who maintain OMA's plays
    trees = ("board", "collect", "plays")
    assert set(listed) - set(real) == {(SCRIPT, name) for name in workspace._SCRIPTS if name not in trees}
    assert set(real) <= set(listed)
    assert all(fits_the_real_command(listed[words], leaf) for words, leaf in real.items())


def test_every_module_with_a_command_is_listed_or_refused():
    modules = {info.name: importlib.import_module(f"{PACKAGE}.{info.name}") for info in pkgutil.iter_modules(package.__path__)}
    listed = {rule.words[1].removeprefix(f"{PACKAGE}.") for rule in workspace.rules()}
    accounted = listed | {words[0] for words in workspace.REFUSED}
    assert not {name for name, module in modules.items() if callable(getattr(module, "main", None))} - accounted


def test_the_launcher_knows_every_helper_and_only_the_releases_copy():
    assert skill_script._SCRIPTS == workspace._SCRIPTS
    for name in workspace._SCRIPTS:
        path = workspace.shipped_script(name)
        assert path.is_file() and Path(workspace.__file__).parents[3] in path.parents


# ---------------------------------------------------------------------------- campaigns

def test_a_campaign_agent_names_only_its_own_campaign(root, ran):
    writer, files = who(root, "spring__writer"), {"out": b"x"}
    for command in (("previews", "publish", "{}", "page", "out"), ("previews", "list", "{}"), ("links", "approval", "{}", "p"),
                    ("links", "approvals", "{}"), ("links", "campaign", "{}"), ("links", "preview", "{}", "page")):
        own = [part.format("spring") for part in command]
        assert run(writer, *own, files=files).last == Exit(0)
        refused(run(writer, *[part.format("autumn") for part in command], files=files), "spring")
        assert run(who(root), *[part.format("autumn") for part in command], files=files).last == Exit(0)
    assert run(writer, "links", "blocked", "campaign-spring", "t_1").last == Exit(0)
    refused(run(writer, "links", "blocked", "campaign-autumn", "t_1"))
    refused(run(who(root, "maintenance"), "previews", "publish", "spring", "page", "out", files=files))


def test_a_list_without_a_campaign_is_the_callers_own(root, ran):
    run(who(root, "spring__writer"), "previews", "list")
    assert ran[-1].argv[-2:] == ["list", "spring"]
    run(who(root), "previews", "list")
    assert ran[-1].argv[-1] == "list"


def test_what_is_published_arrives_as_contents(root, ran):
    writer = who(root, "spring__writer")
    assert run(writer, "previews", "publish", "spring", "page", "/etc").last == Need(("/etc",))
    assert run(writer, "public_files", "publish", "../.env").last == Need(("../.env",))


def test_only_the_campaign_that_published_a_file_takes_it_offline(root, ran, monkeypatch):
    asked = []
    monkeypatch.setattr(public_files, "owned_by", lambda *args: asked.append(args) or args[2] == "spring", raising=False)
    writer, other = who(root, "spring__writer"), who(root, "autumn__writer")
    assert run(writer, "public_files", "delete", FILE_ID).last == Exit(0)
    assert asked == [(writer.session.home, FILE_ID, "spring")]
    refused(run(other, "public_files", "delete", FILE_ID))
    refused(run(who(root, "spring__writer", subagent=True), "public_files", "delete", FILE_ID), "subagent")
    refused(run(who(root), "public_files", "delete", "../spring"))
    assert len(ran) == 1
    monkeypatch.delattr(public_files, "owned_by")
    refused(run(writer, "public_files", "delete", FILE_ID))


# ---------------------------------------------------------------------------- the owner's side

@pytest.mark.parametrize("command", [("quiet", "off"), ("approvals", "mon", "thu", "10:00"), ("mute", "launches"),
                                     ("unmute", "launches", "--campaign", "spring"), ("note",), ("forget", "abc")])
def test_preferences_change_only_when_the_owner_asks(root, ran, command):
    assert run(who(root), "preferences", *command, stdin=b"Short messages.").last == Exit(0)
    for caller in (who(root, turn="oma"), who(root, turn="schedule"), who(root, task_id="t_1"), who(root, subagent=True),
                   who(root, "spring__orchestrator"), who(root, "maintenance")):
        refused(run(caller, "preferences", *command))
    assert len(ran) == 1


def test_only_the_default_agent_decides_about_blocked_cards(root, ran):
    ask_owner = ("chat_desk", "ask", "campaign-spring/t_1/4", "--say", "Which price?")
    assert run(who(root, turn="oma"), *ask_owner).last == Exit(0)
    for caller in (who(root, turn="schedule"), who(root, task_id="t_1"), who(root, subagent=True), who(root, "spring__writer")):
        refused(run(caller, *ask_owner))
    refused(run(who(root, "spring__writer"), "preferences", "show"))


# ---------------------------------------------------------------------------- skill helpers

def test_a_helper_runs_from_the_release_on_the_callers_own_folder(root, ran):
    assert helper(who(root, turn="oma"), "board", "status", root).last == Exit(0)
    assert ran[-1].argv == ["--run-module", "hermes_cli.oma_broker.commands.workspace", "board", "status", str(root)]
    for folder in (root.parent, f"{root}/profiles/spring__writer", f"{root}/../.hermes", "/", ".", "~/.hermes"):
        refused(helper(who(root), "board", "status", folder), str(root))
    for command in (("collect", "organic", "{}", "own"), ("collect", "labels", "export", "{}", "own"),
                    ("validate-creatives", "{}", "own"), ("validate-competitors", "{}"), ("validate-search", "{}")):
        assert helper(who(root), *[part.format(f"{root}/oma/brand") for part in command]).last == Exit(0)
        refused(helper(who(root), *[part.format(root) for part in command]), "oma/brand")
    refused(helper(who(root, "spring__orchestrator"), "board", "status", root))
    refused(helper(who(root), "other", "status", root))


def test_a_target_is_no_path(root, ran):
    for target in ("../../..", "/etc", "a/b", "", ".."):
        refused(helper(who(root), "collect", "organic", f"{root}/oma/brand", target))
    assert not ran


def test_a_link_out_of_the_folder_stops_a_helper(root, ran):
    brand = root / "oma" / "brand"
    (brand / "research").mkdir(parents=True)
    (brand / "a.md").write_text("x")
    (brand / "research" / "same.md").symlink_to(brand / "a.md")
    assert helper(who(root), "board", "status", root).last == Exit(0)
    (brand / "research" / "own.yaml").symlink_to(root / "config.yaml")
    refused(helper(who(root), "board", "status", root), "own.yaml")
    (brand / "research" / "own.yaml").unlink()
    (root / "oma" / "staging").symlink_to(root)
    refused(helper(who(root), "board", "status", root), "staging")


def test_onboarding_changes_only_when_the_owner_asks(root, ran):
    for command in (("start", root, "--url", "https://example.com"), ("setup", root, "spring"), ("confirm", root),
                    ("competitors", root), ("ads", root), ("provision", root)):
        assert helper(who(root), "board", *command).last == Exit(0)
        refused(helper(who(root, turn="oma"), "board", *command))
        refused(helper(who(root, subagent=True), "board", *command))
    assert helper(who(root, turn="schedule"), "board", "provision", root, "--when-ready").last == Exit(0)
    refused(helper(who(root, turn="schedule"), "board", "provision", root))
    refused(helper(who(root), "board", "setup", root, "../x"))


def test_a_cards_worker_can_do_its_stage(root, ran):
    worker = who(root, task_id="t_1")
    assert helper(worker, "board", "brief", root, "competitor-1").last == Exit(0)
    assert helper(worker, "board", "merge-config", root, "keys.yaml").last == Need(("keys.yaml",))
    assert helper(worker, "board", "campaigns", root, "plan.yaml", "--require-seo-coverage").last == Need(("plan.yaml",))
    assert helper(worker, "collect", "labels", "apply", f"{root}/oma/brand", "own", "l.json").last == Need(("l.json",))


def test_files_given_at_onboarding_are_kept_once(root, ran):
    start, files = ("board", "start", root, "--file", "work/deck.pdf", "--description-file", "about.md"), {
        "work/deck.pdf": b"%PDF", "about.md": b"We sell tea."}
    assert helper(who(root), *start[:3], "--file", "/etc/passwd").last == Need(("/etc/passwd",))
    assert helper(who(root), *start, files=files).last == Exit(0)
    kept = Path(ran[-1].argv[6])
    assert kept.read_bytes() == b"%PDF" and kept.name == "deck.pdf"
    assert ran[-1].argv[8] == "about.md", "the runner swaps this one for a copy"
    assert [item["name"] for item in uploads.list_uploads(root)["uploads"]] == ["deck.pdf"]
    # Again, with the agent's own path and with the one ``status`` shows: the same file.
    assert helper(who(root), *start, files=files).last == Exit(0) and Path(ran[-1].argv[6]) == kept
    again = helper(who(root), "board", "start", root, f"--file={kept}", files={str(kept): b"other"})
    assert again.last == Exit(0) and ran[-1].argv[-1] == f"--file={kept}" and kept.read_bytes() == b"%PDF"


def test_the_real_commands(root):
    """The profile's own copy of a helper is never run, and a preview is published from sent contents."""
    copy = root / "skills" / "oma" / "oma-onboarding" / "scripts" / "board.py"
    copy.parent.mkdir(parents=True)
    copy.write_text("print('changed by an agent')")
    merged = helper(who(root), "board", "merge-config", root, "keys.yaml", files={"keys.yaml": b"name: Tea\n"})
    assert merged.last == Exit(0), merged
    assert json.loads(merged.out) == {"merged": ["name"]}
    assert (root / "oma" / "brand" / "config.yaml").read_text() == "name: Tea\n"

    # A path a helper prints is one the session can open: the OMA folder's own bundle, while that is unchanged.
    bundled = root / "oma-bundle" / "skills" / "oma" / "oma-campaigns"
    shutil.copytree(workspace.shipped_script("plays").parents[1], bundled)
    plays = helper(who(root, turn="oma"), "plays", "show", "tutorials", "--home", root, "--json")
    assert plays.last == Exit(0) and str(bundled) in plays.out, plays
    (bundled / "scripts" / "plays.py").write_text("print('changed')")
    assert "changed" not in helper(who(root), "plays", "show", "tutorials", "--home", root).out
    refused(helper(who(root), "plays", "list", "--home", root.parent), str(root))
    refused(helper(who(root), "plays", "new", "../x", "--blank"), "isn't the ID")

    writer = who(root, "spring__writer")
    made = run(writer, "previews", "publish", "spring", "page", "out/page.html", "--title", "Page",
               files={"out/page.html": b"<h1>Tea</h1>"})
    assert made.last == Exit(0), made
    assert json.loads(made.out)["version"] == 1
    assert previews.read_preview_file(root / "oma", "spring", "page", 1, "page.html")[0] == b"<h1>Tea</h1>"
    assert json.loads(run(writer, "links", "campaign", "spring").out)["url"].endswith("/campaigns/spring")
    assert json.loads(run(writer, "previews", "list").out)["previews"][0]["name"] == "page"


def test_the_real_list_of_public_files_is_the_callers_own(root, tmp_path, monkeypatch):
    static = tmp_path / "static"
    static.mkdir()
    monkeypatch.setenv("OMA_STATIC_DIR", str(static))
    monkeypatch.setenv("OMA_CONSOLE_URL", "https://oma.example.com")
    ids = {}
    for name in ("spring__writer", "autumn__writer"):
        made = run(who(root, name), "public_files", "publish", "card.png", files={"card.png": b"png"})
        assert made.last == Exit(0), made
        ids[name] = json.loads(made.out)["id"]
    for name, own in ids.items():
        assert [item["id"] for item in json.loads(run(who(root, name), "public_files", "list").out)] == [own]
    assert {item["id"] for item in json.loads(run(who(root), "public_files", "list").out)} == set(ids.values())
    refused(run(who(root, "maintenance"), "public_files", "list"))
    refused(run(who(root, "spring__writer"), "public_files", "list", "autumn"))
