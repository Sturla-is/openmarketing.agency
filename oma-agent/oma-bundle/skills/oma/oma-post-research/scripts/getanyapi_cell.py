# Runs in Composio's workbench, not here: `post_research.py cell` prints it with its WANT line and rule.py on top.
# Through GetAnyAPI it searches TikTok photo posts by words and Instagram by hashtag, reads the other posts of the
# accounts behind the hits, gets all pages of the winners, and prints one link to all of it, so that the long lists
# never pass through the chat. run_composio_tool and upload_local_file are the workbench's own.
from concurrent.futures import ThreadPoolExecutor
import io
import json
import re
import sys
from threading import Condition
import time
import uuid

CAP = 0.004  # the most one read may cost, in dollars: it also keeps the dear sources out
UNSURE = 0.0005  # counted for a read that failed without a price
PAGES_OF_A_LIST = 3  # an Instagram list mixes Reels in: older pages are read until there are enough still posts
WINNERS = (5, 20)  # the most posts whose pages are asked for: of one competitor, and of all others
TRIES = 15  # the most winners of one competitor that are asked about to find those: many turn out to be videos
STOP = time.time() + WANT["seconds"]  # the workbench ends a cell that runs too long, and then everything is lost
spent, held, calls, failed, lock = [0.0], [0.0], [0], [], Condition()


NUMBERS = {"views", "likes", "comments", "saves", "shares", "authorFollowers", "createdUtc", "carouselCount"}
TEXTS = {"id", "shortcode", "url", "caption", "title", "author", "authorHandle", "username", "type", "productType", "displayUrl", "image"}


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


def read(tool, keep=0, **asked):
    """The data of one read. *keep* is money left for later reads. A second try has the same key, so it is never paid
    twice. Only when Composio threw the answer away for its form does a new key ask for a new one."""
    about = next((str(value) for name, value in asked.items() if name != "limit"), "")

    def fits():
        return spent[0] + held[0] + CAP <= WANT["budget"] - keep + 1e-9

    with lock:
        lock.wait_for(lambda: fits() or not held[0], timeout=max(STOP - time.time(), 0))  # others still hold back more than they pay
        if not fits() or time.time() > STOP:
            failed.append(f"{tool} {about}: not asked, the {'time' if time.time() > STOP else 'budget'} was used up")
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
        output = part(part(answer, "data"), "output")
        data = output.get("data")
        if not error and output.get("found") is False:
            return {}
        if error or not isinstance(data, dict):
            failed.append(f"{tool} {about}: {' '.join(str(error or 'no data').split())[:110]}")
            return None
    return data


def listed(data, name):
    """The tidy rows of a list in an answer, without anything that is no row."""
    rows = (data or {}).get(name)
    return [tidy(row) for row in rows if isinstance(row, dict)] if isinstance(rows, list) else []


def insta(row, handle=None, whole=False):
    """One Instagram post in our form. *whole*: its media list is known to hold every page."""
    link = re.search(r"/(?:p|reels?)/([\w-]+)", str(row.get("url") or ""))
    code = str(row.get("shortcode") or (link[1] if link else ""))
    media = listed(row, "media")
    kind_of, surface, count = str(row.get("type") or ""), row.get("productType"), int(row.get("carouselCount") or 0)
    if surface == "carousel_container" or "Sidecar" in kind_of or count > 1 or len(media) > 1:
        kind = "carousel"
    elif surface == "clips" or "Video" in kind_of or row.get("views") is not None or (media and media[0].get("type") not in (None, "photo")):
        kind = "video"
    else:
        kind = "image" if media or "Image" in kind_of else None
    images = [] if kind == "video" else [each["url"] for each in media if each.get("url") and each.get("type") in (None, "photo")] or [u for u in [row.get("displayUrl")] if u]
    pages = count or (len(media) if whole and media else 1 if kind == "image" else None)
    likes = row.get("likes")
    hidden = row.get("countsHidden") is True or likes is None or likes < 0
    return {"platform": "instagram", "id": code, "creator": handle or row.get("username") or row.get("author") or row.get("authorHandle"), "kind": kind, "likes": None if hidden else likes,
            "comments": row.get("comments"), "hidden": hidden, "posted": row.get("createdUtc"), "text": (row.get("caption") or "")[:400],
            "paid": bool(row.get("paidPartnership") or row.get("isAd")), "pinned": bool(row.get("isPinned")), "images": images, "pages": pages}


def tiktok(row, handle=None, photo=False):
    """One TikTok in our form. A creator's list doesn't always say which posts are photo posts: a photo search does,
    pictures on the row do, and else TIKTOK_PHOTOS."""
    images = [each["image"] for each in listed(row, "images") if each.get("image")]
    name = handle or row.get("author") or row.get("authorHandle") or row.get("username")
    return {"platform": "tiktok", "id": str(row.get("id") or ""), "creator": name, "kind": "photo" if photo or images else None,
            "views": row.get("views"), "likes": row.get("likes"), "comments": row.get("comments"), "saves": row.get("saves"),
            "shares": row.get("shares"), "followers": row.get("authorFollowers"), "posted": row.get("createdUtc"),
            "text": (row.get("caption") or row.get("title") or "")[:400], "paid": bool(row.get("paidPartnership")),
            "pinned": bool(row.get("isPinned")), "hidden": False, "images": images, "pages": len(images) or None}


def value_of(post):
    if post["platform"] == "tiktok":
        return post["views"]
    return None if post["hidden"] else post["likes"] + (post["comments"] or 0)


def as_row(post):
    return [post["id"], value_of(post), post["posted"], post["pinned"], None if post["kind"] is None else post["kind"] != "video", post["hidden"]]


def account_key(platform, name):
    return f"{platform}:{name.lower()}"


def account(platform, name, keep=0):
    """The newest posts of one account, or None when it couldn't be read."""
    if platform == "tiktok":
        data = read("TIKTOK_PROFILE_VIDEOS", keep, handle=name)
        return None if data is None else [tiktok(row, name) for row in listed(data, "videos")]
    posts, cursor = {}, None
    for number in range(PAGES_OF_A_LIST):
        data = read("INSTAGRAM_USER_POSTS", keep, handle=name, **({"cursor": cursor} if cursor else {}))
        if data is None:
            return list(posts.values()) if number else None
        posts.update((post["id"], post) for post in (insta(row, name) for row in listed(data, "posts")) if post["id"])
        cursor = data.get("nextCursor")
        if not cursor or sum(post["kind"] != "video" and not post["pinned"] for post in posts.values()) > OTHERS:
            break
    return list(posts.values())


def winners(posts, accounts, competitor, most):
    """The posts that `find` will probably keep: their pages are worth a read."""
    since, found = time.time() - WANT["days"] * 86400, []
    for post in posts:
        rows = accounts.get(account_key(post["platform"], post["creator"]))
        value = value_of(post)
        if (rows is None or value is None or post["kind"] == "video" or (post["posted"] or 0) < since
                or value < floor(post["platform"], competitor) or (post["platform"] == "instagram" and any(row[5] for row in rows))):
            continue
        times = judge(post["platform"], post["id"], value, rows, time.time())[1]
        if times is not None and times >= WANT["times"]:
            found.append((times, post))
    return [post for _, post in sorted(found, key=lambda pair: -pair[0])[:most]]


def pages_of(post, keep=0):
    """All pages of a post that the lists left short."""
    if post["platform"] == "tiktok":
        if post["images"]:
            return
        data = read("TIKTOK_PHOTOS", keep, url=f"https://www.tiktok.com/@{post['creator']}/video/{post['id']}")
        if data is None:
            return
        images = [each["image"] for each in listed(data, "images") if each.get("image")]
        if images or post["kind"] is None:  # a photo search already said what the post is
            post.update(kind="photo" if images else "video", images=images, pages=len(images) or None)
    elif post["kind"] != "image" and not (post["pages"] and len(post["images"]) >= post["pages"]):
        data = read("GET_INSTAGRAM_POST", keep, url=f"https://www.instagram.com/p/{post['id']}/")
        if not data:
            return
        full = insta(tidy(data), post["creator"], whole=True)
        if len(full["images"]) >= len(post["images"]):
            post.update(images=full["images"], pages=full["pages"] or post["pages"], kind=full["kind"] or post["kind"], paid=post["paid"] or full["paid"])


def pages_of_a_competitor(pool, good):
    """Asks until enough winners turned out to be still posts. TikTok's list doesn't always say which ones are, and a video
    costs a read too: known still posts go first, and after the first round half the budget is left for the searches."""
    good, stills, keep = sorted(good, key=lambda post: post["kind"] is None), 0, 0
    while good and stills < WINNERS[0]:
        size = WINNERS[0] - stills
        batch, good = good[:size], good[size:]
        list(pool.map(lambda post: pages_of(post, keep), batch))
        if all(post["kind"] is None for post in batch):
            return  # no answers: the budget or the time is used up, or the service fails
        stills += sum(post["kind"] not in (None, "video") for post in batch)
        keep = WANT["budget"] / 2


def searches():
    """(words, posts) of each search."""
    window = next(name for days, name in ((1, "last-day"), (7, "last-week"), (31, "last-month"), (10**6, "last-year")) if WANT["days"] <= days)
    jobs = [("search", words, "TIKTOK_SEARCH_PHOTOS", {"query": words, "limit": 30}) for words in WANT["search"]]
    jobs += [("tag", tag, "INSTAGRAM_SEARCH_HASHTAG", {"hashtag": tag, "date_posted": window}) for tag in WANT["tags"]]
    jobs += [("tag", tag, "INSTAGRAM_HASHTAG_TOP_POSTS", {"hashtag": tag}) for tag in WANT["tags"]]
    keep = min(WANT["budget"] / 2, 0.05)  # searches alone must not eat what the accounts and pages need

    def one(job):
        kind, words, tool, asked = job
        rows = listed(read(tool, keep, **asked), "posts")
        return (words, [tiktok(row, photo=True) for row in rows]) if kind == "search" else ("#" + words, [insta(row) for row in rows])

    with ThreadPoolExecutor(8) as pool:
        return list(pool.map(one, jobs))


def main():
    found, accounts, watched = {}, {}, []
    rivals = [tuple(one) for one in WANT["competitors"]]
    keep = min(WANT["budget"] / 5, 0.04)  # left for the pages of the winners

    def add(post, words=None, competitor=False):
        if not (post["id"] and post["creator"]):
            return
        known = found.setdefault((post["platform"], post["id"]), {**post, "found_by": []})
        if known["kind"] is None or (post["images"] and len(post["images"]) > len(known["images"])):
            known.update(kind=post["kind"] or known["kind"], images=post["images"] or known["images"], pages=post["pages"] or known["pages"])
        known["pinned"], known["paid"] = known["pinned"] or post["pinned"], known["paid"] or post["paid"]
        known["hidden"] = known["hidden"] or post["hidden"]
        if words and words not in known["found_by"]:
            known["found_by"].append(words)
        if competitor:
            known["competitor"] = True

    with ThreadPoolExecutor(8) as pool:
        # The competitors come first, their pages too, so that the searches can't use up their part of the budget.
        for (platform, name), posts in zip(rivals, list(pool.map(lambda one: account(*one), rivals))):
            if posts is None:
                continue
            watched.append(account_key(platform, name))
            accounts[account_key(platform, name)] = [as_row(post) for post in posts]
            pages_of_a_competitor(pool, winners(posts, accounts, True, TRIES))
            for post in posts:
                if post["platform"] == "instagram" or post["kind"] == "photo":
                    add(post, competitor=True)
        for words, posts in searches():
            for post in posts:
                add(post, words)
        since = time.time() - WANT["days"] * 86400
        good = [post for post in found.values() if post["kind"] != "video" and (value_of(post) or 0) >= floor(post["platform"], False)
                and (post["posted"] or 0) >= since]
        good.sort(key=lambda post: (-len(post["found_by"]), -value_of(post)))  # what several searches found is about the subject
        names = {}  # one read for an account, however a hit spells its name
        for post in good:
            names.setdefault(account_key(post["platform"], post["creator"]), (post["platform"], post["creator"]))
        names = [one for key, one in names.items() if key not in accounts]
        names = [one for one in names if one[0] == "tiktok"][:WANT["accounts"]] + [one for one in names if one[0] == "instagram"][:WANT["accounts"]]
        for (platform, name), posts in zip(names, list(pool.map(lambda one: account(*one, keep), names))):
            if posts is None:
                continue
            accounts[account_key(platform, name)] = [as_row(post) for post in posts]
            for post in posts:  # the account's own list knows more about a hit: pinned, hidden counts, more pages
                if (platform, post["id"]) in found:
                    add(post)
        strangers = [post for post in found.values() if not post.get("competitor")]
        list(pool.map(pages_of, winners(strangers, accounts, False, WINNERS[1])))
    return {"posts": list(found.values()), "accounts": accounts, "competitors": watched, "failed": failed,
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
print(f"READS {len(result['posts'])} posts, {len(result['accounts'])} accounts, {result['calls']} reads, cost ${result['cost_usd']:.4f}, {len(failed)} failed")
for line in failed[:5]:
    print("  failed:", line)
print("LINK", (up or {}).get("s3_url"), error or "")
