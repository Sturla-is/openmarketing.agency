"""A campaign picked from the onboarding plan: installed once its own plan is written, and started only by its owner.

Until that plan is there, the apps its play always uses can already be connected.
"""

from http.client import HTTPConnection
import json
from subprocess import CalledProcessError, TimeoutExpired
from threading import Event, Lock, Thread

import pytest

from hermes_cli import kanban_db
from hermes_cli.config import atomic_config_write
from hermes_cli.kanban_db_connect import connect_closing
from hermes_cli.oma_campaigns.kickoff import play_tools
from hermes_cli.oma_campaigns.source import read_mapping
from hermes_cli.oma_workspace import campaign_installs, onboarding, process, server
from hermes_cli.oma_workspace.errors import WorkspaceError
from hermes_cli.oma_workspace.server import WorkspaceHTTPServer
from tests import oma_campaign_fixtures
from tools.skill_usage import skill_file_lock

bundle = oma_campaign_fixtures.bundle
KEY = "a" * 64


@pytest.fixture
def picked(bundle, monkeypatch):
    """A campaign whose play posts to Product Hunt and YouTube, picked, with its own plan still being written."""
    home, source, main = bundle
    atomic_config_write(home / "oma/plays/launch/play.yaml", {"requires": [
        {"channel": "product_hunt", "mode": "write"}, {"channel": "product_hunt", "mode": "read"},
        {"channel": "youtube", "mode": "write"}, {"channel": "blog", "mode": "write"}, {"channel": "x", "mode": "write"},
        {"channel": "github", "mode": "write", "optional": True}]})
    path = source / "campaigns/demo/config.yaml"
    config = {key: value for key, value in read_mapping(path).items() if not key.startswith("integration")}
    atomic_config_write(path, {**config, "model": "provider/test-model", "play": "launch"})
    setup, connected = {"state": "planning"}, {}
    monkeypatch.setattr(onboarding, "setup_states", lambda _home: {"demo": setup["state"]} if setup["state"] else {})
    monkeypatch.setattr(server, "query_campaign_composio",
                        lambda _root, slugs, **_: (True, {slug: connected.get(slug, False) for slug in slugs}, None))
    monkeypatch.setattr(server, "composio_credentials", lambda _root: ({"url": "https://composio.test", "header": "x-api-key"}, "key"))
    monkeypatch.setattr(server, "composio_accounts", lambda _root, _slugs: {})
    return home, path, setup, connected, main


def test_the_apps_its_play_always_uses_can_be_connected_before_its_plan_names_them(picked, monkeypatch):
    home, path, setup, connected, main = picked
    root = home / "oma"
    before = path.read_bytes()
    links = []
    monkeypatch.setattr(server, "toolkit_sign_in_link", lambda _url, _headers, slug: links.append(slug) or f"https://composio.test/{slug}")

    def tools(**options):
        return server.campaign_tool_connections(root, "demo", Lock(), **options)

    early = tools()
    assert early["early"] is True
    assert [row["id"] for row in early["integrations"]] == ["product-hunt-mcp", "youtube"], \
        "not the blog or X, which need the brand's own choice or app, nor what only some campaigns use"
    assert server.campaign_tool_sign_in(root, "demo", {"integration_id": "youtube"}) == {"url": "https://composio.test/youtube"}
    with pytest.raises(WorkspaceError, match="isn’t part of the campaign"):
        server.campaign_tool_sign_in(root, "demo", {"integration_id": "github"})

    connected["youtube"] = True
    assert tools(fresh=True)["connections"] == {"product_hunt_mcp": False, "youtube": True}
    with pytest.raises(WorkspaceError, match="already signed in"):
        server.campaign_tool_sign_in(root, "demo", {"integration_id": "youtube"})
    setup["state"] = "installing"
    assert tools()["early"] is True and path.read_bytes() == before, "the draft its plan is about to replace stays as it is"

    # Its own plan names its tools now, and the account that is already signed in is linked by itself.
    setup["state"] = "installed"
    atomic_config_write(path, {**read_mapping(path), "integrations": ["youtube", "github"]})
    assert main(["install", "demo"]) == 0
    result = tools()
    assert "early" not in result and [row["id"] for row in result["integrations"]] == ["youtube", "github"]
    assert read_mapping(path)["integration_connections"]["composio"]["integrations"] == ["youtube"]
    assert read_mapping(path)["lifecycle_state"] == "paused", "everything connected or not, only the owner starts it"


def test_a_campaign_without_a_play_or_outside_the_plan_offers_nothing_early(picked):
    home, path, setup, _, _ = picked
    config = read_mapping(path)
    assert play_tools(home, {**config, "play": "gone"}) == []
    setup["state"] = None
    result = server.campaign_tool_connections(home / "oma", "demo", Lock())
    assert "early" not in result and result["integrations"] == []


def test_the_worker_installs_a_planned_campaign_at_once(tmp_path, monkeypatch):
    states, installed = ["planning", "installing", "installed"], Event()
    monkeypatch.setattr(campaign_installs, "_SECONDS", 0.01)
    monkeypatch.setattr(onboarding, "onboarding_progress",
                        lambda _home: {"setup": [{"campaignId": "seo", "card": "campaign-1", "state": states[0]}]})

    def install(home):
        assert home == tmp_path and states[0] == "installing"
        states.pop(0)
        installed.set()

    monkeypatch.setattr(onboarding, "install_planned", install)
    worker = campaign_installs.CampaignInstallWorker(tmp_path)
    try:
        assert not installed.wait(0.1), "its plan is not done yet"
        states.pop(0)
        assert installed.wait(5)
    finally:
        worker.stop()


def test_trying_again_ends_the_wait_after_an_installation_that_failed(tmp_path, monkeypatch):
    tried = Event()
    monkeypatch.setattr(campaign_installs, "_SECONDS", 0.01)
    monkeypatch.setattr(onboarding, "onboarding_progress",
                        lambda _home: {"setup": [{"campaignId": "seo", "card": "campaign-1", "state": "installing"}]})

    def install(_home):
        tried.set()
        raise WorkspaceError(502, "Cut off.")

    monkeypatch.setattr(onboarding, "install_planned", install)
    worker = campaign_installs.CampaignInstallWorker(tmp_path)
    try:
        assert tried.wait(5)
        tried.clear()
        campaign_installs.look_again()
        assert not tried.wait(0.1), "looking at the campaign's tools is not asking for another try"
        campaign_installs.look_again(picked=True)
        assert tried.wait(5)
    finally:
        worker.stop()


def test_an_installation_gets_more_time_than_a_request(tmp_path, monkeypatch):
    """After a minute it was cut off halfway, though its agents' browser alone may take four. A setup that goes on by itself
    gets no more than a request does: until it ends, the owner's next pick waits."""
    script = tmp_path / "skills/oma/oma-onboarding/scripts/board.py"
    script.parent.mkdir(parents=True)
    script.touch()
    limits = []
    monkeypatch.setattr(onboarding, "run_campaign_command", lambda *_args, timeout: limits.append(timeout))
    monkeypatch.setattr(onboarding, "onboarding_progress", lambda _home: {})
    onboarding.install_planned(tmp_path)
    onboarding.finish_setup(tmp_path, "seo")
    assert limits[0] == onboarding.INSTALL_SECONDS >= 15 * 60 and limits[1] <= 60

    process.run_campaign_command(tmp_path, ["sleep", "0.1"], {}, timeout=30)
    with pytest.raises(TimeoutExpired):
        process.run_campaign_command(tmp_path, ["sleep", "30"], {}, timeout=0.1)


@pytest.fixture
def plan(tmp_path, monkeypatch):
    """A plan of three campaigns on a real board: listings is installed, seo was picked, and posts is still an idea."""
    monkeypatch.setenv("HERMES_HOME", str(tmp_path))
    script = tmp_path / "skills/oma/oma-onboarding/scripts/board.py"
    script.parent.mkdir(parents=True)
    script.touch()
    kanban_db.create_board(onboarding.BOARD)
    state = {"campaigns": ["listings", "seo", "posts"], "provisioning_job": "job_1", "provisioned": {"listings": "installed"},
             "setup": [{"campaign": "listings", "card": "campaign-1"}, {"campaign": "seo", "card": "campaign-2"}]}

    def save(**changes):
        state.update(changes)
        path = tmp_path / "oma/brand/.onboarding.yaml"
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(json.dumps(state))
        return state

    def card(key):
        with connect_closing(board=onboarding.BOARD) as conn:
            return kanban_db.create_task(conn, title=key, created_by=onboarding.BOARD, idempotency_key=f"onboarding:{key}")

    save()
    card("campaign-1")
    return tmp_path, save, card


def test_a_setup_is_cut_off_until_its_plan_has_a_card_and_its_installation_a_job(plan):
    home, save, card = plan
    assert onboarding.cut_off_setups(home) == ["seo"], "neither the installed one nor an idea"
    with skill_file_lock(home / "oma/brand/.onboarding.lock"):
        assert onboarding.cut_off_setups(home) == [], "its setup is still under way"
    task = card("campaign-2")
    assert onboarding.cut_off_setups(home) == []
    save(provisioning_job="")
    assert onboarding.cut_off_setups(home) == ["seo"], "nothing would install it"
    save(provisioning_job="job_1")
    with connect_closing(board=onboarding.BOARD) as conn:
        assert kanban_db.archive_task(conn, task)
    assert onboarding.cut_off_setups(home) == [], "a card that somebody archived isn't made again"


def test_a_pick_that_was_saved_goes_on_when_its_request_runs_out_of_time(plan, monkeypatch):
    """Its owner saw an error, and the campaign waited for a plan that nobody would write."""
    home, save, card = plan
    card("campaign-2")
    monkeypatch.setattr(onboarding, "_plan_cards", onboarding.onboarding_progress)
    setups = save()["setup"]

    def pick(error, **saved):
        def command(*_args, **_options):
            save(**saved)
            raise error

        monkeypatch.setattr(onboarding, "run_campaign_command", command)
        return onboarding.setup_campaign(home, "posts")

    picked = [*setups, {"campaign": "posts", "card": "campaign-3"}]
    late = TimeoutExpired("board.py", 60)
    with pytest.raises(WorkspaceError):
        pick(late)  # before the pick was saved
    with pytest.raises(WorkspaceError):
        pick(CalledProcessError(1, "board.py"), setup=picked)  # a step was refused
    with pytest.raises(WorkspaceError):
        pick(late, setup=picked, provisioned={"listings": "installed", "posts": "draft"})  # a failed one, not tried again yet
    assert pick(late, setup=picked, provisioned={"listings": "installed"})["setup"][-1] == {
        "campaignId": "posts", "card": "campaign-3", "state": "planning"}
    assert onboarding.cut_off_setups(home) == ["posts"], "the install worker goes on with it"


def test_the_worker_goes_on_with_setups_that_were_cut_off(tmp_path, monkeypatch):
    """Their plans had no card, so their owner waited on a screen that could never move on."""
    cut_off, tried, installs = ["seo", "posts"], [], []
    several, again = Event(), Event()
    monkeypatch.setattr(campaign_installs, "_SECONDS", 0.01)
    monkeypatch.setattr(onboarding, "cut_off_setups", lambda _home: list(cut_off))
    monkeypatch.setattr(onboarding, "onboarding_progress", lambda _home: {"setup": [
        {"campaignId": "seo", "card": "campaign-2", "state": "planning"},
        {"campaignId": "listings", "card": "campaign-1", "state": "installing"}]})

    def install(_home):
        installs.append(list(tried))
        if len(installs) > 5:
            several.set()

    def finish(_home, campaign_id):
        tried.append(campaign_id)
        if tried.count("seo") == 2:
            again.set()
        if campaign_id == "seo":
            raise WorkspaceError(502, "The board is busy.")
        cut_off.remove(campaign_id)

    monkeypatch.setattr(onboarding, "install_planned", install)
    monkeypatch.setattr(onboarding, "finish_setup", finish)
    worker = campaign_installs.CampaignInstallWorker(tmp_path)
    try:
        assert several.wait(5)
        assert tried == ["seo", "posts"], "one that can't be finished holds up no other, and waits before its next try"
        assert installs[:2] == [["seo"], ["seo", "posts"]], "what is ready is installed after each of them"
        campaign_installs.look_again(picked=True)
        assert again.wait(5)
    finally:
        worker.stop()


def test_the_console_reads_what_oma_thinks(tmp_path, monkeypatch):
    asked = []
    monkeypatch.setattr(server, "onboarding_thinking", lambda _home, cid, cursor: asked.append((cid, cursor)) or {"steps": []})
    (tmp_path / "oma").mkdir()
    with WorkspaceHTTPServer(("127.0.0.1", 0), tmp_path / "oma", KEY) as workspace:
        thread = Thread(target=workspace.serve_forever)
        thread.start()
        try:
            for path, status in (("seo", 200), ("seo?after=3:9", 200), ("seo?after=3", 404), ("seo/x", 404)):
                conn = HTTPConnection(*workspace.server_address, timeout=10)
                conn.request("GET", f"/workspace/onboarding/thinking/{path}", headers={"Authorization": f"Bearer {KEY}"})
                assert conn.getresponse().status == status, path
                conn.close()
        finally:
            workspace.shutdown()
            thread.join()
    assert asked == [("seo", ""), ("seo", "3:9")]


def test_picking_a_campaign_wakes_the_worker(tmp_path, monkeypatch):
    """The suggested campaign's plan is often written before anyone picks it, so its installation starts with the pick."""
    setups, installed, looked = [], Event(), Event()
    monkeypatch.setattr(onboarding, "onboarding_progress", lambda _home: looked.set() or {"setup": list(setups)})
    monkeypatch.setattr(onboarding, "install_planned", lambda _home: installed.set())
    monkeypatch.setattr(server, "setup_campaign", lambda _home, cid: setups.append(
        {"campaignId": cid, "card": "campaign-1", "state": "installing"}) or {"setup": setups})
    (tmp_path / "oma").mkdir()
    worker = campaign_installs.CampaignInstallWorker(tmp_path)
    try:
        assert looked.wait(5) and not installed.wait(0.1), "nothing to install, so the next round is minutes away"
        with WorkspaceHTTPServer(("127.0.0.1", 0), tmp_path / "oma", KEY) as workspace:
            thread = Thread(target=workspace.serve_forever)
            thread.start()
            conn = HTTPConnection(*workspace.server_address, timeout=10)
            try:
                conn.request("POST", "/workspace/onboarding/setup", json.dumps({"campaignId": "seo"}),
                             {"Authorization": f"Bearer {KEY}", "Content-Type": "application/json"})
                assert conn.getresponse().status == 200
            finally:
                conn.close()
                workspace.shutdown()
                thread.join()
        assert installed.wait(5)
    finally:
        worker.stop()
