"""What a listings campaign keeps about its own progress: the last empty search for new directories, and whether any
work is left.

The team lead saves shortlist.py's answer after each review. Once it says ``rest`` (nothing to pick, draft, submit,
correct or search for), the twice-a-day reviews have nothing to do, so the scheduler lets them rest and runs one a week
(``resting``, read by cron/scheduler_oma.py before a fire reaches a model). The campaign's schedule is never changed, and
the reviews go on as scheduled as soon as something new could be listed: the owner changes the badge choice or the badge
limit, GitHub gets connected, OMA's catalog or the added directories change, or a month passed since the last search.
The Console shows the same state on the campaign's Overview (``progress``).
"""

from __future__ import annotations

from datetime import UTC, date, datetime, timedelta
import hashlib
import json
from pathlib import Path
import re

from tools.skill_usage import skill_file_lock
from utils import atomic_write_text

from .directory_catalog import added_directories, load_catalog
from .source import _member, read_mapping

DESK = "directory-desk.json"
PLAY = "directory-listings"
REVIEW_EVERY = timedelta(days=7)
# shortlist.py asks for a new search this long after one that found nothing (its REFILL_AGAIN_DAYS).
SEARCH_EVERY = timedelta(days=30)
# What goes well with a finished listings campaign (the play's `pairs_with`), best first.
NEXT_PLAYS = ("seo-blog-engine", "product-hunt-launch")


def is_listings_campaign(config: dict) -> bool:
    return PLAY in (config.get("play"), re.sub(r"-\d+$", "", str(config.get("id") or "")))


def _read(directory: Path) -> dict:
    try:
        saved = json.loads(_member(directory, DESK).read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}  # without a readable record the reviews simply run as scheduled
    return saved if isinstance(saved, dict) else {}


def _update(directory: Path, change) -> dict:
    with skill_file_lock(_member(directory, f".{DESK}.lock")):
        saved = change(_read(directory))
        atomic_write_text(_member(directory, DESK), json.dumps(saved, indent=2, sort_keys=True) + "\n")
    return saved


def _could_list(config: dict) -> dict:
    """What decides which directories are left. Another value than at the last save means there may be work again."""
    from .publications import badge_limit, badge_route

    ids = sorted({entry["id"] for entry in load_catalog()["directories"]} | set(added_directories()))
    return {"badges": badge_route(config), "badge_limit": badge_limit(config),
            "directories": hashlib.sha256("\n".join(ids).encode()).hexdigest()[:16]}


def refill_empty_on(directory: Path) -> str | None:
    """The day of the last search that found no new directory, or None."""
    day = _read(directory).get("refill_empty_on")
    try:
        return date.fromisoformat(day).isoformat()
    except (TypeError, ValueError):
        return None


def save_empty_refill(home: Path, campaign_id: str, *, today: date | None = None) -> dict:
    from .publications import _campaign

    directory, _config = _campaign(home, campaign_id)
    day = (today or datetime.now(UTC).date()).isoformat()
    _update(directory, lambda saved: {**saved, "refill_empty_on": day})
    return {"refill_empty_on": day}


def save_shortlist(home: Path, campaign_id: str, shortlist: object, *, now: datetime | None = None) -> dict:
    """Keep whether shortlist.py found any work left."""
    from .publications import _campaign

    if (not isinstance(shortlist, dict) or type(shortlist.get("rest")) is not bool
            or type(shortlist.get("done")) is not bool or type(shortlist.get("badge_left")) is not int):
        raise ValueError("Give shortlist.py's own output.")
    directory, config = _campaign(home, campaign_id)
    state = "working" if not shortlist["rest"] else "done" if shortlist["done"] else "waiting"
    at = (now or datetime.now(UTC)).astimezone(UTC).isoformat(timespec="seconds")

    def change(saved: dict) -> dict:
        since = saved.get("since") if saved.get("state") == state else at
        return {**saved, "state": state, "since": since or at, "saved_at": at, "badges_waiting": shortlist["badge_left"],
                "could_list": _could_list(config)}

    _update(directory, change)
    return {"state": state, "next_review": "in a week, or as soon as something new can be listed"
            if state != "working" else "as scheduled"}


def _at_rest(directory: Path, config: dict, now: datetime) -> dict | None:
    """The saved record while it says that nothing is left and nothing changed since, else None."""
    saved = _read(directory)
    if saved.get("state") not in ("waiting", "done") or saved.get("could_list") != _could_list(config):
        return None
    searched = refill_empty_on(directory)
    if searched is None or now.date() - date.fromisoformat(searched) >= SEARCH_EVERY:
        return None
    return saved


def resting(directory: Path, now: datetime | None = None) -> bool:
    """Whether the campaign's scheduled review has nothing to do: nothing is left, and a review looked within the week.

    The week counts from the last saved answer, so a review that failed before it saved one is tried at the next fire."""
    now = now or datetime.now(UTC)
    try:
        config = read_mapping(_member(directory, "config.yaml"))
        saved = _at_rest(directory, config, now) if is_listings_campaign(config) else None
        return saved is not None and timedelta(0) <= now - datetime.fromisoformat(saved["saved_at"]) < REVIEW_EVERY
    except (KeyError, OSError, TypeError, ValueError):
        return False


def _next_plays(home: Path) -> list[str]:
    """The plays that go well after this one and that no campaign of the workspace runs yet."""
    campaigns, used = home / "oma" / "campaigns", set()
    for directory in campaigns.iterdir() if campaigns.is_dir() else []:
        try:
            used.add(read_mapping(_member(directory, "config.yaml")).get("play"))
        except (OSError, ValueError):
            continue
    return [play for play in NEXT_PLAYS if play not in used]


def progress(home: Path, campaign_id: str, *, now: datetime | None = None) -> dict | None:
    """For the Console: that every directory is done, and what came of them. None while there is work left."""
    from .directory_existing import load
    from .launches import campaign_listings
    from .publications import _campaign

    directory, config = _campaign(home, campaign_id)
    if not is_listings_campaign(config):
        return None
    saved = _at_rest(directory, config, now or datetime.now(UTC))
    if saved is None:
        return None
    stages: dict[str, str] = {item["directory"]: item["stage"] for item in campaign_listings(home, campaign_id)}
    count = list(stages.values()).count
    skipped = {key for key, entry in load(home, campaign_id).items() if entry.get("skipped") and not entry.get("listed")}
    return {"state": saved["state"], "since": str(saved.get("since") or saved["saved_at"]),
            "live": count("live"), "inReview": count("submitted") + count("in_review"),
            "already": count("already_listed"), "you": count("parked"),
            "skipped": len(skipped | {key for key, stage in stages.items() if stage in ("skipped", "failed")}),
            "badgesWaiting": saved["badges_waiting"] if type(saved.get("badges_waiting")) is int else 0,
            "nextPlays": _next_plays(home)}
