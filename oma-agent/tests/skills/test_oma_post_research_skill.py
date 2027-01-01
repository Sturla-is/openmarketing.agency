"""oma-post-research: a still post is measured against the same account's other still posts, competitors are read first,
every dropped post is counted, and pictures come only from the platforms' own servers. The web and the workbench are
fake; no test leaves this machine."""

import datetime as dt
import json
from pathlib import Path
import sys

import pytest

from tests.oma_starters import install_oma_starters
from tools.skills_tool import skill_view

NOW = dt.datetime(2026, 12, 31, 12, 0, tzinfo=dt.UTC)
DAY = 86400
JPG = b"\xff\xd8\xff a picture"


@pytest.fixture
def tool(tmp_path, monkeypatch):
    monkeypatch.setenv("HERMES_HOME", str(tmp_path / "home"))
    install_oma_starters(tmp_path / "home")
    skill = json.loads(skill_view("oma/oma-post-research"))
    assert skill["success"], skill
    monkeypatch.syspath_prepend(str(Path(skill["skill_dir"]) / "scripts"))
    sys.modules.pop("post_research", None)
    import post_research

    return post_research


class FakeWeb:
    def __init__(self, tool, pages=None, files=None):
        self.tool, self.pages, self.files, self.asked = tool, pages or {}, files or {}, []

    def page(self, url):
        self.asked.append(url)
        for part, page in self.pages.items():
            if part in url:
                return page
        raise self.tool.Unread(f"404 {url}")

    def file(self, url):
        self.asked.append(url)
        for part, data in self.files.items():
            if part in url:
                return data
        raise self.tool.Unread(f"404 {url}")


def tiktok_id(days_old):
    return str((int((NOW - dt.timedelta(days=days_old)).timestamp()) << 32) + int(days_old * 1000))


def embed(videos):
    """TikTok's embed page of a creator. *videos*: (days old, views, is a photo post)."""
    items = [{"id": tiktok_id(days), "desc": f"post {views}", "playCount": views, "originCoverUrl": f"https://p16-sign.tiktokcdn.com/{int(days)}.jpg",
              "playAddr": "" if photo else "https://v16.tiktokcdn-us.com/clip.mp4"} for days, views, photo in videos]
    data = {"source": {"data": {"/embed": {"videoList": items, "userInfo": {"followerCount": 40}}}}}
    return f'<script id="__FRONTITY_CONNECT_STATE__" type="application/json">{json.dumps(data)}</script>'


def grid(name, code, likes, days, pages=1, **more):
    """A row of an Instagram account's list."""
    media = [{"type": "photo", "url": f"https://x.cdninstagram.com/{code}-{n}.jpg"} for n in range(1, pages + 1)]
    return {"url": f"https://www.instagram.com/p/{code}/", "shortcode": code, "username": name, "likes": likes, "comments": 0,
            "createdUtc": int(NOW.timestamp() - days * DAY), "caption": f"clogs {code}", "media": media,
            "productType": "carousel_container" if pages > 1 else "feed", **({"carouselCount": pages} if pages > 1 else {}), **more}


def reel(name, code, likes, days):
    return grid(name, code, likes, days, productType="clips", views=likes * 30)


def usual(name, likes=50, count=9, prefix="usual"):
    return [grid(name, f"{prefix}{n:03d}", likes, n + 3) for n in range(count)]


def run_cell(tool, monkeypatch, capsys, tmp_path, answer, *args, upload=lambda path: ({"s3_url": "https://files/x"}, None)):
    """Runs the printed code as the workbench does, with *answer* in place of the paid reads."""
    monkeypatch.setattr("time.time", lambda: NOW.timestamp())
    monkeypatch.setattr("time.sleep", lambda seconds: None)
    assert tool.main(["cell", *args]) == 0
    code = capsys.readouterr().out.replace("/mnt/files/post_reads.json", str(tmp_path / "reads.json"))
    asked = []

    def run_composio_tool(name, arguments):
        asked.append((name.removeprefix("GETANYAPI_"), arguments))
        print("a long preview")
        data = answer(name.removeprefix("GETANYAPI_"), arguments)
        if isinstance(data, tuple):  # the whole (answer, error)
            return data
        return {"data": {"output": {"data": data}}, "instant_charge": {"amount": "0.000250"}}, None

    exec(compile(code, "cell", "exec"), {"run_composio_tool": run_composio_tool, "upload_local_file": upload})
    return asked, capsys.readouterr().out


def run_find(tool, tmp_path, capsys, web, *args):
    code = tool.main(["find", str(tmp_path / "work"), *args], web=web, now=NOW)
    result, shown = json.loads((tmp_path / "work/find.json").read_text(encoding="utf-8")), capsys.readouterr().out
    assert all(post["id"] in shown for post in result["posts"])
    steps = result["steps"]
    assert steps["posts_seen"] == sum(count for step, count in steps.items() if step != "posts_seen")
    return code, result, shown


def rivals_file(tmp_path, *lines):
    path = tmp_path / "competitors.txt"
    path.write_text("\n".join(lines), encoding="utf-8")
    return str(path)


def instagram(accounts, hashtag=(), single=None):
    """Paid reads of Instagram: *accounts* by handle, *hashtag* rows, and the single-post read."""
    def answer(name, asked):
        if name == "INSTAGRAM_USER_POSTS":
            return {"posts": accounts.get(asked["handle"], [])}
        if name == "INSTAGRAM_SEARCH_HASHTAG":
            return {"posts": list(hashtag)}
        if name == "GET_INSTAGRAM_POST" and single:
            return single
        return {"posts": []}

    return answer


def test_a_still_post_is_measured_against_still_posts_that_are_not_pinned(tool, tmp_path, monkeypatch, capsys):
    """Reels and pinned old hits have far higher numbers; counted in, they would hide the breakout."""
    mine = [grid("ana", "breakout1", 600, 10, pages=2), *usual("ana", 100),
            *(reel("ana", f"reel{n:04d}", 5_000, n + 3) for n in range(12)),
            *(grid("ana", f"pinned{n:03d}", 9_000, 200, isPinned=True) for n in range(12))]
    hidden = [grid("shy", "shyhit001", 900, 10), *usual("shy", prefix="shy"), grid("shy", "shyhidden1", 3, 20, countsHidden=True)]
    hashtag = [grid("ana", "breakout1", 600, 10, pages=2), hidden[0], {**reel("bo", "areel0001", 90_000, 5), "type": "XDTGraphVideo"},
               grid("old", "oldpost01", 9_000, 400), grid("tiny", "tinypost1", 3, 5)]
    run_cell(tool, monkeypatch, capsys, tmp_path, instagram({"ana": mine, "shy": hidden}, hashtag), "--tag", "#clogs")
    code, result, shown = run_find(tool, tmp_path, capsys, FakeWeb(tool), "--reads", str(tmp_path / "reads.json"))

    assert code == 0 and result["way"] == "getanyapi"
    assert [(p["id"], p["kind"], p["usual"], p["times"], p["compared_with"]) for p in result["posts"]] == [("breakout1", "carousel", 100, 6.0, 9)]
    steps = result["steps"]
    assert (steps["not_a_still_post"], steps["likes_hidden"], steps["too_old"], steps["too_small"]) == (1, 1, 1, 1)
    assert "breakout1 instagram @ana carousel 2 pages 6.0x" in shown


def test_competitors_are_read_first_count_from_a_lower_floor_and_once(tool, tmp_path, monkeypatch, capsys):
    rival = [grid("rival", "rivalhit1", 40, 10, paidPartnership=True), *usual("rival", 5, prefix="riv")]
    small = [grid("stranger", "smallhit1", 40, 10), *usual("stranger", 5, prefix="str")]
    file = rivals_file(tmp_path, "https://www.instagram.com/rival/", "instagram.com/Rival", "instagram.com/p/abcdef/", "a shop")
    asked, _ = run_cell(tool, monkeypatch, capsys, tmp_path, instagram({"rival": rival, "stranger": small}, [rival[0], small[0]]),
                        "--tag", "clogs", "--competitors", file)
    assert asked[0][0] == "INSTAGRAM_USER_POSTS" and asked[0][1]["handle"] == "rival"
    assert [a["handle"] for name, a in asked if name == "INSTAGRAM_USER_POSTS"] == ["rival"], "a stranger under the floor costs nothing"
    _, result, shown = run_find(tool, tmp_path, capsys, FakeWeb(tool), "--reads", str(tmp_path / "reads.json"), "--competitors", file)
    assert [(p["id"], p.get("competitor")) for p in result["posts"]] == [("rivalhit1", True)]
    assert result["steps"]["too_small"] == 10 and " AD COMPETITOR " in shown


def test_older_pages_are_read_until_there_are_enough_still_posts(tool, tmp_path, monkeypatch, capsys):
    def answer(name, asked):
        if name != "INSTAGRAM_USER_POSTS":
            return {"posts": []}
        if "cursor" not in asked:
            return {"posts": [grid("rival", "rivalhit1", 400, 10), *(reel("rival", f"reel{n:04d}", 9, n) for n in range(11))], "nextCursor": "two"}
        return {"posts": usual("rival"), "nextCursor": "three"}

    file = rivals_file(tmp_path, "instagram.com/rival")
    asked, _ = run_cell(tool, monkeypatch, capsys, tmp_path, answer, "--competitors", file)
    assert [a.get("cursor") for name, a in asked if name == "INSTAGRAM_USER_POSTS"] == [None, "two"]


def test_the_budget_ends_the_reads_and_says_so(tool, tmp_path, monkeypatch, capsys):
    asked, shown = run_cell(tool, monkeypatch, capsys, tmp_path, instagram({}), "--tag", "clogs", "--budget", "0.003")
    assert asked == [] and "the budget was used up" in shown and "LINK https://files/x" in shown


def test_searches_cannot_spend_what_the_competitors_need(tool, tmp_path, monkeypatch, capsys):
    rival = [grid("rival", "rivalhit1", 400, 10, pages=3), *usual("rival", prefix="riv")]
    file = rivals_file(tmp_path, "instagram.com/rival")
    asked, shown = run_cell(tool, monkeypatch, capsys, tmp_path, instagram({"rival": rival}),
                            *(part for n in range(30) for part in ("--search", f"clogs {n}")), "--competitors", file, "--budget", "0.006")
    assert asked[0][0] == "INSTAGRAM_USER_POSTS" and len(asked) < 31 and "the budget was used up" in shown
    assert all(float(arguments["max_cost_usd"]) <= 0.004 and arguments["idempotency_key"] for _, arguments in asked)
    assert "a long preview" not in shown


def test_the_cell_gets_every_page_of_a_winner_and_look_keeps_their_order(tool, tmp_path, monkeypatch, capsys):
    short = {**grid("ana", "breakout1", 600, 10), "productType": "carousel_container", "carouselCount": 3}
    full = {**grid("ana", "breakout1", 600, 10, pages=3), "carouselCount": 3}
    asked, _ = run_cell(tool, monkeypatch, capsys, tmp_path, instagram({"ana": [short, *usual("ana")]}, [short], full), "--tag", "clogs")
    assert [a["url"] for name, a in asked if name == "GET_INSTAGRAM_POST"] == ["https://www.instagram.com/p/breakout1/"]
    _, result, _ = run_find(tool, tmp_path, capsys, FakeWeb(tool), "--reads", str(tmp_path / "reads.json"))
    assert (result["posts"][0]["pages"], result["posts"][0]["pages_had"]) == (3, 3)
    assert "cdninstagram" not in (tmp_path / "work/find.json").read_text(encoding="utf-8")

    web = FakeWeb(tool, files={"-1.jpg": JPG + b"1", "-3.jpg": JPG + b"3", "-2.jpg": b"<html>expired</html>"})
    assert tool.main(["look", str(tmp_path / "work"), "breakout1"], web=web) == 0
    [seen] = json.loads(capsys.readouterr().out)["looked"]
    folder = Path(seen["folder"])
    assert seen["pictures"] == ["page-1.jpg", "page-3.jpg"] and seen["missing"][0].startswith("page 2:")
    assert (folder / "page-3.jpg").read_bytes() == JPG + b"3" and json.loads((folder / "post.json").read_text(encoding="utf-8"))["times"] == 12.0


@pytest.mark.parametrize("address", ["https://169.254.169.254/a.jpg", "http://x.cdninstagram.com/a.jpg",
                                     "https://cdninstagram.com.evil.example/a.jpg", "https://p16.tiktokcdn.com/a.jpg"])
def test_look_asks_only_the_platforms_own_picture_servers(tool, tmp_path, address):
    web = FakeWeb(tool, files={"a.jpg": JPG})
    pictures, missing = tool.fetch_pages(web, "instagram", [address], tmp_path)
    assert pictures == [] and web.asked == [] and "page 1" in missing[0]


def test_a_picture_server_cannot_redirect_elsewhere(tool):
    assert tool._Stay().redirect_request(None, None, 302, "", {}, "https://169.254.169.254/") is None


def test_the_free_way_finds_photo_posts_and_counts_one_post_once(tool, tmp_path, capsys):
    page = embed([(20, 40_000, True), (21, 50_000, False), *((n, 1_000, False) for n in range(3, 13))])
    web = FakeWeb(tool, {"embed/@ana": page}, {"tiktokcdn.com/20.jpg": JPG})
    file = rivals_file(tmp_path, "tiktok.com/@ana", "instagram.com/bo")
    code, result, _ = run_find(tool, tmp_path, capsys, web, "--competitors", file, "--creator", "@Ana")
    assert code == 0 and result["way"] == "free" and len([url for url in web.asked if "embed" in url]) == 1
    assert [(p["kind"], p["views"], p["times"], p["competitor"]) for p in result["posts"]] == [("photo", 40_000, 40.0, True)]
    assert result["steps"]["posts_seen"] == 12 and result["steps"]["not_a_still_post"] == 11
    assert any("Instagram @bo" in line for line in result["failed"])

    link = f"https://www.tiktok.com/@ana/photo/{tiktok_id(20)}"
    assert tool.main(["look", str(tmp_path / "work"), link, tiktok_id(20), "nonsense"], web=web) == 0
    seen = json.loads(capsys.readouterr().out)
    assert seen["looked"][0]["pictures"] == ["page-1.jpg"] and "not known" in seen["looked"][0]["missing"][0]
    assert len(seen["failed"]) == 1 and "nonsense" in seen["failed"][0]


def test_paid_tiktok_photo_posts_keep_every_page_and_the_saves_share(tool, tmp_path, monkeypatch, capsys):
    """A photo search names photo posts. A competitor's list doesn't: its winners are asked about one by one."""
    def photo(post, author, views):
        return {"id": post, "author": author, "views": views, "saves": views // 10, "createdUtc": int(NOW.timestamp() - 10 * DAY),
                "caption": "swipe", "images": [{"image": f"https://p16.tiktokcdn-us.com/{post}-{n}.jpg"} for n in (1, 2)]}

    def videos(author):
        return [{"id": f"{author}{n:06d}", "views": 1_000, "createdUtc": int(NOW.timestamp() - (n + 3) * DAY)} for n in range(9)]

    def answer(name, asked):
        if name == "TIKTOK_SEARCH_PHOTOS":
            return {"posts": [photo("7000001", "ana", 90_000)]}
        if name == "TIKTOK_PROFILE_VIDEOS":
            hits = [{**photo(post, "rival", 80_000), "images": None} for post in ("8000001", "8000002")] if asked["handle"] == "rival" else []
            return {"videos": [*hits, *videos(asked["handle"])]}
        return {"images": [{"image": "https://p16.tiktokcdn-us.com/r.jpg"}]} if asked["url"].endswith("8000001") else {"images": []}

    file = rivals_file(tmp_path, "tiktok.com/@rival")
    asked, _ = run_cell(tool, monkeypatch, capsys, tmp_path, answer, "--search", "clogs", "--competitors", file)
    assert asked[0][1]["handle"] == "rival"
    _, result, shown = run_find(tool, tmp_path, capsys, FakeWeb(tool), "--reads", str(tmp_path / "reads.json"), "--competitors", file)
    assert {p["id"]: p["pages"] for p in result["posts"]} == {"7000001": 2, "8000001": 1}, "the other winner is a video"
    assert "10.0% saved" in shown


def test_one_odd_row_loses_nothing_that_was_paid_for_and_no_account_is_read_twice(tool, tmp_path, monkeypatch, capsys):
    """A competitor's list may already hold a photo post's pictures, and any list may hold something in another form."""
    def post(name, views, days, **more):
        return {"id": name, "author": "rival", "views": views, "createdUtc": int(NOW.timestamp() - days * DAY), "caption": "swipe", **more}

    pictures = [{"image": f"https://p16.tiktokcdn-us.com/{n}.jpg"} for n in (1, 2)]

    def answer(name, asked):
        if name == "TIKTOK_PROFILE_VIDEOS":
            hits = [post("8000001", 80_000, 10, images=pictures), post("8000002", 80_000, 10), None, "odd"] if asked["handle"] == "rival" else []
            return {"videos": [*hits, *(post(f"900000{n}", 1_000, n + 3) for n in range(9))]}
        if name == "TIKTOK_PHOTOS":
            return {"images": ["https://p16.tiktokcdn-us.com/odd.jpg", None]}
        return {"posts": [None, *({**post(f"700000{n}", 90_000, 10, images=pictures), "author": who} for n, who in enumerate(("Foo", "foo")))]}

    file = rivals_file(tmp_path, "tiktok.com/@rival")
    asked, shown = run_cell(tool, monkeypatch, capsys, tmp_path, answer, "--search", "clogs", "--competitors", file)
    assert "LINK https://files/x" in shown
    assert [a["handle"] for name, a in asked if name == "TIKTOK_PROFILE_VIDEOS"] == ["rival", "Foo"]
    _, result, _ = run_find(tool, tmp_path, capsys, FakeWeb(tool), "--reads", str(tmp_path / "reads.json"), "--competitors", file)
    assert {p["id"]: p["pages"] for p in result["posts"]} == {"8000001": 2, "7000000": 2, "7000001": 2}


def test_a_competitors_photo_post_is_found_behind_its_better_videos(tool, tmp_path, monkeypatch, capsys):
    """Its list names no kinds, and a video costs a read too: one round of five must not end the search for photo posts."""
    def answer(name, asked):
        if name == "TIKTOK_PROFILE_VIDEOS":
            hits = [(f"800000{n}", 90_000 - n, 10) for n in range(7)] + [("8000009", 50_000, 10)]
            return {"videos": [{"id": post, "views": views, "createdUtc": int(NOW.timestamp() - days * DAY)}
                               for post, views, days in [*hits, *((f"90000{n:02d}", 1_000, n + 3) for n in range(12))]]}
        return {"images": [{"image": "https://p16.tiktokcdn-us.com/r.jpg"}] if asked["url"].endswith("8000009") else []}

    file = rivals_file(tmp_path, "tiktok.com/@rival")
    asked, _ = run_cell(tool, monkeypatch, capsys, tmp_path, answer, "--competitors", file)
    assert len([1 for name, _ in asked if name == "TIKTOK_PHOTOS"]) == 8
    _, result, _ = run_find(tool, tmp_path, capsys, FakeWeb(tool), "--reads", str(tmp_path / "reads.json"), "--competitors", file)
    assert [p["id"] for p in result["posts"]] == ["8000009"]


def test_a_still_post_stays_one_when_its_pages_or_their_types_are_missing(tool, tmp_path, monkeypatch, capsys):
    untyped = grid("ana", "untyped01", 600, 10)
    del untyped["media"][0]["type"]
    mixed = grid("ana", "mixed0001", 700, 10, pages=3)
    mixed["media"][1].update(type="video", url="https://x.cdninstagram.com/clip.mp4")
    hit = {"id": "7000001", "author": "bo", "views": 90_000, "createdUtc": int(NOW.timestamp() - 10 * DAY), "caption": "swipe"}
    of_instagram = instagram({"ana": [untyped, mixed, *usual("ana")]}, [untyped, mixed], mixed)

    def answer(name, asked):
        if name == "TIKTOK_SEARCH_PHOTOS":
            return {"posts": [hit]}
        if name == "TIKTOK_PROFILE_VIDEOS":
            return {"videos": [hit, *({**hit, "id": f"900000{n}", "views": 1_000} for n in range(9))]}
        return {"images": []} if name == "TIKTOK_PHOTOS" else of_instagram(name, asked)

    run_cell(tool, monkeypatch, capsys, tmp_path, answer, "--search", "clogs", "--tag", "clogs")
    reads = json.loads((tmp_path / "reads.json").read_text(encoding="utf-8"))
    assert {p["id"]: p["kind"] for p in reads["posts"]} == {"untyped01": "image", "mixed0001": "carousel", "7000001": "photo"}
    assert not [url for p in reads["posts"] for url in p["images"] if url.endswith(".mp4")]
    _, result, _ = run_find(tool, tmp_path, capsys, FakeWeb(tool), "--reads", str(tmp_path / "reads.json"))
    assert {p["id"] for p in result["posts"]} == {"untyped01", "mixed0001", "7000001"}


def test_a_read_that_failed_without_a_price_counts_towards_the_budget(tool, tmp_path, monkeypatch, capsys):
    def answer(name, asked):
        raise TimeoutError("no answer")

    run_cell(tool, monkeypatch, capsys, tmp_path, answer, "--search", "clogs")
    reads = json.loads((tmp_path / "reads.json").read_text(encoding="utf-8"))
    assert (reads["calls"], reads["cost_usd"]) == (1, 0.0005)


def test_no_field_in_another_form_ends_the_run(tool, tmp_path, monkeypatch, capsys):
    """Every field that is read, with every odd value, in the searches, the accounts' lists and the single reads."""
    values = ("1.2K", "", "12", -1, 2.5, 10**20, True, [], ["x"], {}, {"x": 1}, None)
    photo = {"id": "7000001", "author": "bo", "authorHandle": "bo", "username": "bo", "views": 90_000, "likes": 9, "comments": 1, "saves": 5,
             "shares": 1, "authorFollowers": 10, "createdUtc": int(NOW.timestamp() - 10 * DAY), "caption": "swipe", "title": "t",
             "paidPartnership": False, "isPinned": False, "images": [{"image": "https://p16.tiktokcdn-us.com/1.jpg"}]}
    still = {**grid("ana", "breakout1", 600, 10, pages=2), "type": "Sidecar", "displayUrl": "https://x.cdninstagram.com/d.jpg", "views": None,
             "author": "ana", "authorHandle": "ana", "countsHidden": False, "isAd": False, "isPinned": False, "paidPartnership": False}

    def odd(row, name):
        rows = [{**row, "author": name, "authorHandle": name, "username": name, field: value} for field in row for value in values]
        rows += [{**row, "author": name, "username": name, pages: [{**row[pages][0], field: value}]} for pages in ("images", "media") if pages in row
                 for field in row[pages][0] for value in values]
        for number, item in enumerate(rows):
            for field in ("id", "shortcode"):
                if field in item and item[field] == row[field]:
                    item[field] = f"{number + 5_000_000}"
            if "url" in item and item["url"] == row["url"]:  # an odd post must not pass for the good one by its link
                item["url"] = f"https://www.instagram.com/p/{number + 5_000_000}/"
        return rows

    tiktoks, stills = odd(photo, "oddtok"), odd(still, "oddgram")

    def answer(name, asked):
        if name == "TIKTOK_SEARCH_PHOTOS":
            return {"posts": [*tiktoks, photo]}
        if name == "TIKTOK_PROFILE_VIDEOS":
            return {"videos": [{**photo, "id": f"900000{n}", "views": 1_000} for n in range(9)] if asked["handle"] == "bo" else tiktoks}
        if name == "INSTAGRAM_USER_POSTS":
            return {"posts": [still, *usual("ana")] if asked["handle"] == "ana" else stills, "nextCursor": ["x"]}
        if name == "GET_INSTAGRAM_POST":
            return stills[len(asked["url"]) % len(stills)]
        return {"images": ["x", {"image": []}]} if name == "TIKTOK_PHOTOS" else {"posts": [*stills, still]}

    file = rivals_file(tmp_path, "tiktok.com/@oddrival", "instagram.com/oddrival")
    _, shown = run_cell(tool, monkeypatch, capsys, tmp_path, answer, "--search", "clogs", "--tag", "clogs", "--competitors", file)
    assert "LINK https://files/x" in shown
    _, result, _ = run_find(tool, tmp_path, capsys, FakeWeb(tool), "--reads", str(tmp_path / "reads.json"), "--competitors", file)
    assert {"7000001", "breakout1"} <= {p["id"] for p in result["posts"]}


def good_price(data):
    return {"data": {"output": {"data": data}}, "instant_charge": {"amount": "0.000250"}}


@pytest.mark.parametrize("whole", ["an error text", ["x"], {"data": "x"}, {"data": {"output": ["x"]}}, good_price("x"), good_price(["x"]),
                                   good_price({"posts": "x"}), {**good_price({"posts": []}), "instant_charge": "x"},
                                   {**good_price({"posts": []}), "instant_charge": {"amount": "free"}}])
def test_no_answer_in_another_form_ends_the_run(tool, tmp_path, monkeypatch, capsys, whole):
    breakout = grid("ana", "breakout1", 600, 10)
    of_instagram = instagram({"ana": [breakout, *usual("ana")]}, [breakout])
    _, shown = run_cell(tool, monkeypatch, capsys, tmp_path, lambda name, asked: (whole, None) if "TIKTOK" in name else of_instagram(name, asked),
                        "--search", "clogs", "--tag", "clogs")
    assert "LINK https://files/x" in shown
    _, result, _ = run_find(tool, tmp_path, capsys, FakeWeb(tool), "--reads", str(tmp_path / "reads.json"))
    assert [p["id"] for p in result["posts"]] == ["breakout1"]


def test_a_hit_keeps_its_account_whatever_the_field_is_called(tool, tmp_path, monkeypatch, capsys):
    def renamed(row, old, new):
        return {**{key: value for key, value in row.items() if key != old}, new: row[old]}

    hit = {"id": "7000001", "author": "bo", "views": 90_000, "createdUtc": int(NOW.timestamp() - 10 * DAY)}
    still = renamed(grid("ana", "breakout1", 600, 10), "username", "authorHandle")
    of_instagram = instagram({}, [still])
    run_cell(tool, monkeypatch, capsys, tmp_path, lambda name, asked: {"posts": [renamed(hit, "author", "authorHandle")]}
             if name == "TIKTOK_SEARCH_PHOTOS" else of_instagram(name, asked), "--search", "clogs", "--tag", "clogs")
    reads = json.loads((tmp_path / "reads.json").read_text(encoding="utf-8"))
    assert {p["id"]: p["creator"] for p in reads["posts"]} == {"7000001": "bo", "breakout1": "ana"}


def test_an_unknown_view_count_does_not_lower_what_is_usual(tool):
    page = embed([(20, 40_000, True), *((n, 20_000, False) for n in range(3, 11)), *((n, None, False) for n in range(11, 16))])
    posts, rows = tool.creator_posts(FakeWeb(tool, {"embed/@ana": page}), "ana")
    assert tool.rule.judge("tiktok", posts[0]["id"], 40_000, rows, NOW.timestamp()) == (20_000, 2.0, 8)
    assert tool.handles(["m.tiktok.com/@foo", "https://m.tiktok.com/@bar?x=1"]) == ["foo", "bar"]


def test_a_failed_upload_still_tells_what_was_read_and_where_it_is(tool, tmp_path, monkeypatch, capsys):
    def upload(path):
        raise OSError("no room")

    _, shown = run_cell(tool, monkeypatch, capsys, tmp_path, instagram({}), "--tag", "clogs", upload=upload)
    assert "READS 0 posts" in shown and f"it is in {tmp_path / 'reads.json'}" in shown and "no room" in shown


def test_tiktoks_own_page_decides_that_a_post_is_a_photo_post(tool, tmp_path, capsys):
    """The paid read gave no pictures and called it a video; the free page shows a photo post."""
    photo, when = tiktok_id(20), int((NOW - dt.timedelta(days=20)).timestamp())
    post = {"platform": "tiktok", "id": photo, "creator": "ana", "kind": "video", "views": 41_000, "saves": 410, "likes": 1, "comments": 1,
            "posted": when, "text": "swipe", "paid": False, "hidden": False, "images": [], "pages": None, "found_by": ["clogs"]}
    reads = tmp_path / "reads.json"
    reads.write_text(json.dumps({"posts": [post], "accounts": {}, "competitors": [], "calls": 1, "cost_usd": 0, "failed": []}), encoding="utf-8")
    web = FakeWeb(tool, {"embed/@ana": embed([(20, 40_000, True), *((n, 1_000, False) for n in range(3, 13))])})
    _, result, _ = run_find(tool, tmp_path, capsys, web, "--reads", str(reads), "--creator", "ana")
    assert [(p["id"], p["kind"], p["views"], p["saves"], p["pages_had"]) for p in result["posts"]] == [(photo, "photo", 41_000, 410, 1)]


def test_a_second_look_keeps_the_pictures_when_the_links_have_ended(tool, tmp_path):
    links = [f"https://x.cdninstagram.com/{n}.jpg" for n in (1, 2)]
    assert tool.fetch_pages(FakeWeb(tool, files={"1.jpg": JPG, "2.jpg": JPG}), "instagram", links, tmp_path)[0] == ["page-1.jpg", "page-2.jpg"]
    assert tool.fetch_pages(FakeWeb(tool), "instagram", links, tmp_path)[0] == []
    assert sorted(path.name for path in tmp_path.glob("page-*")) == ["page-1.jpg", "page-2.jpg"]
    assert tool.fetch_pages(FakeWeb(tool, files={"2.jpg": JPG}), "instagram", links, tmp_path)[0] == ["page-2.jpg"]
    assert [path.name for path in tmp_path.glob("page-*")] == ["page-2.jpg"], "pages of two looks must not mix"


def test_a_converter_that_hangs_keeps_the_picture_and_the_other_pages(tool, tmp_path, monkeypatch):
    def hangs(command, **_):
        raise tool.subprocess.TimeoutExpired(command, 60)

    monkeypatch.setattr(tool.shutil, "which", lambda name: name)
    monkeypatch.setattr(tool.subprocess, "run", hangs)
    web = FakeWeb(tool, files={"1.jpg": b"\0\0\0\x18ftypheic", "2.jpg": JPG})
    pictures, missing = tool.fetch_pages(web, "instagram", [f"https://x.cdninstagram.com/{n}.jpg" for n in (1, 2)], tmp_path)
    assert pictures == ["page-1.heic", "page-2.jpg"] and "no converter" in missing[0]


def test_only_tiktoks_own_pages_count_towards_giving_up_on_it(tool, monkeypatch):
    def too_many(request, **_):
        raise tool.HTTPError(request.full_url, 429, "", {}, None)

    monkeypatch.setattr(tool.time, "sleep", lambda seconds: None)
    monkeypatch.setattr(tool, "build_opener", lambda *_: type("Opener", (), {"open": staticmethod(too_many)}))
    monkeypatch.setattr(tool, "urlopen", too_many)
    web = tool.Web()
    for _ in range(tool.REFUSALS + 1):
        with pytest.raises(tool.Unread, match="answered 429"):
            web.file("https://p16.tiktokcdn.com/a.jpg")
    for _ in range(tool.REFUSALS):
        with pytest.raises(tool.Unread, match="answered 429"):
            web.page("https://www.tiktok.com/embed/@ana")
    with pytest.raises(tool.Unread, match="refuses more requests"):
        web.page("https://www.tiktok.com/embed/@ana")


def test_a_wrong_reads_file_is_noticed_before_anything_is_read(tool, tmp_path):
    web = FakeWeb(tool)
    (tmp_path / "reads.json").write_text("<html>expired</html>", encoding="utf-8")
    with pytest.raises(SystemExit, match="isn't the file"):
        tool.main(["find", str(tmp_path / "work"), "--reads", str(tmp_path / "reads.json"), "--creator", "ana"], web=web, now=NOW)
    assert web.asked == []
