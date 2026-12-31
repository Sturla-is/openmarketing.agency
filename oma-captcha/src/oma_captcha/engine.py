"""The solve loop: scan the page, take the most blocking unsolved challenge, run its solver, scan again."""

from __future__ import annotations

import json
import random
import time
from collections.abc import Callable
from dataclasses import asdict, dataclass, field
from pathlib import Path

from PIL import Image

from . import imaging
from .browser import Box, Browser, BrowserError
from .detect import TOKEN_FOR, Challenge, classify, page_tokens, summary, turnstile_said, viewport_size
from .vision import Vision

# How many times one kind may be attempted in one run before the run reports it unsolved.
MAX_TRIES = {"recaptcha": 2, "hcaptcha": 2, "turnstile": 2, "cloudflare": 2, "geetest": 3, "text": 1}


@dataclass
class Outcome:
    kind: str
    status: str            # solved | filled | unsolved | refused | hidden | score | waiting
    method: str = ""
    detail: str = ""
    rounds: int = 0


@dataclass
class Context:
    browser: Browser
    tab: str
    vision: Vision | None
    deadline: float
    evidence: Path
    notes: list[str] = field(default_factory=list)
    scan: dict = field(default_factory=dict)
    challenges: list[Challenge] = field(default_factory=list)
    attempts: list[Outcome] = field(default_factory=list)
    shots: int = 0

    def remaining(self) -> float:
        return self.deadline - time.monotonic()

    def note(self, text: str) -> None:
        self.notes.append(f"{time.strftime('%H:%M:%S')} {text}")

    def rescan(self) -> list[Challenge]:
        before, self.scan = self.challenges, self.browser.scan(self.tab)
        self.challenges = classify(self.scan)
        # Cloudflare takes a refused widget off the page for a moment before it draws the next one. The check isn't passed,
        # there is only nothing to click yet: its answer field is still empty or, on a page without one (siiimple.com), the
        # widget's last word is not that it passed.
        tokens, shown, said = page_tokens(self.scan), {c.kind for c in self.challenges}, turnstile_said(self.scan)

        def open_still(c: Challenge) -> bool:
            field = TOKEN_FOR.get(c.kind, "")
            return tokens[field] == 0 if field in tokens else c.kind == "turnstile" and said[-1:] not in ([], ["passed"])

        self.challenges += [Challenge(kind=c.kind, state="waiting", sitekey=c.sitekey) for c in before
                            if c.kind not in shown and not c.solved and open_still(c)]
        return self.challenges

    def find(self, kind: str) -> Challenge | None:
        return next((c for c in self.challenges if c.kind == kind), None)

    def facts(self, frame: int) -> dict:
        for item in self.scan.get("frames", []):
            if int(item.get("index", -1)) == frame:
                return item.get("facts") or {}
        return {}

    def viewport_width(self) -> float:
        return viewport_size(self.scan)[0]

    def screen(self) -> tuple[Image.Image, float]:
        image = imaging.load(self.browser.screenshot(self.tab))
        return image, imaging.scale_of(image, self.viewport_width())

    def save(self, name: str, image: bytes | Image.Image) -> None:
        try:
            self.evidence.mkdir(parents=True, exist_ok=True)
            self.shots += 1
            data = imaging.to_png(image) if isinstance(image, Image.Image) else image
            (self.evidence / f"{self.shots:02d}-{name}.png").write_bytes(data)
        except OSError:
            pass

    def wait(self, seconds: float) -> None:
        time.sleep(max(0.0, min(seconds, self.remaining())))

    def human_click(self, x: float, y: float) -> None:
        """Approach the point, pause, click: trusted native events. Each movement is one step, since Camoufox draws a
        hand-like path for every step it is given: split up, a click takes many seconds."""
        at = {"x": round(x, 1), "y": round(y, 1)}
        self.browser.mouse(self.tab, [
            {"type": "move", "x": round(x + random.uniform(-90, 90), 1), "y": round(y + random.uniform(30, 110), 1)},
            {"type": "move", **at},
            {"type": "wait", "ms": random.randint(90, 220)},
            {"type": "click", **at, "delay": random.randint(50, 110)},
        ])

    def in_view(self, kind: str) -> Challenge | None:
        """The challenge, scrolled to where it can be pressed. Its box is a place on screen: a press outside the visible
        page lands on nothing and raises no error, which then reads like a refusal."""
        challenge = self.find(kind)
        if challenge is None or challenge.box is None:
            return challenge
        if self._reveal(challenge.frame, None if challenge.frames else challenge.box).get("moved"):
            self.note(f"{kind}: scrolled to it")
            self.rescan()
        return self.find(kind)

    def press(self, frame: int, box: Box) -> None:
        """Click the middle of what is drawn at `box`, wherever on the page that is."""
        self.human_click(*(Box.of(self._reveal(frame, box).get("box")) or box).center)

    def _reveal(self, frame: int, box: Box | None) -> dict:
        """Scroll there. The browser finds a check by its exact place, so one that moved a little since the last look is
        pressed where it was seen. Only a check that something covers, or whose page is gone, can't be pressed at all."""
        try:
            return self.browser.reveal(self.tab, frame, box)
        except BrowserError as error:
            if error.covered or error.page_closed:
                raise
            self.note(f"not scrolled to it: {str(error).split(': ', 1)[-1]}")
            return {}

    def solved_now(self, kind: str) -> bool:
        self.rescan()
        challenge = self.find(kind)
        return challenge is None or challenge.solved

    def wait_until_solved(self, kind: str, seconds: float, every: float = 1.5, unless: Callable[[], bool] = lambda: False) -> bool:
        """Whether the check passes within this time. `unless` ends the wait early: the answer has come, and it is no."""
        end = time.monotonic() + min(seconds, max(0.0, self.remaining()))
        while True:
            if self.solved_now(kind):
                return True
            if time.monotonic() >= end or unless():
                return False
            self.wait(every)


@dataclass
class Report:
    status: str                         # solved | no_captcha | score_only | not_shown | covered | refused | blocked |
                                        # page_closed | unsolved (README.md says what each means)
    url: str
    seconds: float
    found: list[dict]
    left: list[dict]
    attempts: list[dict]
    next: str
    evidence: str
    notes: list[str]

    def to_json(self) -> str:
        return json.dumps(asdict(self), indent=2)


def _next_step(status: str, left: list[Challenge], attempts: list[Outcome]) -> str:
    if status == "solved":
        if any(a.status == "filled" for a in attempts):
            return ("The check's answer is typed in. Submit the form now; if the page says the answer was wrong, run "
                    "the solver again on the new image.")
        return "Cleared. Submit the form now: a solved check expires in about two minutes."
    if status == "no_captcha":
        return "No human check is on this page. Carry on."
    if status == "score_only":
        return ("Only a score-based check is on the page (no puzzle to solve). Submit the form. If the site turns it down, its "
                "trust in this browser is low and another try brings the same score: go to the CAPTCHA steps' fallback, where "
                "the owner's own browser gets the score.")
    if status == "blocked":
        reason = next((c.facts.get("reason") for c in left if c.kind == "blocked"), "") or "a firewall block page"
        return (f"The site refuses this browser outright (\"{reason}\"). That is a firewall block, not a check: there "
                "is nothing to solve, and a person can't clear it from OMA's browser either. Don't retry now or hand it "
                "to the person; leave this site and try it again in a day or more.")
    names = ", ".join(sorted({c.kind for c in left})) or "the check"
    if status == "not_shown":
        return (f"The page has a check ({names}) that isn't on show yet, so there is nothing to clear and nothing was refused. "
                "Fill in the form, with the tab, step or dialog the check belongs to open, and submit it: such a check often "
                "passes by itself as the form is sent. If a box appears, run the solver again.")
    reasons = _reasons(attempts)
    return (f"OMA's solver could not clear {names}" + (f" ({reasons})" if reasons else "") +
            ". Go on with the CAPTCHA steps: hold the task and try again later, or hand the check to the person.")


def _reasons(attempts: list[Outcome]) -> str:
    return "; ".join(f"{a.kind}: {a.detail}" for a in attempts if a.status in ("unsolved", "refused") and a.detail)


def _unsolved(ctx: Context) -> list[Challenge]:
    return [c for c in ctx.challenges if not c.solved and c.state not in ("score", "blocked")]


def out_of_time(ctx: Context, started: float) -> Report:
    """The report when a solver call blocked past the run's time: what was found and tried, and the last thing it did."""
    left = _unsolved(ctx)
    last = ctx.notes[-1][9:] if ctx.notes else "the first look at the page"
    names = ", ".join(sorted({c.kind for c in left})) or "the check"
    return Report(status="unsolved", url=str(ctx.scan.get("url", "")), seconds=round(time.monotonic() - started, 1),
                  found=summary(ctx.challenges), left=summary(left), attempts=[asdict(a) for a in ctx.attempts],
                  next=(f"OMA's solver ran out of time on {names} ({_reasons(ctx.attempts) or f'stuck after: {last}'}). Go "
                        "on with the CAPTCHA steps: hold the task and try again later, or hand the check to the person."),
                  evidence=str(ctx.evidence), notes=ctx.notes[-40:] + [f"{time.strftime('%H:%M:%S')} out of time"])


def _page_closed(ctx: Context, started: float, first: list[dict], error: BrowserError) -> Report:
    """The report when the page went away under the solver. The agent opens it again at once: nothing was refused, so
    it must not cost one of the tries or a wait."""
    ctx.note(f"the page closed: {error}")
    return Report(status="page_closed", url=str(ctx.scan.get("url", "")), seconds=round(time.monotonic() - started, 1),
                  found=first, left=summary(_unsolved(ctx)), attempts=[asdict(a) for a in ctx.attempts],
                  next=("OMA's browser restarted and closed this page while the solver worked. The site refused nothing, "
                        "so this doesn't count as a try: open the page again now, fill in the form and run the solver "
                        "again."),
                  evidence=str(ctx.evidence), notes=ctx.notes[-40:])


def _covered(ctx: Context, started: float, first: list[dict], error: BrowserError) -> Report:
    """The report when something of the page lies over the check. The agent closes it, as a visitor would: nothing was
    refused, so it must not cost one of the tries either."""
    what = str(error).split(": ", 1)[-1]
    ctx.note(what)
    return Report(status="covered", url=str(ctx.scan.get("url", "")), seconds=round(time.monotonic() - started, 1),
                  found=first, left=summary(_unsolved(ctx)), attempts=[asdict(a) for a in ctx.attempts],
                  next=(f"Something on the page lies over the check, so nothing can press it ({what}). Close it with its own "
                        "close or reject button (a cookie bar, a dialog, a chat bubble), then run the solver again. The "
                        "site refused nothing, so this doesn't count as a try."),
                  evidence=str(ctx.evidence), notes=ctx.notes[-40:])


def solve(ctx: Context, kinds: set[str] | None = None) -> Report:
    from .solvers import SOLVERS   # the solvers import this module

    started = time.monotonic()
    found = ctx.rescan()
    first = summary(found)
    attempts = ctx.attempts
    tries: dict[str, int] = {}
    done: set[str] = set()

    while ctx.remaining() > 4:
        pending = [c for c in _unsolved(ctx) if c.kind not in done and (not kinds or c.kind in kinds)]
        if not pending:
            break
        challenge = pending[0]
        tries[challenge.kind] = tries.get(challenge.kind, 0) + 1
        if tries[challenge.kind] > MAX_TRIES.get(challenge.kind, 2):
            done.add(challenge.kind)
            continue
        solver = SOLVERS.get(challenge.kind) or SOLVERS["generic"]
        ctx.note(f"{challenge.kind}: {challenge.state} in frame {challenge.frame}")
        try:
            challenge = ctx.in_view(challenge.kind) or challenge
            if challenge.state == "checkbox" and challenge.box is None and challenge.kind != "turnstile":
                ctx.wait(3)                                    # it may only be drawing its box still
                ctx.rescan()
                challenge = ctx.in_view(challenge.kind) or challenge
            if challenge.state == "checkbox" and challenge.box is None and challenge.kind != "turnstile":
                outcome = Outcome(challenge.kind, "hidden", "waited", "its box is in a part of the page that is closed")
            else:
                outcome = solver(ctx, challenge)
        except BrowserError as error:
            if error.page_closed:
                return _page_closed(ctx, started, first, error)
            if error.covered:
                return _covered(ctx, started, first, error)
            outcome = Outcome(challenge.kind, "unsolved", "error", f"browser: {error}")
        except Exception as error:  # a solver bug must not hide what the others did
            outcome = Outcome(challenge.kind, "unsolved", "error", f"{type(error).__name__}: {error}")
        attempts.append(outcome)
        ctx.note(f"{challenge.kind}: {outcome.status} {outcome.method} {outcome.detail}".strip())
        if outcome.status in ("filled", "score", "hidden", "refused"):
            done.add(challenge.kind)
        try:
            ctx.rescan()
        except BrowserError as error:
            if error.page_closed:
                return _page_closed(ctx, started, first, error)
            ctx.note(f"rescan failed: {error}")
            break

    def ended(challenge: Challenge) -> str:
        """How the last attempt at this check ended ("hidden", "refused"...)."""
        return next((a.status for a in reversed(attempts) if a.kind == challenge.kind), "")

    left = [c for c in ctx.challenges if not c.solved and c.state != "score" and ended(c) != "filled"]
    if not first:
        status = "no_captcha"
    elif any(c.state == "blocked" for c in left):
        status = "blocked"
    elif left and all(ended(c) == "hidden" for c in left):
        status = "not_shown"
    elif any(ended(c) == "refused" for c in left):
        status = "refused"
    elif left:
        status = "unsolved"
    elif all(c["state"] == "score" for c in first) and not attempts:
        status = "score_only"
    else:
        status = "solved"
    return Report(status=status, url=str(ctx.scan.get("url", "")), seconds=round(time.monotonic() - started, 1),
                  found=first, left=summary(left), attempts=[asdict(a) for a in attempts],
                  next=_next_step(status, left, attempts), evidence=str(ctx.evidence), notes=ctx.notes[-40:])


def region_of(ctx: Context, challenge: Challenge) -> Box | None:
    """Where the challenge is on screen: its frame or widget box, else the whole viewport."""
    if challenge.box:
        return challenge.box
    if ctx.scan.get("frames"):
        width, height = viewport_size(ctx.scan)
        return Box(0, 0, width, height)
    return None
