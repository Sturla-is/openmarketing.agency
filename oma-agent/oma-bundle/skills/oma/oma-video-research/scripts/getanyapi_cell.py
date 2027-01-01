# Runs in Composio's workbench, not here: `video_research.py cell` prints it with its WANT line on top.
# It searches TikTok and Instagram Reels through GetAnyAPI, reads the other videos of the creators behind the hits, and
# prints one link to all of it, so that the long lists never pass through the chat. run_composio_tool and
# upload_local_file are the workbench's own.
from concurrent.futures import ThreadPoolExecutor
import io
import json
import sys
from threading import Condition
import time
import uuid

CAP = 0.004  # the most one read may cost, in dollars. The usual price is 0.00025 for TikTok and 0.002 for a Reels search
UNSURE = 0.0005  # counted for a read that failed without a price
STOP = time.time() + WANT["seconds"]  # the workbench ends a cell that runs too long, and then everything is lost
spent, held, calls, failed, lock = [0.0], [0.0], [0], [], Condition()


NUMBERS = {"views", "likes", "comments", "authorFollowers", "createdUtc", "durationSeconds"}
TEXTS = {"id", "shortcode", "url", "caption", "author", "authorHandle", "username", "videoUrl"}


def part(data, name):
    value = data.get(name) if isinstance(data, dict) else None
    return value if isinstance(value, dict) else {}


def number(value):
    if isinstance(value, str) and value.isascii() and value.isdigit():
        value = int(value)
    return value if isinstance(value, (int, float)) and not isinstance(value, bool) and abs(value) < 1e11 else None


def words_of(value):
    return value if isinstance(value, str) else str(value) if isinstance(value, int) and not isinstance(value, bool) else None


def tidy(row):
    """The row with every number a number and every text a text. What has another form becomes None: it isn't guessed,
    and it must not end the run, which would lose everything that was paid for."""
    return {key: number(value) if key in NUMBERS else words_of(value) if key in TEXTS else value for key, value in row.items()}


def read(tool, **asked):
    """The rows of one read. A second try has the same key, so it is never paid twice. Only when Composio threw the
    answer away for its form (one of several sources leaves a field out) does a new key ask for a new one."""
    def fits():
        return spent[0] + held[0] + CAP <= WANT["budget"] + 1e-9

    with lock:
        lock.wait_for(lambda: fits() or not held[0], timeout=max(STOP - time.time(), 0))  # others still hold back more than they pay
        if not fits() or time.time() > STOP:
            failed.append(f"{tool} {list(asked.values())[0]}: not asked, the {'time' if time.time() > STOP else 'budget'} was used up")
            return None
        held[0] += CAP  # until the real price is known
        calls[0] += 1
    key, error, answer, lost = uuid.uuid4().hex, None, None, 0
    for wait in (2, 0):
        try:
            answer, error = run_composio_tool("GETANYAPI_" + tool, {**asked, "max_cost_usd": str(CAP), "idempotency_key": key})
        except Exception as problem:
            answer, error = None, repr(problem)
        if answer and not error:
            break
        if "validation error" in str(error):
            key, lost = uuid.uuid4().hex, lost + 1
        time.sleep(wait)
    try:
        paid = float(part(answer, "instant_charge").get("amount") or 0)
    except (TypeError, ValueError):
        paid = UNSURE
    if (error or not isinstance(answer, dict)) and not paid and "validation error" not in str(error):
        lost += 1  # it may have been charged all the same
    with lock:
        held[0] = max(round(held[0] - CAP, 6), 0.0)
        spent[0] += paid + lost * UNSURE
        lock.notify_all()
        data = part(part(answer, "data"), "output").get("data")
        if error or not isinstance(data, dict):
            failed.append(f"{tool} {list(asked.values())[0]}: {' '.join(str(error or 'no data').split())[:110]}")
            return None
    rows = data.get("videos") or data.get("reels")
    return [tidy(row) for row in rows if isinstance(row, dict)] if isinstance(rows, list) else []


def open_link(row):
    """The clip's link, unless it only works inside TikTok's own page."""
    link = row.get("videoUrl") or ""
    return None if ".tiktok.com/" in link else link or None


def id_of(platform, row):
    """What find.json calls the video: a Reel has a number too, but its link and our lists use the short code."""
    return str((row.get("id") if platform == "tiktok" else row.get("shortcode")) or "")


def tiktok(words, order):
    return "tiktok", words, read("TIKTOK_SEARCH_KEYWORD", query=words, sort_by=order, date_posted=WANT["window"])


def reels(words):
    return "instagram", words, read("INSTAGRAM_REELS_SEARCH", query=words)


def main():
    found, seen, accounts, watched = {}, 0, {}, []
    tools = {"tiktok": "TIKTOK_PROFILE_VIDEOS", "instagram": "INSTAGRAM_USER_REELS"}
    with ThreadPoolExecutor(32) as pool:
        # The competitors come first, so that the searches can't use up their part of the budget.
        rivals = [tuple(one) for one in WANT["competitors"]]
        for (platform, name), rows in zip(rivals, pool.map(lambda n: read(tools[n[0]], handle=n[1]), rivals)):
            if rows is None:
                continue
            watched.append(f"{platform}:{name.lower()}")
            accounts[f"{platform}:{name.lower()}"] = [[id_of(platform, r), r.get("views"), r.get("createdUtc"), bool(r.get("isPinned"))] for r in rows]
            for r in rows:
                video = id_of(platform, r)
                if video:
                    found[platform, video] = {
                        "platform": platform, "id": video, "url": r.get("url"), "creator": name, "views": r.get("views"), "likes": r.get("likes"),
                        "comments": r.get("comments"), "posted": r.get("createdUtc"), "text": (r.get("caption") or "")[:400],
                        "seconds": r.get("durationSeconds"), "followers": r.get("authorFollowers"), "paid": r.get("paidPartnership"),
                        "clip": open_link(r), "found_by": [], "competitor": True}
        jobs = [pool.submit(tiktok, words, order) for words in WANT["search"] for order in ("most-liked", "relevance")]
        jobs += [pool.submit(reels, words) for words in WANT["search"]]
        for platform, words, rows in (job.result() for job in jobs):
            for row in rows or []:
                name = row.get("author") or row.get("authorHandle") or row.get("username")
                video = id_of(platform, row)
                if not (name and video):
                    continue
                item = found.setdefault((platform, video), {
                    "platform": platform, "id": video, "url": row.get("url"), "creator": name, "views": row.get("views"),
                    "likes": row.get("likes"), "comments": row.get("comments"), "posted": row.get("createdUtc"), "text": (row.get("caption") or "")[:400],
                    "seconds": row.get("durationSeconds"), "followers": row.get("authorFollowers"), "paid": row.get("paidPartnership"),
                    "clip": open_link(row), "found_by": []})
                item["clip"] = item["clip"] or open_link(row)
                item["found_by"] += [words] * (words not in item["found_by"])
        since = time.time() - WANT["days"] * 86400
        good = [v for v in found.values() if v["views"] is not None and v["views"] >= WANT["min_views"] and (v["posted"] or 0) >= since]
        good.sort(key=lambda v: (-len(v["found_by"]), -v["views"]))  # what several searches found is about the subject
        names = [n for n in dict.fromkeys((v["platform"], v["creator"]) for v in good) if f"{n[0]}:{n[1].lower()}" not in accounts]
        names = [n for n in names if n[0] == "tiktok"][:WANT["accounts"]] + [n for n in names if n[0] == "instagram"][:WANT["accounts"] // 2]
        for (platform, name), rows in zip(names, pool.map(lambda n: read(tools[n[0]], handle=n[1]), names)):
            if rows is not None:
                for r in rows:
                    known = found.get((platform, id_of(platform, r)))
                    if known:
                        known["clip"] = known["clip"] or open_link(r)
                accounts[f"{platform}:{name.lower()}"] = [
                    [id_of(platform, r), r.get("views"), r.get("createdUtc"), bool(r.get("isPinned"))]
                    for r in rows]
    return {"search": WANT["search"], "videos": list(found.values()), "accounts": accounts, "competitors": watched, "failed": failed,
            "calls": calls[0], "cost_usd": round(spent[0], 5)}


shown, sys.stdout = sys.stdout, io.StringIO()  # the workbench prints a long preview of every answer
try:
    result = main()
    with open(WANT["file"], "w") as out:
        json.dump(result, out)
    try:
        up, error = upload_local_file(WANT["file"])
    except Exception as problem:  # what was spent, and where the file is, must still be told
        up, error = None, f"not uploaded, it is in {WANT['file']}: {problem!r}"
finally:
    sys.stdout = shown
print(f"READS {len(result['videos'])} videos, {len(result['accounts'])} creators, {result['calls']} reads, cost ${result['cost_usd']:.4f}, {len(failed)} failed")
for line in failed[:5]:
    print("  failed:", line)
print("LINK", (up or {}).get("s3_url"), error or "")
