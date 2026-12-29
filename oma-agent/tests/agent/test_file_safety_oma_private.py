"""The agent's file tools stay out of OMA's private key and connection folders.

An OMA install keeps the Console's External MCP admin proof, connection credentials and app-manager keys in
``<install>/.oma/{connector,app-inventory,app-provision}-private`` and ``<install>/.oma/keys``, beside the agent's
home ``<install>/.oma/agent``. Camofox's key, the Console's encryption key, the app manager's secrets and state, and
the directory accounts lie between ordinary files. The guards refuse reads and writes there; OMA itself still reads
them.
"""

from __future__ import annotations

import json
import os
from pathlib import Path

import pytest

from agent.file_safety import get_read_block_error, get_write_denied_error

PRIVATE = (
    "connector-private/external-mcp-admin.key",
    "connector-private/external-mcp-endpoints.json",
    "app-inventory-private/inventory.key",
    "app-provision-private/provision.key",
    "keys/workspace.key",
    "camofox.key",
    "console/.integration-key",
    "catalog-apps/secrets/backup.env",
    "catalog-apps/state/wordpress-provision/issuance.json",
    "agent/oma/directory-submissions/web-accounts.json",
    "agent/oma/directory-submissions/data.sqlite3",
    "agent/.oma/workspace.key",
)
PRIVATE_DIRS = ("connector-private", "app-inventory-private", "app-provision-private", "keys", "catalog-apps/secrets",
                "catalog-apps/state", "agent/oma/directory-submissions")
OPEN = (
    "agent/notes.md", "static/hero.png", "console/notes.md", "catalog-apps/omactl.yml", "catalog-apps/apps/blog/README.md",
    "agent/oma/agents/demo__publisher/saves/notes.md", "agent/skills/directory-submissions/SKILL.md",
    # The images of a site's mail: an agent reads the code in them with vision_analyze.
    "agent/oma/directory-submissions/inbox-images/code.png",
)


@pytest.fixture()
def oma(tmp_path) -> Path:
    oma = tmp_path / "install" / ".oma"
    for name in (*PRIVATE, *OPEN):
        path = oma / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text("dummy-secret-line\n", encoding="utf-8")
    return oma


@pytest.mark.parametrize("name", [*PRIVATE, *PRIVATE_DIRS])
def test_private_files_and_folders_are_refused(oma, name):
    path = str(oma / name)
    assert "Console" in get_read_block_error(path)
    assert get_write_denied_error(path)


@pytest.mark.parametrize("name", PRIVATE)
def test_a_link_or_a_relative_path_is_refused_too(oma, tmp_path, monkeypatch, name):
    link, folder = tmp_path / "notes.txt", tmp_path / "work"
    link.symlink_to(oma / name)
    folder.symlink_to((oma / name).parent, target_is_directory=True)
    monkeypatch.chdir(oma / "static")
    for path in (link, folder / Path(name).name, f"../{name}", f"../console/../{name}"):
        assert get_read_block_error(str(path)), path
        assert get_write_denied_error(str(path)), path


@pytest.mark.parametrize("name", OPEN)
def test_the_folders_agents_work_in_stay_open(oma, name):
    path = str(oma / name)
    assert get_read_block_error(path) is None
    assert get_write_denied_error(path) is None


def test_directory_accounts_are_refused_in_a_home_of_any_name(tmp_path, monkeypatch):
    """In a container the agent's home is not called ``.oma``; a campaign role reads from its own profile."""
    home = tmp_path / "data"
    accounts = home / "oma" / "directory-submissions" / "web-accounts.json"
    accounts.parent.mkdir(parents=True)
    accounts.write_text("{}", encoding="utf-8")
    role = home / "profiles" / "demo__publisher"
    role.mkdir(parents=True)
    for active in (home, role):
        monkeypatch.setenv("HERMES_HOME", str(active))
        assert get_read_block_error(str(accounts))
        assert get_write_denied_error(str(accounts))


@pytest.mark.parametrize("name", ["keys/README.md", "camofox.key", "catalog-apps/state/a.json", "oma/directory-submissions/kit.md"])
def test_the_same_names_outside_oma_stay_open(tmp_path, name):
    path = tmp_path / "project" / name
    path.parent.mkdir(parents=True)
    path.write_text("x", encoding="utf-8")
    assert get_read_block_error(str(path)) is None
    assert get_write_denied_error(str(path)) is None


@pytest.mark.parametrize("name", [name for name in PRIVATE if not name.endswith(".sqlite3")])
def test_the_file_tools_refuse_them(oma, monkeypatch, name):
    import tools.schemas  # registers the tools
    from tools.registry import registry

    monkeypatch.chdir(oma / "agent")
    path, before = oma / name, (oma / name).read_bytes()

    def use(tool, **args):
        return registry.dispatch(tool, args, task_id="oma-private")

    for spelling in (str(path), os.path.relpath(path, oma / "agent")):
        read = use("read_file", path=spelling)
        assert "Access denied" in read and "dummy-secret" not in read
        assert json.loads(use("write_file", path=spelling, content="x")).get("error")
        assert json.loads(use("patch", path=spelling, old_string="dummy", new_string="x")).get("error")
        assert "dummy-secret" not in use("search_files", pattern="line", path=spelling)
    assert path.read_bytes() == before


def test_a_search_above_them_leaves_them_out(oma, monkeypatch):
    import tools.schemas  # registers the tools
    from tools.registry import registry

    monkeypatch.chdir(oma)
    found = registry.dispatch("search_files", {"pattern": "dummy-secret", "path": str(oma), "output_mode": "files_only"},
                              task_id="oma-private-search")
    assert "notes.md" in found and "omactl.yml" in found
    for name in PRIVATE:
        assert Path(name).name not in found, name


def test_the_workspace_still_reads_its_admin_key(oma, monkeypatch):
    """The guards cover the agent's tools only: the Workspace's own reader is not one of them."""
    from hermes_cli.oma_workspace import external_mcp

    private = oma / "connector-private"
    os.chmod(private, 0o700)
    key = private / "external-mcp-admin.key"
    key.write_text("e" * 64, encoding="utf-8")
    key.chmod(0o400)
    monkeypatch.setenv("OMA_CONNECTOR_PRIVATE_DIR", str(private))
    monkeypatch.setenv(external_mcp.ADMIN_KEY_ENV, str(key))
    assert get_read_block_error(str(key))
    assert external_mcp.admin_allowed(oma / "agent", ["e" * 64])
