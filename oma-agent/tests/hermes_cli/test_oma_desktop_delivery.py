"""On the owner's own computer, which sleeps, goes offline and is closed in the middle of a send: late posts go out one
by one, and nothing goes out twice. The connector here is a fake one that counts what it put on each account."""

from collections import Counter
from datetime import UTC, datetime, timedelta
import json
import os

import pytest

from agent.delegation_context import DELEGATED_CHILD_ENV_MARKER, delegated_child_context
from hermes_cli import kanban_db, plugins
from hermes_cli.config import atomic_config_write
from hermes_cli.kanban_db_connect import connect_closing, write_txn
from hermes_cli.kanban_db_dispatch import dispatch_once
from hermes_cli.oma_campaigns import desktop_delivery, publication_retry, publications, send_guard
from hermes_cli.oma_campaigns.source import read_mapping
from hermes_cli.oma_campaigns.storage import connect_campaign_data
from hermes_cli.oma_workspace.blocked_tasks import answer_blocked_task
from hermes_cli.oma_workspace.publication_recovery import recover_publication_handoffs
from tests import oma_campaign_fixtures
from tools.calls import _emit_post_tool_call_hook

bundle = oma_campaign_fixtures.bundle
START = datetime(2035, 1, 1, 8, tzinfo=UTC)
MULTI = "mcp__composio__COMPOSIO_MULTI_EXECUTE_TOOL"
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
    assert plugins._dispatch_pre_tool_call_hooks(tool, args)[0] is None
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
    refused = json.dumps({"result": json.dumps({"successful": False, "error": "403 The text is too long."})})
    args = {"tools": [{"tool_slug": "TWITTER_CREATION_OF_A_POST", "arguments": {}}]}
    assert plugins._dispatch_pre_tool_call_hooks(MULTI, args)[0] is None
    _emit_post_tool_call_hook(function_name=MULTI, function_args=args, result=refused)
    assert plugins._dispatch_pre_tool_call_hooks(MULTI, args)[0] is None
    assert publisher.finish({"error": "The text is too long."})["status"] == "failed"
    assert item(home, post)["result"]["error"] == "The text is too long."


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
    *(("terminal", {"command": command}, False) for command in (
        "cd /work && ls -la | head -5", "cat post.md | wc -c", "mkdir -p out && cp a.png out/a.png 2>/dev/null", "KEY=x echo hi > note.txt",
        "/opt/oma/bin/hermes --run-module hermes_cli.oma_campaigns.publications show a")),
    ("something_new", {}, True),
])
def test_what_counts_as_a_call_that_could_send(tool, args, sends):
    assert bool(send_guard._sends(tool, args)) is sends


@pytest.mark.parametrize("error, clear", [
    ("403 Forbidden", True), ("HTTP 422: the title is empty", True), ("Text exceeds 500 characters", True),
    ("The text is too long: at most 280.", True), ("You may have reached the daily limit", True), ("429 Too Many Requests", True),
    ("401 invalid api key", True), ("Reddit rejected the post: a flair is required", True),
    ("Error executing X: Client error '403 Forbidden' for url", True),
    ("Your token has expired", True), ("No connected account for x", True), ("Tool TWITTER_POST not found", True),
    ("Error 403", True), ("It stopped after 420 seconds", False), ("error: 450 characters went out", False),
    ("Error executing X: invalid literal for int()", False), ("Error executing X: 'NoneType' object has no attribute 'get'", False),
    ("HTTP 500", False), ("status 503", False), ("504 Gateway Timeout", False), ("408 Request Timeout", False),
    ("The request limit exceeded its timeout", False), ("Invalid response from the server", False),
    ("403 You already posted this", False), ("409 Conflict", False), ("Status is a duplicate.", False),
    ("The call was cancelled", False), ("X refused it, or it may be out already", False), ("It did not work.", False),
    ("The post was not found on the timeline.", False), ("2 of 3 tools failed", False), ("", False),
])
def test_only_the_platforms_clear_no_counts_as_not_sent(error, clear):
    assert desktop_delivery.refused(error) is clear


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
        assert not conn.execute("SELECT 1 FROM sqlite_master WHERE name = 'delivery_sends'").fetchone()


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
