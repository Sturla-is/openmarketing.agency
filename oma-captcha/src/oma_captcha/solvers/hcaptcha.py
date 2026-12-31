"""hCaptcha: tick the box (often enough in a trusted browser), then each round of its puzzle. Picture grids
("click each image containing a bicycle") are classified tile by tile; area-select, drag-and-drop and multiple-choice
rounds go to the vision loop, as hcaptcha-challenger's multimodal agent does them."""

from __future__ import annotations

from functools import partial

from ..browser import Box
from ..detect import Challenge
from ..engine import Context, Outcome
from . import grid, visual

CHECKBOX = "#checkbox"
TASK = ".task-image, .task-grid .task, .challenge-view .task"
SUBMIT = ".button-submit"


def _tiles(ctx: Context, frame) -> list[tuple[int, Box]]:
    """The puzzle's tiles, each with its number among what TASK finds. That is a tile and the picture inside it: taken for
    two, a tile is clicked twice, and the second click takes the first one back."""
    tiles: list[tuple[int, Box]] = []
    for index, item in enumerate(ctx.browser.locate(ctx.tab, frame, TASK)):
        box = Box.of(item.get("box"))
        if box is None or not item.get("visible", True):
            continue
        x, y = box.center
        if not any(tile.x <= x <= tile.x + tile.width and tile.y <= y <= tile.y + tile.height for _, tile in tiles):
            tiles.append((index, box))
    return tiles


def _above(puzzle: Box | None, tiles: list[Box]) -> Box | None:
    """The top of the puzzle: its instruction and, when it asks for "the same as the example", that picture."""
    height = min(tile.y for tile in tiles) - puzzle.y if puzzle else 0
    return Box(puzzle.x, puzzle.y, puzzle.width, height) if puzzle and height > 20 else None


def solve(ctx: Context, challenge: Challenge) -> Outcome:
    if challenge.state == "checkbox":
        ctx.browser.click_in(ctx.tab, challenge.frames["checkbox"], CHECKBOX)
        if ctx.wait_until_solved("hcaptcha", 5):
            return Outcome("hcaptcha", "solved", "checkbox")
    played = 0
    for round_number in range(1, 9):
        if ctx.remaining() < 10:
            break
        ctx.rescan()
        current = ctx.find("hcaptcha")
        if current is None or current.solved:
            return Outcome("hcaptcha", "solved", "pictures", rounds=round_number - 1)
        if current.state != "open":
            ctx.wait(2)
            continue
        played += 1
        frame = current.frames["challenge"]
        facts = ctx.facts(frame).get("hcaptcha", {})
        prompt = facts.get("prompt") or ""
        tiles = _tiles(ctx, frame) if facts.get("tasks", 0) >= 4 else []
        if tiles and ctx.vision is not None:
            target = grid.target_of(prompt)
            boxes = [box for _, box in tiles]
            picks = grid.classify_tiles(ctx, target, boxes, f"hcaptcha-r{round_number}", _above(current.box, boxes))
            ctx.note(f"hcaptcha: '{target}', {len(tiles)} tiles, picked {[p + 1 for p in picks]}")
            for pick in picks:
                ctx.browser.click_in(ctx.tab, frame, TASK, tiles[pick][0])
                ctx.wait(0.3)
            ctx.wait(0.5)
            ctx.browser.click_in(ctx.tab, frame, SUBMIT)
        else:
            outcome = visual.visual(ctx, current, rounds=1, send=partial(ctx.browser.click_in, ctx.tab, frame, SUBMIT),
                                    instruction=f"It is an hCaptcha round. Its instruction reads: {prompt!r}. Its button is "
                                                "pressed for you, so every point you name counts as an answer.")
            if outcome.status == "solved":
                return Outcome("hcaptcha", "solved", "vision", rounds=round_number)
            ctx.note(f"hcaptcha round {round_number}: {prompt!r}, {outcome.detail}")
            if ctx.vision is None or "no action" in outcome.detail or "no usable" in outcome.detail:
                return Outcome("hcaptcha", "unsolved", "vision", outcome.detail, rounds=round_number)
        ctx.wait(2.5)
    ctx.rescan()
    current = ctx.find("hcaptcha")
    if current is None or current.solved:
        return Outcome("hcaptcha", "solved", "pictures", rounds=played)
    if not played:
        return Outcome("hcaptcha", "unsolved", "checkbox", "ticked, and hCaptcha neither passed it nor opened a puzzle")
    ended = "out of time after" if ctx.remaining() < 10 else "not accepted in"
    return Outcome("hcaptcha", "unsolved", "pictures", f"{ended} {played} rounds", rounds=played)
