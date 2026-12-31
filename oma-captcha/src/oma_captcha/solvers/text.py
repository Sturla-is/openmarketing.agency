"""Classic text CAPTCHAs: a distorted-text image next to an input. Read offline with ddddocr and by the vision model,
which settle it between them. The answer is typed in; the form's own submit checks it."""

from __future__ import annotations

import re

from .. import imaging, readers
from ..browser import Box
from ..detect import Challenge
from ..engine import Context, Outcome

# A sum to work out instead of a code to copy: "8 + 3 =". Codes hold a dash, a slash or an x too, so with those it is a sum
# only when "=" or "?" follows.
_SUM = re.compile(r"(\d{1,3})\s*([-+−–×xX*÷/:])\s*(\d{1,3})\s*([=?\s]*)")


def _letters(reading: str) -> str:
    return "".join(ch for ch in reading if ch.isalnum())


def _result(reading: str) -> str:
    """What the sum in a reading comes to, or "" when it is no sum."""
    found = _SUM.fullmatch(reading.strip())
    if not found or not (found[2] in "+×*÷" or found[4].strip()):
        return ""
    left, sign, right = int(found[1]), found[2], int(found[3])
    if sign == "+":
        return str(left + right)
    if sign in "-−–":
        return str(left - right)
    if sign in "×xX*":
        return str(left * right)
    return str(left // right) if right and left % right == 0 else ""


def _read(ctx: Context, png: bytes) -> str:
    """What to type for the picture. The offline reader drops or swaps a letter now and then and loses the letter case;
    the vision model keeps the case and is wrong less often, but not never. When they differ, its second look decides."""
    try:
        offline = readers.read_text(png)
    except Exception as error:   # the OCR model failing to load is not a reason to skip the vision reading
        ctx.note(f"ocr failed: {error}")
        offline = ""
    looks: list[str] = []
    while ctx.vision is not None and len(looks) < 2:
        try:
            looks.append(ctx.vision.read_text(png))
        except Exception as error:   # the offline reading still stands
            ctx.note(f"vision failed: {error}")
            break
        letters = _letters(looks[-1])
        same = [reading for reading in (offline, *looks) if _letters(reading).lower() == letters.lower()]
        if letters and len(same) > 1:
            return next(filter(None, map(_result, same)), letters)
    if looks:
        ctx.note(f"text: no two readings agree (offline {len(_letters(offline))} characters, "
                 f"vision {' and '.join(str(len(_letters(look))) for look in looks)})")
    answers = [_result(reading) or _letters(reading) for reading in (offline, *looks)]
    return answers[0] if _result(offline) or 3 <= len(answers[0]) <= 10 else next(filter(None, answers[1:]), answers[0])


def solve(ctx: Context, challenge: Challenge) -> Outcome:
    image_box = Box.of((challenge.facts.get("image") or {}).get("box"))
    input_box = Box.of((challenge.facts.get("input") or {}).get("box"))
    if image_box is None or input_box is None:
        return Outcome("text", "unsolved", "ocr", "no image and answer field side by side")
    screen, scale = ctx.screen()
    picture = imaging.crop(screen, image_box, scale)
    ctx.save("text", picture)
    answer = _read(ctx, imaging.to_png(picture))
    if not answer:
        return Outcome("text", "unsolved", "ocr", "nothing readable in the image")
    ctx.press(challenge.frame, input_box)
    ctx.browser.press(ctx.tab, "Control+a")
    ctx.browser.type_keys(ctx.tab, answer, delay=110)
    return Outcome("text", "filled", "ocr", f"typed {len(answer)} characters")


def mtcaptcha(ctx: Context, challenge: Challenge) -> Outcome:
    """MTCaptcha: distorted text inside its own frame. It checks the answer as it is typed and fills its own token when
    right; a wrong answer brings a new picture, so read and type again."""
    for attempt in range(1, 4):
        current = ctx.find("mtcaptcha") or challenge
        if current.solved:
            return Outcome("mtcaptcha", "solved", "ocr", rounds=attempt - 1)
        if not current.facts.get("image"):
            return Outcome("mtcaptcha", "unsolved", "ocr", "its picture and answer field were not found")
        typed = solve(ctx, current)
        ctx.note(f"mtcaptcha round {attempt}: {typed.detail}")
        if typed.status != "filled":
            return Outcome("mtcaptcha", "unsolved", "ocr", typed.detail, rounds=attempt)
        ctx.browser.press(ctx.tab, "Enter")
        if ctx.wait_until_solved("mtcaptcha", 6):
            return Outcome("mtcaptcha", "solved", "ocr", rounds=attempt)
        ctx.rescan()
    return Outcome("mtcaptcha", "unsolved", "ocr", "three readings were refused", rounds=3)
