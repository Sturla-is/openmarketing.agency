"""Checks and saves a comment on somebody else's post, which the founder posts by hand.

Usage:
  python3 -I outside_comment.py gate <input.json> <output.json> [--claims VERDICT.json]
  python3 -I outside_comment.py pack <input.json> <output.json>          the input of the claim check
  python3 -I outside_comment.py publication <input.json> <output.json> --now ISO --log LOG.json --per-day N
                                [--claims VERDICT.json] [--rewrite]      the draft for `publications save`

The shared gates (gates.py) check truth, voice and the platform's limits. This program adds what a comment on a
stranger's post needs: something of its own, no praise opener, no product, and not the same words as the last ones.
"""
import argparse
from contextlib import contextmanager
from datetime import datetime, timedelta
import json
import os
import re
import sys

try:
    import fcntl
except ImportError:  # Windows has no flock
    fcntl = None

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))  # -I leaves the script's own folder out
import claimcheck  # noqa: E402
import gates  # noqa: E402

GOOD_FOR = {"x": timedelta(hours=24), "linkedin": timedelta(hours=72)}  # how long a comment on a post is worth it
TIME_TO_POST = timedelta(hours=12)  # the founder needs this much of it left
SAME_PERSON = timedelta(days=3)
MAX_LINKEDIN = 600
OPENER_WORDS = 4
PRAISE = re.compile(
    r"^\W*(?:(?:what an? |such an? |really |very )?(?:great|good|nice|amazing|awesome|excellent|fantastic|brilliant|insightful)"
    r" (?:post|point|question|read|insight|insights|take|share|thread|stuff|advice)\b|love (?:this|it)\b|so true\b|this[.!]|"
    r"well said\b|spot on\b|absolutely(?=\W*$|[.!,])|totally agree\b|couldn['’]t agree more\b|100 ?%(?=\W*$|[.!,])|thanks for sharing\b|"
    r"congrat(?:s|ulations)\b)", re.I)
PITCH = re.compile(r"\b(?:dm me|message me|check (?:out )?my (?:profile|bio)|link in (?:my )?bio|(?:we|i) (?:built|made) an? (?:tool|app|product))\b", re.I)


def words(text):
    return re.findall(r"[\w'’]+", (text or "").lower())


def as_reply(inp, out):
    """The input and the output in the form the shared gates know: a reply under a post."""
    limits = dict(inp.get("limits") or {})
    said = [*(inp.get("recent") or []), *(r.get("text") or "" for r in (inp.get("post") or {}).get("replies") or [])]
    limits["used_lines"] = [*(limits.get("used_lines") or []), *said]
    brief = {**(inp.get("brief") or {}), "link_allowed": False}
    return ({**inp, "brief": brief, "limits": limits},
            {**out, "function": "comment-reply", "kind": "other", "flag_founder": False, "note_for_founder": out.get("why")})


def check(inp, out, verdict=None):
    if out.get("function") != "post-comment" or out.get("status") not in ("ok", "skip"):
        return ["FAIL complete  output: function must be 'post-comment' and status 'ok' or 'skip'"], []
    fails, warns = gates.check(*as_reply(inp, out), verdict=verdict)
    if out["status"] == "skip":
        return fails, warns
    post, brand = inp.get("post") or {}, inp.get("brand") or {}
    if post.get("platform") not in GOOD_FOR:
        fails.append(f"FAIL complete  post: platform must be one of {sorted(GOOD_FOR)}")
    openers = {tuple(words(text)[:OPENER_WORDS]) for text in inp.get("recent") or []}
    for draft in out.get("drafts") or []:
        text = draft.get("text") or ""
        found = []
        if PRAISE.search(text):
            found.append(f"opens with praise: {PRAISE.search(text).group(0).strip()!r}; start with the point")
        if PITCH.search(text):
            found.append(f"a pitch: {PITCH.search(text).group(0)!r}")
        name = (brand.get("name") or "").strip()
        if name and re.search(rf"(?<!\w){re.escape(name)}(?!\w)", text, re.I):
            found.append(f"names the product {name!r}")
        site = re.sub(r"^https?://(?:www\.)?", "", str(brand.get("url") or "").strip().lower()).split("/")[0]
        if site and site in text.lower():
            found.append(f"names the product's site {site!r}")
        if any("brand" in (claim.get("ids") or []) for claim in draft.get("claims") or []):
            found.append("a claim rests on `brand`: a comment never tells about the product, also not without its name")
        if not draft.get("uses") and "?" not in text:
            found.append("adds nothing of the founder's: use a named item or ask one specific question, else skip")
        if tuple(words(text)[:OPENER_WORDS]) in openers:
            found.append("opens like one of the founder's last comments")
        if post.get("platform") == "linkedin" and len(text) > MAX_LINKEDIN:
            found.append(f"{len(text)} characters; a comment here has {MAX_LINKEDIN} at most")
        fails += [f"FAIL comment   draft {draft.get('label')}: {line}" for line in found]
    return fails, warns


def pack(inp, out):
    """What the claim checker may see. The post is somebody else's, so its words are theirs and not checked facts."""
    found = claimcheck.pack(*as_reply(inp, out), "P1")
    for item in found["items"]:
        if item.get("id") == "post":
            item["source"] = "a public post by somebody else: it holds only what its author says"
    return found


def instant(text):
    """The time with the offset it was given in, so that a day is the day there."""
    at = datetime.fromisoformat(str(text).replace("Z", "+00:00"))
    if at.tzinfo is None:
        raise ValueError(f"{text!r} needs its offset, such as 2035-01-01T09:00:00Z")
    return at


def person(entry):
    """Who wrote the post, by their handle when it is known: a display name changes."""
    name = entry.get("handle") or entry.get("author") or ""
    return f"{entry.get('platform')}:{' '.join(str(name).lower().lstrip('@').split())}"


@contextmanager
def locked(path):
    """One program at a time reads and writes the log, so that two comments made together both count."""
    with open(path + ".lock", "w", encoding="utf-8") as file:
        if fcntl:
            fcntl.flock(file, fcntl.LOCK_EX)
        yield


def publication(inp, out, now, log, per_day, rewrite=False, verdict=None):
    """(draft, log entry), or ValueError with the reason this comment is not saved."""
    fails, _ = check(inp, out, verdict)
    if fails:
        raise ValueError("the gates fail:\n" + "\n".join(fails))
    if out["status"] != "ok":
        raise ValueError("the writer skipped this post")
    draft = next(d for d in out["drafts"] if d.get("label") == out.get("pick"))
    if draft.get("claims") and verdict is None:
        raise ValueError("run the claim check first and pass its verdict with --claims")
    post = inp["post"]
    if not all(str(post.get(key) or "").strip() for key in ("id", "author", "text", "created_at")) \
            or not str(post.get("url") or "").startswith("https://"):
        raise ValueError("post needs id, author, text, created_at and an https url, so the founder can open it")
    posted = instant(post["created_at"])
    post_by = posted + GOOD_FOR[post["platform"]]
    entry = {"post": str(post["id"]), "platform": post["platform"], "author": post["author"],
             **({"handle": post["author_handle"]} if post.get("author_handle") else {}), "url": post["url"],
             "at": now.isoformat(), "text": draft["text"]}
    if post["platform"] == "x" and not entry.get("handle"):
        raise ValueError("an X post needs author_handle, which names the person whatever their display name is")
    same = [e for e in log if (e.get("platform"), e.get("post")) == (entry["platform"], entry["post"])]
    others = [e for e in log if e not in same]
    if same and not rewrite:
        raise ValueError("this post is already in the log; --rewrite builds its comment again")
    if not same:
        if post_by - now < TIME_TO_POST:
            raise ValueError("the post is too old: the founder would comment after the talk is over")
        if any(person(e) == person(entry) and now - instant(e["at"]) < SAME_PERSON for e in others):
            raise ValueError(f"a comment for {post['author']} was made in the last {SAME_PERSON.days} days")
        if sum(instant(e["at"]).astimezone(now.tzinfo).date() == now.date() for e in others) >= per_day:
            raise ValueError(f"the day's {per_day} comments are made")
    elif post_by <= now:
        raise ValueError("the post is too old now")
    entry["at"] = same[0]["at"] if same else entry["at"]
    target = {"id": entry["post"], "type": "post", "url": post["url"], "author_name": str(post["author"])[:256],
              **({"author_handle": str(post["author_handle"]).lstrip("@")[:256]} if post.get("author_handle") else {}),
              "text": post["text"][:8000], "posted_at": posted.isoformat(), "elsewhere": True}
    result = {"kind": "reply", "platform": post["platform"], "delivery": "person", "scheduled_at": now.isoformat(),
              "post_by": post_by.isoformat(), "content": {"text": draft["text"]}, "target": target,
              "checks": ["Passed the comment checks", "You post it from your account"]}
    if (out.get("why") or "").strip():
        result["rationale"] = out["why"].strip()[:600]
    return result, [*others, entry]


def load(path):
    with open(path, encoding="utf-8") as file:
        return json.load(file)


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("command", choices=("gate", "pack", "publication"))
    parser.add_argument("input")
    parser.add_argument("output")
    parser.add_argument("--claims")
    parser.add_argument("--now")
    parser.add_argument("--log")
    parser.add_argument("--per-day", type=int)
    parser.add_argument("--rewrite", action="store_true")
    args = parser.parse_args()
    inp, out = load(args.input), load(args.output)
    verdict = load(args.claims) if args.claims else None
    if args.command == "pack":
        print(json.dumps(pack(inp, out), indent=1, ensure_ascii=False))
        return 0
    if args.command == "gate":
        fails, warns = check(inp, out, verdict)
        print("\n".join([*fails, *warns, "FAILED" if fails else "PASSED"]))
        return 1 if fails else 0
    if not args.now or not args.log or not args.per_day or args.per_day < 1:
        parser.error("publication needs --now, --log and --per-day")
    try:
        with locked(args.log):
            log = load(args.log) if os.path.exists(args.log) else []
            draft, log = publication(inp, out, instant(args.now), log, args.per_day, args.rewrite, verdict)
            with open(args.log + ".new", "w", encoding="utf-8") as file:
                json.dump(log, file, indent=1, ensure_ascii=False)
            os.replace(args.log + ".new", args.log)
    except ValueError as error:
        print(f"outside_comment: not saved: {error}", file=sys.stderr)
        return 1
    print(json.dumps(draft, indent=1, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    sys.exit(main())
