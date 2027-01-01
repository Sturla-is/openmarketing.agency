"""Find carousels, single images and TikTok photo posts that did far better than usual for their account.

  python3 -I post_research.py cell --search "clog outfit" ... [--tag shoecharms] [--competitors FILE] [--days 90] [--accounts 100] [--budget 0.30]
  python3 -I post_research.py find FOLDER [--reads FOLDER/reads.json] [--creators FILE] [--creator @name]
                                   [--competitors FILE] [--days 90] [--times 3]
  python3 -I post_research.py look FOLDER ID_OR_URL [ID_OR_URL ...]

cell   With GetAnyAPI in Composio: prints the code for one COMPOSIO_REMOTE_WORKBENCH call, which searches TikTok photo
       posts by words and Instagram by hashtag, reads the competitors, and prints a link. Save that file as FOLDER/reads.json.
find   Keeps a still post when it has at least --times the middle value of its account's other posts. It takes the posts
       in --reads, and reads free TikTok pages itself: the newest photo posts of creators and competitors. Writes
       FOLDER/find.json and prints the count of every step and a line for each post.
look   For each post a folder FOLDER/look/<id> with page-1.jpg, page-2.jpg ... and post.json, for vision_analyze.

Exit 0: done, also when some pages failed (they are listed under "failed"). 1: nothing could be read. 2: wrong usage.
Standard library only.
"""
import argparse
from concurrent.futures import ThreadPoolExecutor
import datetime as dt
from http.client import HTTPException
import importlib.util
import json
from pathlib import Path
import re
import shutil
import subprocess
import sys
import threading
import time
from urllib.error import HTTPError
from urllib.parse import quote, urlsplit
from urllib.request import HTTPRedirectHandler, Request, build_opener, urlopen

HERE = Path(__file__).resolve().parent
_spec = importlib.util.spec_from_file_location("post_research_rule", HERE / "rule.py")
rule = importlib.util.module_from_spec(_spec)  # -I leaves this folder off the import path
_spec.loader.exec_module(rule)

AGENT = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36"
GAP = 1.5  # seconds between two requests for TikTok's pages
WAITS = (5, 15)  # seconds before the next try, after "too many requests" or a broken connection
ODD = (AttributeError, IndexError, KeyError, TypeError, ValueError)  # what a page or file in an unknown form ends in
REFUSALS = 3  # pages in a row that TikTok refuses before the rest is left alone
MOST = 12 << 20  # the most bytes of a page or a picture
SHOWN = 120
PICTURES = {"tiktok": re.compile(r"(^|\.)(tiktok(cdn(-[a-z0-9]+)?|v(-[a-z0-9]+)?)?|byteoversea|ibytedtos|ibyteimg)\.com$"),
            "instagram": re.compile(r"(^|\.)(cdninstagram\.com|fbcdn\.net)$")}
HANDLE = re.compile(r"(?=.*\w)[A-Za-z0-9_.]{1,30}")
POST_ID = re.compile(r"[A-Za-z0-9_-]{5,40}")
NOT_PROFILES = {"p", "reel", "reels", "tv", "stories", "explore", "video", "photo", "tag"}  # a post's link, not an account's
STEPS = ("posts_seen", "not_a_still_post", "too_old", "likes_hidden", "too_small", "not_checked", "too_little_to_compare",
         "usual_for_the_account", "kept")


class Unread(Exception):
    """A page that could not be read, or that no longer has the data in the place where it was."""


class Refused(Unread):
    """The site answered that these were too many requests."""


class _Stay(HTTPRedirectHandler):
    def redirect_request(self, *_):
        return None  # a picture's host is checked before it is asked; a redirect would go around that


class Web:
    def __init__(self):
        self._next, self._refused, self._lock = 0, 0, threading.Lock()

    def _turn(self):
        with self._lock:
            at = max(time.monotonic(), self._next)
            self._next = at + GAP
        time.sleep(max(0, at - time.monotonic()))

    def _read(self, url, opening):
        host = urlsplit(url).hostname
        for wait in (*WAITS, None):
            try:
                request = Request(url, headers={"User-Agent": AGENT, "Accept-Language": "en-US,en;q=0.9"})
                with opening(request, timeout=30) as answer:
                    data = answer.read(MOST + 1)
                if len(data) > MOST:
                    raise Unread(f"{host}: larger than {MOST >> 20} MB")
                return data
            except HTTPError as error:
                if wait is None or error.code not in (429, 500, 502, 503):
                    raise (Refused if error.code == 429 else Unread)(f"{host} answered {error.code}: {url.split('?')[0]}") from None
            except (OSError, HTTPException) as error:  # the second: an answer that was cut off
                if wait is None:
                    raise Unread(f"{host}: {error}") from None
            time.sleep(wait)

    def page(self, url):
        if self._refused >= REFUSALS:
            raise Unread(f"TikTok refuses more requests for now, so this wasn't asked: {url.split('?')[0]}")
        self._turn()
        try:
            data = self._read(url, urlopen)
        except Refused:  # only pages count: pictures come from other servers
            with self._lock:
                self._refused += 1
            raise
        with self._lock:
            self._refused = 0
        return data.decode("utf-8", "replace")

    def file(self, url):
        return self._read(url, build_opener(_Stay).open)


# ------------------------------------------------------------------------------------------------- the free way: TikTok

def inside(data, key):
    """Every value of *key*, however deep: TikTok moves its data around between releases."""
    if isinstance(data, dict):
        for name, value in data.items():
            if name == key:
                yield value
            yield from inside(value, key)
    elif isinstance(data, list):
        for value in data:
            yield from inside(value, key)


def embed(web, handle):
    """TikTok's page about a creator: (the newest videos, the creator). Now and then it comes without data: read it again."""
    for _ in range(2):
        page = web.page(f"https://www.tiktok.com/embed/@{quote(handle)}")
        at = page.find('id="__FRONTITY_CONNECT_STATE__"')
        if at >= 0:
            try:
                data = json.JSONDecoder().raw_decode(page, page.index("{", at))[0]
            except ValueError:
                continue
            videos = next(inside(data, "videoList"), None)
            if not videos:
                raise Unread(f"TikTok @{handle}: no public posts there")
            return videos, next(inside(data, "userInfo"), None) or {}
    raise Unread(f"TikTok @{handle}: the page has no data now (a check page, or the site changed)")


def is_photo(video):
    """A photo post has a cover and nothing to play."""
    return not video.get("playAddr") and bool(video.get("originCoverUrl"))


def creator_posts(web, handle):
    """The creator's newest dozen in the same form as the paid reads, and the rows that say what is usual there."""
    videos, user = embed(web, handle)
    posts, rows = [], []
    for video in videos:
        if video.get("privateItem"):
            continue
        post, photo, count = str(video["id"]), is_photo(video), video.get("playCount")
        views = None if count is None else int(count)  # unknown is not 0: that would lower what is usual
        when = int(post) >> 32  # a TikTok's id holds the second in which it was posted
        rows.append([post, views, when, False, photo, False])  # this page doesn't say which posts are pinned
        posts.append({"platform": "tiktok", "id": post, "creator": handle, "kind": "photo" if photo else "video", "views": views,
                      "followers": user.get("followerCount"), "posted": when, "text": (video.get("desc") or "").strip()[:400],
                      "paid": False, "hidden": False, "pages": None, "images": [video["originCoverUrl"]] if photo else []})
    return posts, rows


# -------------------------------------------------------------------------------------------------------------- find

def handles(names):
    found = {}
    for name in names:
        name = name.split("#")[0].strip()
        name = re.sub(r"^(https?://)?(www\.|m\.)?tiktok\.com/", "", name).split("/")[0].split("?")[0].lstrip("@")
        if name and HANDLE.fullmatch(name):
            found.setdefault(name.lower(), name)
        elif name:
            print(f"Not a TikTok handle, left out: {name[:60]}", file=sys.stderr)
    return list(found.values())


def profiles(path):
    """The competitors' accounts by platform, from a file with one profile link a line."""
    found = {"tiktok": {}, "instagram": {}}
    for text in path.read_text(encoding="utf-8").splitlines() if path else []:
        text = text.split("#")[0].strip()
        link = re.match(r"(?:https?://)?(?:www\.|m\.)?(tiktok|instagram)\.com/@?([\w.]+)", text)
        if link and link[2].lower() not in NOT_PROFILES and HANDLE.fullmatch(link[2]):
            found[link[1]].setdefault(link[2].lower(), link[2])
        elif text and not re.match(r"(?:https?://)?(?:www\.|m\.)?(youtube\.com|youtu\.be)/", text):  # Shorts are no still posts
            print(f"Not a TikTok or Instagram profile link, left out: {text[:60]}", file=sys.stderr)
    return {platform: list(names.values()) for platform, names in found.items()}


def read_before(path):
    try:
        reads = json.loads(path.read_text(encoding="utf-8"))
        for post in reads["posts"]:
            post["creator"].lower(), post["platform"], post["id"], post["kind"], post["posted"], post["images"]
        return {key: reads[key] for key in ("posts", "accounts", "competitors", "calls", "cost_usd", "failed")}
    except (OSError, *ODD):
        raise SystemExit(f"{path} isn't the file that the cell's link gives") from None


def why_not(post, rows, args, now):
    """The step in which a post falls out, or "kept". Fills in what it was compared with."""
    if post["kind"] not in ("carousel", "image", "photo"):
        return "not_a_still_post"
    if (post["posted"] or 0) < now.timestamp() - args.days * 86400:
        return "too_old"
    instagram = post["platform"] == "instagram"
    if instagram and (post["hidden"] or any(row[5] for row in rows or [])):
        return "likes_hidden"
    value = post["likes"] + (post.get("comments") or 0) if instagram else post["views"]
    if value is None or value < rule.floor(post["platform"], post.get("competitor")):
        return "too_small"
    if rows is None:
        return "not_checked"
    post["usual"], post["times"], post["compared_with"] = rule.judge(post["platform"], post["id"], value, rows, now.timestamp())
    if post["times"] is None:
        return "too_little_to_compare"
    return "kept" if post["times"] >= args.times else "usual_for_the_account"


def find(args, web, now):
    reads = read_before(args.reads) if args.reads else None  # first: a wrong file must not cost minutes
    failed, steps = list(reads["failed"]) if reads else [], dict.fromkeys(STEPS, 0)
    rivals = profiles(args.competitors)
    known = {platform: {name.lower() for name in names} for platform, names in rivals.items()}
    paid, accounts = (reads["posts"], dict(reads["accounts"])) if reads else ([], {})
    for name in rivals["instagram"]:
        if not reads or f"instagram:{name.lower()}" not in reads["competitors"]:
            failed.append(f"Instagram @{name}: a competitor that only the paid reads can show")
    creators = [*args.creator, *(args.creators.read_text(encoding="utf-8").splitlines() if args.creators else [])]
    # Competitors are read here even after the paid reads: only this page says for sure which TikToks are photo posts.
    people = handles([*rivals["tiktok"], *creators])

    def one(name):
        try:
            return creator_posts(web, name)
        except Unread as error:
            return str(error)
        except ODD as error:
            return f"TikTok @{name}: a form that we don't know ({error!r})"

    free = []
    with ThreadPoolExecutor(4) as pool:
        for number, (name, answer) in enumerate(zip(people, pool.map(one, people)), 1):
            if number % 10 == 0 or number == len(people):
                print(f"TikTok creators: {number} of {len(people)}", file=sys.stderr, flush=True)
            if isinstance(answer, str):
                failed.append(answer)
                continue
            free += answer[0]
            accounts.setdefault(f"tiktok:{name.lower()}", answer[1])

    shown = {post["id"]: post for post in free if post["kind"] == "photo"}
    for post in paid:
        own = shown.get(str(post["id"])) if post["platform"] == "tiktok" else None
        if own and post["kind"] != "photo":  # TikTok's own page knows better what the post is; the paid numbers stay
            post.update(kind="photo", images=post["images"] or own["images"])

    seen, kept, images = set(), [], {}
    for post in [*paid, *free]:
        key, creator = (post["platform"], str(post["id"])), str(post["creator"])
        if key in seen or post["platform"] not in PICTURES or not POST_ID.fullmatch(key[1]) or not HANDLE.fullmatch(creator):
            continue
        seen.add(key)
        post = {**post, "id": key[1]}
        if creator.lower() in known[key[0]]:
            post["competitor"] = True
        why = why_not(post, accounts.get(f"{key[0]}:{creator.lower()}"), args, now)
        steps["posts_seen"] += 1
        steps[why] += 1
        if why != "kept":
            continue
        images[key[1]] = post.pop("images")
        post.pop("hidden", None)
        post["pages_had"] = len(images[key[1]])
        post["url"] = (f"https://www.tiktok.com/@{creator}/video/{key[1]}" if key[0] == "tiktok" else f"https://www.instagram.com/p/{key[1]}/")
        post["creator"] = f"@{creator}"
        post["posted"] = dt.datetime.fromtimestamp(post["posted"], dt.UTC).date().isoformat()
        kept.append(post)
    kept.sort(key=lambda post: -post["times"])
    asked = {"creators": people, "competitors": rivals, "days": args.days, "times": args.times}
    cost = {"paid_reads": reads["calls"], "cost_usd": reads["cost_usd"]} if reads else {}
    result = {"read_at": now.isoformat(timespec="seconds"), "way": "getanyapi" if reads else "free", **cost, "asked": asked,
              "steps": steps, "failed": failed, "posts": kept}
    return result, images


def line(post):
    if post["platform"] == "tiktok":
        numbers = f"{post['views']} views"
        if post.get("saves") is not None and post["views"]:
            numbers += f", {100 * post['saves'] / post['views']:.1f}% saved"
    else:
        numbers = f"{post['likes']} likes, {post.get('comments') or 0} comments"
    pages = f" {post['pages']} pages" if post.get("pages") else ""
    marks = f"{' AD' if post.get('paid') else ''}{' COMPETITOR' if post.get('competitor') else ''}"
    text = " ".join(post["text"].split())[:110]
    return f"{post['id']} {post['platform']} {post['creator']} {post['kind']}{pages} {post['times']}x {numbers}{marks} {post['posted']} | {text}"


def cell(args):
    """The code for one call of Composio's workbench."""
    rivals = profiles(args.competitors)
    want = {"search": list(dict.fromkeys(args.search)), "tags": list(dict.fromkeys(tag.lstrip("#") for tag in args.tag)),
            "competitors": [[platform, name] for platform, names in rivals.items() for name in names], "days": args.days, "times": args.times,
            "accounts": args.accounts, "budget": args.budget, "seconds": 150, "file": "/mnt/files/post_reads.json"}
    return f"WANT = {want!r}\n" + "\n".join((HERE / name).read_text(encoding="utf-8") for name in ("rule.py", "getanyapi_cell.py"))


# -------------------------------------------------------------------------------------------------------------- look

def kind_of_picture(data):
    if data.startswith(b"\xff\xd8\xff"):
        return "jpg"
    if data.startswith(b"\x89PNG"):
        return "png"
    if data.startswith(b"RIFF") and data[8:12] == b"WEBP":
        return "webp"
    if data[4:8] == b"ftyp" and data[8:12] in (b"heic", b"heix", b"hevc", b"mif1", b"msf1", b"avif"):
        return "heic"
    return None


def as_jpg(path):
    """TikTok often sends HEIC, which vision_analyze can't open. Any of these tools may be on the machine."""
    target = path.with_suffix(".jpg")
    for tool, command in (("sips", ["-s", "format", "jpeg", str(path), "--out", str(target)]),
                          ("heif-convert", [str(path), str(target)]),
                          ("ffmpeg", ["-v", "error", "-nostdin", "-y", "-i", str(path), "-frames:v", "1", str(target)])):
        if not shutil.which(tool):
            continue
        try:
            run = subprocess.run([tool, *command], capture_output=True, check=False, timeout=60)
        except (OSError, subprocess.TimeoutExpired):  # the next tool may open it
            target.unlink(missing_ok=True)
            continue
        if not run.returncode and target.is_file():
            path.unlink()
            return target
    return path


def fetch_pages(web, platform, addresses, folder):
    """Page by page in the post's order. A page that fails keeps its number, so the others don't move up. What an earlier
    look saved goes only when something new came: the links work for some hours."""
    came, pictures, missing = [], [], []
    for number, address in enumerate(addresses, 1):
        link = urlsplit(str(address))
        try:
            if link.scheme != "https" or not PICTURES[platform].search(link.hostname or ""):
                raise Unread("its address is not a picture server of the platform")
            data = web.file(link.geturl())
            kind = kind_of_picture(data)
            if not kind:
                raise Unread("what came is not a picture")
        except Unread as error:
            missing.append(f"page {number}: {error}")
            continue
        came.append((number, kind, data))
    for old in folder.glob("page-*") if came else ():
        old.unlink()
    for number, kind, data in came:
        path = folder / f"page-{number}.{kind}"
        path.write_bytes(data)
        if kind == "heic":
            path = as_jpg(path)
            if path.suffix == ".heic":
                missing.append(f"page {number}: saved as HEIC, which vision_analyze can't open (no converter here)")
        pictures.append(path.name)
    return pictures, missing


def saved(folder, name, default):
    return json.loads((folder / name).read_text(encoding="utf-8")) if (folder / name).is_file() else default


def look(args, web):
    known = {post["id"]: post for post in saved(args.folder, "find.json", {"posts": []})["posts"]}
    images = saved(args.folder, "pictures.json", {})
    done, failed = [], []
    for name in dict.fromkeys(args.posts):
        tiktok = re.search(r"tiktok\.com/@([A-Za-z0-9_.]+)/(?:video|photo)/(\d{15,20})", name)
        insta = re.search(r"instagram\.com/(?:[\w.]+/)?(?:reels?|p)/([\w-]{5,40})", name)
        post_id = tiktok[2] if tiktok else insta[1] if insta else name
        post, addresses = known.get(post_id), images.get(post_id)
        try:
            if not addresses or not post:
                who = tiktok or (post and post["platform"] == "tiktok" and re.search(r"@([\w.]+)/video/(\d+)", post["url"]))
                if not who:
                    raise Unread(f"{name}: no pictures known. Instagram pictures come only with --reads; a TikTok needs its full link")
                found = next((post for post in creator_posts(web, who[1])[0] if post["id"] == who[2]), None)
                if not found:
                    raise Unread(f"{name}: not among the newest posts that TikTok shows of @{who[1]} now")
                if found["kind"] != "photo":
                    raise Unread(f"{name}: a video, not a photo post. Watch it with oma-video-research")
                addresses = found.pop("images")
                post = post or {**found, "url": f"https://www.tiktok.com/@{who[1]}/video/{who[2]}", "creator": f"@{who[1]}"}
            folder = args.folder / "look" / post_id
            folder.mkdir(parents=True, exist_ok=True)
            pictures, missing = fetch_pages(web, post["platform"], addresses, folder)
            if not pictures:
                raise Unread(f"{name}: no page could be had ({'; '.join(missing)[:200]}). The links of --reads last some hours")
        except (Unread, *ODD) as error:
            failed.append(str(error) if isinstance(error, Unread) else f"{name}: a form that we don't know ({error!r})")
            continue
        total = post.get("pages")
        if total is None:
            missing.append("how many pages the post has is not known: there may be more than these")
        elif total > len(addresses):
            missing.append(f"only {len(addresses)} of its {total} pages were given")
        item = {**post, "pictures": pictures, "missing": missing}
        (folder / "post.json").write_text(json.dumps(item, indent=1, ensure_ascii=False), encoding="utf-8")
        done.append({**item, "folder": str(folder)})
    return {"looked": done, "failed": failed}


def main(argv=None, web=None, now=None):
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    commands = parser.add_subparsers(dest="command", required=True)
    zero = commands.add_parser("cell")
    zero.add_argument("--search", action="append", default=[], help="words for TikTok photo posts")
    zero.add_argument("--tag", action="append", default=[], help="an Instagram hashtag")
    zero.add_argument("--accounts", type=int, default=100, help="the most accounts to read on each platform")
    zero.add_argument("--budget", type=float, default=0.30, help="the most this one run may cost, in dollars")
    one = commands.add_parser("find")
    one.add_argument("folder", type=Path)
    one.add_argument("--reads", type=Path, help="the file that the cell's link gives")
    one.add_argument("--creators", type=Path, help="a file with one TikTok handle a line")
    one.add_argument("--creator", action="append", default=[], help="a TikTok handle or profile link")
    for command in (zero, one):
        command.add_argument("--competitors", type=Path, help="a file with one TikTok or Instagram profile link a line")
        command.add_argument("--days", type=int, default=90)
        command.add_argument("--times", type=float, default=3, help="how many times the account's usual numbers make a breakout")
    two = commands.add_parser("look")
    two.add_argument("folder", type=Path)
    two.add_argument("posts", nargs="+", metavar="ID_OR_URL")
    args = parser.parse_args(argv)
    for name in ("competitors", "creators"):
        if getattr(args, name, None) and not getattr(args, name).is_file():
            parser.error(f"{getattr(args, name)} is not there")
    if args.command == "cell":
        if not (args.search or args.tag or args.competitors):
            parser.error("cell needs a --search, a --tag or --competitors")
        print(cell(args))
        return 0
    if args.command == "find" and not (args.reads or args.creators or args.creator or args.competitors):
        parser.error("find needs --reads, --creators, a --creator or --competitors")
    args.folder.mkdir(parents=True, exist_ok=True)
    web, now = web or Web(), now or dt.datetime.now(dt.UTC)
    if args.command == "look":
        result = look(args, web)
        print(json.dumps(result, indent=1, ensure_ascii=False))
        return 0 if result["looked"] else 1
    result, images = find(args, web, now)
    (args.folder / "find.json").write_text(json.dumps(result, indent=1, ensure_ascii=False), encoding="utf-8")
    (args.folder / "pictures.json").write_text(json.dumps(images), encoding="utf-8")  # signed links: look needs them
    posts = result.pop("posts")
    print(json.dumps(result, indent=1, ensure_ascii=False))
    for post in posts[:SHOWN]:
        print(line(post))
    if len(posts) > SHOWN:
        print(f"... and {len(posts) - SHOWN} more in {args.folder / 'find.json'}")
    return 0 if result["steps"]["posts_seen"] else 1


if __name__ == "__main__":
    sys.exit(main())
