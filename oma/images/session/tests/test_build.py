"""build.py takes every version, address and checksum from the lock file OMA already has."""

from __future__ import annotations

import copy
import json
from pathlib import Path
import sys
import unittest
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import build  # noqa: E402

LOCK = json.loads(build.LOCK.read_text(encoding="utf-8")) if build.LOCK.is_file() else None


@unittest.skipIf(LOCK is None, "needs the repository")
class BuildTest(unittest.TestCase):
    def test_every_tool_comes_from_the_lock_for_both_architectures(self) -> None:
        versions, files = build.pinned(LOCK)
        self.assertEqual(set(versions), set(build.TOOLS))
        for arch, target in (("arm64", "linux-arm64"), ("amd64", "linux-x64")):
            for tool in build.TOOLS:
                artifacts = LOCK["packages"][tool]["artifacts"]
                locked = artifacts.get(target) or artifacts["any"]
                self.assertEqual(files[arch][tool], locked if isinstance(locked, list) else [locked])

    def test_a_tool_without_a_checksum_or_architecture_stops_the_build(self) -> None:
        for change in (lambda p: p.pop("uv"), lambda p: p["uv"]["artifacts"].pop("linux-x64"),
                       lambda p: p["uv"]["artifacts"]["linux-arm64"].pop("sha256"),
                       lambda p: p["uv"]["artifacts"]["linux-arm64"].update(url="http://example.com/uv")):
            lock = copy.deepcopy(LOCK)
            change(lock["packages"])
            with self.assertRaises(SystemExit):
                build.pinned(lock)

    def test_no_version_is_written_down_a_second_time(self) -> None:
        dockerfile = (build.HERE / "Dockerfile").read_text(encoding="utf-8")
        for version in build.pinned(LOCK)[0].values():
            for part in version.split("+"):
                self.assertNotIn(part, dockerfile)

    def test_the_command(self) -> None:
        seen = []
        original, build.subprocess.run = build.subprocess.run, lambda argv, **_: seen.append(argv) or mock.Mock(returncode=4)
        try:
            self.assertEqual(build.main([]), 4)
            build.main(["--platform", "linux/amd64,linux/arm64", "--tag", "r:1", "--tag", "r:2", "--push", "--metadata-file", "m"])
        finally:
            build.subprocess.run = original
        plain, release = seen
        self.assertIn("oma-session:dev", plain)
        self.assertIn("--load", plain)
        self.assertNotIn("oma-session:dev", release)
        self.assertEqual(release[-2:], ["--push", str(build.HERE)])
        self.assertEqual(release.count("--tag"), 2)
        tools = next(word for word in plain if word.startswith("TOOLS="))
        self.assertEqual(json.loads(tools.removeprefix("TOOLS=")), build.pinned(LOCK)[1])


if __name__ == "__main__":
    unittest.main()
