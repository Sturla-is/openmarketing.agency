"""The post-comment function: a comment on somebody else's post, which the founder posts by hand."""

from datetime import UTC, datetime, timedelta
import importlib.util
import json
from pathlib import Path
import subprocess
import sys

import pytest

from hermes_cli.config import atomic_config_write
from hermes_cli.oma_campaigns import platform_rules, publications
from hermes_cli.oma_campaigns.source import read_mapping
from tests import oma_campaign_fixtures

bundle = oma_campaign_fixtures.bundle

SCRIPT = Path(__file__).resolve().parents[2] / "oma-bundle/skills/functions/post-comment/scripts/outside_comment.py"
spec = importlib.util.spec_from_file_location("outside_comment", SCRIPT)
desk = importlib.util.module_from_spec(spec)
spec.loader.exec_module(desk)

GOOD = "Two weeks was the sweet spot in my café. A month out, about half the shifts got swapped anyway."
NOW = desk.instant("2026-12-09T10:00:00Z")
PASSED = {"drafts": [{"label": "A", "claims": [{"n": 1, "verdict": "supported"}], "unlisted": []}]}


def case(text=GOOD, uses=("m21",), platform="linkedin", **post):
    inp = {"brand": {"name": "Rotafox", "url": "https://rotafox.example"}, "account": {"platform": platform, "kind": "person"}, "voice": {"samples": []},
           "brief": {"job": "post-comment", "material_ids": ["m21"]},
           "material": [{"id": "m21", "kind": "founder", "permission": True,
                         "text": "In my café I posted rotas two weeks ahead. A month ahead, about half the shifts got swapped."}],
           "post": {"id": "7420", "platform": platform, "url": "https://www.linkedin.com/posts/dana-7420", "author": "Dana Kim", "author_handle": "danakim",
                    "created_at": "2026-12-09T08:00:00Z", "text": "Posting the rota a month ahead is a waste of time.", **post},
           "recent": ["Does the till data change that for you at all?"]}
    claims = [{"n": 1, "text": "Half the shifts got swapped a month out", "ids": ["m21"]}] if uses else []
    return inp, {"function": "post-comment", "version": 1, "contract": 2, "status": "ok", "why": "Her own two-week rule.",
                 "drafts": [{"label": "A", "text": text, "uses": list(uses), "claims": claims}], "pick": "A"}


def test_a_comment_with_the_founders_own_fact_or_a_question_passes():
    assert desk.check(*case())[0] == []
    assert desk.check(*case("Does it change because of sales, or because people ask for swaps?", uses=()))[0] == []


@pytest.mark.parametrize("text, uses, reason", [
    ("Great post, Dana. " + GOOD, ("m21",), "opens with praise"),
    (GOOD + " That's why I made Rotafox.", ("m21",), "names the product"),
    (GOOD + " DM me for more.", ("m21",), "a pitch"),
    (GOOD + " See https://rotafox.example", ("m21",), "link"),
    (GOOD + " It saved us 37 hours.", ("m21",), "37"),
    ("I see it the same way.", (), "adds nothing"),
    ("Does the till data help you plan it?", (), "opens like"),
    ("Absolutely. " + GOOD, ("m21",), "opens with praise"),
    (GOOD + " More at rotafox.example.", ("m21",), "site"),
    (GOOD + " More." * 120, ("m21",), "at most"),
])
def test_a_weak_or_selling_comment_fails(text, uses, reason):
    assert any(reason in line for line in desk.check(*case(text, uses))[0])


@pytest.mark.parametrize("platform", ["linkedin", "x"])
def test_the_saved_draft_is_one_the_owner_posts(platform):
    inp, out = case(platform=platform)
    draft, log = desk.publication(inp, out, NOW, [], 5, verdict=PASSED)
    assert (draft["delivery"], draft["target"]["elsewhere"], draft["content"]["text"]) == ("person", True, GOOD)
    assert platform_rules.check(draft)[0] == []
    assert platform_rules.check({key: value for key, value in draft.items() if key != "delivery"})[0]  # OMA can't send it
    assert log[0]["post"] == "7420"


def test_the_log_keeps_the_pace():
    inp, out = case()
    _, log = desk.publication(inp, out, NOW, [], 1, verdict=PASSED)
    with pytest.raises(ValueError, match="already in the log"):
        desk.publication(inp, out, NOW, log, 1, verdict=PASSED)
    assert len(desk.publication(inp, out, NOW, log, 1, rewrite=True, verdict=PASSED)[1]) == 1
    with pytest.raises(ValueError, match="last 3 days"):
        desk.publication(*case(id="2"), NOW, log, 5, verdict=PASSED)
    with pytest.raises(ValueError, match="day's 1"):
        desk.publication(*case(id="2", author="Sam", author_handle="sam"), NOW, log, 1, verdict=PASSED)
    assert desk.publication(*case(id="2", created_at="2026-12-13T09:00:00Z"), NOW + timedelta(days=4), log, 1, verdict=PASSED)


def test_a_comment_that_tells_about_the_product_without_its_name_fails():
    inp, out = case("We build rotas from the till data, which shows when the rush comes.")
    out["drafts"][0] |= {"uses": [], "claims": [{"n": 1, "text": "Rotas come from the till data", "ids": ["brand"]}]}
    assert any("rests on `brand`" in line for line in desk.check(inp, out)[0])


@pytest.mark.parametrize("text", ["Absolutely not: " + GOOD, "100% of it changed in my café. " + GOOD])
def test_a_plain_no_or_a_number_is_not_praise(text):
    assert not any("praise" in line for line in desk.check(*case(text))[0])


def test_a_new_day_starts_at_midnight_where_the_campaign_is():
    _, log = desk.publication(*case(), desk.instant("2026-12-09T14:00:00+05:45"), [], 1, verdict=PASSED)
    other = case(id="2", author="Sam", author_handle="sam", created_at="2026-12-09T20:00:00Z")
    assert len(desk.publication(*other, desk.instant("2026-12-10T08:30:00+05:45"), log, 1, verdict=PASSED)[1]) == 2


def test_a_person_is_known_by_the_handle():
    _, log = desk.publication(*case(platform="x"), NOW, [], 5, verdict=PASSED)
    with pytest.raises(ValueError, match="last 3 days"):
        desk.publication(*case(platform="x", id="2", author="@danakim"), NOW, log, 5, verdict=PASSED)
    with pytest.raises(ValueError, match="author_handle"):
        desk.publication(*case(platform="x", author_handle=""), NOW, [], 5, verdict=PASSED)


def test_comments_saved_at_the_same_time_all_reach_the_log(tmp_path):
    runs = []
    for number in range(6):
        inp, out = case("Does it change because of sales, or because people ask for swaps?", uses=(), id=str(number),
                        author=f"P{number}", author_handle=f"p{number}")
        for name, value in ((f"in{number}", inp), (f"out{number}", out)):
            (tmp_path / name).write_text(json.dumps(value), encoding="utf-8")
        runs.append(subprocess.Popen(
            [sys.executable, "-I", str(SCRIPT), "publication", str(tmp_path / f"in{number}"), str(tmp_path / f"out{number}"),
             "--now", "2026-12-09T10:00:00Z", "--log", str(tmp_path / "log"), "--per-day", "4"],
            stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL))
    assert sorted(run.wait() for run in runs) == [0, 0, 0, 0, 1, 1]
    assert len(json.loads((tmp_path / "log").read_text())) == 4


def test_an_old_post_or_an_unchecked_claim_is_not_saved():
    with pytest.raises(ValueError, match="too old"):
        desk.publication(*case(created_at="2026-12-06T10:00:00Z"), NOW, [], 5, verdict=PASSED)
    with pytest.raises(ValueError, match="claim check"):
        desk.publication(*case(), NOW, [], 5)


def test_the_program_runs_alone(tmp_path):
    inp, out = case("Does it change because of sales, or because people ask for swaps?", uses=())
    for name, value in (("in", inp), ("out", out)):
        (tmp_path / name).write_text(json.dumps(value), encoding="utf-8")
    run = subprocess.run([sys.executable, "-I", str(SCRIPT), "publication", str(tmp_path / "in"), str(tmp_path / "out"),
                          "--now", "2026-12-09T10:00:00Z", "--log", str(tmp_path / "log"), "--per-day", "5"],
                         capture_output=True, text=True, check=True)
    assert json.loads(run.stdout)["platform"] == "linkedin" and len(json.loads((tmp_path / "log").read_text())) == 1


@pytest.mark.parametrize("platform", ["linkedin", "x"])
def test_the_founder_approves_it_and_posts_it_and_oma_never_sends_it(bundle, monkeypatch, platform):
    home, source, cli = bundle
    path = source / "campaigns/demo/config.yaml"
    atomic_config_write(path, {**read_mapping(path), "model": "provider/test-model", "mode": "approve"})
    assert cli(["install", "demo"]) == 0 and cli(["lifecycle", "demo", "resumed"]) == 0
    now = datetime(2035, 1, 1, 10, tzinfo=UTC)
    monkeypatch.setattr(publications, "_now", now.isoformat)
    draft, _ = desk.publication(*case(platform=platform, created_at="2035-01-01T08:00:00Z"), now, [], 5, verdict=PASSED)
    saved = publications.save_publication(home, "demo", "demo__worker", draft)
    assert (saved["status"], saved["delivery"]) == ("pending_approval", "person")
    approved = publications.approve_publication(home, "demo", saved["id"], 1, "operator", schedule_version=saved["schedule_version"])
    assert approved["status"] == "approved" and approved["task_id"] is None
    posted = publications.person_posted(home, "demo", saved["id"], 1, "operator", url="https://www.linkedin.com/feed/update/1")
    assert posted["result"]["posted_by"] == "person"
