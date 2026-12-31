"""The solve loop end to end against a simulated browser (no network, no models, simulated time)."""

import io

import pytest

from oma_captcha import engine, readers
from oma_captcha.browser import Box, BrowserError
from oma_captcha.engine import Context, solve
from oma_captcha.imaging import to_png
from PIL import Image


class Clock:
    def __init__(self):
        self.now = 1000.0

    def monotonic(self):
        return self.now

    def sleep(self, seconds):
        self.now += max(seconds, 0.05)

    @staticmethod
    def strftime(fmt):
        return "12:00:00"


@pytest.fixture
def clock(monkeypatch):
    fake = Clock()
    monkeypatch.setattr(engine, "time", fake)
    return fake


MAIN = {"width": 1600, "height": 900, "tokens": {}, "widgets": [], "images": [], "inputs": [], "phrases": []}


class FakeBrowser:
    """A page whose frames change as the solver acts on it."""

    def __init__(self, frames=(), main=None):
        self.frames = list(frames)
        self.main = {**MAIN, **(main or {})}
        self.actions = []

    def scan(self, tab):
        return {"url": "https://example.com/signup", "frames": [
            {"index": 0, "url": "https://example.com/signup", "main": True, "box": None, "facts": self.main},
            *self.frames]}

    def screenshot(self, tab):
        return to_png(Image.new("RGB", (1600, 900), "white"))

    def mouse(self, tab, steps):
        clicks = [s for s in steps if s["type"] == "click"]
        if clicks:
            self.actions.append(("click", round(clicks[-1]["x"]), round(clicks[-1]["y"])))
            self.clicked(clicks[-1]["x"], clicks[-1]["y"])

    def clicked(self, x, y):
        pass

    def click_in(self, tab, frame, selector, index=0):
        self.actions.append(("click_in", frame, selector))
        self.clicked_in(frame, selector)
        return {"ok": True}

    def clicked_in(self, frame, selector):
        pass

    def locate(self, tab, frame, selector):
        return []

    def reveal(self, tab, frame, box=None):
        return {"box": box.as_dict() if box else None, "moved": False}

    def press(self, tab, key):
        self.actions.append(("press", key))

    def type_keys(self, tab, text, delay=70):
        self.actions.append(("type", text))
        self.typed(text)

    def typed(self, text):
        pass

    def fetch(self, tab, frame, url):
        self.actions.append(("fetch", url))
        return b"data"


def context(browser, tmp_path, clock, seconds=150):
    return Context(browser=browser, tab="t1", vision=None, deadline=clock.now + seconds, evidence=tmp_path)


TURNSTILE = {"index": 1, "url": "https://challenges.cloudflare.com/cdn-cgi/challenge-platform/h/b/turnstile/x",
             "main": False, "box": {"x": 100, "y": 300, "width": 300, "height": 65}, "facts": {}}


def test_turnstile_passes_on_a_click_at_its_checkbox(tmp_path, clock):
    class Page(FakeBrowser):
        def clicked(self, x, y):
            if 110 <= x <= 140 and 320 <= y <= 345:
                self.main["tokens"] = {"cf-turnstile-response": 600}

    browser = Page([TURNSTILE])
    report = solve(context(browser, tmp_path, clock))
    assert report.status == "solved" and report.attempts[0]["method"] == "checkbox"
    assert "Submit the form now" in report.next
    assert [a[0] for a in browser.actions] == ["click"]


def test_a_check_that_never_passes_is_reported_with_what_to_do(tmp_path, clock):
    report = solve(context(FakeBrowser([TURNSTILE]), tmp_path, clock))
    assert report.status == "unsolved"
    assert report.left[0]["kind"] == "turnstile"
    assert "could not clear turnstile" in report.next and "hand the check to the person" in report.next


def test_a_text_captcha_gets_its_answer_typed(tmp_path, clock, monkeypatch):
    monkeypatch.setattr(readers, "read_text", lambda image: "AB12C")
    main = {"images": [{"box": {"x": 300, "y": 600, "width": 150, "height": 50}}],
            "inputs": [{"box": {"x": 470, "y": 610, "width": 160, "height": 32}, "name": "captcha"}]}
    browser = FakeBrowser(main=main)
    report = solve(context(browser, tmp_path, clock))
    assert report.status == "solved" and report.attempts[0]["status"] == "filled"
    assert ("type", "AB12C") in browser.actions and ("press", "Control+a") in browser.actions
    assert "answer is typed in" in report.next


AWAY = RuntimeError("the model is away")


@pytest.mark.parametrize("offline, looks, typed", [
    ("tnuk", ["tNUK"], "tNUK"),              # every letter right, the case not (prolinkdirectory.com, 29 December)
    ("muy", ["MtuY", "MtuY"], "MtuY"),       # a letter dropped: the model's two looks agree
    ("tnuk", ["tNUh", "tNUk"], "tNUk"),      # the model slipped first, and its second look agrees with the offline reader
    ("k8eb", ["R8eb", "K0eb"], "k8eb"),      # no two agree: the offline reading, as ever
    ("k8eb", [AWAY], "k8eb"), ("k8eb", ["", ""], "k8eb"),
    ("x", ["K8eb", "K8cb"], "K8eb"),         # nothing readable offline
    ("8+3=", ["8 + 3 ="], "11"),             # a sum to work out, not a code to copy (wikidot.com, 29 December)
    ("8+3=", ["83"], "11"), ("8+3=", [AWAY], "11"),      # one of the two left the signs out, or didn't answer
    ("9-4", ["9 - 4 = ?"], "5"), ("6x7=", ["6 x 7 ="], "42"), ("8/2=", ["8 ÷ 2 = ?"], "4"),
    ("12-34", ["12-34"], "1234"), ("3x7", ["3x7"], "3x7")])      # a code can hold a dash or an x too
def test_two_readers_settle_a_text_captcha_between_them(tmp_path, clock, monkeypatch, offline, looks, typed):
    class Vision:
        def read_text(self, image):
            look = looks.pop(0)
            if look is AWAY:
                raise look
            return look

    looks = list(looks)
    monkeypatch.setattr(readers, "read_text", lambda image: offline)
    browser = FakeBrowser(main={"images": [{"box": {"x": 300, "y": 600, "width": 150, "height": 50}}],
                                "inputs": [{"box": {"x": 470, "y": 610, "width": 160, "height": 32}, "name": "captcha"}]})
    ctx = context(browser, tmp_path, clock)
    ctx.vision = Vision()
    assert solve(ctx).attempts[0]["status"] == "filled"
    assert ("type", typed) in browser.actions and looks == []


HCAPTCHA = "https://newassets.hcaptcha.com/captcha/v1/x/static/hcaptcha.html#frame="


def hcaptcha_puzzle(prompt, tasks=0):
    return {"index": 2, "url": HCAPTCHA + "challenge&id=1", "main": False, "box": {"x": 500, "y": 100, "width": 520, "height": 570},
            "facts": {"hcaptcha": {"prompt": prompt, "tasks": tasks, "canvas": 0 if tasks else 1}}}


@pytest.mark.parametrize("plan", [
    {"actions": [{"click": [250, 460]}, {"click": [110, 720]}], "submit": [880, 340]},      # a green tick in the picture
    {"actions": [{"click": [250, 460]}, {"click": [110, 720]}], "submit": None}])
def test_hcaptcha_gets_its_answer_with_its_own_button(tmp_path, clock, plan):
    # users.rust-lang.org, 29 December: every item was picked right, and then the tick drawn beside the shopping list was
    # clicked as well, for the button that sends the answer.
    class Page(FakeBrowser):
        def __init__(self, frames):
            super().__init__(frames)
            self.points = []

        def clicked(self, x, y):
            self.points.append((round(x), round(y)))

        def clicked_in(self, frame, selector):
            if (frame, selector) == (2, ".button-submit") and self.points == [(630, 362), (557, 510)]:
                self.main["tokens"] = {"h-captcha-response": 900}

    class Model:
        def plan(self, instruction, image):
            return {**plan, "done": False}

    ctx = context(Page([hcaptcha_puzzle("Click every grocery item requested by the list")]), tmp_path, clock)
    ctx.vision = Model()
    report = solve(ctx)
    assert report.status == "solved" and report.attempts[0]["method"] == "vision"


def test_hcaptcha_picks_each_tile_once_and_shows_the_model_the_example(tmp_path, clock):
    # users.rust-lang.org, 29 December: "Pick things with the same number of wheels as the example", over nine tiles. The page
    # marks a tile and the picture inside it alike: taken for two, each was clicked twice, and the second click took the
    # first one back. The example is a picture of its own, above the tiles.
    class Page(FakeBrowser):
        picked = frozenset()

        def locate(self, tab, frame, selector):
            return [{"index": 2 * n + inside, "visible": True,
                     "box": {"x": 515 + 130 * (n % 3) + inside, "y": 260 + 130 * (n // 3) + inside,
                             "width": 120 - 2 * inside, "height": 120 - 2 * inside}}
                    for n in range(9) for inside in (0, 1)]

        def click_in(self, tab, frame, selector, index=0):
            if selector != ".button-submit":
                self.picked ^= {index // 2}
            elif self.picked == {2, 6, 8}:
                self.main["tokens"] = {"h-captcha-response": 900}
            return {"ok": True}

    class Model:
        tops = ()

        def matching_tiles(self, target, tiles, top=None):
            self.tops = (*self.tops, Image.open(io.BytesIO(top)).size)
            return [n + 1 for n in range(len(tiles)) if n * 9 // len(tiles) in (2, 6, 8)]

    box = {"index": 1, "url": HCAPTCHA + "checkbox&id=1", "main": False, "box": {"x": 40, "y": 60, "width": 302, "height": 76},
           "facts": {"hcaptcha": {"checkbox": {"checked": False}}}}   # stays in the form as the puzzle opens
    puzzle = hcaptcha_puzzle("Pick things with the same number of wheels as the example", tasks=18)
    ctx = context(Page([box, puzzle]), tmp_path, clock)
    ctx.vision = Model()
    assert solve(ctx).status == "solved"
    assert ctx.vision.tops == ((520, 160),)   # all that stands above the tiles, and nothing of the page


class DragPage(FakeBrowser):
    """hCaptcha's "Drag TWO characters to their matching pair", at the pace of the real browser: half a second for a movement."""

    def __init__(self, clock, rounds):
        super().__init__([hcaptcha_puzzle("Drag TWO characters to their matching pair")])
        self.clock, self.rounds, self.drags = clock, rounds, []

    def mouse(self, tab, steps):
        moves = [(step["x"], step["y"]) for step in steps if step["type"] == "move"]
        self.clock.now += len(moves) / 2
        self.drags += [*moves[0], *moves[-1]]

    def clicked_in(self, frame, selector):
        assert selector == ".button-submit" and self.drags == pytest.approx([588, 282, 833, 419, 588, 368, 937, 328], abs=2)
        self.drags, self.rounds = [], self.rounds - 1
        if not self.rounds:
            self.main["tokens"] = {"h-captcha-response": 900}


class DragModel:
    def __init__(self, clock):
        self.clock = clock

    def plan(self, instruction, image):
        self.clock.now += 25
        return {"actions": [{"drag": [[170, 320], [640, 560]]}, {"drag": [[170, 470], [840, 400]]}], "submit": None, "done": False}


def test_hcaptcha_drags_its_pieces_in_the_time_it_has(tmp_path, clock):
    # users.rust-lang.org, 29 December: every drag was planned right, but each was split into more than 40 movements, so two
    # rounds took up the time of the whole check.
    ctx = context(DragPage(clock, rounds=2), tmp_path, clock)
    ctx.vision = DragModel(clock)
    assert solve(ctx).status == "solved"


def test_hcaptcha_tells_a_lack_of_time_from_a_wrong_answer(tmp_path, clock):
    ctx = context(DragPage(clock, rounds=99), tmp_path, clock)
    ctx.vision = DragModel(clock)
    report = solve(ctx)
    assert report.status == "unsolved" and "out of time" in report.attempts[0]["detail"]


ANCHOR = "https://www.google.com/recaptcha/api2/anchor?k=abc"
BFRAME = "https://www.google.com/recaptcha/api2/bframe?k=abc"


class PicturePage(FakeBrowser):
    """reCAPTCHA that opens a nine-tile grid (on its audio puzzle, when asked to) and passes on tiles 2 and 5."""

    def __init__(self, opens_on="image", limited=False):
        self.opens_on, self.limited = opens_on, limited
        self.shown, self.checked, self.picked = "", False, []
        super().__init__()

    def scan(self, tab):
        self.frames = [
            {"index": 1, "url": ANCHOR, "main": False, "box": {"x": 50, "y": 400, "width": 304, "height": 78},
             "facts": {"recaptcha": {"anchor": {"checked": self.checked}}}},
            {"index": 2, "url": BFRAME, "main": False,
             "box": {"x": 60 if self.shown else -9999, "y": 100 if self.shown else -9999, "width": 400, "height": 580},
             "facts": {"recaptcha": {"image": self.shown == "image", "audio": self.shown == "audio",
                                     "rateLimited": self.limited and bool(self.shown),
                                     "desc": "Select all images with buses"}}}]
        return super().scan(tab)

    def locate(self, tab, frame, selector):
        return [{"index": n, "visible": True, "box": {"x": 65 + 130 * (n % 3), "y": 220 + 130 * (n // 3),
                                                      "width": 126, "height": 126}} for n in range(9)]

    def click_in(self, tab, frame, selector, index=0):
        if selector == ".rc-imageselect-tile":
            self.picked.append(index)
        return super().click_in(tab, frame, selector, index)

    def clicked_in(self, frame, selector):
        if selector == "#recaptcha-anchor":
            self.shown = self.opens_on
        elif selector == "#recaptcha-image-button":
            self.shown = "image"
        elif selector == "#recaptcha-verify-button":
            self.checked, self.picked = self.picked == [1, 4], []
            self.shown = "" if self.checked else "image"

    def evaluate(self, tab, script):
        self.actions.append(("reset",))
        self.shown = ""
        return True


class Buses:
    def __init__(self, *answers):
        self.answers = list(answers)

    def matching_tiles(self, target, tiles, top=None):
        assert target == "buses" and len(tiles) == 9
        return self.answers.pop(0) if len(self.answers) > 1 else self.answers[0]


@pytest.mark.parametrize("opens_on, answers", [("image", [[2, 5]]), ("audio", [[2, 5]]), ("image", [[1], [2, 5]])])
def test_recaptcha_is_cleared_through_its_pictures(tmp_path, clock, opens_on, answers):
    browser = PicturePage(opens_on)
    ctx = context(browser, tmp_path, clock)
    ctx.vision = Buses(*answers)
    report = solve(ctx)
    assert report.status == "solved", report.notes
    assert report.attempts[-1]["method"] == "pictures"
    selectors = [a[2] for a in browser.actions if a[0] == "click_in"]
    assert selectors[0] == "#recaptcha-anchor" and selectors[-1] == "#recaptcha-verify-button"
    assert not any("audio" in selector for selector in selectors)


def test_recaptcha_says_when_no_model_can_read_its_pictures(tmp_path, clock):
    report = solve(context(PicturePage(), tmp_path, clock))
    assert report.status == "unsolved" and "no model to read the pictures" in report.attempts[0]["detail"]


def test_recaptcha_gives_up_when_google_stops_serving_puzzles(tmp_path, clock):
    browser = PicturePage(limited=True)
    ctx = context(browser, tmp_path, clock)
    ctx.vision = Buses([2, 5])
    report = solve(ctx)
    assert report.status == "unsolved" and "try again later" in report.attempts[0]["detail"]
    assert ("reset",) in browser.actions and browser.picked == []


def test_recaptcha_stops_after_seven_wrong_picture_rounds(tmp_path, clock):
    ctx = context(PicturePage(), tmp_path, clock, seconds=600)
    ctx.vision = Buses([1])
    report = solve(ctx)
    assert report.status == "unsolved" and report.attempts[0]["detail"] == "not accepted in 7 picture rounds"


def test_a_page_without_a_check(tmp_path, clock):
    report = solve(context(FakeBrowser(), tmp_path, clock))
    assert (report.status, report.attempts) == ("no_captcha", [])


def test_a_firewall_block_page_is_reported_at_once_not_waited_on(tmp_path, clock):
    # hcaptcha.com's own demo, from a server address: Cloudflare's "Sorry, you have been blocked" page.
    browser = FakeBrowser(main={"title": "Attention Required! | Cloudflare", "cloudflare": True,
                                "blocked": "Sorry, you have been blocked"})
    report = solve(context(browser, tmp_path, clock))
    assert (report.status, report.attempts, browser.actions) == ("blocked", [], [])
    assert "firewall block, not a check" in report.next and "Sorry, you have been blocked" in report.next
    assert clock.now - 1000.0 < 5


def test_a_refused_turnstile_that_is_drawn_again_is_not_solved(tmp_path, clock):
    # directree.io, 28 December: Cloudflare refused the click (its error 600010), took the widget down and drew a new
    # one. For those seconds the page had no widget, and the solver told the agent to submit a form without an answer.
    class Redrawn(FakeBrowser):
        clicks, back_at, passes_on = 0, 0.0, 99

        def scan(self, tab):
            self.frames = [TURNSTILE] if clock.now >= self.back_at else []
            return super().scan(tab)

        def clicked(self, x, y):
            self.clicks += 1
            if self.clicks == self.passes_on:
                self.main["tokens"] = {"cf-turnstile-response": 600}
            else:
                self.back_at = clock.now + 20

    unanswered = {"tokens": {"cf-turnstile-response": 0}}
    refused = Redrawn([TURNSTILE], main=dict(unanswered))
    report = solve(context(refused, tmp_path, clock))
    assert report.status == "unsolved" and report.left[0]["kind"] == "turnstile"
    assert "three clicks" in report.attempts[0]["detail"] and "Submit" not in report.next

    # The box that comes back is clicked again, and an answer in the field is what counts.
    second = Redrawn([TURNSTILE], main=dict(unanswered))
    second.passes_on = 2
    report = solve(context(second, tmp_path, clock))
    assert (report.status, report.attempts[0]["rounds"], second.clicks) == ("solved", 2, 2)


def test_a_check_that_leaves_with_its_page_is_passed(tmp_path, clock):
    class MovesOn(FakeBrowser):
        def clicked(self, x, y):
            self.frames, self.main["tokens"] = [], {}

    report = solve(context(MovesOn([TURNSTILE], main={"tokens": {"cf-turnstile-response": 0}}), tmp_path, clock))
    assert report.status == "solved" and report.left == []


@pytest.mark.parametrize(("status", "answer"), [
    (500, "mouse.move: Target page, context or browser has been closed"), (410, "tab closed"),
    (404, "session not found"), (503, "Browser session expired. Retry to get a fresh session."),
    (0, "<urlopen error [Errno 61] Connection refused>"),
])
def test_a_page_closed_by_a_browser_restart_is_not_a_refusal(tmp_path, clock, status, answer):
    # directree.io, 28 December: Camofox restarted on its memory limit in the middle of a click, and the agent counted
    # the solver's "could not clear turnstile" as one of the site's refusals.
    class Restarted(FakeBrowser):
        def mouse(self, tab, steps):
            raise BrowserError(status, f"POST /tabs/t1/captcha/mouse: {answer}")

    report = solve(context(Restarted([TURNSTILE]), tmp_path, clock))
    assert (report.status, report.attempts) == ("page_closed", [])
    assert "refused nothing" in report.next and "open the page again now" in report.next
    assert "person" not in report.next and "later" not in report.next


def test_a_call_that_only_failed_is_still_an_attempt(tmp_path, clock):
    class Slow(FakeBrowser):
        def mouse(self, tab, steps):
            raise BrowserError(0, "POST /tabs/t1/captcha/mouse: timed out")

    report = solve(context(Slow([TURNSTILE]), tmp_path, clock))
    assert report.status == "unsolved" and "timed out" in report.attempts[0]["detail"]


def test_a_blocked_browser_call_cannot_outlive_the_budget(tmp_path, monkeypatch):
    # nopecha.com's hCaptcha demo: a call into the page never returned, and solve ran past its time limit.
    import threading
    from oma_captcha import cli

    release = threading.Event()

    class Stuck(FakeBrowser):
        def scan(self, tab):
            if getattr(self, "seen", False):
                release.wait(30)                        # the second look at the page never comes back
            self.seen = True
            return {"url": "https://nopecha.com/demo/hcaptcha", "frames": [
                {"index": 0, "url": "https://nopecha.com/demo/hcaptcha", "main": True, "box": None,
                 "facts": {**MAIN}}, {**TURNSTILE}]}

    monkeypatch.setattr(cli, "GRACE", 0.3)
    browser = Stuck()
    ctx = Context(browser=browser, tab="t1", vision=None,  # type: ignore[arg-type]
                  deadline=engine.time.monotonic() + 20, evidence=tmp_path)
    started = engine.time.monotonic()
    report = cli.run_with_watchdog(ctx, None, 0.5)
    release.set()
    assert engine.time.monotonic() - started < 3
    assert report.status == "unsolved" and "ran out of time on turnstile" in report.next
    assert report.notes[-1].endswith("out of time")


def test_a_box_below_the_visible_page_is_scrolled_to_before_the_click(tmp_path, clock):
    # financesonline.com and geekwire.com, 29 December: the box is far down a long form. Every click went to a place
    # outside the visible page, landed on nothing, and was reported as the site refusing OMA.
    class LongPage(FakeBrowser):
        def reveal(self, tab, frame, box=None):
            moved = self.frames[0]["box"]["y"] > 900
            if moved:
                self.frames = [{**TURNSTILE, "box": {**TURNSTILE["box"], "y": 400}}]
            return {"box": self.frames[0]["box"], "moved": moved}

        def clicked(self, x, y):
            if 110 <= x <= 140 and 420 <= y <= 445:
                self.main["tokens"] = {"cf-turnstile-response": 600}

    browser = LongPage([{**TURNSTILE, "box": {**TURNSTILE["box"], "y": 2300}}])
    report = solve(context(browser, tmp_path, clock))
    assert report.status == "solved", report.notes
    assert [a[0] for a in browser.actions] == ["click"]


def test_a_check_that_moved_a_little_is_pressed_where_it_was_seen(tmp_path, clock):
    # The browser finds a check by its exact place, and a page that still loads moves it by a few pixels.
    class Loading(FakeBrowser):
        def reveal(self, tab, frame, box=None):
            raise BrowserError(404, "POST /tabs/t1/captcha/reveal: nothing is drawn at that place now")

        def clicked(self, x, y):
            self.main["tokens"] = {"cf-turnstile-response": 600}

    report = solve(context(Loading([TURNSTILE]), tmp_path, clock))
    assert report.status == "solved", report.notes
    browser = Loading()
    context(browser, tmp_path, clock).press(0, Box(470, 610, 160, 32))   # a text CAPTCHA's answer field
    assert browser.actions == [("click", 550, 626)]


def test_a_check_under_a_cookie_bar_is_not_a_refusal(tmp_path, clock):
    class Covered(FakeBrowser):
        def reveal(self, tab, frame, box=None):
            raise BrowserError(409, "POST /tabs/t1/captcha/reveal: div#cookie-bar covers the check")

    report = solve(context(Covered([TURNSTILE]), tmp_path, clock))
    assert (report.status, report.attempts) == ("covered", [])
    assert "(div#cookie-bar covers the check)" in report.next and "run the solver again" in report.next
    assert "person" not in report.next


def test_a_tick_that_opens_nothing_is_reported_as_that(tmp_path, clock):
    anchor = {"index": 1, "url": ANCHOR, "main": False, "box": {"x": 50, "y": 400, "width": 304, "height": 78},
              "facts": {"recaptcha": {"anchor": {"checked": False}}}}
    report = solve(context(FakeBrowser([anchor]), tmp_path, clock))
    assert report.status == "unsolved" and "nor opened a puzzle" in report.attempts[0]["detail"]


def test_a_check_that_is_not_on_show_yet_is_not_a_refusal(tmp_path, clock):
    # startupsoflondon.com keeps its reCAPTCHA in a closed "Register" tab; openalternative.co's Turnstile draws a box only
    # if it wants one, once the form is sent. Neither refused anything, and there is nothing to press.
    closed_tab = {"index": 1, "url": ANCHOR, "main": False, "box": None, "facts": {"recaptcha": {"anchor": {"checked": False}}}}
    on_sending = {**TURNSTILE, "box": {"x": 0, "y": 0, "width": 1, "height": 1}}
    for frame in (closed_tab, on_sending):
        browser, started = FakeBrowser([frame]), clock.now
        report = solve(context(browser, tmp_path, clock))
        assert (report.status, len(report.attempts), browser.actions) == ("not_shown", 1, [])
        assert "Fill in the form" in report.next and "person" not in report.next
        assert clock.now - started < 25


def test_a_browser_cloudflare_refuses_is_reported_after_the_second_no(tmp_path, clock):
    # 29 December: on every real Turnstile page the click landed, and 1.5 s later the widget said "Verification failed"
    # and told its page the code 600010. Its next box comes some 15 s later, and gets the same answer.
    class Refuses(FakeBrowser):
        said, box_at, clicks, passes_on = ["box"], 0.0, 0, 99

        def scan(self, tab):
            if self.said[-1] != "box" and clock.now >= self.box_at:
                self.said = [*self.said, "box"]
            self.main["turnstileSaid"] = self.said
            return super().scan(tab)

        def clicked(self, x, y):
            assert self.said[-1] == "box", "pressed the refusal, not a box"
            self.clicks += 1
            if self.clicks == self.passes_on:
                self.main["tokens"] = {"cf-turnstile-response": 600}
            else:
                self.said, self.box_at = [*self.said, "600010"], clock.now + 15

    browser, started = Refuses([TURNSTILE], main={"tokens": {"cf-turnstile-response": 0}}), clock.now
    report = solve(context(browser, tmp_path, clock))
    assert (report.status, browser.clicks, len(report.attempts)) == ("refused", 2, 1)
    assert "code 600010" in report.next and "Go on with the CAPTCHA steps" in report.next
    assert clock.now - started < 45

    second = Refuses([TURNSTILE], main={"tokens": {"cf-turnstile-response": 0}})
    second.passes_on = 2                                       # one refusal alone is not the last word
    assert solve(context(second, tmp_path, clock)).status == "solved"


def test_a_box_that_is_gone_for_a_moment_is_not_a_pass(tmp_path, clock):
    # siiimple.com, 29 December: no answer field, and 10 s after a refusal the box was off the page for half a second
    # before the next one. The solver looked just then and said "solved".
    class Redraws(FakeBrowser):
        said, clicks, gone_until, passes = ["new", "box"], 0, 0.0, False

        def scan(self, tab):
            if self.said[-1] == "600010" and clock.now >= self.gone_until:
                self.said = [*self.said, "new", "box"]
            self.frames = [] if self.said[-1] in ("600010", "passed") else [TURNSTILE]
            self.main["turnstileSaid"] = self.said
            return super().scan(tab)

        def clicked(self, x, y):
            self.clicks += 1
            self.said, self.gone_until = [*self.said, "passed" if self.passes else "600010"], clock.now + 9

    browser = Redraws([TURNSTILE])
    report = solve(context(browser, tmp_path, clock))
    assert (report.status, browser.clicks) == ("refused", 2)

    passing = Redraws([TURNSTILE])
    passing.passes = True                                      # the page puts the box away once the widget said it passed
    assert solve(context(passing, tmp_path, clock)).status == "solved"


def test_a_run_cut_off_keeps_the_attempts_it_finished(tmp_path, clock):
    ctx = context(FakeBrowser([TURNSTILE]), tmp_path, clock)
    ctx.rescan()
    ctx.attempts.append(engine.Outcome("turnstile", "unsolved", "checkbox", "Cloudflare kept the check after three clicks"))
    report = engine.out_of_time(ctx, clock.now)
    assert report.attempts[0]["method"] == "checkbox"
    assert "ran out of time on turnstile (turnstile: Cloudflare kept the check after three clicks)" in report.next
