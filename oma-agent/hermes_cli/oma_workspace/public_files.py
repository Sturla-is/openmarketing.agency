"""Public files: images, videos, documents and pages that anyone with the link can open.

Use these for anything that must be reachable without a Console session, such as an image a social network or an
email fetches by URL. For something the user should review, publish a preview instead (``previews.py``).

Where a publish goes depends on whether the internet can reach the Console:

- **The Console has a public HTTPS address.** OMA installs share ``.oma/static`` between the Agent, which writes it,
  and the Console, which serves it read-only at ``/static/<id>/<file>``. The supervisor passes its path as
  ``OMA_STATIC_DIR``. Each publish copies into a new directory under a random ID, so a link never changes what it
  shows and cannot be guessed from another one. Files are world-readable on purpose: they are public, and the
  Console may run as a different user than the Agent. These links last until ``delete`` takes them offline.
- **It doesn't** (a local install on ``http://localhost``, or no public files directory). Composio hosts each file
  through the workspace's Composio connection (``composio_files``), and each link works for about an hour. Composio
  deletes the files after 24 hours; they can't be taken offline sooner.

Agents publish with ``hermes --run-module hermes_cli.oma_workspace.public_files publish <file or folder>``, and ``list``
shows what the Console serves for their campaign.

A link is public, so its ID proves nothing about who may take it offline. ``<default home>/oma/public-files/<id>.json``,
which the Console never serves, says which agent and campaign published it. A campaign's agents delete only their own
campaign's files. The default agent, which acts for the owner, deletes any, also those from before these records.
"""

from __future__ import annotations

import argparse
from collections.abc import Generator
from contextlib import contextmanager
from datetime import UTC, datetime
import json
import mimetypes
import os
from pathlib import Path
import re
import shutil
import stat
import sys
from secrets import token_hex
from urllib.parse import quote

from hermes_constants import get_default_hermes_root, get_hermes_home
from utils.files import atomic_write_text

MAX_FILES = 500
MAX_FILE_SIZE = 200 * 1024 * 1024
MAX_TOTAL_SIZE = 500 * 1024 * 1024
# Each Composio-hosted file is uploaded through Composio tool calls (about one per 384 KB), so keep those publishes
# to what a post or a form needs.
COMPOSIO_MAX_FILES = 20
COMPOSIO_MAX_TOTAL = 200 * 1024 * 1024
COMPOSIO_NOTE = (
    "Composio hosts these files because the Console has no public HTTPS address. Each link works for about an hour "
    "(until `expires_at`), so use it only where it is fetched right away, such as a post or upload going out now, "
    "and publish again for a fresh link. Don't put it in an email, page or listing people open later. Composio "
    "deletes the files after 24 hours; they can't be taken offline sooner.")
NO_HOST = ("The Console has no public HTTPS address and Composio isn't connected, so OMA can't put files online. "
           "Give the Console an HTTPS address, or connect Composio in Settings.")
_ID = re.compile(r"[a-f0-9]{32}")
_PART = re.compile(r"[^\\/:#?%\x00-\x1f\x7f]+")
_SANDBOX_PART = re.compile(r"[^A-Za-z0-9._-]+")


class PublicFileError(ValueError):
    pass


def static_root() -> Path:
    configured = os.environ.get("OMA_STATIC_DIR", "").strip()
    if not configured:
        raise PublicFileError("Public files are not set up in this installation (OMA_STATIC_DIR is unset).")
    root = Path(configured)
    if root.is_symlink() or not root.is_dir():
        raise PublicFileError(f"The public files directory {root} is missing.")
    return root


# ---------------------------------------------------------------------------- who published what

def caller_campaign() -> str | None:
    """The campaign of the agent this process runs as; None for the default agent and any other."""
    profile = get_hermes_home().resolve()
    campaign_id, separator, _role = profile.name.partition("__")
    return campaign_id if separator and profile.parent.name == "profiles" else None


def _caller() -> str:
    profile = get_hermes_home().resolve()
    return profile.name if profile.parent.name == "profiles" else "default"


def _record_path(home: Path, file_id: str) -> Path:
    from hermes_cli.oma_workspace.paths import managed_path

    return managed_path(get_default_hermes_root(home=home), "oma", "public-files", f"{file_id}.json")


def _record(home: Path, file_id: str) -> dict:
    """Who published these files; empty for files from before these records."""
    if not _ID.fullmatch(file_id):
        return {}
    try:
        record = json.loads(_record_path(home, file_id).read_text(encoding="utf-8-sig"))
    except (OSError, ValueError):
        return {}
    return record if isinstance(record, dict) else {}


@contextmanager
def _recorded(root: Path, file_id: str) -> Generator[None]:
    """Save who publishes *file_id* before it goes online, so nothing is ever online without its owner."""
    try:
        path = _record_path(get_hermes_home(), file_id)
        new = not path.exists()
        if new:
            path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
            atomic_write_text(path, json.dumps({
                "agent": _caller(), "campaign": caller_campaign(),
                "published_at": datetime.now(UTC).isoformat(timespec="seconds")}) + "\n", mode=0o600)
    except (OSError, ValueError) as error:
        raise PublicFileError(f"Nothing was put online: OMA couldn't save who publishes it ({error}).") from None
    try:
        yield
    except BaseException:
        if new and not (root / file_id).is_dir():
            path.unlink(missing_ok=True)
        raise


def owned_by(home: Path, file_id: str, campaign_id: str | None) -> bool:
    """Whether this campaign published these files. *home* is any agent's home."""
    return bool(campaign_id) and _record(home, file_id).get("campaign") == campaign_id


def published(home: Path, campaign_id: str | None = None, root: Path | None = None) -> list[dict]:
    """What is online, newest first: one campaign's files, or everything for the owner and the default agent."""
    found = []
    for folder in (root or static_root()).iterdir():
        if not _ID.fullmatch(folder.name) or folder.is_symlink() or not folder.is_dir():
            continue
        record = _record(home, folder.name)
        if campaign_id is not None and record.get("campaign") != campaign_id:
            continue
        since = datetime.fromtimestamp(folder.stat().st_mtime, UTC).isoformat(timespec="seconds")
        found.append({"id": folder.name, "campaign": record.get("campaign"), "agent": record.get("agent"),
                      "published_at": record.get("published_at") or since,
                      "files": [file_path(folder.name, path.relative_to(folder).as_posix())
                                for path in sorted(folder.rglob("*")) if path.is_file()]})
    return sorted(found, key=lambda item: item["published_at"], reverse=True)


# ---------------------------------------------------------------------------- publishing

def _valid_relative(relative: str) -> bool:
    parts = relative.split("/")
    return 0 < len(relative) <= 512 and len(parts) <= 16 and all(
        part and not part.startswith(".") and _PART.fullmatch(part) for part in parts)


def _collect(source: Path) -> list[tuple[str, Path]]:
    if source.is_symlink() or not source.exists():
        raise PublicFileError(f"No file or folder at {source}.")
    if source.is_file():
        entries = [(source.name, source)]
    else:
        entries = []
        for directory, subdirs, names in os.walk(source, followlinks=False):
            subdirs[:] = sorted(name for name in subdirs if not name.startswith("."))
            for name in sorted(names):
                path = Path(directory) / name
                if not name.startswith(".") and stat.S_ISREG(path.lstat().st_mode):
                    entries.append((path.relative_to(source).as_posix(), path))
    if not entries:
        raise PublicFileError(f"{source} has no files to publish.")
    total = 0
    for relative, path in entries:
        if not _valid_relative(relative):
            raise PublicFileError(f"Unsupported file name: {relative}. Rename it without leading dots or : # ? %.")
        size = path.lstat().st_size
        if size > MAX_FILE_SIZE:
            raise PublicFileError(f"{relative} is larger than {MAX_FILE_SIZE // 1024 // 1024} MB.")
        total += size
    if len(entries) > MAX_FILES or total > MAX_TOTAL_SIZE:
        raise PublicFileError(f"One publish holds at most {MAX_FILES} files and {MAX_TOTAL_SIZE // 1024 // 1024} MB.")
    return entries


def file_path(file_id: str, relative: str) -> str:
    """The Console path that serves one published file."""
    return f"/static/{file_id}/" + "/".join(quote(part, safe="") for part in relative.split("/"))


def publish(source: Path, root: Path | None = None) -> dict:
    """Copy a file, or a folder's files, under a new random ID and return the ID and each file's Console path."""
    entries = _collect(source.expanduser())
    root = root or static_root()
    file_id = token_hex(16)
    with _recorded(root, file_id):
        _commit(root, file_id, [(relative, lambda target, path=path: shutil.copyfile(path, target, follow_symlinks=False))
                                for relative, path in entries])
    return {"id": file_id, "files": [file_path(file_id, relative) for relative, _ in entries]}


def publish_content(name: str, content: bytes, file_id: str, root: Path | None = None) -> str:
    """Put one file online under the given ID, once: a retry with the same ID returns the existing Console path.

    Callers derive the ID from something that is not itself public, such as an approved publication's revision.
    """
    if not _ID.fullmatch(file_id) or not _valid_relative(name) or "/" in name:
        raise PublicFileError(f"Can't publish {name!r} as a public file.")
    if len(content) > MAX_FILE_SIZE:
        raise PublicFileError(f"{name} is larger than {MAX_FILE_SIZE // 1024 // 1024} MB.")
    root = root or static_root()
    if not (root / file_id / name).is_file():
        try:
            with _recorded(root, file_id):
                _commit(root, file_id, [(name, lambda target: target.write_bytes(content))])
        except FileExistsError:
            pass  # A concurrent retry published it first.
        except OSError as error:
            if not (root / file_id / name).is_file():
                raise PublicFileError(f"Couldn't publish {name}: {error.strerror or error}.") from None
    return file_path(file_id, name)


def _commit(root: Path, file_id: str, writers: list) -> None:
    """Write files into a private stage, then rename it into place so a link never serves half a publish."""
    stage = root / f".stage-{token_hex(16)}"
    stage.mkdir(mode=0o755)
    try:
        os.chmod(stage, 0o755)  # The Agent's umask is private; the Console reads these as another user.
        for relative, write in writers:
            target = stage.joinpath(*relative.split("/"))
            for parent in reversed(target.relative_to(stage).parents[:-1]):
                if not (stage / parent).is_dir():
                    (stage / parent).mkdir(mode=0o755)
                    os.chmod(stage / parent, 0o755)
            write(target)
            os.chmod(target, 0o644)
        os.rename(stage, root / file_id)
    finally:
        shutil.rmtree(stage, ignore_errors=True)


def public_base() -> str:
    """The Console's address when a platform on the internet can fetch from it (HTTPS), else ""."""
    from hermes_cli.oma_workspace.links import console_base

    base = console_base()
    return base if base.startswith("https://") else ""


def put_online(source: Path, home: Path | None = None, *, run=None, transport=None) -> dict:
    """Put a file, or a folder's files, at public links, and say who hosts them.

    With a public HTTPS Console and a public files directory, the Console serves them for good (``host`` "console",
    with the ``id`` ``delete`` takes). Otherwise Composio hosts each one for about an hour (``host`` "composio", with
    each file's ``file`` reference, ``expires_at`` and a ``note`` on how to use the links).
    """
    entries = _collect(source.expanduser())
    if base := public_base():
        try:
            root = static_root()
        except PublicFileError:
            root = None  # No public files directory on this install: Composio hosts instead.
        if root is not None:
            result = publish(source, root)
            urls = [base + path for path in result["files"]]
            return {"host": "console", "id": result["id"], "url": urls[0], "urls": urls}
    return _composio(entries, home, run=run, transport=transport)


def _composio(entries: list[tuple[str, Path]], home: Path | None, *, run=None, transport=None) -> dict:
    from hermes_cli.oma_workspace import composio_files

    if len(entries) > COMPOSIO_MAX_FILES or sum(path.lstat().st_size for _, path in entries) > COMPOSIO_MAX_TOTAL:
        raise PublicFileError(f"Without a public HTTPS Console, one publish holds at most {COMPOSIO_MAX_FILES} files "
                              f"and {COMPOSIO_MAX_TOTAL // 1024 // 1024} MB.")
    home = home or get_default_hermes_root(home=get_hermes_home())
    folder = f"/mnt/files/oma/public/{token_hex(8)}"
    files = []
    for relative, path in entries:
        sandbox = "/".join(_SANDBOX_PART.sub("-", part).strip("-") or "file" for part in relative.split("/"))
        mimetype = mimetypes.guess_type(relative)[0] or "application/octet-stream"
        try:
            hosted = composio_files.upload(home, f"{folder}/{sandbox}", path.read_bytes(), mimetype, label=relative,
                                           run=run, transport=transport)
        except composio_files.ComposioFileError as error:
            raise PublicFileError(NO_HOST if error.status == 409 else f"{error} Publish again.") from None
        url = hosted["url"] or hosted["short_url"]
        if not url:
            raise PublicFileError(f"Composio stored {relative} but returned no link. Publish again.")
        files.append({"path": relative, "url": url, "file": hosted["file"],
                      "expires_at": composio_files.expires_at(hosted["url"])})
    expiries = [item["expires_at"] for item in files if item["expires_at"]]
    return {"host": "composio", "url": files[0]["url"], "urls": [item["url"] for item in files], "files": files,
            "expires_at": min(expiries) if expiries else None, "note": COMPOSIO_NOTE}


def delete(file_id: str, root: Path | None = None) -> None:
    """Remove everything one publish put online."""
    root = root or static_root()
    target = root / file_id
    if not _ID.fullmatch(file_id) or target.is_symlink() or not target.is_dir():
        raise PublicFileError(f"No public files with ID {file_id}.")
    trash = root / f".deleted-{token_hex(8)}"
    os.rename(target, trash)  # Offline at once, even if removing the files takes a moment.
    shutil.rmtree(trash, ignore_errors=True)
    try:
        _record_path(get_hermes_home(), file_id).unlink(missing_ok=True)
    except (OSError, ValueError):
        pass  # They are offline. A record without files is never used again.


def _delete_own(file_id: str) -> None:
    """``delete`` for the agent this process runs as."""
    home, agent, campaign_id = get_hermes_home(), _caller(), caller_campaign()
    if agent != "default" and not (owned_by(home, file_id, campaign_id) if campaign_id
                                   else _record(home, file_id).get("agent") == agent):
        raise PublicFileError(f"{'Your campaign' if campaign_id else 'This agent'} has no record of publishing {file_id}. "
                              "Ask the owner to have the default agent take it offline.")
    delete(file_id)


def _list_own() -> list[dict]:
    """``published`` for the agent this process runs as."""
    home, agent, campaign_id = get_hermes_home(), _caller(), caller_campaign()
    base = public_base()
    return [{**item, "urls": [base + path for path in item["files"]] if base else []}
            for item in published(home, campaign_id) if campaign_id or agent == "default" or item["agent"] == agent]


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Publish files at public URLs: the OMA Console's when it has a "
                                                 "public HTTPS address, otherwise Composio's for about an hour.")
    commands = parser.add_subparsers(dest="command", required=True)
    publish_cmd = commands.add_parser("publish", help="Publish a file, or every file in a folder, at a new public URL.")
    publish_cmd.add_argument("source")
    delete_cmd = commands.add_parser("delete", help="Take files offline that you, or another agent of your campaign, published "
                                       "on the Console.")
    delete_cmd.add_argument("id")
    commands.add_parser("list", help="List what your campaign has online on the Console; for the default agent, everything.")
    args = parser.parse_args(argv)
    try:
        if args.command == "publish":
            print(json.dumps(put_online(Path(args.source))))
        elif args.command == "list":
            print(json.dumps(_list_own()))
        else:
            _delete_own(args.id)
            print(json.dumps({"deleted": args.id}))
    except (PublicFileError, OSError) as error:
        print(f"OMA public files: {error}", file=sys.stderr)
        return 2
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
