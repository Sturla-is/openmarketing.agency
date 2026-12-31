"""Google reCAPTCHA v2 (checkbox, and the invisible badge once it opens a puzzle).

Tick the box (a trusted browser often passes there), then the picture grid, tile by tile with the vision model. "Try
again later" means Google stopped serving this browser puzzles for a while: report it, a later run passes."""

from __future__ import annotations

from ..browser import BrowserError
from ..detect import Challenge
from ..engine import Context, Outcome
from ..vision import VisionError
from . import grid

ANCHOR = "#recaptcha-anchor"
IMAGE_BUTTON = "#recaptcha-image-button"
VERIFY = "#recaptcha-verify-button"
TILE = ".rc-imageselect-tile"


def _bframe(ctx: Context) -> tuple[Challenge | None, dict]:
    challenge = ctx.find("recaptcha")
    if challenge is None or "bframe" not in challenge.frames:
        return challenge, {}
    return challenge, ctx.facts(challenge.frames["bframe"]).get("recaptcha", {})


def _solve_pictures(ctx: Context, frame: int, facts: dict) -> str:
    if ctx.vision is None:
        return "no model to read the pictures"
    instruction = facts.get("desc") or ""
    target = grid.target_of(instruction)
    dynamic = "none left" in instruction.lower()
    tiles = grid.tile_boxes(ctx.browser.locate(ctx.tab, frame, TILE))
    if not tiles:
        return "no tiles found"
    try:
        if len(tiles) == 16:
            picks = grid.classify_cells(ctx, target, tiles, "recaptcha-cells")
        else:
            picks = grid.classify_tiles(ctx, target, tiles, "recaptcha-tiles")
    except VisionError as error:
        return f"the model could not read the pictures: {error}"
    ctx.note(f"recaptcha pictures: '{target}', {len(tiles)} tiles, picked {[p + 1 for p in picks]}")
    for index in picks:
        ctx.browser.click_in(ctx.tab, frame, TILE, index)
        ctx.wait(0.35)
    # "Click verify once there are none left": each picked tile fades into a new picture; check those again.
    rounds = 0
    while dynamic and picks and rounds < 6 and ctx.remaining() > 20:
        rounds += 1
        ctx.wait(4.5)
        fresh = grid.tile_boxes(ctx.browser.locate(ctx.tab, frame, TILE))
        if len(fresh) != len(tiles):
            break
        again = grid.classify_tiles(ctx, target, [fresh[i] for i in picks], f"recaptcha-new{rounds}")
        picks = [picks[i] for i in again]
        for index in picks:
            ctx.browser.click_in(ctx.tab, frame, TILE, index)
            ctx.wait(0.35)
    ctx.wait(0.6)
    ctx.browser.click_in(ctx.tab, frame, VERIFY)
    return ""


def _reset(ctx: Context) -> bool:
    """A fresh widget (after "try again later"): the page's own grecaptcha.reset()."""
    try:
        done = ctx.browser.evaluate(ctx.tab, "(() => { try { if (window.grecaptcha && grecaptcha.reset) "
                                             "{ grecaptcha.reset(); return true; } } catch (e) {} return false; })()")
    except BrowserError:
        done = False
    ctx.wait(2)
    ctx.rescan()
    return bool(done)


def solve(ctx: Context, challenge: Challenge) -> Outcome:
    if challenge.state == "checkbox":
        ctx.browser.click_in(ctx.tab, challenge.frames["anchor"], ANCHOR)
        ctx.wait(2.5)
        if ctx.wait_until_solved("recaptcha", 4):
            return Outcome("recaptcha", "solved", "checkbox")
    method, resets, ticks, played = "checkbox", 0, 0, 0
    for round_number in range(1, 13):
        if ctx.remaining() < 10:
            break
        current, facts = _bframe(ctx)
        if current is None or current.solved:
            return Outcome("recaptcha", "solved", method, rounds=round_number - 1)
        ctx.note(f"recaptcha round {round_number}: {current.state}, "
                 f"pictures={bool(facts.get('image'))} error={facts.get('error') or '-'}")
        if current.state == "checkbox":                  # the puzzle closed or expired: tick again
            ticks += 1
            if ticks > 3:
                return Outcome("recaptcha", "unsolved", "checkbox", "ticked, and Google neither passed it nor opened a puzzle",
                               rounds=round_number)
            ctx.browser.click_in(ctx.tab, current.frames["anchor"], ANCHOR)
            ctx.wait(2.5)
            ctx.rescan()
            continue
        if current.state != "open":
            ctx.wait(2)
            ctx.rescan()
            continue
        frame = current.frames["bframe"]
        method = "pictures"
        if facts.get("rateLimited"):
            if ctx.vision is None or resets >= 2:
                return Outcome("recaptcha", "unsolved", method, "Google says try again later: it stopped serving this "
                               "browser puzzles for now", rounds=round_number)
            resets += 1
            ctx.note("recaptcha: try again later; a fresh widget")
            _reset(ctx)
            continue
        if facts.get("audio") and not facts.get("image"):   # the widget opened on its audio puzzle
            ctx.browser.click_in(ctx.tab, frame, IMAGE_BUTTON)
            ctx.wait(2)
            ctx.rescan()
            _, facts = _bframe(ctx)
        problem = _solve_pictures(ctx, frame, facts)
        if problem:
            ctx.note(f"recaptcha pictures: {problem}")
            return Outcome("recaptcha", "unsolved", method, problem, rounds=round_number)
        played += 1
        ctx.wait(3)
        if ctx.solved_now("recaptcha"):
            return Outcome("recaptcha", "solved", method, rounds=round_number)
        if played >= 7:
            break
    return Outcome("recaptcha", "unsolved", method, f"not accepted in {played} picture rounds" if played else "no puzzle opened in time",
                   rounds=played)
