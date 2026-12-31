"""A check the owner ticks in their own browser: OMA keeps the filled page, takes the code and sends the form once."""

import json
from pathlib import Path
from urllib.parse import urljoin

import pytest
import requests

from gateway.oma_alert_actions import build_alert
from hermes_cli import kanban_db
from hermes_cli.config import atomic_config_replace
from hermes_cli.kanban_db_connect import connect_closing
from hermes_cli.kanban_db_dispatch import dispatch_once
from hermes_cli.oma_campaigns import directory_live, owner_tick, publication_tasks, publications
from hermes_cli.oma_campaigns.block_triage import TRIAGE_AUTHOR
from hermes_cli.oma_campaigns.source import read_mapping
from hermes_cli.oma_workspace import owner_ticks
from hermes_cli.oma_workspace.attention import read_attention
from hermes_cli.oma_workspace.errors import WorkspaceError
from hermes_cli.oma_workspace.server import campaign_browser_step
from tests.hermes_cli.test_oma_directory_listings import PUBLISHER, _claimed_browser_listing, directory_campaign
from tests.oma_campaign_fixtures import bundle

BOARD = "campaign-demo"
SIGN_UP = "https://toolhub.example/signup"
PLAIN = "https://toolhub.example/robots.txt"
FRONT = "https://toolhub.example/"
SUBMIT = "https://tracxn.com/submit"
CODE = "0." + "x" * 300


class Reply:
    def __init__(self, body, status=200):
        self.status_code, self.ok, self._body = status, status < 400, body

    def json(self):
        return self._body


class Browser:
    """OMA's browser with the add-on that hands a check over, answering as the add-on's own tests pin it."""

    def __init__(self, url):
        self.tabs, self.kept, self.codes = {"t-1": url}, {}, []
        self.ready = {}   # what the add-on says of the page, beside the usual
        self.refuse = {}  # door -> (status, words) or the error the request ends with
        self.warming = 0  # how often it still answers that it is only starting
        self.visits = []  # who looked for a page the owner can pass the check on, from which one, and the check they had come up
        self.shows = {}  # what somebody who isn't signed in finds, when it isn't a box on the page asked about and on the plain one
        self.answer = {"taken": True, "sent": True, "asked_again": False,
                       "page": {"url": "https://toolhub.example/welcome", "title": "Welcome", "text": "Check your inbox."}}

    def request(self, method, url, *, json=None, **_):
        path = url.removeprefix("http://127.0.0.1:9377")
        if path == "/tabs":
            if method == "GET":
                return Reply({"tabs": [{"tabId": tab, "url": at} for tab, at in self.tabs.items()]})
            if self.warming:
                self.warming -= 1
                return Reply({"error": "Browser is warming up, retry shortly", "code": "tab_create_warming", "retryable": True}, 503)
            tab = "t-2" if json["userId"] == "oma-demo__publisher" else "v-1"
            self.tabs[tab] = "about:blank"
            return Reply({"tabId": tab})
        if path.startswith("/sessions/"):
            assert method == "DELETE" and not path.endswith("/oma-demo__publisher"), "the publisher's sign-ins are in its session"
            self.tabs.pop("v-1", None)
            return Reply({"ok": True})
        tab, _, door = path.removeprefix("/tabs/").partition("/")
        if tab not in self.tabs:
            return Reply({"error": "tab not found"}, 404)
        if method == "DELETE":
            del self.tabs[tab]
            return Reply({"ok": True})
        if refused := self.refuse.get(door):
            if isinstance(refused, Exception):
                raise refused
            return Reply({"error": refused[1]}, refused[0])
        if door == "captcha/handover":
            self.kept["h1"] = self.tabs[tab]
            return Reply({"id": "h1", "kind": "turnstile", "sitekey": "0x4AAA", "action": "signup", "cdata": "", "enterprise": False,
                          "invisible": False, "submit": json["submit"], "button": json["submit"], "closes": True, "missing": [],
                          **self.ready})
        if door == "captcha/handover/look":
            self.visits.append((json["userId"], json["url"], json["check"]))
            return Reply({"pages": [json["url"], urljoin(json["url"], "/robots.txt")], "box": True, "silent": False, "unsure": [],
                          **self.shows})
        if door == "captcha/handover/restore":
            if json["id"] not in self.kept:
                return Reply({"error": "this check is not kept any more"}, 404)
            self.tabs[tab] = self.kept[json["id"]]
        if door == "captcha/handover/finish":
            self.codes.append(json["code"])
            if self.answer["sent"]:
                self.kept.pop(json["id"], None)
            return Reply(self.answer)
        return Reply({"ok": True})


@pytest.fixture
def home(directory_campaign):
    root, _ = directory_campaign
    profile = root / "profiles" / PUBLISHER
    atomic_config_replace(profile / "config.yaml", {**read_mapping(profile / "config.yaml"),
                                                    "browser": {"camofox": {"user_id": "oma-demo__publisher"}}})
    with (profile / ".env").open("a", encoding="utf-8") as env:
        env.write("CAMOFOX_URL=http://127.0.0.1:9377\nCAMOFOX_API_KEY=fixture-camofox-key\n")
    return root


@pytest.fixture
def browser(monkeypatch):
    fake = Browser(SIGN_UP)
    monkeypatch.setattr(requests, "request", fake.request)
    monkeypatch.setattr(owner_ticks, "_ticks", {})
    monkeypatch.setattr(owner_ticks, "_beside", lambda work: work())  # it runs beside the request; here at once
    return fake


def _sign_up_card():
    with connect_closing(board=BOARD) as conn:
        for card in kanban_db.list_tasks(conn, status="running", assignee=PUBLISHER):
            assert kanban_db.complete_task(conn, card.id, summary="Done.", expected_run_id=card.current_run_id)
        card_id = kanban_db.create_task(conn, title="Sign up on Toolhub and read its form", assignee=PUBLISHER,
                                        created_by="demo__orchestrator")
        dispatch_once(conn, board=BOARD, spawn_fn=lambda *_, **__: None)
        assert kanban_db.get_task(conn, card_id).status == "running"
    return card_id


def _block(asked):
    """What the publisher does with the answer: block its own card, and end the run."""
    assert asked["status"] == "asked"
    card = asked["block_card"]
    with connect_closing(board=BOARD) as conn:
        run_id = kanban_db.get_task(conn, card["task_id"]).current_run_id
        assert kanban_db.block_task(conn, card["task_id"], reason=card["reason"], kind=card["kind"], expected_run_id=run_id)
    return card["task_id"]


def _asked_sign_up(home):
    return _block(publications.ask_browser_step(home, "demo", PUBLISHER, _sign_up_card(), SIGN_UP, "Solve the Turnstile", "Create account"))


def _card(card_id):
    with connect_closing(board=BOARD) as conn:
        comments = [row["body"] for row in conn.execute("SELECT body FROM task_comments WHERE task_id = ? ORDER BY id", (card_id,))]
        return kanban_db.get_task(conn, card_id).status, comments


def _asked_with(card_id):
    with connect_closing(board=BOARD) as conn:
        return json.loads(kanban_db.latest_block_event(conn, card_id)["payload"])["reason"]


def _open(home, card_id):
    return owner_ticks.update(home, {"action": "open", "campaign": "demo", "task": card_id})


def _tick(home, page=SIGN_UP, **codes):
    return owner_ticks.update(home, {"action": "code", "page": page, "codes": codes or {"turnstile": CODE}})


def _states(home):
    return [(tick["site"], tick["state"]) for tick in owner_ticks.listing(home)["ticks"]]


def test_a_sign_up_goes_out_with_the_owners_tick_and_the_card_carries_on(home, browser):
    card_id = _asked_sign_up(home)
    assert browser.tabs == {}  # no page waits in OMA's browser for the owner
    [tick] = owner_ticks.listing(home)["ticks"]
    assert (tick["campaign"], tick["board"], tick["task"], tick["state"]) == ("demo", BOARD, card_id, "waiting")
    # What the owner's bookmark needs to show the site's own check on the site's own page.
    assert tick["check"] == {"kind": "turnstile", "sitekey": "0x4AAA", "action": "signup", "cdata": "", "enterprise": False,
                             "invisible": False, "score": False}

    assert _open(home, card_id)["state"] == "ready"
    assert browser.tabs == {"t-2": SIGN_UP}
    # The site can send them on to its www address, or to another page of it.
    done = _tick(home, "https://www.toolhub.example/signup/step-2", recaptcha="z" * 40, turnstile=CODE)
    assert done["state"] == "sent"
    assert browser.codes == [CODE] and browser.tabs == {}
    status, comments = _card(card_id)
    assert status in ("ready", "running")
    assert "OMA sent the form with it (\"Create account\")" in comments[-1] and "Don't fill it in or send it again" in comments[-1]
    assert "https://toolhub.example/welcome" in comments[-1] and "Check your inbox." in comments[-1]
    # The Console still shows how it ended, a code is used once, and it is kept nowhere.
    assert _states(home) == [("toolhub.example", "sent")]
    with pytest.raises(WorkspaceError, match="No check on toolhub.example waits"):
        _tick(home)
    kept = "".join(path.read_text(encoding="utf-8") for path in (home / "oma/campaigns/demo").glob("*.json"))
    assert CODE not in kept + json.dumps(owner_ticks.listing(home)) + "".join(comments)


def test_a_listing_gives_its_claim_back_while_the_owner_is_asked(home, browser):
    publication_id, token = _claimed_browser_listing(home)
    browser.tabs = {"t-1": SUBMIT}
    asked = publications.ask_person(home, "demo", PUBLISHER, publication_id, 1, token, SUBMIT, "Solve the CAPTCHA on Tracxn", "Submit")
    card_id = _block(asked)
    waiting = publications.get_publication(home, "demo", PUBLISHER, publication_id)
    assert waiting["status"] == "approved" and "person_step" not in waiting
    with pytest.raises(publications.PublicationError, match="does not own this claim"):
        publications.finish_publication(home, "demo", PUBLISHER, publication_id, 1, token, {"error": "x"})
    # Without "Open the page" first, the code alone brings OMA's page back.
    assert _tick(home, SUBMIT)["state"] == "sent"
    with connect_closing(board=BOARD) as conn:
        dispatch_once(conn, board=BOARD, spawn_fn=lambda *_, **__: None)
        assert kanban_db.get_task(conn, card_id).status == "running"
    again = publications.claim_publication(home, "demo", PUBLISHER, publication_id, 1)
    assert again["status"] == "publishing" and again["claim_token"] != token


def _on_site(home, card_id):
    found = campaign_browser_step(home / "oma", "demo", card_id)["tick"]
    [tick] = owner_ticks.listing(home)["ticks"]
    assert {key: tick[key] for key in found} == found  # the card and what the Console asks for later say the same
    return found["pages"], found["box"], found["tried"]


def test_the_owner_gets_only_pages_on_which_the_check_came_up_for_oma(home, browser):
    card_id = _asked_sign_up(home)
    assert _on_site(home, card_id) == ([SIGN_UP, PLAIN], True, True)
    # Somebody without the publisher's sign-ins looked, once, with this very check, and left nothing open.
    [(who, url, check)] = browser.visits
    assert who != "oma-demo__publisher" and url == SIGN_UP and browser.tabs == {}
    assert check == {"kind": "turnstile", "sitekey": "0x4AAA", "action": "signup", "cdata": "", "enterprise": False,
                     "invisible": False, "score": False}


@pytest.mark.parametrize("finds, pages, tried", [
    ({"pages": [SIGN_UP, FRONT], "box": False, "unsure": []}, [SIGN_UP, FRONT], True),  # app.innmind.com: no box shows by itself
    ({"pages": [PLAIN], "box": False, "unsure": [SIGN_UP]}, [PLAIN], True),             # a page it saw beats one it could not see
    ({"pages": [], "box": False, "unsure": [SIGN_UP, PLAIN, FRONT]}, [SIGN_UP, PLAIN, FRONT], False),  # the site kept OMA out
    ((500, "timed out"), [PLAIN, SIGN_UP], False), (requests.ConnectionError(), [PLAIN, SIGN_UP], False),  # nobody could look
])
def test_the_card_says_when_oma_could_not_try_a_page_first(home, browser, finds, pages, tried):
    if isinstance(finds, dict):
        browser.shows = finds
    else:
        browser.refuse = {"captcha/handover/look": finds}
    assert _on_site(home, _asked_sign_up(home)) == (pages, False, tried) and browser.tabs == {}


def test_a_check_that_comes_up_on_no_page_of_its_site_never_reaches_the_owner(home, browser):
    browser.shows = {"pages": [], "box": False, "unsure": []}
    publication_id, token = _claimed_browser_listing(home)
    browser.tabs = {"t-1": SUBMIT}
    answer = publications.ask_person(home, "demo", PUBLISHER, publication_id, 1, token, SUBMIT, "Tick the Turnstile", "Submit", wait=0)
    # The publisher keeps its claim and closes the listing itself; nothing waits for the owner.
    assert answer["status"] == "no_page" and "block_card" not in answer and owner_ticks.listing(home)["ticks"] == []
    assert "`captcha_only`" in answer["message"] and "directory-existing skip" in answer["message"]
    done = publications.finish_publication(home, "demo", PUBLISHER, publication_id, 1, token,
                                           {"error": "Its CAPTCHA comes up on no page of its site.", "next_step": "captcha_only"})
    assert done["status"] == "failed"
    # The same on a card that has no listing yet.
    card_id = _sign_up_card()
    browser.tabs = {"t-1": SIGN_UP}
    assert publications.ask_browser_step(home, "demo", PUBLISHER, card_id, SIGN_UP, "Tick it", "Create account")["status"] == "no_page"
    assert publications.active_browser_step(home, "demo", card_id) is None and owner_ticks.listing(home)["ticks"] == []


def test_after_a_refused_tick_the_owner_starts_on_the_plain_page(home, browser):
    # A site can use the code up as soon as the box on its own page is ticked. The box OMA brings up gives it to OMA alone.
    card_id = _asked_sign_up(home)
    browser.answer = {**browser.answer, "asked_again": True}
    assert _tick(home)["state"] == "refused"
    with connect_closing(board=BOARD) as conn:
        dispatch_once(conn, board=BOARD, spawn_fn=lambda *_, **__: None)
    browser.tabs["t-1"] = SIGN_UP
    _block(publications.ask_browser_step(home, "demo", PUBLISHER, card_id, SIGN_UP, "Solve the Turnstile", "Create account"))
    found = campaign_browser_step(home / "oma", "demo", card_id)["tick"]
    assert (found["pages"], found["box"], found["tried"]) == ([PLAIN, SIGN_UP], False, True)


def test_a_tick_asked_before_an_update_still_names_its_pages(home, browser):
    card_id = _asked_sign_up(home)
    directory = home / "oma/campaigns/demo"
    step = publications._browser_steps(directory)[card_id]
    for gone in ("pages", "box", "tried"):
        del step[gone]
    publications.save_browser_step(directory, card_id, step)
    assert _on_site(home, card_id) == ([PLAIN, SIGN_UP], False, False)


def test_a_check_in_a_form_services_frame_is_ticked_on_that_service(home, browser):
    # The key of its check works only on the service's own address, not on the directory's that shows the form.
    frame = "https://forms.example/embed/42"
    browser.ready, browser.shows = {"at": frame}, {"pages": [frame, "https://forms.example/robots.txt"], "box": True, "unsure": []}
    card_id = _asked_sign_up(home)
    assert _on_site(home, card_id) == ([frame, "https://forms.example/robots.txt"], True, True) and browser.visits[0][1] == frame
    with pytest.raises(WorkspaceError, match="No check on toolhub.example waits"):
        _tick(home)
    assert _tick(home, frame)["state"] == "sent" and _states(home) == [("toolhub.example", "sent")]


def test_a_box_that_came_up_for_oma_is_announced_whatever_the_page_asks_for(home, browser):
    # app.innmind.com, 31 December: its page asks for an invisible Turnstile, and its key shows a box all the same.
    browser.ready = {"invisible": True}
    card_id = _asked_sign_up(home)
    assert campaign_browser_step(home / "oma", "demo", card_id)["tick"]["check"]["invisible"] is False
    assert "tick one box" in _asked_with(card_id)


def test_a_turnstile_that_oma_could_not_try_is_not_said_to_have_no_box(home, browser):
    # Only a try tells what its key shows. The steps for a box also fit a check that has none.
    browser.ready, browser.shows = {"invisible": True}, {"pages": [], "box": False, "unsure": [SIGN_UP]}
    card_id = _asked_sign_up(home)
    assert _on_site(home, card_id) == ([SIGN_UP], False, False) and "tick one box" in _asked_with(card_id)
    assert campaign_browser_step(home / "oma", "demo", card_id)["tick"]["check"]["invisible"] is False


def test_a_guess_names_each_page_once(home, browser):
    browser.tabs, browser.refuse = {"t-1": PLAIN}, {"captcha/handover/look": (500, "timed out")}
    card_id = _block(publications.ask_browser_step(home, "demo", PUBLISHER, _sign_up_card(), PLAIN, "Solve the Turnstile", "Create account"))
    assert _on_site(home, card_id) == ([PLAIN], False, False)


@pytest.mark.parametrize("ready, other", [
    ({"kind": "recaptcha", "sitekey": "6Lc", "score": True}, "turnstile"),
    ({"kind": "recaptcha", "sitekey": "6Lc", "invisible": True}, "turnstile"),
    ({}, "recaptcha"),  # nowfound.app: nothing on the page says that its Turnstile shows no box, but OMA saw that
])
def test_a_check_without_a_box_asks_for_a_press_and_no_tick(home, browser, ready, other):
    browser.ready, browser.shows = ready, {**browser.shows, "box": False, "silent": True}
    card_id = _asked_sign_up(home)
    assert _on_site(home, card_id) == ([SIGN_UP, PLAIN], False, True)
    assert browser.visits[0][2]["score"] is ready.get("score", False)  # a score is asked for in another way
    [item] = [item for item in read_attention(home, "blocker", for_notification=True)[0] if item.key[1] == card_id]
    alert = build_alert("blocker", item, "https://console.example")
    for said in (alert.text, _asked_with(card_id)):
        assert "nothing to tick" in said and "tick one box" not in said and "Send to OMA" in said
    assert alert.text.endswith(f"Open it here: https://console.example{item.path}")
    with pytest.raises(WorkspaceError, match="gave OMA nothing"):
        _tick(home, **{other: CODE})
    assert _tick(home, **{ready.get("kind", "turnstile"): CODE})["state"] == "sent"
    assert "The owner's own browser passed the check on toolhub.example and OMA sent the form with it" in _card(card_id)[1][-1]


@pytest.mark.parametrize("refused", [(404, "this page has no Turnstile, reCAPTCHA or hCaptcha"), (409, "Cloudflare now checks this whole page")])
def test_any_other_check_is_still_solved_in_the_publishers_page(home, browser, refused):
    publication_id, token = _claimed_browser_listing(home)
    browser.tabs, browser.refuse = {"t-1": SUBMIT}, {"captcha/handover": refused}
    answer = publications.ask_person(home, "demo", PUBLISHER, publication_id, 1, token, SUBMIT, "Read the letters", "Submit", wait=0)
    assert answer["status"] == "waiting" and browser.tabs == {"t-1": SUBMIT}
    assert publications.active_person_step(home, "demo", publication_id)["kind"] == "captcha"
    # Asked again, the page someone may be working in is left alone.
    browser.refuse = {}
    assert publications.ask_person(home, "demo", PUBLISHER, publication_id, 1, token, SUBMIT, "Read the letters", "Submit", wait=0)["status"] == "waiting"
    assert browser.kept == {}


def test_on_the_owners_own_computer_every_check_is_solved_in_oma_s_window(home, browser, monkeypatch):
    # The Console is only in the app's window there: the owner's browser has no bookmark for it and isn't signed in to it.
    monkeypatch.setenv("OMA_DESKTOP", "1")
    publication_id, token = _claimed_browser_listing(home)
    browser.tabs = {"t-1": SUBMIT}
    answer = publications.ask_person(home, "demo", PUBLISHER, publication_id, 1, token, SUBMIT, "Solve the CAPTCHA on Tracxn", "Submit", wait=0)
    assert answer["status"] == "waiting" and browser.tabs == {"t-1": SUBMIT} and browser.kept == {}
    assert publications.get_publication(home, "demo", PUBLISHER, publication_id)["status"] == "publishing"
    browser.tabs = {"t-1": SIGN_UP}
    asked = publications.ask_browser_step(home, "demo", PUBLISHER, _sign_up_card(), SIGN_UP, "Solve the Turnstile", "Create account")
    assert "OMA's browser is open on toolhub.example" in asked["block_card"]["reason"]
    assert browser.tabs == {"t-1": SIGN_UP} and browser.kept == {} and _states(home) == []


def test_a_step_from_before_oma_restarted_gives_way_to_the_tick(home, browser):
    # Index by Dodo Payments, 29 December: OMA was updated while the owner was asked in its own page. The card's next run
    # asked again, and Approvals kept showing that page instead of the bookmark.
    publication_id, token = _claimed_browser_listing(home)
    browser.tabs, browser.refuse = {"t-1": SUBMIT}, {"captcha/handover": (404, "an OMA that knows no tick yet")}

    def ask():
        return publications.ask_person(home, "demo", PUBLISHER, publication_id, 1, token, SUBMIT, "Solve the CAPTCHA on Tracxn",
                                       "Submit", wait=0)

    assert ask()["status"] == "waiting"
    with connect_closing(board=BOARD) as conn, kanban_db.write_txn(conn):
        conn.execute("UPDATE task_runs SET started_at = started_at + 60 WHERE ended_at IS NULL")  # the card's next run
    browser.refuse, browser.ready = {}, {"missing": ["Company size"]}
    assert ask()["status"] == "fill_again"
    assert publications.active_person_step(home, "demo", publication_id) is None
    browser.ready = {}
    _block(ask())
    assert _states(home) == [("tracxn.com", "waiting")]


def test_the_publisher_first_completes_a_page_that_did_not_come_back_whole(home, browser):
    card_id = _sign_up_card()

    def ask(submit="Create account"):
        return publications.ask_browser_step(home, "demo", PUBLISHER, card_id, SIGN_UP, "Solve the Turnstile", submit)

    browser.ready = {"missing": ["Company size"]}
    assert (ask()["status"], ask()["fields"]) == ("fill_again", ["Company size"])
    browser.ready = {"button": ""}
    assert ask("Join")["status"] == "name_the_button"
    browser.ready, browser.refuse = {}, {"captcha/handover": (410, "loaded again, this page asks for no check")}
    assert ask()["status"] == "fill_again"
    # The check of a sign-in window is there only once the window is open again (index.dodopayments.com).
    browser.ready, browser.refuse = {"id": None, "later": True, "missing": ["Email"]}, {}
    later = ask("Send me a magic link")
    assert (later["status"], later["fields"]) == ("fill_again", ["Email"]) and "comes only after a step" in later["message"]
    assert "never wait for it" in later["message"]
    assert browser.tabs == {"t-1": SIGN_UP} and owner_ticks.listing(home) == {"ticks": []}
    with pytest.raises(publications.PublicationError, match="words on the form's button"):
        ask("x" * 121)
    # Filled in by hand, the page can't come back by itself: it stays open for the owner's tick.
    browser.ready, browser.refuse = {"closes": False}, {}
    _block(ask())
    assert browser.tabs == {"t-1": SIGN_UP}
    assert _open(home, card_id)["state"] == "ready" and _tick(home)["state"] == "sent"


def test_a_page_oma_lost_is_filled_in_again_before_the_owner_ticks_for_nothing(home, browser):
    card_id = _asked_sign_up(home)
    browser.kept.clear()  # its browser restarted
    tick = _open(home, card_id)
    assert tick["state"] == "again" and "asks you here in a few minutes" in tick["says"]
    status, comments = _card(card_id)
    assert status in ("ready", "running") and comments[-1] == owner_tick.LOST
    assert browser.tabs == {}


def test_a_browser_that_has_to_start_first_is_waited_for(home, browser, monkeypatch):
    # OMA's browser turns itself off when nobody uses it, and an owner can tick hours after OMA asked. The filled form is
    # still kept, so the publisher must not fill it in once more and ask again.
    monkeypatch.setattr(owner_tick.time, "sleep", lambda _: None)
    card_id = _asked_sign_up(home)
    browser.warming = 2
    assert _open(home, card_id)["state"] == "ready" and _tick(home)["state"] == "sent"
    assert browser.codes == [CODE]


def test_a_browser_that_never_starts_ends_the_wait(home, browser, monkeypatch):
    monkeypatch.setattr(owner_tick.time, "sleep", lambda _: None)
    card_id = _asked_sign_up(home)
    browser.warming = 1000
    assert _open(home, card_id)["state"] == "again" and _card(card_id)[1][-1] == owner_tick.LOST


@pytest.mark.parametrize(("ends", "words", "sent"), [
    (requests.ReadTimeout(), "may have gone out", True),
    ((500, "timed out"), "may have gone out", True),
    ((409, "the page took the code, but its Create account button stays off"), "button stays off. Nothing was sent.", False),
])
def test_a_form_that_may_have_gone_out_is_never_sent_twice(home, browser, ends, words, sent):
    card_id = _asked_sign_up(home)
    browser.refuse = {"captcha/handover/finish": ends}
    assert _tick(home)["state"] == "again"
    assert words in _card(card_id)[1][-1] and "The owner ticked the check on toolhub.example" in _card(card_id)[1][-1]
    step = json.loads((home / "oma/campaigns/demo" / publications.BROWSER_STEPS).read_text(encoding="utf-8"))[card_id]
    assert bool(step.get("sent_at")) is sent


def test_a_form_that_went_out_is_over_even_when_its_card_cannot_go_on(home, browser, monkeypatch):
    card_id = _asked_sign_up(home)
    monkeypatch.setattr(owner_tick, "settle", lambda *_: False)
    assert _tick(home)["state"] == "sent"
    monkeypatch.setattr(owner_ticks, "_ticks", {})  # OMA restarted
    assert _card(card_id)[0] == "blocked" and owner_ticks.listing(home) == {"ticks": []}


def test_a_card_that_went_on_meanwhile_still_reads_that_its_form_is_out(home, browser, monkeypatch):
    # Somebody retried the card while OMA was sending its form. Without a word its next run would send the form again.
    card_id = _asked_sign_up(home)

    def retried(method, url, **more):
        if url.endswith("/handover/finish"):
            with connect_closing(board=BOARD) as conn:
                assert kanban_db.unblock_task(conn, card_id)
        return browser.request(method, url, **more)

    monkeypatch.setattr(requests, "request", retried)
    assert _tick(home)["state"] == "sent" and browser.codes == [CODE]
    status, comments = _card(card_id)
    assert status == "ready" and "OMA sent the form with it" in comments[-1]
    assert "Don't fill it in or send it again" in comments[-1]


def test_the_site_asking_again_is_not_a_success(home, browser):
    card_id = _asked_sign_up(home)
    browser.answer = {**browser.answer, "asked_again": True, "fields": ["Email"]}
    assert _tick(home)["state"] == "refused"
    assert "asked for the check again" in _card(card_id)[1][-1]
    assert browser.tabs == {}


def test_a_page_that_wants_an_emailed_code_stays_open_for_the_cards_next_run(home, browser):
    # auth.webcatalog.io emails a code after the tick. Only the page that asked for it takes it: a new one starts over.
    card_id = _asked_sign_up(home)
    browser.answer = {**browser.answer, "fields": ["Code"], "page": {"url": SIGN_UP, "title": "Sign in", "text": "Enter the code we sent."}}
    assert _tick(home)["state"] == "sent"
    assert browser.tabs == {"t-2": SIGN_UP}
    said = _card(card_id)[1][-1]
    assert "It is tab t-2 of your own session" in said and "a new one starts over" in said and "`directory-inbox`" in said
    # Another card asks for a person meanwhile, which closes the pages nobody needs any more.
    browser.tabs["t-3"] = "https://elsewhere.example/"
    publications._close_finished_tabs(home, "demo", *publications._campaign(home, "demo"), SUBMIT)
    assert browser.tabs == {"t-2": SIGN_UP}


def test_a_ticked_card_goes_before_older_work_of_its_agent(home, browser):
    # The link or code its site emailed runs out while the publisher does something else.
    card_id = _asked_sign_up(home)
    with connect_closing(board=BOARD) as conn:
        older = kanban_db.create_task(conn, title="Read another directory's form", assignee=PUBLISHER, created_by="demo__orchestrator")
        conn.execute("UPDATE tasks SET created_at = 1 WHERE id = ?", (older,))
        conn.commit()
    _open(home, card_id)
    assert _tick(home)["state"] == "sent"
    started = []
    with connect_closing(board=BOARD) as conn:
        dispatch_once(conn, board=BOARD, spawn_fn=lambda task, *_, **__: started.append(task.id))
    assert started[0] == card_id


def test_nothing_goes_out_while_the_campaign_is_paused(home, browser, monkeypatch):
    card_id = _asked_sign_up(home)
    monkeypatch.setattr(owner_tick, "paused", lambda *_: True)
    tick = _tick(home)
    assert tick["state"] == "waiting" and "paused" in tick["says"]
    assert browser.codes == [] and _card(card_id)[0] == "blocked"


def test_only_the_check_that_waits_takes_a_code(home, browser):
    _asked_sign_up(home)
    with pytest.raises(WorkspaceError, match="No check on toolhub.example.evil.example waits"):
        _tick(home, "https://toolhub.example.evil.example/signup")
    with pytest.raises(WorkspaceError, match="wasn't ticked yet"):
        _tick(home, recaptcha=CODE)
    for request in ({"action": "code", "page": SIGN_UP}, {"action": "drop"}, [], {"action": "open", "campaign": "demo", "task": "t_00000000"}):
        with pytest.raises(WorkspaceError):
            owner_ticks.update(home, request)
    assert browser.codes == [] and _states(home) == [("toolhub.example", "waiting")]


def test_a_page_closed_on_purpose_is_not_opened_again_by_itself(home, browser):
    card_id = _asked_sign_up(home)
    for _ in range(2):  # a page is opened again at the second look that finds it closed
        directory_live.keep_asked_pages_open(home)
    assert _card(card_id)[0] == "blocked" and browser.tabs == {}


def test_no_teammate_looks_at_the_card_before_the_owner(home, browser):
    # The team lead checks every other block first, and may unblock it: here that would only take the tick away.
    card_id = _asked_sign_up(home)
    with connect_closing(board=BOARD) as conn:
        assert owner_tick.asked_on(conn, card_id)["url"] == SIGN_UP
        assert not [card for card in kanban_db.list_tasks(conn) if card.created_by == TRIAGE_AUTHOR]
        # Once the card blocks for something else, the old tick is over.
        assert kanban_db.unblock_task(conn, card_id)
        dispatch_once(conn, board=BOARD, spawn_fn=lambda *_, **__: None)
        run_id = kanban_db.get_task(conn, card_id).current_run_id
        assert kanban_db.block_task(conn, card_id, reason="Which category fits?", kind="needs_input", expected_run_id=run_id)
        assert owner_tick.asked_on(conn, card_id) is None


def test_the_publisher_reads_how_a_tick_goes_and_never_sends_a_form_twice():
    skill = Path(publications.__file__).parents[2] / "oma-bundle/skills/oma/oma-campaigns"
    card = publication_tasks._task_body("a" * 32, 1, web_listing=True)
    readme = (skill / "channels/README.md").read_text(encoding="utf-8")
    listings = (skill / "references/directory-listings.md").read_text(encoding="utf-8")
    # What it hands in, and that it ends its run instead of holding the page open.
    assert "{claim_token, url, reason, submit}" in card and "block this card with `kanban_block` exactly as `block_card` says" in card
    assert "`browser-step <your task id>`" in readme.replace("publications browser-step", "browser-step") and "{url, reason, submit}" in readme
    assert '{"claim_token", "url", "reason", "submit"}' in listings
    # What it reads when its card runs again.
    assert "read the newest comment first" in card and "Never fill in or send a form again that went out" in card
    assert "never send a form that went out a second time" in readme and "Never send a form that went out a second time" in listings
    for text in (card, readme):
        assert "hen no comment says that the form went out, it did not" in text
    # The answers that are for the publisher itself.
    for text in (card, listings):
        assert "`fill_again`" in text and "`name_the_button`" in text
    # A check that comes up nowhere on its site is no question for the owner.
    for text in (card, listings, readme):
        assert "`no_page`" in text
    # A site that only scores the browser goes to the owner at once: another try brings the same score.
    assert "when it is `score_only`" in card and "the owner's own browser gets the better score" in card
    assert "`score_only`" in readme and "the owner's own browser gets the better score" in readme
    # The owner ticks; the rest stays OMA's work.
    assert "they do only the check" in card and "A person only ever does the check" in readme


def test_the_chat_message_is_one_link_to_the_tick(home, browser):
    card_id = _asked_sign_up(home)
    items, partial = read_attention(home, "blocker", for_notification=True)
    [item] = [item for item in items if item.key[1] == card_id]
    alert = build_alert("blocker", item, "https://console.example")
    assert not partial and alert.text.startswith("☑️ One tick needed: toolhub.example\n\n")
    assert alert.text.endswith(f"Tick it here: https://console.example{item.path}")
    assert 'No CAPTCHA or Turnstile on the site? Press your "Send to OMA" bookmark there' in alert.text
    # Answering or unblocking the card from the chat would not tick anything.
    assert alert.buttons == () and "blocked" not in alert.text
