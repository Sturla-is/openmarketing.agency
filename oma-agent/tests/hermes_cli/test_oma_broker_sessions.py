"""Who gets a session, what its container may see, and how passes work."""

import json
import os
from pathlib import Path
import subprocess
import sys

import pytest

from hermes_cli.oma_broker import sessions
from hermes_cli.oma_broker.sessions import MountRefused, SessionError, SessionStore, check_source, identify

PRIVATE = "PRIVATE-VALUE"


def _write(path: Path, text: str) -> Path:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text, encoding="utf-8")
    return path


def _campaign(root: Path, name: str, *roles: str, **extra) -> None:
    ids = [f"{name}__{role}" for role in roles]
    record = {"id": name, "name": name, "description": "d", "orchestrator": f"{name}__orchestrator", "agents": ids,
              "installation_state": "installed", "kanban_board": f"campaign-{name}", **extra}
    _write(root / "oma" / "campaigns" / name / "config.yaml", json.dumps(record))
    _write(root / "oma" / "campaigns" / name / "data.sqlite3", PRIVATE)
    for agent in ids:
        _write(root / "oma" / "agents" / agent / "config.yaml", json.dumps({"id": agent, "campaign_id": name, "x": PRIVATE}))
        _write(root / "oma" / "agents" / agent / "saves" / "notes.md", f"notes of {agent}")
        _profile(root, agent)


def _profile(root: Path, name: str) -> Path:
    home = root / "profiles" / name
    for file in (".env", "config.yaml", "state.db", "auth.json", "cron/jobs.json", "memories/MEMORY.md"):
        _write(home / file, PRIVATE)
    _write(home / "skills" / "a" / "SKILL.md", "skill")
    return home


@pytest.fixture
def root(tmp_path, monkeypatch):
    """The default agent's home where an installed OMA has it: inside ``.oma``, in the user's home."""
    monkeypatch.setattr(Path, "home", lambda: tmp_path)
    monkeypatch.setenv("HOME", str(tmp_path))
    root = tmp_path / "stack" / ".oma" / "agent"
    for file in (".env", "config.yaml", "state.db", "auth.json", "kanban.db.key", ".oma/workspace.key", ".oma-dashboard-token",
                 "oma/preferences.yaml", "oma/tool-selections.json", "oma/agents/default/config.yaml"):
        _write(root / file, PRIVATE)
    _write(root.parent / "keys" / "gateway.key", PRIVATE)
    monkeypatch.setenv("HERMES_HOME", str(root))
    _write(root / "oma" / "brand" / "config.yaml", "id: brand")
    _campaign(root, "seo", "orchestrator", "publisher", "writer")
    _campaign(root, "social", "orchestrator", "publisher")
    _profile(root, "maintenance")
    return root.resolve()


@pytest.fixture
def store(root):
    return SessionStore(root)


def _mounts(store, profile, kind="agent", **extra):
    root = store.root
    return {str(mount.path.relative_to(root)): mount.write for mount in store.open(profile, "chat", kind, **extra).mounts}


# ---------------------------------------------------------------------------- who

def test_role_campaign_and_web_come_from_the_records(store, root):
    found = {}
    for profile in ("default", "maintenance", "seo__writer"):
        session = store.open(profile, "chat").session
        found[profile] = (session.role, session.campaign_id, session.agent_role, session.web, session.home)
    assert found == {
        "default": ("default", None, None, "public", root),
        "maintenance": ("maintenance", None, None, "public+apps", root / "profiles" / "maintenance"),
        "seo__writer": ("campaign", "seo", "writer", "public", root / "profiles" / "seo__writer")}


@pytest.mark.parametrize("profile", [
    "", "nobody", "seo", "seo__", "__writer", "seo__ghost", "../default", "profiles/seo__writer", "seo__writer\n", "Default",
    "seo__writer/../maintenance", ".", None, 3, ["default"], "social__writer"])
def test_an_unknown_profile_gets_no_session(store, profile):
    with pytest.raises(SessionError) as refused:
        store.open(profile, "chat")
    assert refused.value.status == 403 and store.ids() == []


def test_a_profile_must_match_every_record(store, root):
    _profile(root, "seo__intruder")  # a profile folder alone, not in the campaign's team
    _profile(root, "personal")  # a profile OMA has no record of
    record = root / "oma" / "agents" / "seo__writer" / "config.yaml"
    record.write_text(json.dumps({"id": "seo__writer", "campaign_id": "social"}), encoding="utf-8")
    _write(root / "profiles" / ".deleted" / "seo__publisher", "deleted")
    for profile in ("seo__intruder", "personal", "seo__writer", "seo__publisher"):
        with pytest.raises(SessionError):
            identify(root, profile)


def test_a_campaign_that_is_only_a_draft_has_no_agents(store, root):
    _campaign(root, "draft", "orchestrator", installation_state=None, kanban_board=None)
    path = root / "oma" / "campaigns" / "draft" / "config.yaml"
    record = json.loads(path.read_text(encoding="utf-8-sig"))
    path.write_text(json.dumps({key: value for key, value in record.items() if value is not None}), encoding="utf-8")
    with pytest.raises(SessionError):
        store.open("draft__orchestrator", "chat")


@pytest.mark.parametrize("linked", ["profiles/seo__writer", "oma/campaigns/seo", "oma/agents/seo__writer"])
def test_a_linked_record_is_not_followed(store, root, linked):
    path = root / linked
    path.rename(path.with_name("moved"))
    path.symlink_to(path.with_name("moved"))
    with pytest.raises(SessionError) as refused:
        store.open("seo__writer", "chat")
    assert refused.value.status == 403


@pytest.mark.parametrize(("chat", "kind"), [("", "agent"), (None, "agent"), ("x" * 201, "agent"), ("a\nb", "agent"),
                                            ("chat", "root"), ("chat", None)])
def test_a_session_needs_a_chat_and_a_known_kind(store, chat, kind):
    with pytest.raises(SessionError) as refused:
        store.open("default", chat, kind)
    assert refused.value.status == 400


# ---------------------------------------------------------------------------- what it sees

def test_the_default_agent_writes_brand_files_and_new_setups(store):
    mounts = _mounts(store, "default")
    assert {path for path, write in mounts.items() if write} == {
        "oma/agents/default/tmp", "oma/agents/default/saves", "oma/brand", "oma/playbook", "oma/staging", "oma/plays",
        "cache/oma-brand"}
    assert {"skills", "oma-bundle/skills", "cache/images", "oma/uploads/chat", "oma/uploads/onboarding"} <= mounts.keys()
    assert not any("campaigns" in path or "profiles" in path for path in mounts)


def test_a_campaign_agent_writes_its_own_work_and_the_shared_notes(store):
    mounts = _mounts(store, "seo__writer")
    assert {path for path, write in mounts.items() if write} == {
        "oma/agents/seo__writer/tmp", "oma/agents/seo__writer/saves", "oma/campaigns/seo/learnings.md"}
    assert {"oma/brand", "oma/playbook", "oma/agents/seo__orchestrator/saves", "oma/previews/seo", "profiles/seo__writer/skills",
            "kanban/boards/campaign-seo/workspaces"} <= mounts.keys()
    assert not any("social" in path or "uploads/chat" in path or "staging" in path for path in mounts)


def test_maintenance_writes_only_its_own_work(store):
    mounts = _mounts(store, "maintenance")
    assert {path for path, write in mounts.items() if write} == {
        "oma/agents/maintenance/tmp", "oma/agents/maintenance/saves"}
    assert "oma/brand" in mounts and "profiles/maintenance/skills" in mounts


def test_an_agent_reads_the_captcha_pictures_of_its_own_browser_only(store, root):
    for home in (root, root / "profiles/maintenance", *(root / "profiles" / name for name in ("seo__writer", "seo__publisher"))):
        _write(home / "cache/captcha/20261226-101112/01-start.png", home.name)
    for profile, own in (("default", "cache/captcha"), ("maintenance", "profiles/maintenance/cache/captcha"),
                         ("seo__writer", "profiles/seo__writer/cache/captcha"), ("social__publisher", "profiles/social__publisher/cache/captcha")):
        assert {path: write for path, write in _mounts(store, profile).items() if "captcha" in path} == {own: False}


def test_a_collector_gets_nothing(store):
    opened = store.open("seo__writer", "chat", "collector")
    assert opened.mounts == () and opened.session.web == "none" and opened.session.campaign_id == "seo"


@pytest.mark.parametrize("profile", ["default", "maintenance", "seo__orchestrator", "seo__writer", "social__publisher"])
def test_no_private_file_can_be_read_through_any_mount(store, profile):
    seen = []
    for mount in store.open(profile, "chat").mounts:
        files = [mount.path] if mount.path.is_file() else [path for path in mount.path.rglob("*") if path.is_file()]
        seen += [path for path in files if PRIVATE in path.read_text(encoding="utf-8-sig")]
        assert mount.path == mount.path.resolve()
    assert seen == []


def test_the_work_folder_comes_first_and_parents_before_children(store, root):
    paths = [mount.path for mount in store.open("seo__writer", "chat").mounts]
    assert paths[0] == root / "oma/agents/seo__writer/tmp"
    for at, path in enumerate(paths):
        assert not any(later in path.parents for later in paths[at + 1:])


@pytest.mark.parametrize("name", ["oma/agents/seo__writer/saves", "oma/brand", "profiles/seo__writer/skills",
                                  "oma/previews/seo", "oma/previews"])
@pytest.mark.parametrize("target", ["", ".env", "profiles/social__publisher", "../keys", "../..", "oma/agents/social__publisher/saves"])
def test_a_link_in_a_mounted_place_is_left_out(store, root, name, target):
    path = root / name
    if path.is_dir():
        path.rename(root / "old")
    path.parent.mkdir(parents=True, exist_ok=True)
    path.symlink_to(root / target)
    mounts = store.open("seo__writer", "chat").mounts
    # Neither the link nor anything reached through it, and the rest still works.
    assert not any(mount.path == path or path in mount.path.parents for mount in mounts)
    assert not any(mount.path == (root / target).resolve() for mount in mounts)
    assert mounts[0].write


def test_without_a_work_folder_there_is_no_session(store, root):
    (root / "oma/agents/seo__writer/tmp").symlink_to(root)
    with pytest.raises(SessionError) as refused:
        store.open("seo__writer", "chat")
    assert refused.value.status == 503 and store.ids() == []


def test_the_shared_notes_are_never_a_second_name_of_another_file(store, root):
    os.link(root / ".env", root / "oma/campaigns/seo/learnings.md")
    assert "oma/campaigns/seo/learnings.md" not in _mounts(store, "seo__writer")


@pytest.mark.parametrize("source", [
    ".", "..", "../..", "../../..", ".env", "config.yaml", ".oma", "profiles", "profiles/seo__writer", "oma", "oma/agents",
    "oma/agents/seo__writer", "oma/agents/seo__writer/config.yaml", "oma/campaigns", "oma/campaigns/seo", "kanban", "/",
    "/etc", "oma/brand/../../profiles"])
def test_check_source_refuses_homes_and_records(root, source):
    with pytest.raises((MountRefused, OSError)):
        check_source(root, root / source)


# ---------------------------------------------------------------------------- cards

def _card(root, board, **fields):
    from hermes_cli import kanban_db
    from hermes_cli.kanban_db_connect import connect_closing

    database = root / "kanban.db" if board is None else root / "kanban" / "boards" / board / "kanban.db"
    database.parent.mkdir(parents=True, exist_ok=True)
    with connect_closing(database) as conn:
        card = kanban_db.create_task(conn, title="t", assignee=fields.pop("assignee"))
        for name, value in fields.items():
            conn.execute(f"UPDATE tasks SET {name} = ? WHERE id = ?", (value, card))
        conn.commit()
    return card


def test_a_running_card_opens_its_own_workspace_for_writing(store, root):
    mine = _card(root, "campaign-seo", assignee="seo__writer", status="running")
    waiting = _card(root, "campaign-seo", assignee="seo__writer")
    mates = _card(root, "campaign-seo", assignee="seo__publisher", status="running")
    other = _card(root, "campaign-seo", assignee="seo__writer", status="running")
    mounts = _mounts(store, "seo__writer", task_id=mine)
    board = "kanban/boards/campaign-seo/workspaces"
    assert mounts[f"{board}/{mine}"] is True and mounts[board] is False
    assert mounts[f"{board}/{other}"] is False, "another worker of the same agent is on it"
    assert not any(write for path, write in _mounts(store, "seo__writer").items() if path.startswith(board))
    assert f"{board}/{waiting}" not in _mounts(store, "seo__writer", task_id=waiting)
    for odd in ("../x", "", 7):
        with pytest.raises(SessionError):
            store.open("seo__writer", "chat", task_id=odd)
    assert f"{board}/{waiting}" not in mounts and f"{board}/{mates}" not in mounts


def test_a_card_cannot_choose_a_folder_of_the_host(store, root, tmp_path):
    secret = tmp_path / "Documents"
    secret.mkdir()
    for kind in ("dir", "scratch", "worktree"):
        _card(root, "campaign-seo", assignee="seo__writer", status="running", workspace_kind=kind, workspace_path=str(secret))
    assert all(mount.path.is_relative_to(root) for mount in store.open("seo__writer", "chat").mounts)


def test_the_default_agent_sees_only_its_own_cards(store, root):
    mine, onboarding = (_card(root, board, assignee="default", status="running") for board in (None, "onboarding"))
    _card(root, "campaign-seo", assignee="seo__writer", status="running")
    mounts = _mounts(store, "default", task_id=onboarding)
    assert {path: mounts[path] for path in mounts if "workspaces" in path} == {
        f"kanban/workspaces/{mine}": False, f"kanban/boards/onboarding/workspaces/{onboarding}": True}
    assert not any("campaign-seo" in path for path in mounts)


def test_the_files_a_play_keeps_are_there_and_the_campaigns_records_are_not(store, root):
    campaign = root / "oma/campaigns/seo"
    assert "oma/campaigns/seo/listening" not in _mounts(store, "seo__writer")
    _write(campaign / "config.yaml", json.dumps({**json.loads((campaign / "config.yaml").read_text()),
                                                 "play": "buying-intent-listening"}))
    _write(root / "oma-bundle/skills/oma/oma-campaigns/plays/buying-intent-listening/play.yaml", "id: buying-intent-listening")
    _write(campaign / "voice.md", "short")
    mine = {path.rpartition("/")[2]: write for path, write in _mounts(store, "seo__writer").items()
            if path.startswith("oma/campaigns/")}
    assert mine == {"learnings.md": True, "listening": True, "voice.md": True, "skipped-publications.jsonl": False}


def test_only_plays_that_post_video_write_the_brands_shelf(store, root):
    """All campaigns book the day of a video there. The rest of the brand record stays read-only for them."""
    assert "oma/brand/media" not in _mounts(store, "seo__writer")
    campaign = root / "oma/campaigns/seo/config.yaml"
    record = json.loads(campaign.read_text())
    for play in ("clips", "product-social", "tutorials", "ugc"):
        _write(campaign, json.dumps({**record, "play": play}))
        _write(root / f"oma-bundle/skills/oma/oma-campaigns/plays/{play}/play.yaml", f"id: {play}")
        mounts = _mounts(store, "seo__writer")
        assert mounts["oma/brand/media"] is True and mounts["oma/brand"] is False, play
        assert list(mounts).index("oma/brand") < list(mounts).index("oma/brand/media")
        # Both make paid takes, so both keep the ledger.
        assert play not in {"product-social", "ugc"} or mounts["oma/campaigns/seo/take-ledger.md"] is True
    assert mounts["oma/campaigns/seo/trends.md"] is True and mounts["oma/campaigns/seo/take-ledger.md"] is True


def test_external_skills_are_read_only_and_only_skills(store, root, tmp_path, caplog):
    good = _write(tmp_path / "team/skills/writing/SKILL.md", "skill").parents[1]
    _write(tmp_path / ".ssh/id_ed25519", PRIVATE)
    _write(tmp_path / "project/SKILL.md", "skill")
    _write(tmp_path / "project/.env", PRIVATE)
    (tmp_path / "linked").symlink_to(good)
    names = [good, tmp_path / ".ssh", tmp_path / "project", tmp_path, root, root / "oma/campaigns", root / "profiles/social__publisher"]
    _write(root / "profiles/seo__writer/config.yaml", json.dumps({"skills": {"external_dirs": [str(name) for name in names]}}))
    mounts = {mount.path: mount.write for mount in store.open("seo__writer", "chat").mounts}
    assert mounts[good.resolve()] is False
    assert not [path for path in mounts if path != good.resolve() and not path.is_relative_to(root)]
    assert root not in mounts and root / "oma/campaigns" not in mounts and root / "profiles/social__publisher" not in mounts
    assert str(tmp_path / ".ssh") in caplog.text and "External skills left out" in caplog.text


def test_a_broken_board_does_not_stop_the_session(store, root):
    _write(root / "kanban/boards/onboarding/kanban.db", "not a database")
    assert store.open("default", "chat").mounts


# ---------------------------------------------------------------------------- passes

def _session(store, profile="default", kind="agent"):
    return store.open(profile, "chat", kind).session.id


def test_a_pass_says_who_calls(store):
    session = _session(store, "seo__writer")
    token, pass_id = store.add_pass(session, "task", task_id="t_1", subagent=True)
    caller = store.caller(token)
    assert (caller.session.id, caller.turn, caller.task_id, caller.subagent, caller.pass_id) == (
        session, "task", "t_1", True, pass_id)
    assert len(token) == 64 and token != store.add_pass(session, "task")[0]


def test_an_owner_turn_is_the_default_agent_in_a_chat_only(store):
    chat = _session(store)
    owner = store.caller(store.add_pass(chat, "owner", actor="Ines (Telegram)")[0])
    child = store.caller(store.add_pass(chat, "owner", subagent=True)[0])
    assert owner.owner_turn and owner.actor == "Ines (Telegram)" and not child.owner_turn
    assert store.caller(store.add_pass(chat, "oma", actor="Ines (Telegram)")[0]).actor is None
    for kind in ("schedule", "collector"):
        with pytest.raises(SessionError):
            store.add_pass(_session(store, kind=kind), "owner")


def test_a_pass_ends_with_its_command_or_session(root):
    ended = []
    store = SessionStore(root, ended=ended.append)
    one, other = _session(store), _session(store)
    first, first_id = store.add_pass(one, "oma")
    second, second_id = store.add_pass(one, "oma")
    third, _ = store.add_pass(other, "oma")
    assert store.end_pass(first_id) and not store.end_pass(first_id)
    assert store.caller(first) is None and store.caller(second) is not None
    assert store.close(one) and not store.close(one)
    assert store.caller(second) is None and store.caller(third) is not None
    assert ended == [{first_id}, {second_id}]
    with pytest.raises(SessionError) as gone:
        store.add_pass(one, "oma")
    assert gone.value.status == 404


def test_passes_and_web_tokens_are_not_kept_or_mixed_up(store):
    opened = store.open("default", "chat")
    token, _ = store.add_pass(opened.session.id, "oma")
    assert store.session_for_web_token(opened.web_token) == opened.session
    assert store.caller(opened.web_token) is None and store.session_for_web_token(token) is None
    held = repr([(entry, entry.web, entry.passes) for entry in store._sessions.values()])
    assert token not in held and opened.web_token not in held and opened.web_token not in repr(opened)


@pytest.mark.parametrize("change", [str.upper, lambda t: t[:-1], lambda t: t + "0", lambda t: f" {t}", lambda t: t + "\n",
                                    lambda t: ("0" if t[0] != "0" else "1") + t[1:], lambda t: "", lambda t: None,
                                    lambda t: t.encode(), lambda t: [t]])
def test_only_the_exact_pass_works(store, change):
    token, _ = store.add_pass(_session(store), "oma")
    assert store.caller(token) is not None and store.caller(change(token)) is None


@pytest.mark.parametrize("fields", [
    {"turn": "root"}, {"turn": None}, {"subagent": "no"}, {"subagent": None}, {"task_id": "../x"}, {"task_id": 4},
    {"actor": "a\nb"}, {"actor": "x" * 201}, {"task_id": ""}])
def test_a_pass_with_odd_fields_is_refused(store, fields):
    with pytest.raises(SessionError) as refused:
        store.add_pass(_session(store), **{"turn": "oma", **fields})
    assert refused.value.status == 400


def test_there_are_limits(store, monkeypatch):
    monkeypatch.setattr(sessions, "MAX_PASSES", 2)
    monkeypatch.setattr(sessions, "MAX_SESSIONS", 1)
    session = _session(store)
    store.add_pass(session, "oma"), store.add_pass(session, "oma")
    for call in (lambda: store.add_pass(session, "oma"), lambda: store.open("default", "chat")):
        with pytest.raises(SessionError) as refused:
            call()
        assert refused.value.status == 429


def test_sessions_of_an_agent_process_that_is_gone_end(store):
    process = subprocess.Popen([sys.executable, "-c", "pass"])
    process.wait()
    dead = store.open("default", "chat", pid=process.pid).session.id
    alive = store.open("default", "chat", pid=os.getpid()).session.id
    assert store.sweep() == [dead] and store.ids() == [alive]
