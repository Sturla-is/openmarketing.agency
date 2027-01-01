# The one rule for "did far better than usual". post_research.py loads this file, and `cell` prints it on top of
# getanyapi_cell.py, so the workbench pays for the same posts that `find` keeps.
from statistics import median

OTHERS = 8  # fewer other posts than this say nothing about what is usual for an account
FRESH = 2  # days in which a TikTok still collects its views, so it says little about what is usual
NEWEST = 20  # the newest posts of an account that say what is usual there
# The fewest likes and comments (Instagram) or views (TikTok) that can count, so that 3 against 1 never does:
# (anyone, a competitor). A competitor is often small, and only its own usual numbers matter.
FLOORS = {"instagram": (100, 30), "tiktok": (5000, 1000)}


def floor(platform, competitor):
    return FLOORS[platform][bool(competitor)]


def judge(platform, post, value, rows, now):
    """(what is usual, how many times the post has that, compared with how many). The first two are None without
    enough other posts. *rows*: [id, likes and comments or views, posted, pinned, is a still post, likes hidden].
    On Instagram a still post is compared with still posts only; where the kind is unknown it stays in."""
    others = {row[0]: row for row in rows if row[0] != post and row[1] is not None and row[2] and not row[3]
              and not (platform == "instagram" and row[4] is False)}
    pool = list(others.values())
    if platform == "tiktok":
        settled = [row for row in pool if now - row[2] >= FRESH * 86400]
        pool = settled if len(settled) >= OTHERS else pool
    pool = sorted(pool, key=lambda row: -row[2])[:NEWEST]
    if len(pool) < OTHERS:
        return None, None, len(pool)
    usual = median(row[1] for row in pool)
    return usual, round(value / max(usual, 1), 1), len(pool)
