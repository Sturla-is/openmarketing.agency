"""The built image in a real container, started as strictly as the launcher starts it.

    DOCKER_HOST=... python3 oma/images/session/tests/image_check.py

OMA_SESSION_IMAGE names the image (default: oma-session:dev) and OMA_CHECK_PREFIX what the containers' names begin with.
The folders to mount are made in the home folder (or OMA_CHECK_FOLDER), because Colima shares nothing else.
"""

from __future__ import annotations

import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import time
import unittest

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent))

import build  # noqa: E402

IMAGE = os.environ.get("OMA_SESSION_IMAGE", "oma-session:dev")
NAME = f"{os.environ.get('OMA_CHECK_PREFIX', 'oma-image-check')}-{os.getpid()}"
STRICT = ["--cap-drop", "ALL", "--security-opt", "no-new-privileges", "--pids-limit", "512", "--memory", "3g", "--init"]
BROKER = """
import json, sys
sys.path.insert(0, "/session/tests")
from test_client import Broker, b64
broker = Broker(("0.0.0.0", 8080))
broker.answers = [[{"stdout": b64(b"from the broker\\n")}, {"exit": 4}]]
broker.serve_forever()
"""


def docker(*args: str, **options) -> subprocess.CompletedProcess:
    options = {"stdin": subprocess.DEVNULL, "capture_output": True, "text": True, "timeout": 180, **options}
    return subprocess.run(["docker", *args], check=False, **options)


class ImageTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cls.folder = Path(tempfile.mkdtemp(prefix=".image-check-", dir=os.environ.get("OMA_CHECK_FOLDER", Path.home())))
        cls.addClassCleanup(shutil.rmtree, cls.folder, ignore_errors=True)
        cls.work, cls.shared = cls.folder / "work", cls.folder / "shared notes"
        for folder in (cls.work / "task", cls.shared):
            folder.mkdir(parents=True)
        cls.addClassCleanup(docker, "network", "rm", NAME)
        cls.addClassCleanup(docker, "rm", "-f", NAME, f"{NAME}-broker")
        cls.ok(docker("network", "create", "--internal", NAME))
        cls.ok(docker("run", "-d", "--name", f"{NAME}-broker", "--network", NAME, "--network-alias", "oma-gate", *STRICT,
                      "-v", f"{HERE.parent}:/session:ro", IMAGE, "python3", "-c", BROKER))
        cls.ok(docker("run", "-d", "--name", NAME, "--network", NAME, "--user", f"{os.getuid()}:{os.getgid()}", *STRICT,
                      "-v", f"{HERE.parent}:/session:ro", "-v", f"{cls.work}:{cls.work}", "-v", f"{cls.shared}:{cls.shared}",
                      "-v", f"{cls.work}:/root/oma/.oma/work",
                      IMAGE))

    @staticmethod
    def ok(done: subprocess.CompletedProcess) -> str:
        if done.returncode:
            raise AssertionError(f"{done.args}\n{done.stdout}{done.stderr}")
        return done.stdout.strip()

    def sh(self, script: str, *options: str, **more) -> subprocess.CompletedProcess:
        return docker("exec", *options, NAME, "bash", "-c", script, **more)

    def test_has_the_pinned_versions(self) -> None:
        versions, _ = build.pinned(json.loads(build.LOCK.read_text(encoding="utf-8")))
        asks = {"python": "python3 -V", "ripgrep": "rg --version", "ffmpeg": "ffmpeg -version; ffprobe -version",
                "uv": "uv --version; uvx --version", "npm": "npm -v; npx -v"}
        for tool, version in versions.items():
            said = self.ok(self.sh(asks.get(tool, f"{tool} --version")))
            wanted = version.split("+")[1] if tool == "chromium" else version.split("+")[0]
            self.assertEqual(said.count(wanted), asks.get(tool, "").count(";") + 1, f"{tool}: {said}")

    def test_a_login_shell_finds_the_tools(self) -> None:
        for tool in ("hermes", "oma", "oma-gate", "node", "npx", "pnpm", "python", "pip", "uv", "ffprobe", "rg", "chromium"):
            for shell in ("bash -lc", "sh -c"):
                self.assertEqual(self.ok(self.sh(f"{shell} 'command -v {tool}'")), f"/usr/local/bin/{tool}")

    def test_python_node_and_git_work_for_any_user(self) -> None:
        self.ok(self.sh("python3 -c 'import ctypes, curses, lzma, sqlite3, ssl; ssl.create_default_context()'"))
        self.ok(self.sh("cd $(mktemp -d) && python3 -m venv v && v/bin/python -c 1 && uv venv -q u && u/bin/python -c 1"))
        self.ok(self.sh("cd $(mktemp -d) && npm init -y && npm pack && npm i -g ./*.tgz && pnpm install --offline"))
        self.ok(self.sh("cd $(mktemp -d) && git init -q && echo a > a && git add a && "
                        "git -c user.name=a -c user.email=a@example.com commit -qm a && git log --oneline"))

    def test_chromium_draws_and_ffmpeg_encodes(self) -> None:
        page = "<body style=background:red><script>document.title = !!document.createElement('canvas').getContext('webgl2');" \
               "document.body.append('webgl ' + document.title)</script>"
        done = self.sh(f'cd /tmp && chromium --headless --dump-dom "data:text/html,{page}" && chromium --headless '
                       f'--window-size=640,360 --screenshot=page.png "data:text/html,{page}"')
        self.assertIn("webgl true", self.ok(done))
        self.ok(self.sh("cd /tmp && ffmpeg -v error -y -loop 1 -i page.png -t 1 -pix_fmt yuv420p -c:v libx264 page.mp4"))
        self.assertEqual(self.ok(self.sh("ffprobe -v error -show_entries stream=codec_name,width,height -of csv=p=0 "
                                         "/tmp/page.mp4")), "h264,640,360")
        color = self.ok(self.sh("ffmpeg -v error -i /tmp/page.mp4 -frames:v 1 -vf crop=2:2:300:200 -pix_fmt rgb24 -f rawvideo "
                                "- | python3 -c 'import sys; print(*sys.stdin.buffer.read(3))'"))
        red, green, blue = map(int, color.split())
        self.assertTrue(red > 240 and green < 16 and blue < 16, color)

    def test_holds_no_keys_and_cannot_be_changed(self) -> None:
        names = {line.split("=")[0] for line in self.ok(docker("run", "--rm", *STRICT, IMAGE, "env")).splitlines()}
        self.assertEqual(names, {"HOME", "HOSTNAME", "LANG", "PATH", "NPM_CONFIG_PREFIX", "NPM_CONFIG_UPDATE_NOTIFIER",
                                 "PIP_DISABLE_PIP_VERSION_CHECK", "CHROME_PATH", "PUPPETEER_EXECUTABLE_PATH"})
        self.assertEqual(self.ok(self.sh("find / -xdev -writable -type f -not -path '/proc/*' -not -path '/tmp/*' "
                                         "-not -path '/home/agent/*' 2>/dev/null | head -5; true")), "")
        # In a container without this test's folders: mounting them makes the folders above them, such as /home/runner.
        # Root sees all of /root, where Ubuntu's own two files are fine.
        found = self.ok(docker("run", "--rm", "--user", "0", IMAGE, "bash", "-c",
                               "find /root /home -mindepth 1 -not -path '/home/agent*'; ls /var/run/docker.sock 2>/dev/null; true"))
        self.assertEqual(set(found.split()) - {"/root/.bashrc", "/root/.profile"}, set())

    def test_folders_below_roots_home_can_be_used(self) -> None:
        self.ok(self.sh("cd /root/oma/.oma/work && echo made > made && cat made"))
        self.assertEqual((self.work / "made").read_text(), "made\n")
        self.assertNotEqual(self.sh("ls /root").returncode, 0)

    def test_the_client_passes_its_tests_on_linux(self) -> None:
        done = self.sh("cd /tmp && PYTHONDONTWRITEBYTECODE=1 python3 /session/tests/test_client.py")
        self.assertEqual(done.returncode, 0, done.stderr[-3000:])
        self.assertNotIn("skipped", done.stderr)

    def test_the_stand_ins_reach_the_gate_by_name(self) -> None:
        for program in ("hermes", "oma"):
            done = self.sh(f"{program} kanban list", "-e", "OMA_PASS", env={**os.environ, "OMA_PASS": "b" * 64})
            self.assertEqual((done.returncode, done.stdout), (4, "from the broker\n"), done.stderr)
        self.assertEqual(self.sh("hermes kanban list").returncode, 77)

    def test_an_open_input_does_not_hold_a_command_up(self) -> None:
        # `docker exec -i` with a pipe nobody closes: a plain command, one behind a pipe and one in a script.
        for script in ("hermes list", "hermes list | cat", "(hermes list)"):
            started = time.monotonic()
            with subprocess.Popen(["docker", "exec", "-i", "-e", "OMA_PASS=b", NAME, "bash", "-c", script],
                                  stdin=subprocess.PIPE, stdout=subprocess.PIPE) as process:
                self.assertEqual(process.stdout.read(), b"from the broker\n")
                process.stdin.close()
            self.assertLess(time.monotonic() - started, 10, script)

    def test_a_link_may_stay_in_the_work_folder_and_not_reach_another_mount(self) -> None:
        (self.work / "plan").write_text("plan")
        (self.shared / "note").write_text("note")
        for name, target in (("up", self.work / "plan"), ("out", self.shared / "note"), ("etc", "/etc/passwd")):
            (self.work / "task" / name).symlink_to(target)
        read = ("import sys; sys.path.insert(0, '/opt/oma/lib'); import os, oma_client as c\n"
                "for path in sys.argv[1:]:\n"
                "    try: print(open(c._resolve(path, os.getcwd())).read())\n"
                "    except c.ClientError as error: print('refused')")
        said = self.ok(docker("exec", "-w", str(self.work / "task"), NAME, "python3", "-c", read, "up", "out", "etc",
                              str(self.shared / "note"), "../plan"))
        self.assertEqual(said.split("\n"), ["plan", "refused", "refused", "note", "plan"])


if __name__ == "__main__":
    unittest.main()
