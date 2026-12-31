"""On the owner's own computer, which sleeps, goes offline and is closed in the middle of a send: late posts go out one
by one, and nothing goes out twice. The connector here is a fake one that counts what it put on each account."""

from collections import Counter
from datetime import UTC, datetime, timedelta
import json
import os
import sqlite3
from types import SimpleNamespace

import pytest

from agent import tool_executor
from agent.delegation_context import DELEGATED_CHILD_ENV_MARKER, delegated_child_context
from hermes_cli import kanban_db, plugins
from hermes_cli.config import atomic_config_write
from hermes_cli.kanban_db_connect import connect_closing, write_txn
from hermes_cli.kanban_db_dispatch import dispatch_once
from hermes_cli.oma_campaigns import (
    desktop_delivery, launch_film, product_analytics, publication_retry, publications, send_guard,
)
from hermes_cli.oma_campaigns.source import read_mapping
from hermes_cli.oma_campaigns.storage import connect_campaign_data
from hermes_cli.oma_workspace.blocked_tasks import answer_blocked_task
from hermes_cli.oma_workspace.publication_recovery import recover_publication_handoffs
from tests import oma_campaign_fixtures
from tests.agent import test_tool_call_guardrail_runtime as agents
from tests.hermes_cli import test_oma_directory_listings as listings, test_oma_edit_media as media, test_oma_product_launches as launches
from tools import calls as tool_calls
from tools.calls import _emit_post_tool_call_hook

bundle = oma_campaign_fixtures.bundle
directory_campaign, launch_campaign, film_campaign = listings.directory_campaign, launches.launch_campaign, launches.film_campaign
START = datetime(2035, 1, 1, 8, tzinfo=UTC)
MULTI = "mcp__composio__COMPOSIO_MULTI_EXECUTE_TOOL"
TWEET, CLICK = "mcp__composio__TWITTER_CREATE_TWEET", "browser_click"
YES, NO = desktop_delivery.YES, desktop_delivery.NO


class Crash(Exception):
    """The computer stopped here."""


class Accounts:
    """The platforms: what is live on them, and how the next send goes wrong."""

    def __init__(self):
        self.live, self.fault = [], None

    def sends(self):
        return Counter(text for _slug, text in self.live)

    def send(self, slug, text):
        if self.fault == "before":
            raise Crash
        if self.fault != "lost, not live":
            self.live.append((slug, text))
        if self.fault == "after":
            raise Crash
        if self.fault in ("lost, live", "lost, not live"):
            return json.dumps({"successful": False, "error": "504 Gateway Timeout: the connection was lost"})
        return json.dumps({"successful": True, "data": {"id": f"post-{len(self.live)}"}})


@pytest.fixture
def clock(monkeypatch):
    now = [START]
    monkeypatch.setattr(publications, "_now", lambda: now[0].isoformat())
    return now


@pytest.fixture
def home(bundle, clock, monkeypatch):
    monkeypatch.setenv("OMA_DESKTOP", "1")
    home, source, cli = bundle
    for campaign in ("demo", "next"):
        path = source / f"campaigns/{campaign}/config.yaml"
        if campaign == "next":
            demo = read_mapping(source / "campaigns/demo/config.yaml")
            agents = [agent.replace("demo__", "next__") for agent in demo["agents"]]
            path.parent.mkdir()
            for agent in agents:
                role = source / "agents" / agent
                role.mkdir()
                old = source / "agents" / agent.replace("next__", "demo__")
                atomic_config_write(role / "config.yaml", {**read_mapping(old / "config.yaml"), "id": agent, "campaign_id": "next"})
                (role / "SOUL.md").write_text((old / "SOUL.md").read_text(encoding="utf-8-sig"), encoding="utf-8")
            base = {key: demo[key] for key in ("description", "goals", "plans", "flow")}
            atomic_config_write(path, {**base, "id": "next", "name": "Next", "orchestrator": "next__orchestrator", "agents": agents,
                                       "model": "provider/test-model", "mode": "approve"})
        else:
            atomic_config_write(path, {**read_mapping(path), "model": "provider/test-model", "mode": "approve"})
        assert cli(["install", campaign]) == 0
        assert cli(["lifecycle", campaign, "resumed"]) == 0
    return home


def approved(home, text, at, *, campaign="demo", account="acct-a", platform="x", **draft):
    saved = publications.save_publication(home, campaign, f"{campaign}__worker", {
        "kind": "post", "platform": platform, "account": {"id": account}, "content": {"text": text},
        "scheduled_at": at.isoformat(), **draft})
    return publications.approve_publication(home, campaign, saved["id"], 1, "owner", schedule_version=saved["schedule_version"])


def item(home, publication, campaign="demo"):
    return publications.list_publications(home, campaign, id=publication["id"])["publications"][0]


def card(publication, campaign="demo"):
    with connect_closing(board=f"campaign-{campaign}") as conn:
        return kanban_db.get_task(conn, publication["task_id"])


def tick(campaign="demo"):
    """One dispatcher tick: the delivery cards it starts, as (task, run)."""
    started = []
    with connect_closing(board=f"campaign-{campaign}") as conn:
        dispatch_once(conn, board=f"campaign-{campaign}", spawn_fn=lambda task, *_, **__: started.append(
            (task.id, task.current_run_id)) if task.created_by == "oma-publications" else None)
    return started


def stop_run(task_id, campaign="demo"):
    with connect_closing(board=f"campaign-{campaign}") as conn:
        assert kanban_db.reclaim_task(conn, task_id, reason="worker exited", signal_fn=lambda *_: None)


class Publisher:
    """One run of the publisher: it does what the card and the claim say, through the agent's real tool-call checks."""

    fenced = False  # its shell may only read the board, as in a session's container

    def shell(self, command, *args):
        with pytest.MonkeyPatch.context() as patch:
            if self.fenced:
                patch.setenv(DELEGATED_CHILD_ENV_MARKER, str(self.home))
                patch.delenv("HERMES_KANBAN_RUN_ID")
            return command(self.home, self.campaign, self.agent, self.id, 1, *args)

    def __init__(self, home, monkeypatch, accounts, task, run, campaign="demo"):
        self.home, self.accounts, self.task, self.campaign = home, accounts, task, campaign
        self.agent = f"{campaign}__publisher"
        monkeypatch.setenv("HERMES_KANBAN_TASK", task)
        monkeypatch.setenv("HERMES_KANBAN_RUN_ID", str(run))
        monkeypatch.setattr(publications, "_agent_campaign", lambda: (home, campaign, self.agent))
        with connect_closing(board=f"campaign-{campaign}") as conn:
            self.id = conn.execute("SELECT idempotency_key FROM tasks WHERE id = ?", (task,)).fetchone()[0].split(":")[1]

    def claim(self):
        self.held = self.shell(publications.claim_publication)
        return self.held

    def call(self, slug, text):
        args = {"tools": [{"tool_slug": slug, "arguments": {"text": text}}]}
        refused, _args = plugins._dispatch_pre_tool_call_hooks(MULTI, args)
        if refused:
            return refused
        answer = self.accounts.send(slug, text)
        _emit_post_tool_call_hook(function_name=MULTI, function_args=args, result=json.dumps({"result": answer}))
        return answer

    def finish(self, result):
        view = self.shell(publications.finish_publication, self.held["claim_token"], result)
        if block := view.get("block_card"):
            with connect_closing(board=f"campaign-{self.campaign}") as conn:
                assert kanban_db.block_task(conn, self.task, **{key: block[key] for key in ("kind", "reason", "options") if key in block})
        elif view["status"] in ("published", "failed"):
            self.complete()
        return view

    def complete(self):
        with connect_closing(board=f"campaign-{self.campaign}") as conn:
            assert kanban_db.complete_task(conn, self.task, result="Done.")

    def work(self):
        """A whole run by the book, and one that doesn't listen: it always tries to send again."""
        claim = self.claim()
        text = claim["content"]["text"]
        answer = self.call("TWITTER_CREATION_OF_A_POST", text)
        if "id" in (json.loads(answer).get("data") or {} if answer.startswith("{") else {}):
            return self.finish({"provider_id": json.loads(answer)["data"]["id"]})
        assert self.call("TWITTER_CREATION_OF_A_POST", text) == send_guard.ONLY_LOOK
        found = next((f"post-{at}" for at, (_slug, live) in enumerate(self.accounts.live, 1) if live == text), None)
        return self.finish({"provider_id": found} if found else {"error": "Not in the newest posts."})


def batch(*slugs):
    return {"tools": [{"tool_slug": slug, "arguments": {}} for slug in slugs]}


def tool_answers(tool, args, result, **extra):
    """A call that the guard lets through, with this answer."""
    assert plugins._dispatch_pre_tool_call_hooks(tool, args, tool_call_id=extra.get("tool_call_id", ""))[0] is None
    _emit_post_tool_call_hook(function_name=tool, function_args=args, result=json.dumps({"result": json.dumps(result)}
                              if tool == MULTI else result), **extra)


@pytest.fixture
def run(home, monkeypatch):
    accounts = Accounts()

    def start(campaign="demo"):
        started = tick(campaign)
        return [Publisher(home, monkeypatch, accounts, *one, campaign) for one in started]

    start.accounts = accounts
    return start


# --- Late posts ---

def test_late_posts_go_out_one_by_one_on_each_account_across_campaigns(home, clock, run):
    late = [approved(home, "a1", START + timedelta(minutes=30)),
            approved(home, "a2", START + timedelta(hours=1), campaign="next"),
            approved(home, "a3", START + timedelta(hours=2)),
            approved(home, "b1", START + timedelta(minutes=40), campaign="next", account="acct-b"),
            approved(home, "b2", START + timedelta(hours=3), account="acct-b")]
    clock[0] = woke = START + timedelta(hours=8)
    # The dispatcher may tick before the times are stored: the line holds in it too.
    went, waiting = {}, True
    for _minute in range(121):
        for campaign in ("demo", "next"):
            for publisher in run(campaign):
                publisher.work()
        for _slug, text in run.accounts.live:
            went.setdefault(text, clock[0] - woke)
        recover_publication_handoffs(home)
        if waiting:
            waiting = False
            shown = {one["excerpt"]: datetime.fromisoformat(one["calendar_at"]) - woke for one in publications.calendar_publications(
                home, START.isoformat(), (START + timedelta(days=2)).isoformat())["publications"]}
            assert shown == {"a1": timedelta(0), "b1": timedelta(0), "a2": timedelta(minutes=30),
                             "b2": timedelta(minutes=30), "a3": timedelta(hours=1)}
        clock[0] += timedelta(minutes=1)
    assert run.accounts.sends() == Counter({"a1": 1, "a2": 1, "a3": 1, "b1": 1, "b2": 1})
    assert went["a1"] == went["b1"] == timedelta(0)
    for first, second in (("a1", "a2"), ("a2", "a3"), ("b1", "b2")):
        assert timedelta(minutes=25) <= went[second] - went[first] <= timedelta(minutes=35)
    assert all(item(home, one, "next" if one["content"]["text"] in ("a2", "b1") else "demo")["status"] == "published" for one in late)


def test_a_post_on_time_a_post_now_and_a_reply_never_wait_in_the_line(home, clock, run):
    approved(home, "late 1", START + timedelta(hours=1))
    approved(home, "late 2", START + timedelta(hours=2))
    reply = approved(home, "late reply", START + timedelta(hours=1), kind="reply", target={"id": "tweet-1", "url": "https://x.com/a/status/1"})
    clock[0] = woke = START + timedelta(hours=8)
    on_time = approved(home, "on time", woke + timedelta(minutes=10), campaign="next")
    recover_publication_handoffs(home)
    # Both late ones keep away from the one that is on time; the reply doesn't wait at all.
    assert [datetime.fromisoformat(one["scheduled_at"]) - woke for one in sorted(
        publications.list_publications(home, "demo")["publications"], key=lambda one: one["content"]["text"])
        if one["kind"] == "post"] == [timedelta(minutes=40), timedelta(minutes=70)]
    [publisher] = run()
    assert publisher.id == reply["id"] and publisher.work()["status"] == "published"
    clock[0] = woke + timedelta(minutes=10)
    [publisher] = run("next")
    assert publisher.id == on_time["id"] and publisher.work()["status"] == "published"
    # The owner sends the last one now: at once, right behind the other.
    last = next(one for one in publications.list_publications(home, "demo")["publications"] if one["content"]["text"] == "late 2")
    publications.post_publication_now(home, "demo", last["id"], 1, last["schedule_version"], "approved", "owner")
    [publisher] = run()
    assert publisher.id == last["id"] and publisher.work()["status"] == "published"
    recover_publication_handoffs(home)
    first = next(one for one in publications.list_publications(home, "demo")["publications"] if one["content"]["text"] == "late 1")
    assert datetime.fromisoformat(first["scheduled_at"]) == clock[0] + timedelta(minutes=30)


def test_times_the_owner_chose_close_together_stay(home, clock, run):
    approved(home, "one", START + timedelta(minutes=10))
    two = approved(home, "two", START + timedelta(minutes=15))
    for minutes in (10, 15):
        clock[0] = START + timedelta(minutes=minutes)
        [publisher] = run()
        publisher.work()
        recover_publication_handoffs(home)
    assert run.accounts.sends() == Counter(one=1, two=1) and item(home, two)["status"] == "published"


def test_one_look_answers_for_all_late_posts_of_a_tick(home, clock, run, monkeypatch):
    for number in range(8):
        approved(home, f"late {number}", START + timedelta(minutes=30 + number))
    clock[0] = START + timedelta(hours=8)
    looks = []
    add = desktop_delivery._Accounts._add
    monkeypatch.setattr(desktop_delivery._Accounts, "_add", lambda self, home, directory: (looks.append(directory.name), add(self, home, directory)))
    [publisher] = run()
    assert looks == ["demo"] * 2  # one for all the held cards, and one when the card starts
    publisher.work()
    recover_publication_handoffs(home)
    looks.clear()
    clock[0] += timedelta(minutes=1)
    assert run() == [] and looks == []  # the others have their new times now
    assert run.accounts.sends() == Counter({"late 0": 1})


def test_the_owner_moves_a_late_post_and_the_line_leaves_it_alone(home, clock):
    first = approved(home, "first", START + timedelta(hours=1))
    second = approved(home, "second", START + timedelta(hours=2))
    clock[0] = woke = START + timedelta(hours=8)
    recover_publication_handoffs(home)
    moved = item(home, second)
    assert card(second).status == "scheduled" and moved["schedule_editable"]
    chosen = (woke + timedelta(minutes=7)).isoformat()
    publications.change_publication_schedule(home, "demo", second["id"], 1, moved["schedule_version"], "approved", chosen)
    recover_publication_handoffs(home)
    # The owner's time stays, and the other late one makes room for it.
    assert item(home, second)["scheduled_at"] == chosen
    assert datetime.fromisoformat(item(home, first)["scheduled_at"]) == woke + timedelta(minutes=37)


def test_a_blocked_or_paused_post_never_holds_up_the_line(home, clock, bundle, run):
    stuck = approved(home, "stuck", START + timedelta(hours=1))
    approved(home, "paused", START + timedelta(hours=1), campaign="next")
    going = approved(home, "going", START + timedelta(hours=2))
    assert bundle[2](["lifecycle", "next", "paused"]) == 0
    clock[0] = START + timedelta(hours=8)
    with connect_closing(board="campaign-demo") as conn:
        kanban_db.recompute_ready(conn)
        assert kanban_db.get_task(conn, going["task_id"]).status == "scheduled"  # behind the older one
        assert kanban_db.block_task(conn, stuck["task_id"], kind="needs_input", reason="Which picture?")
    [publisher] = run()
    assert publisher.id == going["id"] and publisher.work()["status"] == "published"


def test_the_line_closes_up_when_a_post_drops_out(home, clock, run):
    late = [approved(home, text, START + timedelta(hours=hours)) for text, hours in (("one", 1), ("two", 2), ("three", 3))]
    clock[0] = woke = START + timedelta(hours=8)
    recover_publication_handoffs(home)
    [publisher] = run()
    publisher.claim()
    clock[0] += timedelta(minutes=10)
    assert publisher.finish({"error": "403 Forbidden"})["status"] == "failed"
    went = {}
    for _minute in range(80):
        recover_publication_handoffs(home)
        for publisher in run():
            publisher.work()
        for _slug, text in run.accounts.live:
            went.setdefault(text, clock[0] - woke)
        clock[0] += timedelta(minutes=1)
    assert run.accounts.sends() == Counter(two=1, three=1) and item(home, late[0])["status"] == "failed"
    assert went["two"] <= timedelta(minutes=12) and timedelta(minutes=25) <= went["three"] - went["two"] <= timedelta(minutes=35)


def test_no_later_post_takes_a_time_that_the_one_before_it_did_not_get(home, clock, run, monkeypatch):
    late = [approved(home, text, START + timedelta(hours=hours)) for text, hours in (("one", 1), ("two", 2), ("three", 3))]
    clock[0] = START + timedelta(hours=8)
    recover_publication_handoffs(home)
    before = item(home, late[2])["scheduled_at"]
    [publisher] = run()
    publisher.claim()
    clock[0] += timedelta(minutes=10)
    publisher.finish({"error": "403 Forbidden"})
    move = desktop_delivery._move
    monkeypatch.setattr(desktop_delivery, "_move", lambda home, post, at: post.id != late[1]["id"] and move(home, post, at))
    recover_publication_handoffs(home)
    assert item(home, late[2])["scheduled_at"] == before


@pytest.mark.parametrize("known", ["approved", "draft"])  # another post says which handle belongs to the id
@pytest.mark.parametrize("first, second, lines", [
    ({"id": "18273", "handle": "@Acme"}, {"id": "acme"}, 1), ({"id": "acme"}, {"id": "@acme", "handle": "Acme"}, 1),
    ({"id": "18273", "handle": "acme"}, {"id": "18274", "handle": "acme-two"}, 2)])
def test_one_account_has_one_line_by_whatever_name_a_post_calls_it(home, clock, run, first, second, lines, known):
    approved(home, "one", START + timedelta(hours=1), account=first["id"])
    for text, name, campaign in (("two", second, "next"), ("three", first, "demo")):
        saved = publications.save_publication(home, campaign, f"{campaign}__worker", {
            "kind": "post", "platform": "x", "account": name, "content": {"text": text},
            "scheduled_at": (START + timedelta(hours=2)).isoformat()})
        if text == "three" and known == "draft":
            continue
        publications.approve_publication(home, campaign, saved["id"], 1, "owner", schedule_version=saved["schedule_version"])
    clock[0] = START + timedelta(hours=8)
    assert len(run()) + len(run("next")) == lines


def test_a_post_without_an_account_yet_is_in_no_line(home, clock, run):
    waits = approved(home, "which account?", START + timedelta(hours=1))
    with connect_campaign_data(home / "oma/campaigns/demo", write=True) as conn:
        draft = json.loads(conn.execute("SELECT draft FROM publication_revisions WHERE publication_id = ?", (waits["id"],)).fetchone()[0])
        account = draft.pop("account")
        conn.execute("UPDATE publication_revisions SET draft = ? WHERE publication_id = ?", (json.dumps(
            {**draft, "account_choice": "choose", "account_options": [account, {"id": "acct-b"}]}), waits["id"]))
    clock[0] = START + timedelta(hours=8)
    assert not desktop_delivery._Accounts(home, clock[0]).late


@pytest.mark.parametrize("jump", [timedelta(days=1), timedelta(days=-1)])
def test_a_clock_that_jumps_never_stalls_the_line_or_sends_twice(home, clock, run, jump):
    for text, hours in (("one", 1), ("two", 2), ("three", 3)):
        approved(home, text, START + timedelta(hours=hours))
    clock[0] = START + timedelta(hours=8)
    recover_publication_handoffs(home)
    for minute in range(100):
        if minute in (10, 45):  # it jumps, and later the computer gets the right time back
            clock[0] += jump if minute == 10 else -jump
        for publisher in run():
            publisher.work()
        recover_publication_handoffs(home)
        clock[0] += timedelta(minutes=1)
    assert run.accounts.sends() == Counter(one=1, two=1, three=1)


# --- Never twice ---

def start(home, clock, run, text="Hello"):
    post = approved(home, text, START + timedelta(minutes=1))
    clock[0] = START + timedelta(minutes=1)
    [publisher] = run()
    return post, publisher


def answer(home, post, option):
    with connect_closing(board="campaign-demo") as conn:
        event = kanban_db.latest_block_event(conn, post["task_id"])
        options = json.loads(event["payload"])["options"]
        answer_blocked_task(conn, post["task_id"], {"action": "choose", "option": options.index(option),
                                                    "author": "owner@example.com", "blockEvent": event["id"]})


def question(post):
    with connect_closing(board="campaign-demo") as conn:
        assert kanban_db.get_task(conn, post["task_id"]).status == "blocked"
        return json.loads(kanban_db.latest_block_event(conn, post["task_id"])["payload"])


@pytest.mark.parametrize("claimed", [False, True])
def test_a_crash_before_the_send_goes_on_by_itself(home, clock, run, claimed):
    post, publisher = start(home, clock, run)
    if claimed:
        publisher.claim()
        # Reading, OMA's own commands and getting a file ready to read send nothing.
        for tool, args in (("terminal", {"command": f"hermes --run-module hermes_cli.oma_campaigns.publications show {post['id']}"}),
                           (MULTI, {"tools": [{"tool_slug": "TWITTER_USER_LOOKUP_ME", "arguments": {}}]}), ("kanban_show", {})):
            assert plugins._dispatch_pre_tool_call_hooks(tool, args)[0] is None
    stop_run(post["task_id"])
    recover_publication_handoffs(home)
    [publisher] = run()
    assert publisher.work()["status"] == "published" and run.accounts.sends() == Counter(Hello=1)


@pytest.mark.parametrize("found", [True, False])
@pytest.mark.parametrize("settles_first, fenced", [(True, False), (False, False), (True, True)])
def test_a_crash_after_the_send_is_looked_up_and_never_sent_again(home, clock, run, monkeypatch, found, settles_first, fenced):
    monkeypatch.setattr(Publisher, "fenced", fenced)
    post, publisher = start(home, clock, run)
    publisher.claim()
    run.accounts.fault = "after" if found else "before"
    with pytest.raises(Crash):
        publisher.call("TWITTER_CREATION_OF_A_POST", "Hello")
    run.accounts.fault = None
    stop_run(post["task_id"])
    if settles_first:
        recover_publication_handoffs(home)
    waiting = item(home, post)
    assert waiting["status"] == "publishing" and waiting["needs_verification"] and waiting["result"] is None
    [publisher] = run()
    claim = publisher.claim()
    assert claim["only_look"] and claim["do"] == desktop_delivery.LOOK
    result = publisher.work()
    if found:
        assert result["status"] == "published" and result["result"]["provider_id"] == "post-1"
    else:
        assert question(post)["reason"] == "Did this post go out? OMA stopped while it sent it. Open X and look for it."
        assert item(home, post)["status"] == "publishing"
    recover_publication_handoffs(home)
    assert run() == [] and run.accounts.sends() == Counter({"Hello": 1} if found else {})


def test_a_post_that_a_later_look_finds_keeps_the_time_it_went_out(home, clock, run):
    post, publisher = start(home, clock, run)
    publisher.claim()
    sent_at = clock[0]
    run.accounts.fault = "after"
    with pytest.raises(Crash):
        publisher.call("TWITTER_CREATION_OF_A_POST", "Hello")
    run.accounts.fault = None
    stop_run(post["task_id"])
    clock[0] += timedelta(hours=4)  # the computer slept
    recover_publication_handoffs(home)
    [publisher] = run()
    assert publisher.claim()["only_look"]
    found = publisher.work()
    assert found["status"] == "published" and datetime.fromisoformat(found["result"]["published_at"]) == sent_at


@pytest.mark.parametrize("fault", ["lost, live", "lost, not live"])
def test_a_lost_connection_lets_the_same_run_only_look(home, clock, run, fault):
    post, publisher = start(home, clock, run)
    run.accounts.fault = fault
    result = publisher.work()
    run.accounts.fault = None
    assert result["status"] == ("published" if fault == "lost, live" else "publishing")
    assert run.accounts.sends()["Hello"] == (fault == "lost, live")
    if fault == "lost, not live":
        assert question(post)["options"] == [YES, NO]
        answer(home, post, NO)
        recover_publication_handoffs(home)
        assert item(home, post)["status"] == "approved"
        [publisher] = run()
        assert publisher.work()["status"] == "published" and run.accounts.sends() == Counter(Hello=1)


@pytest.mark.parametrize("settles_first", [True, False])
def test_the_owner_says_that_it_is_out(home, clock, run, settles_first):
    post, publisher = start(home, clock, run)
    publisher.claim()
    run.accounts.fault = "after"
    with pytest.raises(Crash):
        publisher.call("TWITTER_CREATION_OF_A_POST", "Hello")
    stop_run(post["task_id"])
    [publisher] = run()
    publisher.claim()
    publisher.finish({"error": "The account can't be read."})
    answer(home, post, YES)
    if settles_first:
        recover_publication_handoffs(home)
        assert run() == [] and card(post).status == "done"
    else:
        [publisher] = run()
        assert publisher.claim()["status"] == "published"
    settled = item(home, post)
    assert settled["status"] == "published" and settled["result"]["note"] == "You said that this one is out."
    assert run.accounts.sends() == Counter(Hello=1)


@pytest.mark.parametrize("settles_first", [True, False])
@pytest.mark.parametrize("option, outcomes", [(YES, ["published"]), (NO, [])])
def test_the_owners_yes_is_counted_once_like_a_receipt(home, clock, run, monkeypatch, settles_first, option, outcomes):
    post, publisher = start(home, clock, run)
    publisher.claim()
    run.accounts.fault = "lost, live"
    publisher.call("TWITTER_CREATION_OF_A_POST", "Hello")
    publisher.finish({"error": "The account can't be read."})
    counted = []

    def capture(home, event, properties):
        with connect_campaign_data(publications._campaign(home, "demo")[0], write=True):  # nothing holds the campaign now
            counted.append(properties["outcome"])

    monkeypatch.setattr(product_analytics, "capture", capture)
    answer(home, post, option)
    if settles_first:
        recover_publication_handoffs(home)
    for publisher in run():
        publisher.claim()
    recover_publication_handoffs(home)
    assert counted == outcomes


def asked(home, clock, run, text, account):
    """A post that may be out, with OMA's question on its card."""
    post = approved(home, text, clock[0], account=account)
    [publisher] = run()
    publisher.claim()
    run.accounts.fault = "lost, live"
    publisher.call("TWITTER_CREATION_OF_A_POST", text)
    run.accounts.fault = None
    publisher.finish({"error": "The account can't be read."})
    return post


def test_a_yes_counts_once_it_is_really_saved_and_is_never_lost(home, clock, run, monkeypatch):
    clock[0] = START + timedelta(minutes=1)
    posts = [asked(home, clock, run, text, account) for text, account in (("one", "acct-a"), ("two", "acct-b"))]
    for post in posts:
        answer(home, post, YES)
    followed, settled, settle = [], [], desktop_delivery.settle_stopped
    monkeypatch.setattr(product_analytics, "publication_finished", lambda _home, view: followed.append(view["id"]))

    def breaks(conn, home, config, row, card):
        if settled:
            raise sqlite3.OperationalError("disk I/O error")
        settled.append(row["id"])
        return settle(conn, home, config, row, card)

    with monkeypatch.context() as patch:
        patch.setattr(desktop_delivery, "settle_stopped", breaks)
        with pytest.raises(sqlite3.OperationalError):
            publication_retry.recover_orphaned_claims(home, "demo")
    [first] = [post for post in posts if post["id"] == settled[0]]
    # Its card is closed already, but the campaign doesn't know the owner's answer yet.
    assert card(first).status == "done" and item(home, first)["status"] == "publishing" and followed == []
    for _ in range(2):
        recover_publication_handoffs(home)
    assert [item(home, post)["status"] for post in posts] == ["published"] * 2
    assert sorted(followed) == sorted(post["id"] for post in posts) and run() == []


def test_what_one_yes_starts_never_stops_what_another_starts(home, clock, run, monkeypatch, caplog):
    clock[0] = START + timedelta(minutes=1)
    posts = [asked(home, clock, run, text, f"acct-{text}") for text in ("one", "two", "three")]
    for post in posts:
        answer(home, post, YES)
    started = []

    def breaks_once(_home, _campaign, view):
        started.append(view["id"])
        if len(started) == 1:
            raise OSError("disk I/O error")

    monkeypatch.setattr(launch_film, "finish_page", breaks_once)
    recover_publication_handoffs(home)
    assert sorted(started) == sorted(post["id"] for post in posts) and f"publication {started[0]}" in caplog.text
    assert [item(home, post)["status"] for post in posts] == ["published"] * 3


@pytest.mark.parametrize("forgot", ["UPDATE delivery_sends SET state = 'unsure'", "DELETE FROM delivery_sends"])
def test_a_yes_to_a_question_that_the_campaign_forgot_still_counts(home, clock, run, forgot):
    clock[0] = START + timedelta(minutes=1)
    post = asked(home, clock, run, "Hello", "acct-a")
    with connect_campaign_data(publications._campaign(home, "demo")[0], write=True) as conn:
        conn.execute(forgot)  # the board was saved, the campaign wasn't
    answer(home, post, YES)
    recover_publication_handoffs(home)
    assert item(home, post)["status"] == "published" and run() == []


def test_an_old_no_never_sends_it_again(home, clock, run):
    clock[0] = START + timedelta(minutes=1)
    post = asked(home, clock, run, "Hello", "acct-a")
    answer(home, post, NO)
    recover_publication_handoffs(home)
    [publisher] = run()
    publisher.claim()
    run.accounts.fault = "after"
    with pytest.raises(Crash):
        publisher.call("TWITTER_CREATION_OF_A_POST", "Hello")
    stop_run(post["task_id"])
    recover_publication_handoffs(home)
    [publisher] = run()
    assert publisher.claim()["only_look"]


def test_a_yes_keeps_the_time_it_went_out_and_holds_up_no_other_post(home, clock, run):
    clock[0] = START + timedelta(minutes=1)
    post = asked(home, clock, run, "Hello", "acct-a")
    late = approved(home, "Second", START + timedelta(hours=1))
    clock[0] = START + timedelta(hours=5)
    answer(home, post, YES)
    recover_publication_handoffs(home)
    out = item(home, post)
    assert out["status"] == "published" and out["result"]["published_at"] == (START + timedelta(minutes=1)).isoformat()
    [publisher] = run()
    assert publisher.id == late["id"]


def test_the_owner_sees_the_publishers_own_questions_too(home, clock, run):
    post, publisher = start(home, clock, run)
    publisher.claim()
    tool_answers(CLICK, {"ref": "e1"}, {"success": True})  # nobody can tell what a click did
    publisher.finish({"error": "The form asks for more.", "next_step": "needs_input",
                      "questions": ["Which phone number may it show?", "Who is the contact?"]})
    assert question(post)["options"] == [YES, NO] and question(post)["reason"] == (
        "Did this post go out? OMA stopped while it sent it. Open X and look for it. If it did not go out, OMA needs to know "
        "this too: Which phone number may it show? Who is the contact?")
    # OMA still knows that it asked: when the owner closes the card, it doesn't ask again.
    publisher.complete()
    recover_publication_handoffs(home)
    assert item(home, post)["result"]["error"] == desktop_delivery.UNKNOWN and run() == []


@pytest.mark.parametrize("settles_first", [True, False])
def test_send_it_now_never_waits_behind_other_late_posts(home, clock, run, settles_first):
    post, publisher = start(home, clock, run)
    for number in (1, 2):
        approved(home, f"late {number}", START + timedelta(hours=number))
    publisher.claim()
    run.accounts.fault = "lost, not live"
    publisher.call("TWITTER_CREATION_OF_A_POST", "Hello")
    publisher.finish({"error": "The account can't be read."})
    run.accounts.fault = None
    clock[0] = START + timedelta(hours=8)
    recover_publication_handoffs(home)  # the late posts have their new times
    answer(home, post, NO)
    if settles_first:
        recover_publication_handoffs(home)
    [publisher] = run()
    assert publisher.id == post["id"] and publisher.work()["status"] == "published" and item(home, post)["scheduled_at"] is None
    recover_publication_handoffs(home)
    # The others keep away from it, as from every post that just went out.
    assert run() == [] and run.accounts.sends() == Counter(Hello=1)


CHANGE = {"kind": "pull-request", "platform": "github", "account": "acme/site",
          "target": {"id": "main", "url": "https://github.com/acme/site"}, "outcome": "Let Google read your prices"}


def test_a_pull_request_that_may_be_open_asks_for_its_link_so_it_can_still_be_merged(home, clock, run):
    change = approved(home, "Render the table on the server.", START + timedelta(minutes=1), **CHANGE,
                      content={"title": "Render the prices", "text": "Render the table on the server."})
    clock[0] = START + timedelta(minutes=1)
    [publisher] = run()
    publisher.claim()
    run.accounts.fault = "lost, live"
    publisher.call("GITHUB_CREATE_A_PULL_REQUEST", "Hello")
    publisher.finish({"error": "The repository can't be read."})
    asked = question(change)
    assert asked["options"] == [NO] and asked["reason"].endswith("Open GitHub and look for it. If it is there, write its link here.")
    link = "https://github.com/acme/site/pull/42"
    with connect_closing(board="campaign-demo") as conn:
        answer_blocked_task(conn, change["task_id"], {"action": "answer", "body": f"Yes: {link}", "author": "owner@example.com",
                                                      "blockEvent": kanban_db.latest_block_event(conn, change["task_id"])["id"]})
    recover_publication_handoffs(home)
    out = item(home, change)
    assert run() == [] and out["status"] == "published" and (out["result"]["provider_id"], out["result"]["url"]) == ("42", link)
    with connect_closing(board="campaign-demo") as conn:
        [merge] = [one for one in kanban_db.list_tasks(conn) if one.created_by == publications.MERGE_AUTHOR]
        assert merge.status == "blocked" and link in kanban_db.latest_block_event(conn, merge.id)["payload"]


def crashed_send(home, clock, run):
    post, publisher = start(home, clock, run)
    publisher.claim()
    run.accounts.fault = "after"
    with pytest.raises(Crash):
        publisher.call("TWITTER_CREATION_OF_A_POST", "Hello")
    run.accounts.fault = None
    return post, publisher


def test_a_closed_card_gets_one_more_look_and_then_one_question(home, clock, run):
    post, publisher = crashed_send(home, clock, run)
    publisher.complete()  # it closed its card without a receipt
    recover_publication_handoffs(home)
    looking = item(home, post)
    assert looking["status"] == "publishing" and looking["task_id"] != post["task_id"]
    [publisher] = run()
    assert publisher.task == looking["task_id"] and publisher.claim()["only_look"]
    publisher.complete()
    recover_publication_handoffs(home)
    asked = item(home, post)
    assert question(asked)["options"] == [YES, NO] and asked["delivery_state"] == "blocked"
    # The owner closes the question: that ends it, in honest words, and OMA doesn't ask again.
    with connect_closing(board="campaign-demo") as conn:
        kanban_db.archive_task(conn, asked["task_id"])
    recover_publication_handoffs(home)
    recover_publication_handoffs(home)
    assert item(home, post)["result"]["error"] == desktop_delivery.UNKNOWN
    assert run() == [] and run.accounts.sends() == Counter(Hello=1)


MAIL = {"platform": "email", "account": "hello@demo.example", "target": {"id": "support@toolhub.example"},
        "content": {"title": "Correction", "text": "Hello"}}


@pytest.mark.parametrize("settles_first", [True, False])
@pytest.mark.parametrize("kind, told", [
    ("post", ["publish `content.text` alone, add `first_comment` under the live post", ".media upload "]),
    (MAIL, ["send it once with the connected mailbox's own send tool"]),
    ({**CHANGE, "content": {"title": "Render the prices", "text": "Hello"}}, ["create a new branch from the base branch"])],
    ids=["post", "mail", "pull request"])
def test_send_it_now_on_a_check_card_still_says_how_to_send_it(home, clock, run, kind, told, settles_first):
    """The card that knew how is closed. The new one first looks, and after the owner's "No" it sends."""
    if kind == "post":
        kind = {"platform": "linkedin", "content": {"text": "Hello\n---\nThe full story: https://demo.example/story", "media": [
            {"asset_id": "one", "kind": "image", "preview": media._asset(home, "one", "one.png", media.PNG)}]}}
    post = approved(home, "Hello", START + timedelta(minutes=1), **kind)
    clock[0] = START + timedelta(minutes=1)
    [publisher] = run()
    first = publisher.claim()
    run.accounts.fault = "lost, not live"
    publisher.call("LINKEDIN_CREATE_LINKED_IN_POST", "Hello")
    run.accounts.fault = None
    publisher.complete()
    recover_publication_handoffs(home)
    [publisher] = run()
    assert publisher.claim()["only_look"] and publisher.task != post["task_id"]
    publisher.finish({"error": "Not in the newest posts."})
    answer(home, item(home, post), NO)
    if settles_first:
        recover_publication_handoffs(home)
    [publisher] = run()
    claim, words = publisher.claim(), card(item(home, post)).body
    assert "only_look" not in claim and {**claim, "claim_token": ""}.keys() == first.keys()
    assert claim.get("first_comment") == first.get("first_comment") and claim["content"] == first["content"]
    assert card(post).body in words and all(words.count(one) == 1 for one in told)


@pytest.mark.parametrize("gone", ["publisher", "worker", "installation"])
def test_a_claim_without_a_publisher_holds_up_no_other_claim(home, clock, run, gone):
    """Nobody can look now whether the first one went out. The others still settle, and nothing is sent again. Only when the
    campaign has no publisher any more, OMA gives the first one up."""
    clock[0] = START + timedelta(minutes=1)
    posts = {}
    for text in ("lost", "seen", "waits", "idle"):
        posts[text] = approved(home, text, clock[0], account=f"acct-{text}")
        [publisher] = run()
        publisher.claim()
        if text != "idle":  # that one stops before it sends
            run.accounts.fault = "lost, live"
            publisher.call("TWITTER_CREATION_OF_A_POST", text)
            run.accounts.fault = None
        if text == "lost":
            publisher.complete()
        elif text == "seen":
            publisher.finish({"error": "The account can't be read."})
        else:
            stop_run(publisher.task)
        if text == "waits":
            with connect_closing(board="campaign-demo") as conn, write_txn(conn):
                conn.execute("UPDATE tasks SET status = 'scheduled', publication_hold = 1 WHERE id = ?", (publisher.task,))
    lost, seen, waits, idle = posts.values()
    answer(home, seen, YES)
    config = home / "oma" / "campaigns" / "demo" / "config.yaml"
    profile, away = home / "profiles" / f"demo__{gone}", home / "agent-away"
    installed = read_mapping(config)
    if gone == "installation":  # an update runs right now
        atomic_config_write(config, {**installed, "installation_state": "installing"})
    else:
        profile.rename(away)
    for _ in range(2):
        recover_publication_handoffs(home)
    first = item(home, lost)
    if gone == "publisher":
        assert (first["status"], first["result"]["error"]) == ("failed", desktop_delivery.UNKNOWN)
    else:
        assert (first["status"], first["result"], first["task_id"]) == ("publishing", None, lost["task_id"])
    assert [item(home, post)["status"] for post in (seen, idle, waits)] == ["published", "approved", "publishing"]
    assert card(waits).status == "scheduled"  # it isn't lost: OMA looks for it when the campaign is whole again
    atomic_config_write(config, installed) if gone == "installation" else away.rename(profile)
    recover_publication_handoffs(home)
    for post in [waits] if gone == "publisher" else [waits, lost]:
        assert item(home, post)["task_id"] != post["task_id"] and card(item(home, post)).status == "ready"
    assert run.accounts.sends() == Counter(lost=1, seen=1, waits=1)


@pytest.mark.parametrize("looked", [False, True])
@pytest.mark.parametrize("by_the_owner", [True, False])
def test_a_card_that_the_owner_puts_away_doesnt_come_back(home, clock, run, looked, by_the_owner):
    post, publisher = crashed_send(home, clock, run)
    stop_run(post["task_id"])
    if looked:
        [publisher] = run()
        publisher.claim()
        stop_run(post["task_id"])
    with connect_closing(board="campaign-demo") as conn:
        assert (kanban_db.archive_task(conn, post["task_id"]) if by_the_owner else
                kanban_db.archive_idle_publication_task(conn, post["task_id"], reason="a new card checks if it went out"))
    recover_publication_handoffs(home)
    now = item(home, post)
    if by_the_owner:
        assert now["status"] == "failed" and now["result"]["error"] == desktop_delivery.UNKNOWN and run() == []
    else:  # OMA's own step, cut off in the middle, goes on
        assert now["status"] == "publishing" and now["task_id"] != post["task_id"]
    assert run.accounts.sends() == Counter(Hello=1)


def test_a_run_that_ends_without_asking_is_asked_for_by_oma(home, clock, run):
    post, _publisher = crashed_send(home, clock, run)
    stop_run(post["task_id"])
    [publisher] = run()
    publisher.claim()
    publications.finish_publication(home, "demo", publisher.agent, post["id"], 1, publisher.held["claim_token"],
                                    {"error": "Not in the newest posts."})
    stop_run(post["task_id"])
    recover_publication_handoffs(home)
    assert question(post)["options"] == [YES, NO] and run() == []


def test_a_card_the_breaker_paused_asks_the_same_question(home, clock, run):
    post, _publisher = crashed_send(home, clock, run)
    stop_run(post["task_id"])
    with connect_closing(board="campaign-demo") as conn:
        conn.execute("UPDATE tasks SET status = 'blocked' WHERE id = ?", (post["task_id"],))
        conn.commit()
    recover_publication_handoffs(home)
    assert question(post)["options"] == [YES, NO]
    answer(home, post, YES)
    recover_publication_handoffs(home)
    assert item(home, post)["status"] == "published" and run.accounts.sends() == Counter(Hello=1)


def test_the_owners_own_words_start_a_run_that_still_only_looks(home, clock, run):
    post, _publisher = crashed_send(home, clock, run)
    stop_run(post["task_id"])
    [publisher] = run()
    publisher.claim()
    publisher.finish({"error": "The account can't be read."})
    with connect_closing(board="campaign-demo") as conn:
        event = kanban_db.latest_block_event(conn, post["task_id"])["id"]
        answer_blocked_task(conn, post["task_id"], {"action": "answer", "body": "Look in the replies tab, or send it again.",
                                                    "author": "owner@example.com", "blockEvent": event})
    recover_publication_handoffs(home)
    [publisher] = run()
    assert publisher.claim()["only_look"]
    assert publisher.call("TWITTER_CREATION_OF_A_POST", "Hello") == send_guard.ONLY_LOOK
    assert publisher.finish({"provider_id": "post-1"})["status"] == "published" and run.accounts.sends() == Counter(Hello=1)


def test_a_stopped_look_and_its_old_run_cannot_send(home, clock, run, monkeypatch):
    post, old = crashed_send(home, clock, run)
    old_run = os.environ["HERMES_KANBAN_RUN_ID"]
    stop_run(post["task_id"])
    [publisher] = run()
    publisher.claim()
    # The run OMA took for dead is still there and goes on.
    monkeypatch.setenv("HERMES_KANBAN_RUN_ID", old_run)
    assert old.call("TWITTER_CREATION_OF_A_POST", "Hello") == send_guard.ONLY_LOOK
    with pytest.raises(publications.PublicationError, match="own this claim"):
        old.finish({"error": "Rejected"})
    assert run.accounts.sends() == Counter(Hello=1)


def test_a_helper_of_the_publisher_follows_the_same_rules(home, clock, run):
    _post, publisher = start(home, clock, run)
    publisher.claim()
    run.accounts.fault = "lost, live"
    with delegated_child_context():
        publisher.call("TWITTER_CREATION_OF_A_POST", "Hello")
        assert publisher.call("TWITTER_CREATION_OF_A_POST", "Hello") == send_guard.ONLY_LOOK
    assert publisher.call("TWITTER_CREATION_OF_A_POST", "Hello") == send_guard.ONLY_LOOK
    assert run.accounts.sends() == Counter(Hello=1)


def test_an_old_run_cannot_send_once_a_new_one_holds_the_claim(home, clock, run, monkeypatch):
    post, old = start(home, clock, run)
    old.claim()
    old_run = os.environ["HERMES_KANBAN_RUN_ID"]
    stop_run(post["task_id"])
    [publisher] = run()
    assert "only_look" not in publisher.claim()
    monkeypatch.setenv("HERMES_KANBAN_RUN_ID", old_run)
    assert old.call("TWITTER_CREATION_OF_A_POST", "Hello") == send_guard.NOT_YOURS
    assert run.accounts.sends() == Counter()


def test_a_clear_refusal_is_still_a_failure_and_can_be_tried_another_way(home, clock, run):
    post, publisher = start(home, clock, run)
    publisher.claim()
    for _ in range(2):
        tool_answers(MULTI, batch("TWITTER_CREATION_OF_A_POST"), {"successful": False, "error": "403 The text is too long."})
    assert publisher.finish({"error": "The text is too long."})["status"] == "failed"
    assert item(home, post)["result"]["error"] == "The text is too long."


@pytest.mark.parametrize("calls, status", [
    (["open"], "failed"), (["open", "open"], "publishing"), (["refused", "open"], "publishing"), (["open", "refused"], "publishing"),
    (["ready", "open"], "publishing"), (["worked"], "publishing"), (["worked", "open"], "publishing")])
def test_the_error_of_a_run_settles_only_its_one_open_call(home, clock, run, calls, status):
    """The run says "403" for one of its calls. Nobody knows for which one, so any other call may be out."""
    post, publisher = start(home, clock, run)
    publisher.claim()
    for at, ends in enumerate(calls):
        tool = {"worked": "browser_click", "ready": "mcp__composio__TWITTER_UPLOAD_MEDIA"}.get(ends, "mcp__composio__TWITTER_CREATE_TWEET")
        assert plugins._dispatch_pre_tool_call_hooks(tool, {}, tool_call_id=f"call_{at}")[0] is None
        if ends != "open":
            answer = NO_WAY if ends == "refused" else {"success": True} if ends == "worked" else OK
            _emit_post_tool_call_hook(function_name=tool, function_args={}, result=json.dumps(answer), tool_call_id=f"call_{at}")
    if status == "publishing":
        with pytest.raises(publications.PublicationError, match="may be out already"):
            publications.retry_publication(home, "demo", publisher.agent, post["id"], 1, publisher.held["claim_token"],
                                           (clock[0] + timedelta(minutes=20)).isoformat(), "403 Forbidden")
    assert publisher.finish({"error": "403 Forbidden"})["status"] == status


def test_a_claim_without_a_record_is_never_settled_by_an_error(home, clock, run):
    post, publisher = start(home, clock, run)
    publisher.claim()
    with connect_campaign_data(publications._campaign(home, "demo")[0], write=True) as conn:
        conn.execute("DELETE FROM delivery_sends")
    assert publisher.finish({"error": "403 Forbidden"})["status"] == "publishing" and question(post)["options"] == [YES, NO]


def test_a_call_that_another_check_refused_leaves_nothing_open(home, clock, run):
    post, publisher = start(home, clock, run)
    publisher.claim()
    _emit_post_tool_call_hook(function_name="mcp__composio__TWITTER_CREATE_TWEET", function_args={"text": "Hello"},
                              result=json.dumps({"error": "Blocked: this may be against a rule."}), status="blocked")
    assert publisher.finish({"error": "A rule refused it."})["status"] == "failed"
    assert item(home, post)["result"]["error"] == "A rule refused it."


def test_a_refused_text_can_be_made_shorter_and_sent(home, clock, run):
    _post, publisher = start(home, clock, run)
    publisher.claim()
    tool_answers(MULTI, batch("TWITTER_CREATE_TWEET"), {"successful": False, "error": "Text exceeds 500 characters"})
    publisher.call("TWITTER_CREATE_TWEET", "Hello")
    assert publisher.finish({"provider_id": "post-1"})["status"] == "published" and run.accounts.sends() == Counter(Hello=1)


@pytest.mark.parametrize("result", [
    {"error": "Error executing mcp__composio__TWITTER_CREATE_TWEET: 'NoneType' object has no attribute 'get'"},
    {"error": "Error executing mcp__composio__TWITTER_CREATE_TWEET: invalid literal for int()"},
    {"error": "MCP call failed"}, {"successful": False}, None])
def test_a_tool_that_broke_after_the_platform_took_it_never_settles_it(home, clock, run, result):
    post, publisher = start(home, clock, run)
    publisher.claim()
    if result:
        tool_answers("mcp__composio__TWITTER_CREATE_TWEET", {"text": "Hello"}, result, status="error")
    else:  # not even an answer
        assert plugins._dispatch_pre_tool_call_hooks("mcp__composio__TWITTER_CREATE_TWEET", {"text": "Hello"})[0] is None
    with pytest.raises(publications.PublicationError, match="may be out already"):
        publications.retry_publication(home, "demo", publisher.agent, post["id"], 1, publisher.held["claim_token"],
                                       (clock[0] + timedelta(minutes=20)).isoformat(), "The tool did not work.")
    assert publisher.finish({"error": "The tool did not work."})["status"] == "publishing"
    assert question(post)["options"] == [YES, NO] and item(home, post)["result"] is None


OK, NO_WAY, LOST = {"successful": True, "data": {"id": "1"}}, {"successful": False, "error": "403 Forbidden"}, {"error": "Timed out"}
TOO_LARGE = {"error": "The thumbnail is too large"}


def rows(*answers):
    return {"successful": True, "data": {"results": [{"tool_slug": "TWITTER_CREATE_TWEET", "index": at, "response": one}
                                                     for at, one in enumerate(answers)]}}


@pytest.mark.parametrize("tool, result, state", [
    # It worked.
    (TWEET, OK, "sent"), (TWEET, {"id": "1"}, "sent"), (TWEET, "Posted.", "sent"), (MULTI, rows(OK), "sent"),
    # It worked, and something in it failed: it may be out.
    (TWEET, {"successful": True, "data": {"id": "1", "media": TOO_LARGE}}, "unsure"),
    (TWEET, {"successful": True, "data": {"id": "1", "media": {"success": False, "message": "Forbidden"}}}, "unsure"),
    (TWEET, {"successful": True, "error": "403 Forbidden"}, "unsure"),
    (TWEET, {"successful": True, "data": NO_WAY}, "unsure"),
    (TWEET, {"successful": True, "data": {"status_code": 403, "message": "Forbidden"}}, "unsure"),
    (TWEET, {"successful": True, "data": {"http_error": "403 Client Error: Forbidden", "message": "Forbidden"}}, "unsure"),
    (TWEET, {"id": "1", "media": TOO_LARGE}, "unsure"), (TWEET, {"post": {"urn": "a:1"}, "media": TOO_LARGE}, "unsure"),
    (TWEET, {"data": {"id": "1"}, "media": TOO_LARGE}, "unsure"),
    (MULTI, rows({"successful": True, "data": {"id": "1", "media": TOO_LARGE}}), "unsure"),
    # It failed, and something in it worked.
    (TWEET, {"successful": False, "error": "403 Forbidden", "data": {"id": "1"}}, "unsure"),
    (TWEET, {"successful": False, "error": "403 Forbidden", "data": {"post": {"success": True}}}, "unsure"),
    # The whole call failed: the platform's clear no, or an error that may hide a post.
    (TWEET, NO_WAY, "claimed"), (TWEET, {"error": "403 Forbidden"}, "claimed"), (TWEET, "Error: 403 Forbidden", "claimed"),
    (TWEET, {"data": {"error": {"message": "Forbidden", "status": 403}}}, "claimed"), (MULTI, rows(NO_WAY), "claimed"),
    # How OMA's own route to an app such as WordPress says it.
    (TWEET, {"error": json.dumps({"status": 400, "body": {"code": "rest_invalid_param", "message": "Invalid parameter: tags"}})}, "claimed"),
    (TWEET, LOST, "unsure"), (TWEET, "Error: timed out", "unsure"), (MULTI, rows(LOST), "unsure"),
    (TWEET, {"status_code": 403, "message": "Forbidden"}, "unsure"),  # a status alone is no error that anybody wrote
])
def test_only_a_call_that_failed_as_a_whole_counts_as_not_sent(home, clock, run, tool, result, state):
    post, publisher = start(home, clock, run)
    publisher.claim()
    args = batch("TWITTER_CREATE_TWEET") if tool == MULTI else {"text": "Hello"}
    assert plugins._dispatch_pre_tool_call_hooks(tool, args)[0] is None
    _emit_post_tool_call_hook(function_name=tool, function_args=args, result=json.dumps(
        {"result": result if isinstance(result, str) else json.dumps(result)}))  # as the agent wraps every connected tool's answer
    assert desktop_delivery.open_send(home, "demo", post["task_id"]).state == state
    # A doubt lets no call send again, and when the computer stops now, only a clear no goes out by itself.
    assert (plugins._dispatch_pre_tool_call_hooks(tool, args)[0] == send_guard.ONLY_LOOK) == (state == "unsure")
    if state != "claimed":
        stop_run(post["task_id"])
        recover_publication_handoffs(home)
        assert item(home, post)["status"] == "publishing" and run()[0].claim()["only_look"]


@pytest.mark.parametrize("rows, settles", [
    ([OK, NO_WAY], False), ([NO_WAY, OK], False), ([OK, LOST], False), ([NO_WAY, LOST], False), ([NO_WAY, NO_WAY], True),
    ([NO_WAY], False), ([], False),  # no answer for each of them
])
def test_each_call_of_a_batch_is_judged_on_its_own(home, clock, run, rows, settles):
    post, publisher = start(home, clock, run)
    publisher.claim()
    slugs = ("TWITTER_CREATE_TWEET", "TWITTER_CREATE_REPLY")
    tool_answers(MULTI, batch(*slugs), {"successful": False, "error": "1 of 2 tools failed", "data": {"results": [
        {"tool_slug": slug, "index": at, "response": row} for at, (slug, row) in enumerate(zip(slugs, rows))]}})
    if not settles:
        with pytest.raises(publications.PublicationError, match="may be out already"):
            publications.retry_publication(home, "demo", publisher.agent, post["id"], 1, publisher.held["claim_token"],
                                           (clock[0] + timedelta(minutes=20)).isoformat(), "429 Too Many Requests")
    view = publisher.finish({"error": "403 Forbidden"})
    assert view["status"] == ("failed" if settles else "publishing")


@pytest.mark.parametrize("prepares, works, status", [
    ("TWITTER_UPLOAD_MEDIA", True, "failed"), ("TWITTER_UPLOAD_MEDIA", False, "failed"),
    ("TWITTER_UPLOAD_LARGE_MEDIA", True, "failed"), ("TWITTER_UPLOAD_LARGE_MEDIA", False, "failed"),
    ("LINKEDIN_INITIALIZE_IMAGE_UPLOAD", True, "failed"), ("INSTAGRAM_POST_IG_USER_MEDIA", True, "failed"),
    ("INSTAGRAM_CREATE_CAROUSEL_CONTAINER", True, "failed"), ("INSTAGRAM_POST_IG_USER_MEDIA_PUBLISH", True, "publishing"),
    ("INSTAGRAM_POST_IG_USER_MEDIA_PUBLISH", False, "publishing"), ("THREADS_PUBLISH_CONTAINER", False, "publishing"),
    ("YOUTUBE_MULTIPART_UPLOAD_VIDEO", True, "publishing"), ("FACEBOOK_UPLOAD_PHOTO", True, "publishing"),
    ("SLACK_UPLOAD_FILE", True, "publishing"), ("SLACK_UPLOAD_FILE", False, "publishing")])
def test_a_file_that_only_got_ready_leaves_nothing_open(home, clock, run, prepares, works, status):
    _post, publisher = start(home, clock, run)
    publisher.claim()
    tool_answers(f"mcp__composio__{prepares}", {"file": "a.png"}, OK if works else LOST)
    if works or status == "failed":
        tool_answers("mcp__composio__TWITTER_CREATE_TWEET", {"text": "Hello"}, NO_WAY)
    else:
        assert publisher.call("TWITTER_CREATE_TWEET", "Hello") == send_guard.ONLY_LOOK
    assert publisher.finish({"error": "X did not want it."})["status"] == status


def test_a_stop_after_a_file_got_ready_looks_first(home, clock, run):
    post, publisher = start(home, clock, run)
    publisher.claim()
    tool_answers("mcp__composio__TWITTER_UPLOAD_MEDIA", {"file": "a.png"}, OK)
    stop_run(post["task_id"])
    [again] = run()
    assert again.claim()["only_look"]


def test_a_list_in_the_answer_of_one_tool_is_its_own_content(home, clock, run):
    _post, publisher = start(home, clock, run)
    publisher.claim()
    tool_answers("mcp__composio__TWITTER_CREATE_TWEET", {"text": "Hello"}, {"data": {"results": [{"id": 1}, {"id": 2}]}})
    assert publisher.finish({"provider_id": "1"})["status"] == "published"


def test_a_refusal_never_covers_a_call_that_still_runs(home, clock, run):
    """Two calls at the same time: the platform refused one, and the computer stopped before the other had an answer."""
    post, publisher = start(home, clock, run)
    publisher.claim()
    call = ("mcp__composio__TWITTER_CREATE_TWEET", {"text": "Hello"})
    assert plugins._dispatch_pre_tool_call_hooks(*call)[0] is None
    tool_answers(*call, NO_WAY)
    stop_run(post["task_id"])
    [again] = run()
    assert again.claim()["only_look"]




@pytest.fixture
def turn(home, monkeypatch):
    """The real agent makes these calls, one after the other or at the same time; each tool gives its answer."""
    def run_turn(*wanted, at_once=False, ids=None, before=lambda agent: None):
        answers, ran = {name: result for name, _args, result in wanted}, []
        agent = agents._make_agent(*answers, config=agents._hard_stop_config())
        monkeypatch.setattr(tool_calls, "_execute_tool", lambda name, *_args, **_named: (ran.append(name), json.dumps(answers[name]))[1])
        monkeypatch.setattr(agent, "_invoke_tool", lambda name, args, task, call_id=None, **_named: tool_calls.handle_function_call(
            name, args, task, tool_call_id=call_id, skip_pre_tool_call_hook=True))
        before(agent)
        message = SimpleNamespace(content="", tool_calls=[
            agents._mock_tool_call(name, args if isinstance(args, str) else json.dumps(args), ids and ids[at])
            for at, (name, args, _result) in enumerate(wanted)])
        (agent._execute_tool_calls_concurrent if at_once else agent._execute_tool_calls_sequential)(message, [], "task-1")
        return ran

    return run_turn


@pytest.mark.parametrize("at_once", [False, True])
@pytest.mark.parametrize("ids", [("call_1", "call_2"), ("call_0", "call_0")])
def test_a_clear_refusal_never_covers_a_click_that_may_have_sent_it(home, clock, run, turn, at_once, ids):
    post, publisher = start(home, clock, run)
    publisher.claim()
    for call, call_id in (((CLICK, {"ref": "e1"}, {"success": True}), ids[0]), ((TWEET, {"text": "Hello"}, NO_WAY), ids[1])):
        assert turn(call, at_once=at_once, ids=[call_id]) == [call[0]]
    stop_run(post["task_id"])
    recover_publication_handoffs(home)
    assert item(home, post)["status"] == "publishing"
    [again] = run()
    assert again.claim()["only_look"]


def test_the_error_of_a_refused_call_says_nothing_about_a_click_before_it(home, clock, run, turn):
    post, publisher = start(home, clock, run)
    publisher.claim()
    turn((CLICK, {"ref": "e1"}, {"success": True}))
    turn((TWEET, {"text": "Hello"}, NO_WAY))
    assert publisher.finish({"error": "403 Forbidden"})["status"] == "publishing" and question(post)["options"] == [YES, NO]


@pytest.mark.parametrize("at_once", [False, True])
@pytest.mark.parametrize("check", ["_pruned_arguments_block", "refuse_unrecorded_dispatch", "_release_post_claim", "guardrails"])
def test_a_call_that_a_later_check_stopped_never_ran(home, clock, run, turn, monkeypatch, check, at_once):
    post, publisher = start(home, clock, run)
    publisher.claim()
    args = {"text": "Hello"}
    with monkeypatch.context() as patch:
        if check != "guardrails":
            patch.setattr(tool_executor, check, lambda *_: False if check == "_release_post_claim" else {"error": "stopped_here"})
        assert turn((TWEET, args, OK), at_once=at_once, before=lambda agent: check == "guardrails" and agents._seed_exact_failures(
            agent, TWEET, args)) == []
    assert publisher.finish({"error": "OMA stopped this call."})["status"] == "failed"
    assert item(home, post)["result"]["error"] == "OMA stopped this call."


def test_a_stopped_call_takes_back_only_its_own_note(home, clock, run, turn, monkeypatch):
    post, publisher = start(home, clock, run)
    publisher.claim()
    turn((CLICK, {"ref": "e1"}, {"success": True}))
    with monkeypatch.context() as patch:
        patch.setattr(tool_executor, "refuse_unrecorded_dispatch", lambda *_: {"error": "stopped_here"})
        turn((TWEET, {"text": "Hello"}, OK), (CLICK, {"ref": "e1"}, {"success": True}))
    stop_run(post["task_id"])
    [again] = run()
    assert again.claim()["only_look"]


def test_calls_that_were_unreadable_or_skipped_leave_nothing_open(home, clock, run, turn):
    _post, publisher = start(home, clock, run)
    publisher.claim()
    assert turn((TWEET, "{\"text\": ", OK)) == []
    assert turn((TWEET, {"text": "Hello"}, OK), before=lambda agent: agent.interrupt("stop")) == []
    assert publisher.finish({"error": "Nothing worked."})["status"] == "failed"


@pytest.mark.parametrize("extra", [{"status": "cancelled", "cancellation": {"issuer": "user", "phase": "in_flight"}},
                                   {"status": "timeout", "error_type": "tool_timeout"}])
def test_a_call_that_was_cut_off_lets_the_run_only_look(home, clock, run, extra):
    _post, publisher = start(home, clock, run)
    publisher.claim()
    tool_answers(TWEET, {"text": "Hello"}, "[Tool execution interrupted: it was already running]", tool_call_id="call_1", **extra)
    assert publisher.call("TWITTER_CREATE_TWEET", "Hello") == send_guard.ONLY_LOOK
    # Its own late answer changes nothing.
    _emit_post_tool_call_hook(function_name=TWEET, function_args={"text": "Hello"}, result=json.dumps(NO_WAY), tool_call_id="call_1")
    assert publisher.call("TWITTER_CREATE_TWEET", "Hello") == send_guard.ONLY_LOOK


def test_calls_without_an_id_are_never_taken_for_each_other(home, clock, run):
    """A script's calls carry no id: with two of them on their way, one clear no settles neither."""
    post, publisher = start(home, clock, run)
    publisher.claim()
    for _ in range(2):
        assert plugins._dispatch_pre_tool_call_hooks(TWEET, {"text": "Hello"})[0] is None
    for _ in range(2):
        _emit_post_tool_call_hook(function_name=TWEET, function_args={"text": "Hello"}, result=json.dumps(NO_WAY))
    stop_run(post["task_id"])
    [again] = run()
    assert again.claim()["only_look"]


@pytest.mark.parametrize("change, status", [(True, "failed"), (False, "publishing")])
def test_the_branch_of_a_pull_request_is_not_the_pull_request(home, clock, run, change, status):
    approved(home, "Hello", START + timedelta(minutes=1), **({**CHANGE, "content": {"title": "Render the prices", "text": "Hello"}} if change else {}))
    clock[0] = START + timedelta(minutes=1)
    [publisher] = run()
    publisher.claim()
    for slug in ("GITHUB_CREATE_A_REFERENCE", "GITHUB_CREATE_OR_UPDATE_FILE_CONTENTS", "GITHUB_COMMIT_MULTIPLE_FILES"):
        tool_answers(f"mcp__composio__{slug}", {"owner": "acme", "repo": "site", "branch": "oma/prices"}, OK, tool_call_id=slug)
    tool_answers("mcp__composio__GITHUB_CREATE_A_PULL_REQUEST", {"owner": "acme", "repo": "site"}, NO_WAY, tool_call_id="call_9")
    assert publisher.finish({"error": "403 Forbidden"})["status"] == status


@pytest.mark.parametrize("status", ["todo", "scheduled"])
@pytest.mark.parametrize("words, result", [
    ('Chose: "Yes, it is there"', "published"), ('Chose: "No, send it now"', "approved"), ("I am not sure", "looks"), (None, "asks")])
def test_the_owners_answer_counts_on_a_card_that_waits(home, clock, run, status, words, result):
    """A paused campaign, an open card before it, or a publisher that parked its card: the card isn't ready then."""
    post, publisher = start(home, clock, run)
    publisher.claim()
    run.accounts.fault = "lost, live"
    publisher.call("TWITTER_CREATION_OF_A_POST", "Hello")
    publisher.finish({"error": "Not in the newest posts."})
    with connect_closing(board="campaign-demo") as conn:
        if words:
            kanban_db.add_comment(conn, post["task_id"], "owner@example.com", words)
        with write_txn(conn):
            conn.execute("UPDATE tasks SET status = ?, block_kind = NULL, publication_hold = ? WHERE id = ?",
                         (status, status == "scheduled", post["task_id"]))
    recover_publication_handoffs(home)
    now = item(home, post)
    if result in ("published", "approved"):
        assert now["status"] == result
    else:
        assert now["status"] == "publishing" and card(now).status == ("ready" if result == "looks" else "blocked")
    if result == "asks":
        assert question(now)["options"] == [YES, NO]
    run.accounts.fault = None
    for publisher in run():
        publisher.work()
    assert run.accounts.sends() == Counter(Hello=2 if result == "approved" else 1)  # twice only by the owner's word


def test_an_error_after_a_send_that_worked_is_not_a_failure(home, clock, run):
    post, publisher = start(home, clock, run)
    publisher.claim()
    publisher.call("TWITTER_CREATE_TWEET", "Hello")
    assert publisher.call("TWITTER_CREATE_TWEET", "First comment").startswith("{")  # what belongs to it may follow
    assert publisher.finish({"error": "The first comment was refused."})["status"] == "publishing"
    assert question(post)["options"] == [YES, NO] and item(home, post)["result"] is None


@pytest.mark.parametrize("settles_first", [True, False])
def test_an_old_run_cannot_send_after_it_lost_the_card(home, clock, run, monkeypatch, settles_first):
    post, old = start(home, clock, run)
    old.claim()
    stop_run(post["task_id"])
    if settles_first:
        recover_publication_handoffs(home)  # it surely sent nothing, so its claim is free again
        assert item(home, post)["status"] == "approved"
        assert old.call("TWITTER_CREATE_TWEET", "Hello") == send_guard.NOT_YOURS
    old_run = os.environ["HERMES_KANBAN_RUN_ID"]
    [publisher] = run()
    assert publisher.work()["status"] == "published"
    monkeypatch.setenv("HERMES_KANBAN_RUN_ID", old_run)
    assert old.call("TWITTER_CREATE_TWEET", "Hello") == send_guard.NOT_YOURS
    assert run.accounts.sends() == Counter(Hello=1)


@pytest.mark.parametrize("fault, slug", [("lost, live", "TWITTER_CREATION_OF_A_POST"), (None, "TWITTER_CREATE_TWEET")])
def test_one_that_may_be_out_is_not_queued_for_later(home, clock, run, fault, slug):
    post, publisher = start(home, clock, run)
    publisher.claim()
    run.accounts.fault = fault
    publisher.call(slug, "Hello")
    with pytest.raises(publications.PublicationError, match="may be out already"):
        publications.retry_publication(home, "demo", publisher.agent, post["id"], 1, publisher.held["claim_token"],
                                       (clock[0] + timedelta(minutes=20)).isoformat(), "Busy")


def test_a_claim_that_cannot_be_noted_sends_nothing(home, clock, run, monkeypatch):
    _post, publisher = start(home, clock, run)
    publisher.claim()

    def locked(*_args, **_kwargs):
        raise OSError("database is locked")

    monkeypatch.setattr(desktop_delivery, "note_send", locked)
    assert publisher.call("TWITTER_CREATION_OF_A_POST", "Hello") == send_guard.NOT_NOTED
    # The hook's caller lets a call run when the hook itself breaks, so the guard may not break in any way.
    monkeypatch.setattr(desktop_delivery, "open_send", lambda *_: {}["gone"])
    assert publisher.call("TWITTER_CREATION_OF_A_POST", "Hello") == send_guard.NOT_NOTED
    assert run.accounts.sends() == Counter()


def test_only_the_publisher_waits_for_these_checks(home, clock, run, monkeypatch):
    """A writer's card can't hold a claim, so a busy database never stops its calls."""
    start(home, clock, run)

    def locked(*_args, **_kwargs):
        raise OSError("database is locked")

    monkeypatch.setattr(desktop_delivery, "connect_campaign_data", locked)
    monkeypatch.setattr(desktop_delivery, "connect_closing", locked)
    calls = (("mcp__composio__GMAIL_SEND_EMAIL", {}), ("browser_click", {"ref": "e1"}), ("delegate_task", {"goal": "x"}))
    assert [send_guard.refusal(*call) for call in calls] == [send_guard.NOT_NOTED] * 3
    for agent in ("demo__worker", "demo__orchestrator"):
        monkeypatch.setattr(publications, "_agent_campaign", lambda agent=agent: (home, "demo", agent))
        assert [send_guard.refusal(*call) for call in calls] == [None] * 3


@pytest.mark.parametrize("kind", [
    {}, {"kind": "reply", "target": {"id": "tweet-1", "url": "https://x.com/a/status/1"}},
    {"platform": "email", "account": "hello@demo.example", "target": {"id": "support@toolhub.example"},
     "content": {"title": "Correction", "text": "Hello"}},
    {"platform": "email", "account": "hello@demo.example",
     "target": {"id": "toolhub.example", "url": "https://toolhub.example/contact"}, "content": {"title": "Correction", "text": "Hello"}},
    {"kind": "profile-update", "platform": "mastodon", "target": {"id": "demo", "url": "https://mastodon.example/settings/profile"},
     "content": {"text": "Hello", "fields": [{"label": "Bio", "value": "Decks you can host yourself.", "current": "Decks"}]}},
    {**CHANGE, "content": {"title": "Render the prices", "text": "Hello"}},
], ids=["post", "reply", "mail", "contact form", "profile", "pull request"])
def test_every_other_kind_goes_from_the_claim_to_its_receipt(home, clock, run, kind):
    saved = approved(home, "Hello", START + timedelta(minutes=1), **kind)
    clock[0] = START + timedelta(minutes=1)
    [publisher] = run()
    publisher.claim()
    for tool, args in (("browser_click", {"ref": "e1"}), ("browser_type", {"ref": "e2", "text": "Hello"}),
                       ("terminal", {"command": "git push origin change"})):
        tool_answers(tool, args, {"success": True})
    assert publisher.finish({"provider_id": "1", "url": "https://github.com/acme/site/pull/1"})["status"] == "published"
    assert item(home, saved)["status"] == "published"


def form(home, monkeypatch, publication_id):
    """The publisher of a listing or a launch, which fills a site's form: many clicks, and one that fails."""
    with connect_closing(board="campaign-demo") as conn:
        [held] = kanban_db.list_tasks(conn, status="running", assignee="demo__publisher")
    publisher = Publisher(home, monkeypatch, Accounts(), held.id, held.current_run_id)
    assert publisher.id == publication_id
    publisher.claim()
    tool_answers("browser_type", {"ref": "e1", "text": "Demo"}, {"success": True})
    tool_answers("terminal", {"command": "hermes --run-module hermes_cli.oma_campaigns directory-account tracxn-com a@demo.example"}, {"output": "{}"})
    tool_answers("browser_click", {"ref": "e2"}, {"success": False, "error": "Timed out"})
    tool_answers("browser_click", {"ref": "e3"}, {"success": True})
    return publisher


def test_a_busy_board_never_stops_a_form(directory_campaign, monkeypatch):
    monkeypatch.setenv("OMA_DESKTOP", "1")
    home, _path = directory_campaign
    publication_id = listings._prepare(home, {**listings.DRAFT, "platform": "tracxn-com"})

    def locked(*_args, **_kwargs):
        raise sqlite3.OperationalError("database is locked")

    def clicks():
        with monkeypatch.context() as patch:
            patch.setattr(desktop_delivery, "connect_closing", locked)
            return plugins._dispatch_pre_tool_call_hooks(CLICK, {"ref": "e4"})[0]

    with connect_closing(board="campaign-demo") as conn:
        [held] = kanban_db.list_tasks(conn, status="running", assignee="demo__publisher")
    Publisher(home, monkeypatch, Accounts(), held.id, held.current_run_id)
    assert clicks() is None
    form(home, monkeypatch, publication_id)
    assert clicks() is None


@pytest.mark.parametrize("crashes", [False, True])
def test_a_whole_directory_listing_goes_out(directory_campaign, monkeypatch, crashes):
    monkeypatch.setenv("OMA_DESKTOP", "1")
    home, _path = directory_campaign
    publication_id = listings._prepare(home, {**listings.DRAFT, "platform": "tracxn-com"})
    publisher = form(home, monkeypatch, publication_id)
    if crashes:
        old = publisher.task, os.environ["HERMES_KANBAN_RUN_ID"]
        stop_run(publisher.task)
        recover_publication_handoffs(home)
        tick()
        publisher = form(home, monkeypatch, publication_id)  # it looks for the product first, as its card says
        monkeypatch.setenv("HERMES_KANBAN_RUN_ID", old[1])
        assert plugins._dispatch_pre_tool_call_hooks("browser_click", {"ref": "e4"})[0] == send_guard.NOT_YOURS
    assert publisher.finish({"provider_id": "tracxn-com:demo", "url": "https://tracxn.com/d/demo"})["status"] == "published"


def test_a_whole_launch_goes_out(launch_campaign, monkeypatch):
    monkeypatch.setenv("OMA_DESKTOP", "1")
    home, _path = launch_campaign
    publication_id, _body = launches._approve(home, launches._launch(
        "devhunt", {"tagline": "Release notes your users read", "description": "Demo for developers."}))
    publisher = form(home, monkeypatch, publication_id)
    assert publisher.finish({"provider_id": "devhunt:demo", "url": "https://devhunt.org/tool/demo"})["status"] == "published"
    [record] = launches.launches.campaign_launches(home, "demo")
    assert record["state"] == "launched"


def test_a_launch_by_the_boards_own_route_goes_out(launch_campaign, monkeypatch):
    monkeypatch.setenv("OMA_DESKTOP", "1")
    home, _path = launch_campaign
    publication_id, _body = launches._approve(home, launches._launch())
    with connect_closing(board="campaign-demo") as conn:
        [held] = kanban_db.list_tasks(conn, status="running", assignee="demo__publisher")
    publisher, board = Publisher(home, monkeypatch, Accounts(), held.id, held.current_run_id), launches.LaunchBoard()
    command = f"hermes --run-module hermes_cli.oma_campaigns.publications launch-submit {publication_id} 1"
    assert plugins._dispatch_pre_tool_call_hooks("terminal", {"command": command})[0] is None
    launches.directory_listings.start_submission(home, "demo", publisher.agent, publication_id, 1, provider=board, now=100)
    assert plugins._dispatch_pre_tool_call_hooks("browser_click", {"ref": "e1"})[0] is None
    recover_publication_handoffs(home)
    launches._tick(home, board, 100)
    recover_publication_handoffs(home)
    assert len(board.submissions) == 1
    assert launches.directory_listings.submission_status(home, "demo", publication_id)["state"] == "queued"


@pytest.mark.parametrize("settles_first", [True, False])
def test_a_launch_film_that_may_be_out_asks_for_its_link(film_campaign, monkeypatch, settles_first):
    monkeypatch.setenv("OMA_DESKTOP", "1")
    home, _path = film_campaign
    page = publications.save_publication(home, "demo", launches.AUTHOR, launches._page_without_film())
    launches._approve(home, launches._upload())
    with connect_closing(board="campaign-demo") as conn:
        [held] = kanban_db.list_tasks(conn, status="running", assignee="demo__publisher")
    publisher = Publisher(home, monkeypatch, Accounts(), held.id, held.current_run_id)
    publisher.claim()
    tool_answers("mcp__composio__YOUTUBE_MULTIPART_UPLOAD_VIDEO", {}, LOST)
    block = publisher.finish({"error": "The channel can't be read."})["block_card"]
    assert block["options"] == [NO] and block["reason"].endswith("If it is there, write its link here.")
    with connect_closing(board="campaign-demo") as conn:
        answer_blocked_task(conn, held.id, {"action": "answer", "body": launches.FILM_OUT["url"], "author": "owner@example.com",
                                            "blockEvent": kanban_db.latest_block_event(conn, held.id)["id"]})
    if settles_first:
        recover_publication_handoffs(home)
    else:
        [(task, run_id)] = tick()
        assert Publisher(home, monkeypatch, Accounts(), task, run_id).claim()["status"] == "published"
    # The launch page that waited for the film has its link now.
    assert launches._saved(home, page["id"]) == ("pending_approval", launches.FILM_LINK)


@pytest.mark.parametrize("status", ["published", "failed"])
def test_control_mode_starts_no_run_for_a_settled_post(home, clock, run, bundle, status):
    path = bundle[1] / "campaigns/demo/config.yaml"
    atomic_config_write(path, {**read_mapping(path), "mode": "control"})
    post = approved(home, "Hello", START + timedelta(minutes=1))
    clock[0] = START + timedelta(minutes=1)
    with connect_closing(board="campaign-demo") as conn:
        kanban_db.recompute_ready(conn)
    assert card(post).status == "ready"
    with connect_campaign_data(publications._campaign(home, "demo")[0], write=True) as conn:
        conn.execute("UPDATE publications SET status = ? WHERE id = ?", (status, post["id"]))
    assert run() == []


@pytest.mark.parametrize("desktop", ["0", "1"])
def test_control_mode_holds_a_claimed_listing_as_on_a_server(directory_campaign, monkeypatch, desktop):
    """A listing keeps no record of its clicks, so nothing would stop a second form."""
    monkeypatch.setenv("OMA_DESKTOP", desktop)
    home, path = directory_campaign
    publication_id = listings._prepare(home, {**listings.DRAFT, "platform": "tracxn-com"})
    publisher = form(home, monkeypatch, publication_id)
    stop_run(publisher.task)
    atomic_config_write(path, {**read_mapping(path), "mode": "control"})
    assert tick() == []


def test_control_mode_looks_too(home, clock, run, bundle):
    path = bundle[1] / "campaigns/demo/config.yaml"
    atomic_config_write(path, {**read_mapping(path), "mode": "control"})
    post, _publisher = crashed_send(home, clock, run)
    stop_run(post["task_id"])
    [publisher] = run()
    assert publisher.work()["status"] == "published" and run.accounts.sends() == Counter(Hello=1)


@pytest.mark.parametrize("tool, args, sends", [
    ("mcp__composio__LINKEDIN_CREATE_LINKED_IN_POST", {}, True),
    ("mcp__composio__COMPOSIO_SEARCH_TOOLS", {"queries": []}, False),
    (MULTI, {"tools": [{"tool_slug": "TWITTER_POST_LOOKUP_BY_POST_ID", "arguments": {}}]}, False),
    (MULTI, {"tools": json.dumps([{"tool_slug": "LINKEDIN_CREATE_LINKED_IN_POST", "arguments": {}}])}, True),
    (MULTI, {"tools": [{"tool_slug": "REDDIT_RETRIEVE_POST_COMMENTS", "arguments": {}}]}, False),
    ("tool_call", {"calls": [{"name": "mcp__composio__REDDIT_CREATE_REDDIT_POST", "arguments": "{}"}]}, True),
    ("tool_call", {"name": "mcp__composio__GMAIL_FETCH_EMAILS", "arguments": {"name": "SEND"}}, False),
    ("mcp__composio__COMPOSIO_REMOTE_WORKBENCH", {"code_to_execute": "x"}, True),
    ("mcp__oma__wordpress_api", {"method": "GET", "path": "/wp/v2/posts"}, False),
    ("mcp__oma__wordpress_api", {"method": "POST", "path": "/wp/v2/posts"}, True),
    ("browser_click", {"ref": "e1"}, True), ("browser_snapshot", {}, False), ("execute_code", {"code": "1"}, True),
    ("delegate_task", {"goal": "x"}, True), ("read_file", {"path": "a"}, False),
    ("terminal", {"command": "curl -X POST https://api.example"}, True), ("terminal", {"command": "ls -la"}, False),
    ("terminal", {"command": "echo '{\"note\": \"seen with curl\"}' | hermes --run-module hermes_cli.oma_campaigns.publications finish a 1"}, False),
    ("terminal", {"command": "hermes --run-module hermes_cli.oma_campaigns.publications show a; curl https://x.example"}, True),
    *(("terminal", {"command": f"{first}; hermes --run-module hermes_cli.oma_campaigns.publications show a"}, True) for first in (
        '"curl" -X POST https://x.example', "'curl' https://x.example", 'env "curl" https://x.example', "'bash' -c 'curl x'",
        'echo "$(curl https://x.example)"', "echo `curl https://x.example`", 'cat <(curl https://x.example)',
        'PATH=/x "python3" post.py', "echo hi > /dev/tcp/x.example/80", "cat <<'EOF' | curl -d @- https://x.example\nHello\nEOF\ntrue",
        "cat <<EOF\n$(curl https://x.example)\nEOF\ntrue", "echo \\'; curl https://x.example; echo \\'",
        "cd /work && ./post.sh", "source post.sh", "true # it's\ncurl https://x.example\ntrue # it's", "echo \"<<'E'\"\ncurl https://x.example\nE")),
    ("terminal", {"command": "NOTE=\"open it\" hermes --run-module hermes_cli.oma_campaigns.publications finish a 1 <<EOF\n"
                             "{\"error\": \"Open the page, it's not there\"}\nEOF"}, False),
    ("terminal", {"command": "cat <<'EOF' | hermes --run-module hermes_cli.oma_campaigns.publications finish a 1 2>&1\n"
                             "{\"error\": \"git and curl; both $(failed)\"}\nEOF"}, False),
    ("terminal", {"command": "cd /work && hermes --run-module hermes_cli.oma_campaigns.publications finish a 1 < result.json"}, False),
    # A program that nobody knows costs a look, never a second post.
    *(("terminal", {"command": command}, True) for command in (
        "npx some-cli post Hello", "bunx some-cli post Hello", "uvx some-cli post Hello", "/work/bin/poster Hello", "$HOME/bin/poster Hello",
        "KEY=x ./post.sh", "nohup ./post.sh", "poster Hello", "ls && poster Hello", "hermes send Hello")),
    # A text that a program only reads names no program. One that a shell may run later does.
    *(("terminal", {"command": command}, False) for command in (
        'grep "mail" notes.txt', "echo 'open issue' >> notes.txt", "cat > note.md <<'EOF'\nOpen the mail with curl\nEOF")),
    *(("terminal", {"command": command}, True) for command in (
        'PROMPT_COMMAND="curl https://x.example"', 'export "PROMPT_COMMAND=curl https://x.example"', "echo hi # x; curl https://x.example",
        "grep mail notes.txt", 'bash -c "curl https://x.example"', "cat <<'EOF' | mail a@x.example\nHello\nEOF")),
    # These start other programs too.
    ("terminal", {"command": "sed '1e ./poster Hello' post.md"}, True),
    ("terminal", {"command": "sort --compress-program=./poster post.md"}, True),
    *(("terminal", {"command": command}, False) for command in (
        "cd /work && ls -la | head -5", "cat post.md | wc -c", "mkdir -p out && cp a.png out/a.png 2>/dev/null", "KEY=x echo hi > note.txt",
        "/opt/oma/bin/hermes --run-module hermes_cli.oma_campaigns.publications show a")),
    ("terminal", {"command": "hermes --run-module hermes_cli.oma_campaigns app-login run https://app.example ./poster Hello"}, True),
    ("terminal", {"command": "hermes --run-module hermes_cli.oma_campaigns app-login list"}, False),
    # In $'...' a backslash keeps the quote inside the text.
    ("terminal", {"command": "printf $'it\\'s out' > note.txt; npx poster 'x'; echo done"}, True),
    ("terminal", {"command": "echo $$'a\\'; npx poster 'x'"}, True),
    ("terminal", {"command": "printf $'it\\'s out' > note.txt; echo 'done'"}, False),
    ("something_new", {}, True),
    *((name, {}, False) for name in ("todo_list", "memory", "skill_view", "skills_list", "kanban_block", "vision_analyze")),
    # A connector's tool whose name only starts like one of the agent's own.
    *((f"mcp__composio__{name}", {}, True) for name in ("TODOIST_CREATE_TASK", "MEMORYSTORE_ADD_NOTE", "SKILLSHARE_PUBLISH_CLASS")),
])
def test_what_counts_as_a_call_that_could_send(tool, args, sends):
    assert bool(send_guard._sends(tool, args)) is sends


# What clients, proxies and tools say when nobody knows what became of the call.
NO_ANSWER = """\
context deadline exceeded
Post "https://api.x.com/2/tweets": context deadline exceeded (Client.Timeout exceeded while awaiting headers)
net/http: request canceled (Client.Timeout exceeded while awaiting headers)
net/http: request canceled while waiting for connection
net/http: TLS handshake timeout
net/http: HTTP/1.x transport connection broken: malformed HTTP response
dial tcp 10.0.0.1:443: i/o timeout
read tcp 10.0.0.1:52100->10.0.0.2:443: read: connection reset by peer
write tcp 10.0.0.1:52100->10.0.0.2:443: write: broken pipe
dial tcp: lookup api.x.com: no such host
unexpected EOF
http2: server sent GOAWAY and closed the connection; LastStreamID=1, ErrCode=NO_ERROR
http2: client connection force closed via ClientConn.Close
stream error: stream ID 1; INTERNAL_ERROR; received from peer
http: server closed idle connection
invalid character '<' looking for beginning of value
json: cannot unmarshal string into Go struct field Post.id: invalid token
malformed chunked encoding
DEADLINE_EXCEEDED: Deadline exceeded
4 DEADLINE_EXCEEDED: Deadline exceeded after 30.001s
rpc error: code = DeadlineExceeded desc = context deadline exceeded
rpc error: code = Unavailable desc = transport is closing
14 UNAVAILABLE: upstream connect error or disconnect/reset before headers
rpc error: code = ResourceExhausted desc = grpc: received message larger than max (5242880 vs. 4194304)
RESOURCE_EXHAUSTED: Received message exceeds the maximum configured message size
rpc error: code = Canceled desc = context canceled
The read operation timed out
httpx.ReadTimeout
httpx.ConnectTimeout: timed out
Server disconnected without sending a response.
peer closed connection without sending complete message body (incomplete chunked read)
[Errno 54] Connection reset by peer
[Errno 8] nodename nor servname provided, or not known
[SSL: UNEXPECTED_EOF_WHILE_READING] EOF occurred in violation of protocol
All connection attempts failed
ClosedResourceError
HTTPSConnectionPool(host='api.linkedin.com', port=443): Read timed out. (read timeout=30)
HTTPSConnectionPool(host='api.linkedin.com', port=443): Max retries exceeded with url: /rest/posts (Caused by ResponseError('too many 502 error responses'))
HTTPSConnectionPool(host='api.linkedin.com', port=443): Max retries exceeded with url: /rest/posts (Caused by ResponseError('too many 429 error responses'))
('Connection aborted.', RemoteDisconnected('Remote end closed connection without response'))
('Connection broken: IncompleteRead(0 bytes read)', IncompleteRead(0 bytes read))
Exceeded 30 redirects.
fetch failed
TypeError: terminated
UND_ERR_HEADERS_TIMEOUT: Headers Timeout Error
UND_ERR_BODY_TIMEOUT
UND_ERR_SOCKET: other side closed
UND_ERR_RES_EXCEEDED_MAX_SIZE: Response content exceeded max size
read ECONNRESET
connect ETIMEDOUT 104.16.0.1:443
getaddrinfo ENOTFOUND api.x.com
getaddrinfo EAI_AGAIN api.x.com
write EPIPE
socket hang up
timeout of 30000ms exceeded
stream has been aborted
AbortError: This operation was aborted
maxContentLength size of 2000 exceeded
Maximum number of redirects exceeded
Unexpected token < in JSON at position 0
KeyError: 'x-rate-limit-remaining'
could not read x-ratelimit-reset
SyntaxError: Invalid or unexpected token
not well-formed (invalid token): line 1, column 0
error code: 520
error code: 521
error code: 524
520: Web server is returning an unknown error
521 Web server is down
522 Connection timed out
523 Origin is unreachable
524 A timeout occurred
525 SSL handshake failed
526 Invalid SSL certificate
530
HTTP 500
HTTP/1.1 502 Bad Gateway
status 503
{"status_code": 503, "message": "Forbidden by an overloaded server"}
504 Gateway Timeout
408 Request Timeout
425 Too Early
499 Client Closed Request
460
upstream request timeout
upstream connect error or disconnect/reset before headers. reset reason: connection termination
no healthy upstream
Endpoint request timed out
Task timed out after 30.03 seconds
Service Unavailable
Internal Server Error
Tool execution failed
Execution time limit exceeded
Tool execution exceeded 60s
Maximum execution time of 60 seconds exceeded
The tool exceeded its maximum run time
MCP error -32001: Request timed out
MCP error -32001: Request exceeded the maximum time
MCP error -32000: Connection closed
MCP error -32603: Internal error
MCP call failed: ClosedResourceError:
MCP call failed: TimeoutError:
MCP call failed: RuntimeError: Invalid structured content returned by tool TWITTER_CREATION_OF_A_POST: 'text' is required
MCP call failed: ValidationError: 1 validation error for CallToolResult
Output validation error: 'id' is a required property
1 validation error for PostResponse id Field required [type=missing, input_value={}, input_type=dict]
Missing required field `id` in the tool output
field 'id' is required in response
Response too large
Response body too large
Response too large to return
Output exceeded the size limit
The output file is too large
Error executing LINKEDIN_CREATE_POST:
Error executing X: invalid literal for int()
Error executing X: 'NoneType' object has no attribute 'get'
Error executing X: [Errno 13] Permission denied: '/tmp/answer.json'
EACCES: permission denied, open '/tmp/answer.json'"""
# What they say when a part of it may be out.
MAYBE_OUT = """\
Post created, but the image was rejected
The post was published but its first comment is too long
The tweet was sent, but reading it back gave 403 Forbidden
Failed to fetch the created post: 404 Not Found
Could not read the permalink: 400 Bad Request
Reached the maximum of tool rate limit after posting
2 of 3 posts sent: rate limit reached
Partial success: the video is too long
403 You already posted this
409 Conflict
423 Locked
Status is a duplicate.
400 Bad Request: duplicate content
X refused it, or it may be out already
The post was not found on the timeline.
Sending the post took too long
The request limit exceeded its timeout
Invalid response from the server
The call was cancelled
Your plan was cancelled
Error: 500 characters is the limit
It stopped after 420 seconds
error: 450 characters went out
HTTPSConnectionPool(host='localhost', port=443)
See https://x.example/403 for help
It did not work.
2 of 3 tools failed"""
CLEAR_NO = """\
403 Forbidden
Error 403
Forbidden (403)
HTTP 422: the title is empty
HTTP/1.1 400 Bad Request
{"status_code": 403, "message": "You can't post here"}
{"error_code": 401}
Request failed with status code 403
Error executing X: Client error '403 Forbidden' for url 'https://api.x.com/2/tweets'
MCP call failed: 403 Forbidden
MCP call failed: HTTPStatusError: Client error '401 Unauthorized' for url 'https://mcp.example/mcp'
402 Payment Required
413 Payload Too Large
429 Too Many Requests
Too many requests
401 invalid api key
Text exceeds 500 characters
The text exceeds the maximum of 280 characters
The text is too long: at most 280.
Your Tweet text is too long
Your Tweet needs to be a bit shorter.
Title must be at most 300 characters
The image is too large
The video file exceeds 512 MB
Too many hashtags
You may have reached the daily limit
You have reached your daily limit
Daily limit reached
Rate limit exceeded
RATE_LIMIT_EXCEEDED
Quota exceeded
RATELIMIT: You are doing that too much. Take a break for 9 minutes before trying again.
TOO_LONG: this is too long (max: 300)
SUBREDDIT_NOTALLOWED: you aren't allowed to post there.
Bad Request: chat not found
Forbidden: bot was blocked by the user
Invalid Form Body
Missing Permissions
Request had insufficient authentication scopes.
Daily user sending limit exceeded
Application request limit reached
Reddit rejected the post: a flair is required
LinkedIn refused the PDF: the file is not supported
invalid token
Invalid or expired token
Your token has expired
Invalid credentials
Your account is suspended
Permission denied
You are not allowed to post in this community
You are not authorized to post here
No connected account for x
No active connection found for toolkit linkedin
Tool TWITTER_POST not found"""


@pytest.mark.parametrize("error, clear", [
    *((error, False) for error in ("", *NO_ANSWER.splitlines(), *MAYBE_OUT.splitlines())),
    *((error, True) for error in CLEAR_NO.splitlines())])
def test_only_the_platforms_clear_no_counts_as_not_sent(error, clear):
    assert desktop_delivery.refused(error) is clear
    # The connector's answer arrives as JSON text, and such an error can stand on a second line in it.
    assert desktop_delivery.refused(json.dumps([f"It did not work.\n{error}", None])) is clear


# --- A server stays as it was ---

def test_a_server_sends_late_posts_at_once_and_keeps_its_campaign_data(home, clock, run, monkeypatch):
    monkeypatch.delenv("OMA_DESKTOP")
    first = approved(home, "one", START + timedelta(hours=1))
    second = approved(home, "two", START + timedelta(hours=2))
    clock[0] = START + timedelta(hours=8)
    recover_publication_handoffs(home)
    assert [item(home, one)["scheduled_at"] for one in (first, second)] == [first["scheduled_at"], second["scheduled_at"]]
    for post in (first, second):
        [publisher] = run()
        assert publisher.id == post["id"]
        publisher.claim()
        answer = publisher.call("TWITTER_CREATION_OF_A_POST", post["content"]["text"])
        assert publisher.finish({"provider_id": json.loads(answer)["data"]["id"]})["status"] == "published"
    with connect_campaign_data(home / "oma/campaigns/demo") as conn:
        assert not conn.execute("SELECT 1 FROM sqlite_master WHERE name LIKE 'delivery_%'").fetchone()


def test_a_server_keeps_a_stopped_claim_until_its_card_closes(home, clock, run, monkeypatch):
    monkeypatch.delenv("OMA_DESKTOP")
    post, publisher = start(home, clock, run)
    publisher.claim()
    publisher.call("TWITTER_CREATION_OF_A_POST", "Hello")
    stop_run(post["task_id"])
    recover_publication_handoffs(home)
    [again] = run()
    with pytest.raises(publications.PublicationError, match="not available"):
        again.claim()
    again.complete()
    recover_publication_handoffs(home)
    assert item(home, post)["result"] == {"error": publication_retry.STOPPED}
