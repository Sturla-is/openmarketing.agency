#!/usr/bin/env python3
"""Build the session image with the tool versions OMA already pins in oma-agent/pm/lock.json.

    python3 oma/images/session/build.py                          # this machine's architecture, as oma-session:dev
    python3 oma/images/session/build.py --platform linux/amd64,linux/arm64 --tag REPO:TAG --push --metadata-file FILE
"""

from __future__ import annotations

import argparse
import json
from pathlib import Path
import subprocess
import sys

HERE = Path(__file__).resolve().parent
LOCK = HERE.parents[2] / "oma-agent" / "pm" / "lock.json"
TOOLS = ("python", "node", "npm", "pnpm", "uv", "ripgrep", "ffmpeg", "chromium")
#: Docker's architecture names and the lock file's.
ARCHES = {"arm64": "linux-arm64", "amd64": "linux-x64"}


def pinned(lock: dict) -> tuple[dict[str, str], dict[str, dict]]:
    """Each tool's version, and its files for each architecture. Stops when the lock file misses one."""
    packages = lock["packages"]
    versions, files = {}, {arch: {} for arch in ARCHES}
    for tool in TOOLS:
        if tool not in packages:
            raise SystemExit(f"{LOCK} has no {tool}.")
        versions[tool] = packages[tool]["version"]
        artifacts = packages[tool]["artifacts"]
        for arch, target in ARCHES.items():
            found = artifacts.get(target) or artifacts.get("any")
            found = found if isinstance(found, list) else [found]
            if not all(item and item.get("url", "").startswith("https://") and len(item.get("sha256", "")) == 64
                       for item in found):
                raise SystemExit(f"{LOCK} has no file with a checksum for {tool} on {target}.")
            files[arch][tool] = [{"url": item["url"], "sha256": item["sha256"]} for item in found]
    return versions, files


def command(args: argparse.Namespace, lock: dict) -> list[str]:
    versions, files = pinned(lock)
    argv = ["docker", "buildx", "build", "--build-arg", f"TOOLS={json.dumps(files, separators=(',', ':'))}"]
    for tool, version in versions.items():
        argv += ["--label", f"agency.openmarketing.session.{tool}={version}"]
    for label in args.label:
        argv += ["--label", label]
    for tag in args.tag or ["oma-session:dev"]:
        argv += ["--tag", tag]
    if args.platform:
        argv += ["--platform", args.platform]
    if args.metadata_file:
        argv += ["--metadata-file", args.metadata_file]
    output = "--push" if args.push else f"--output={args.output}" if args.output else "--load"
    return [*argv, output, str(HERE)]


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Build the session image.")
    parser.add_argument("--tag", action="append", help="image name; repeatable (default: oma-session:dev)")
    parser.add_argument("--platform", help="such as linux/amd64,linux/arm64 (default: Docker's own)")
    parser.add_argument("--label", action="append", default=[], help="extra image label NAME=VALUE; repeatable")
    parser.add_argument("--metadata-file", help="where buildx writes the image's digest")
    where = parser.add_mutually_exclusive_group()
    where.add_argument("--push", action="store_true", help="push to the registry instead of loading into Docker")
    where.add_argument("--output", help="a buildx output, such as type=oci,dest=session.tar")
    args = parser.parse_args(argv)
    return subprocess.run(command(args, json.loads(LOCK.read_text(encoding="utf-8"))), check=False).returncode


if __name__ == "__main__":
    sys.exit(main())
