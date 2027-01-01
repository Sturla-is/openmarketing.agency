"""``hermes --run-module hermes_cli.oma_workspace.<module> ...``: previews, public files, Console links, the owner's
preferences, the chat desk and OMA's skill helpers. ``hermes_cli.oma_campaigns.owner_timezone`` is in ``publications.py``.

A campaign agent names only its own campaign. A skill helper always runs from the release: this module is also the
launcher that starts it (``python -m hermes_cli.oma_broker.commands.workspace <helper> ...``), because the copy in a
profile's skills can be changed by an agent. The folder a helper works on must be the caller's own.
"""

from __future__ import annotations

from collections.abc import Iterator
from functools import partial
from io import BytesIO
import os
from pathlib import Path
import re
import runpy
import sys
from typing import Any

from ..protocol import Caller, Event, FilePart, Refused, Request, Rule
from ..runner import run_command, run_hermes
from ..table import Args, FileArg, everyone, find, roles

_PACKAGE = "hermes_cli.oma_workspace"
SKILL_SCRIPT = ("--run-module", f"{_PACKAGE}.skill_script")
_SLUG = re.compile(r"[a-z0-9]+(?:-[a-z0-9]+)*")
_TARGET = re.compile(r"[A-Za-z0-9][A-Za-z0-9._-]{0,99}")
_FILE_ID = re.compile(r"[a-f0-9]{32}")
_HOURS = 3600.0

REFUSED = {
    ("old_releases",): "OMA removes old releases.",
    ("onboarding_ready",): "OMA checks the keys before onboarding starts.",
    ("server",): "OMA runs the workspace server.",
    ("sync_standalone",): "OMA runs it when it installs.",
}


# ---------------------------------------------------------------------------- campaigns

def _own_campaign(caller: Caller, name: str | None) -> None:
    if name is not None and caller.session.role == "campaign" and name != caller.session.campaign_id:
        raise Refused(f"You can only use your own campaign, {caller.session.campaign_id}.")


def _first_campaign(caller: Caller, args: Args) -> None:
    _own_campaign(caller, args.positionals[0] if args.positionals else None)


def _board_link(caller: Caller, args: Args) -> None:
    if args.positionals:
        _own_campaign(caller, args.positionals[0].removeprefix("campaign-"))


def _previews_list(caller: Caller, request: Request) -> Iterator[Event]:
    """Without a campaign the real command lists every campaign's previews."""
    _, parsed = find(request, caller)
    own = caller.session.campaign_id
    yield from run_hermes(caller, request, (*parsed.argv, own) if own and not parsed.args.positionals else parsed.argv)


def _public_delete(caller: Caller, args: Args) -> None:
    from hermes_cli.oma_workspace import public_files

    if caller.subagent:
        raise Refused("A subagent can't take files offline. Leave it to the agent that started you.")
    file_id = args.positionals[0] if args.positionals else ""
    if not _FILE_ID.fullmatch(file_id):
        raise Refused("Give the ID that `public_files publish` returned.")
    if caller.session.role != "campaign":
        return
    # Without a record of who published a file, no campaign can delete it.
    owned_by = getattr(public_files, "owned_by", None)
    if owned_by is None or not owned_by(caller.session.home, file_id, caller.session.campaign_id):
        raise Refused(f"Your campaign didn't publish {file_id}. Ask the owner to have it taken offline.")


def _desk(caller: Caller, args: Args) -> None:
    if caller.subagent or caller.turn not in ("owner", "oma"):
        raise Refused("Only the default agent decides this, in the owner's chat.")


# ---------------------------------------------------------------------------- skill helpers

_SCRIPTS = {
    "board": ("oma-onboarding", "board.py"),
    "collect": ("oma-creatives", "collect.py"),
    "plays": ("oma-campaigns", "plays.py"),
    "validate-creatives": ("oma-creatives", "validate_creatives.py"),
    "validate-competitors": ("oma-competitors", "validate_competitors.py"),
    "validate-search": ("oma-brand", "validate_search.py"),
    "visual-reference": ("oma-brand", "camofox_visual_reference.py"),
}


def shipped_script(helper: str) -> Path:
    from hermes_cli._startup_fast import project_root_str

    skill, name = _SCRIPTS[helper]
    return Path(project_root_str()) / "oma-bundle" / "skills" / "oma" / skill / "scripts" / name


def _seen_script(helper: str) -> Path:
    """The same script in the OMA folder's own bundle, when it is there and unchanged. Sessions can read that folder and
    never write it, so a path the helper prints (a template, a play's rules) can be opened in the container, and one it
    saves is still right after an update."""
    from hermes_cli.oma_workspace.paths import managed_path
    from hermes_constants import get_hermes_home

    shipped = shipped_script(helper)
    try:
        seen = managed_path(get_hermes_home().resolve(), "oma-bundle", *shipped.parts[-5:])
        return seen if seen.read_bytes() == shipped.read_bytes() else shipped
    except (OSError, ValueError):
        return shipped


def main(argv: list[str] | None = None) -> int:
    helper, *rest = sys.argv[1:] if argv is None else argv
    script = _seen_script(helper)
    sys.argv = [str(script), *rest]
    runpy.run_path(str(script), run_name="__main__")
    return 0


def _helper(caller: Caller, request: Request, *, hours: float = 0.5) -> Iterator[Event]:
    rule, parsed = find(request, caller)
    argv = list(parsed.argv)
    argv[argv.index(SKILL_SCRIPT[1])] = __name__
    if rule.words[2:] == ("board", "start"):
        argv = [_kept_file(caller, token, request) if isinstance(token, FileArg) and _is_given(argv, i) else token
                for i, token in enumerate(argv)]
    yield from run_hermes(caller, request, argv, timeout=hours * _HOURS)


def _is_given(argv: list[str], i: int) -> bool:
    token = argv[i]
    return isinstance(token, FileArg) and (token.prefix == "--file=" or argv[i - 1] == "--file")


def _kept_file(caller: Caller, token: FileArg, request: Request) -> str:
    """A file the owner gave at onboarding. Cards read it for days, so it is kept where the Console keeps such files,
    and giving the same file again finds the same copy: a repeated ``start`` must name the same files."""
    from hermes_cli.oma_workspace import uploads
    from hermes_cli.oma_workspace.errors import WorkspaceError
    from hermes_cli.oma_workspace.paths import managed_path

    home = caller.session.home
    folder = managed_path(home, "oma", "uploads", "onboarding")
    given = Path(token.path)
    if given.parent.parent == folder:  # one that is kept already, as ``status`` names it
        try:
            kept = uploads.onboarding_file(home, given.parent.name)
        except WorkspaceError as error:
            raise Refused(str(error)) from None
        if kept.name == given.name:
            return f"{token.prefix}{kept}"
    data = request.files.get(token.path, FilePart(missing=True)).data
    if not data:
        raise Refused(f"There is no file {token.path}, or it is empty.")
    name = uploads._file_name(token.path)
    for entry in sorted(folder.iterdir()) if folder.is_dir() else ():
        same = entry / name
        if uploads.UPLOAD_ID.fullmatch(entry.name) and not entry.is_symlink() and not same.is_symlink() \
                and same.is_file() and same.stat().st_size == len(data) and same.read_bytes() == data:
            return f"{token.prefix}{same}"
    try:
        upload = uploads.start(home, {"name": name, "type": "", "size": len(data)}, "onboarding")
        for at in range(0, len(data), uploads.CHUNK_MAX):
            chunk = data[at:at + uploads.CHUNK_MAX]
            upload = uploads.append(home, upload["id"], at, BytesIO(chunk), len(chunk), "onboarding")
    except WorkspaceError as error:
        raise Refused(str(error), 1) from None
    return f"{token.prefix}{upload['path']}"


def _folder(caller: Caller, args: Args, *, at: int = 0, brand: bool = False) -> None:
    """The folder argument is the caller's own OMA folder, written in full, and holds no way out of it."""
    home = caller.session.home
    part = "/oma/brand" if brand else ""
    given = args.positionals[at].rstrip("/") if len(args.positionals) > at else ""
    if given not in (f"{home}{part}", f"{home.resolve()}{part}"):
        raise Refused(f"This works only on your own folder: {home}{part}")
    _no_links_out(home)


def _no_links_out(home: Path) -> None:
    """The helpers read and write these folders on the host, and the default agent's session can write to them too
    (``sessions._wanted``): a link there could lead a helper to a key."""
    for name in ("brand", "playbook", "plays", "staging"):
        top = home / "oma" / name
        if top.is_symlink():
            raise Refused(f"{top} is a link. Replace it with the folder itself.")
        root = top.resolve()
        for parent, folders, files in os.walk(top):
            for entry in (*folders, *files):
                path = Path(parent) / entry
                if path.is_symlink() and not path.resolve().is_relative_to(root):
                    raise Refused(f"{path} is a link that leads out of its folder. Replace it with a copy.")


def _target(caller: Caller, args: Args, *, at: int) -> None:
    """``collect`` and ``validate-creatives``: the brand folder, then whose posts."""
    _folder(caller, args, at=at, brand=True)
    target = args.positionals[at + 1] if len(args.positionals) > at + 1 else ""
    if not _TARGET.fullmatch(target):
        raise Refused(f"{target!r} isn't the ID of a brand. Use own, or a competitor's ID.")


def _plays(caller: Caller, args: Args) -> None:
    """Plays are read from, and a new one is written to, the caller's own ``oma/plays``."""
    home = caller.session.home
    for given in args.values("--home"):
        if given.rstrip("/") not in (str(home), str(home.resolve())):
            raise Refused(f"This works only on your own folder: {home}")
    for name in (*args.positionals, *args.values("--from"), *args.values("--play")):
        if not _SLUG.fullmatch(name):
            raise Refused(f"{name!r} isn't the ID of a play or a campaign.")
    _no_links_out(home)


def _campaign_ids(caller: Caller, args: Args) -> None:
    _folder(caller, args)
    for name in (*args.positionals[1:2], *args.values("--leave-out")):
        if not _SLUG.fullmatch(name):
            raise Refused(f"{name!r} isn't the ID of a campaign.")


def _provision(caller: Caller, args: Args) -> None:
    """The owner asks for it, or onboarding's own schedule runs it every ten minutes."""
    _folder(caller, args)
    if caller.owner_turn or (caller.turn == "schedule" and args.has("--when-ready") and not caller.subagent):
        return
    raise Refused("Campaigns are installed when the owner asks for it. OMA also does it by itself when a plan is ready.")


# ---------------------------------------------------------------------------- the list

def _module(name: str, words: str, help: str, *, options: str = "", values: str = "", positionals: int | None = 0,
            files: str = "", allow=everyone, check=None, handler=run_command, owner_turn: bool = False) -> Rule:
    return Rule("hermes", ("--run-module", f"{_PACKAGE}.{name}", *words.split()), handler, allow,
                options=frozenset(options.split()), values=frozenset(values.split()), files=frozenset(files.split()),
                positionals=positionals, check=check, owner_turn=owner_turn, help=help)


def _files_and_links() -> list[Rule]:
    team = roles("default", "campaign")
    return [
        _module("previews", "publish", "Publish a folder or file for the owner to review", values="--title --entry",
                positionals=3, files="@2", allow=team, check=_first_campaign),
        _module("previews", "list", "List published previews", positionals=1, allow=team, check=_first_campaign,
                handler=_previews_list),
        _module("public_files", "publish", "Put a file or folder online for anyone", positionals=1, files="@0", allow=team),
        _module("public_files", "delete", "Take your published files offline", positionals=1, allow=team,
                check=_public_delete),
        _module("public_files", "list", "List your campaign's published files", allow=team),
        _module("links", "approval", "Link to one approval", positionals=2, check=_first_campaign),
        _module("links", "approvals", "Link to the approvals", positionals=1, check=_first_campaign),
        _module("links", "blocked", "Link to a blocked card", positionals=2, check=_board_link),
        _module("links", "campaign", "Link to a campaign", positionals=2, check=_first_campaign),
        _module("links", "chat", "Link to a chat", positionals=1),
        _module("links", "preview", "Link to a preview", positionals=3, check=_first_campaign),
    ]


def _owner_side() -> list[Rule]:
    default = roles("default")
    asked: dict[str, Any] = {"allow": default, "owner_turn": True}
    return [
        _module("chat_desk", "ask", "Ask the owner about a blocked card now", values="--say", positionals=1, allow=default,
                check=_desk),
        _module("chat_desk", "hold", "Keep a blocked card for the daily summary", values="--say", positionals=1,
                allow=default, check=_desk),
        _module("preferences", "show", "Show how the owner wants OMA to work with them", allow=default),
        _module("preferences", "quiet", "Set the owner's quiet hours", positionals=2, **asked),
        _module("preferences", "approvals", "Set when drafts come for approval", positionals=None, **asked),
        _module("preferences", "mute", "Keep a topic out of the chats", values="--campaign", positionals=1, **asked),
        _module("preferences", "unmute", "Send a topic to the chats again", values="--campaign", positionals=1, **asked),
        _module("preferences", "note", "Save what the owner asked for, from stdin", values="--campaign", **asked),
        _module("preferences", "forget", "Remove a note", positionals=1, **asked),
    ]


def _helpers() -> list[Rule]:
    def helper(words: str, help: str, *, hours: float = 0.5, **known) -> Rule:
        return _module("skill_script", words, help, allow=roles("default"), handler=partial(_helper, hours=hours), **known)

    home: dict[str, Any] = {"positionals": 1, "check": _folder}
    asked: dict[str, Any] = {"owner_turn": True}
    brand = partial(_target, at=0)

    def plays(words: str, help: str, *, options: str = "", values: str = "", positionals: int = 0) -> Rule:
        return helper(f"plays {words}", help, options=f"--json {options}", values=f"--home {values}",
                      positionals=positionals, check=_plays)

    return [
        plays("list", "List the plays"),
        plays("show", "Show where a play's files are", positionals=1),
        plays("new", "Start a play of your own", options="--blank", values="--from", positionals=1),
        plays("validate", "Check plays", positionals=1),
        plays("ideas", "List campaign ideas", values="--section --play"),
        plays("jobs", "Draft an agent's jobs", values="--play --sources --timezone --agent", positionals=1),
        helper("board status", "Show how onboarding is going", **home),
        helper("board start", "Start onboarding", values="--url --synthesis-model --description-file --file",
               files="--description-file --file", **home, **asked),
        helper("board setup", "Set up a campaign the owner picked", positionals=2, check=_campaign_ids, **asked),
        helper("board confirm", "Set up every planned campaign", options="--keep-paused", values="--leave-out",
               positionals=1, check=_campaign_ids, **asked),
        helper("board competitors", "Add competitor research", **home, **asked),
        helper("board ads", "Add ads research", **home, **asked),
        helper("board revise", "Change the plan before the first campaign", values="--request-file",
               files="--request-file", **home, **asked),
        helper("board steer", "Pass on a request for a plan being written", values="--request-file",
               files="--request-file", positionals=2, check=_campaign_ids, **asked),
        helper("board provision", "Install campaigns whose plan is ready", options="--when-ready", positionals=1,
               check=_provision, hours=3),
        helper("board brief", "Show a card's instructions", positionals=2, check=_folder),
        helper("board slots", "Give each competitor card its target", **home),
        helper("board campaigns", "Save the planned campaigns as drafts", options="--require-seo-coverage", positionals=2,
               files="@1", check=_folder),
        helper("board merge-config", "Merge a card's keys into the brand file", positionals=2, files="@1", check=_folder),
        helper("collect sources", "Find the brand's profiles", positionals=2, check=brand),
        helper("collect organic", "Collect posts", values="--only", positionals=2, check=brand, hours=3),
        helper("collect ads", "Collect ads", values="--only --countries --defer", positionals=2, check=brand, hours=3),
        helper("collect labels", "Export or apply labels", positionals=4, files="@3", check=partial(_target, at=1)),
        helper("validate-creatives", "Check collected posts and ads", values="--scope", positionals=2, check=brand),
        helper("validate-competitors", "Check competitor research", values="--full --light", positionals=1,
               check=partial(_folder, brand=True)),
        helper("validate-search", "Check the search research", positionals=1, check=partial(_folder, brand=True)),
        helper("visual-reference", "Capture a public page", values="--name --inventory --approve+ --width --height",
               files="--inventory", positionals=1),
    ]


def rules() -> list[Rule]:
    return [*_files_and_links(), *_owner_side(), *_helpers()]


if __name__ == "__main__":
    raise SystemExit(main())
