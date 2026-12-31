"""Any picture puzzle without a dedicated solver (Arkose/FunCaptcha games, AWS WAF, Yandex, Tencent, DataDome and
other sliders, Lemin, Procaptcha, unknown widgets), and the fallback for the hosted ones: show the model the
puzzle, carry out the pointer actions it names, check, repeat. Drags use a hand-like path."""

from __future__ import annotations

from collections.abc import Callable

from .. import imaging
from ..browser import Box, BrowserError
from ..detect import Challenge
from ..engine import Context, Outcome, region_of
from ..readers import drag_path

INSTRUCTIONS = {
    "arkose": "It is an Arkose/FunCaptcha game (for example: rotate the animal upright, pick the matching image, "
              "use the arrows): use the arrows or click the right picture.",
    "awswaf": "It is an AWS WAF check: pick the matching images, then confirm.",
    "datadome": "It is a DataDome check, usually a slider: drag the piece into the gap it fits.",
    "tencent": "It is a Tencent check, usually a slider: drag the piece into the gap it fits.",
    "yandex": "It is a Yandex SmartCaptcha: click the shapes in the order shown, or as the instruction says.",
    "slider": "It is a slider: drag the handle (to the end, or until the piece fits the gap).",
    "geetest": "It is a GeeTest check: click the icons or words in the order shown, or drag the piece into its gap.",
    "lemin": "It is a Lemin cropped puzzle: drag the piece where it fits.",
    "procaptcha": "It is a Procaptcha image check: pick the matching images, then submit.",
}


def to_viewport(region: Box, point) -> tuple[float, float]:
    x, y = float(point[0]), float(point[1])
    return region.x + region.width * min(max(x, 0), 1000) / 1000, region.y + region.height * min(max(y, 0), 1000) / 1000


def act(ctx: Context, region: Box, plan: dict, send: Callable[[], object] | None = None) -> int:
    """Carry out the model's plan. `send` presses the puzzle's own button where that is known: the model can take a tick
    drawn in the picture for it, and a click there is one more answer."""
    done = 0
    for action in plan.get("actions") or []:
        if not isinstance(action, dict):
            continue
        if isinstance(action.get("click"), (list, tuple)) and len(action["click"]) == 2:
            ctx.human_click(*to_viewport(region, action["click"]))
            ctx.wait(0.4)
        elif isinstance(action.get("drag"), (list, tuple)) and len(action["drag"]) == 2:
            start, end = (to_viewport(region, point) for point in action["drag"])
            ctx.browser.mouse(ctx.tab, drag_path(start, end))
            ctx.wait(0.6)
        elif isinstance(action.get("type"), str) and action["type"].strip():
            ctx.browser.type_keys(ctx.tab, action["type"].strip())
        else:
            continue
        done += 1
    submit = plan.get("submit")
    named = isinstance(submit, (list, tuple)) and len(submit) == 2
    if named or send and done:
        ctx.wait(0.5)
        if send:
            send()
        else:
            ctx.human_click(*to_viewport(region, submit))
        done += 1
    return done


def visual(ctx: Context, challenge: Challenge, *, rounds: int = 6, instruction: str = "",
           send: Callable[[], object] | None = None) -> Outcome:
    if ctx.vision is None:
        return Outcome(challenge.kind, "unsolved", "vision", "no model is configured to read the puzzle")
    hint = instruction or INSTRUCTIONS.get(challenge.kind, "")
    for round_number in range(1, rounds + 1):
        if ctx.remaining() < 20:
            return Outcome(challenge.kind, "unsolved", "vision", "out of time", rounds=round_number - 1)
        current = ctx.find(challenge.kind) or challenge
        if current.solved:
            return Outcome(challenge.kind, "solved", "vision", rounds=round_number - 1)
        region = region_of(ctx, current)
        if region is None:
            return Outcome(challenge.kind, "unsolved", "vision", "the puzzle is not on screen")
        screen, scale = ctx.screen()
        picture = imaging.crop(screen, region, scale)
        ctx.save(f"{challenge.kind}-r{round_number}", picture)
        try:
            plan = ctx.vision.plan(hint, imaging.to_png(imaging.ruler(picture)))
        except Exception as error:
            return Outcome(challenge.kind, "unsolved", "vision", f"model: {error}", rounds=round_number)
        if not plan:
            return Outcome(challenge.kind, "unsolved", "vision", "the model gave no usable answer", rounds=round_number)
        if plan.get("done"):
            ctx.rescan()
            current = ctx.find(challenge.kind)
            if current is None or current.solved:
                return Outcome(challenge.kind, "solved", "vision", rounds=round_number)
        try:
            acted = act(ctx, region, plan, send)
        except BrowserError as error:
            return Outcome(challenge.kind, "unsolved", "vision", f"browser: {error}", rounds=round_number)
        if not acted:
            return Outcome(challenge.kind, "unsolved", "vision", "the model named no action", rounds=round_number)
        ctx.wait(2.5)
        ctx.rescan()
        current = ctx.find(challenge.kind)
        if current is None or current.solved:
            return Outcome(challenge.kind, "solved", "vision", rounds=round_number)
    return Outcome(challenge.kind, "unsolved", "vision", f"still there after {rounds} rounds", rounds=rounds)
