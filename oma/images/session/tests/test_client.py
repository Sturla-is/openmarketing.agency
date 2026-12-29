"""The stand-in client against a small fake broker. Runs anywhere: `python3 -m unittest discover -s oma/images/session/tests`.

image_check.py runs this file inside the image too.
"""

from __future__ import annotations

import base64
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import signal
import socket
import subprocess
import sys
import tempfile
import threading
import time
import unittest

LIB = Path(__file__).resolve().parents[1] / "lib"
sys.path.insert(0, str(LIB))

from oma_client import HIDDEN, Mask  # noqa: E402

RUN = ("import sys; sys.path.insert(0, {lib!r}); import oma_client; oma_client.BROKER = ('127.0.0.1', {port}); "
       "sys.exit(oma_client.main(sys.argv[1], sys.argv[2:]))")


def b64(data: bytes) -> str:
    return base64.b64encode(data).decode()


class Broker(ThreadingHTTPServer):
    """Plays the given answers in turn. An answer is a list of events, a (status, body) pair, or raw bytes."""

    daemon_threads = True

    def __init__(self, address: tuple[str, int] = ("127.0.0.1", 0)) -> None:
        super().__init__(address, Handler)
        self.answers: list = [[{"exit": 0}]]
        self.requests: list[dict] = []
        self.passes: list[str | None] = []


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    server: Broker

    def do_POST(self) -> None:
        body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        self.server.requests.append({"path": self.path, **body})
        self.server.passes.append(self.headers["Authorization"])
        answer = self.server.answers.pop(0) if len(self.server.answers) > 1 else self.server.answers[0]
        status, events = answer if isinstance(answer, tuple) else (200, answer)
        self.send_response(status)
        self.send_header("Transfer-Encoding", "chunked")
        self.end_headers()
        if isinstance(events, bytes):
            self._chunk(events)
            events = []
        for event in events:
            if isinstance(event, float):
                time.sleep(event)
            elif event == "gone":
                self.connection.shutdown(socket.SHUT_RDWR)
                return
            else:
                self._chunk(json.dumps(event).encode() + b"\n")
        self.wfile.write(b"0\r\n\r\n")

    def _chunk(self, data: bytes) -> None:
        # In two pieces, so a line never arrives whole.
        for part in (data[:7], data[7:]):
            if part:
                self.wfile.write(b"%x\r\n%s\r\n" % (len(part), part))
                self.wfile.flush()

    def log_message(self, *_args: object) -> None:
        pass


class ClientTest(unittest.TestCase):
    def setUp(self) -> None:
        self.broker = Broker()
        threading.Thread(target=self.broker.serve_forever, daemon=True).start()
        self.addCleanup(self.broker.server_close)
        self.addCleanup(self.broker.shutdown)
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.root = Path(folder.name).resolve()
        self.work = self.root / "work"
        self.work.mkdir()

    def argv(self, *args: str, program: str = "hermes") -> list[str]:
        port = self.broker.server_address[1]
        return [sys.executable, "-c", RUN.format(lib=str(LIB), port=port), program, *args]

    def env(self) -> dict[str, str]:
        return {**os.environ, "OMA_PASS": "a" * 64}

    def run_client(self, *args: str, program: str = "hermes", **options) -> subprocess.CompletedProcess:
        if "input" not in options:
            options.setdefault("stdin", subprocess.DEVNULL)
        options = {"cwd": self.work, "env": self.env(), "capture_output": True, "timeout": 30, **options}
        return subprocess.run(self.argv(*args, program=program), **options)

    def shell(self, script: str, **options) -> subprocess.CompletedProcess:
        """`$HERMES` in the script is the stand-in."""
        launcher = self.root / "hermes"
        port = self.broker.server_address[1]
        launcher.write_text(f"#!{sys.executable}\n" + RUN.format(lib=str(LIB), port=port).replace(
            "oma_client.main(sys.argv[1], sys.argv[2:])", "oma_client.main('hermes', sys.argv[1:])"))
        launcher.chmod(0o755)
        options = {"cwd": self.work, "stdin": subprocess.DEVNULL, "capture_output": True, "timeout": 30, **options}
        return subprocess.run(["bash", "-c", script], env={**self.env(), "HERMES": str(launcher)}, **options)

    # ---- the request and plain answers

    def test_sends_the_command_and_repeats_the_answer(self) -> None:
        self.broker.answers = [[{"stdout": b64(b"one\n")}, {"stderr": b64(b"\xff two\n")}, {"stdout": b64(b"three")},
                                {"exit": 3}]]
        done = self.run_client("kanban", "show", "ü x", program="oma")
        self.assertEqual((done.returncode, done.stdout, done.stderr), (3, b"one\nthree", b"\xff two\n"))
        self.assertEqual(self.broker.requests, [{
            "path": "/v1/run", "program": "oma", "argv": ["kanban", "show", "ü x"], "cwd": str(self.work),
            "files": {}}])
        self.assertEqual(self.broker.passes, ["Bearer " + "a" * 64])

    def test_shows_output_as_it_arrives(self) -> None:
        self.broker.answers = [[{"stdout": b64(b"first\n")}, 1.5, {"stdout": b64(b"second\n")}, {"exit": 0}]]
        with subprocess.Popen(self.argv("logs"), cwd=self.work, env=self.env(), stdin=subprocess.DEVNULL,
                              stdout=subprocess.PIPE) as process:
            self.assertEqual(process.stdout.readline(), b"first\n")
            seen = time.monotonic()
            self.assertEqual(process.stdout.readline(), b"second\n")
            self.assertGreater(time.monotonic() - seen, 1)

    def test_every_exit_code(self) -> None:
        for code in (0, 1, 2, 75, 255):
            self.broker.answers = [[{"exit": code}]]
            self.assertEqual(self.run_client("x").returncode, code)

    def test_a_reader_that_stops_ends_the_command(self) -> None:
        self.broker.answers = [[{"stdout": b64(b"line\n" * 20_000)}] * 20 + [{"exit": 0}]]
        done = self.shell('"$HERMES" list | head -1; echo "${PIPESTATUS[0]}"')
        self.assertEqual(done.stdout, b"line\n141\n")
        self.assertEqual(done.stderr, b"")

    # ---- what can go wrong

    def test_without_a_pass(self) -> None:
        done = self.run_client("x", env={k: v for k, v in os.environ.items() if k != "OMA_PASS"})
        self.assertEqual(done.returncode, 77)
        self.assertIn(b"no pass", done.stderr)
        self.assertEqual(self.broker.requests, [])

    def test_a_refused_pass(self) -> None:
        self.broker.answers = [(401, b'{"error": "The session has ended."}')]
        done = self.run_client("x")
        self.assertEqual(done.returncode, 77)
        self.assertIn(b"refused this command's pass", done.stderr)
        self.assertIn(b"The session has ended.", done.stderr)

    def test_an_unreachable_broker(self) -> None:
        with socket.socket() as free:
            free.bind(("127.0.0.1", 0))
            code = RUN.format(lib=str(LIB), port=free.getsockname()[1])
        done = subprocess.run([sys.executable, "-c", code, "hermes", "x"], env=self.env(), capture_output=True,
                              stdin=subprocess.DEVNULL, timeout=30)
        self.assertEqual(done.returncode, 69)
        self.assertIn(b"hermes: OMA can't be reached", done.stderr)
        self.assertNotIn(b"Traceback", done.stderr)

    def test_a_gate_without_a_broker(self) -> None:
        self.broker.answers = [(502, b"")]
        self.assertEqual(self.run_client("x").returncode, 69)

    def test_a_connection_that_breaks_off(self) -> None:
        for answer in ([{"stdout": b64(b"half")}, "gone"], [{"stdout": b64(b"half")}]):
            self.broker.answers = [answer]
            done = self.run_client("x")
            self.assertEqual((done.returncode, done.stdout), (69, b"half"))
            self.assertIn(b"check before you run it again", done.stderr)

    def test_an_answer_it_does_not_understand(self) -> None:
        for answer in (b"<html>\n", b"[1]\n{}\n5\n", b'{"stdout": "***"}\n', b'{"exit": "no"}\n'):
            self.broker.answers = [(200, answer)]
            done = self.run_client("x")
            self.assertIn(done.returncode, (69, 70), answer)
            self.assertNotIn(b"Traceback", done.stderr)

    # ---- stdin

    def asks(self) -> None:
        """The next command is one that reads its input."""
        self.broker.requests.clear()
        self.broker.answers = [[{"need": ["/dev/stdin"]}], [{"exit": 0}]]

    def sent(self) -> bytes:
        first, second = self.broker.requests
        self.assertEqual(first["files"], {})
        return base64.b64decode(second["files"]["/dev/stdin"]["b64"])

    def test_sends_piped_input(self) -> None:
        for data in (b"", b'{"a": 1}\n', os.urandom(300_000)):
            self.asks()
            self.run_client("plan-save", input=data)
            self.assertEqual(self.sent(), data)

    def test_waits_for_a_slow_pipe(self) -> None:
        self.asks()
        self.shell('(sleep 1.5; printf late; sleep 1.2; printf r) | "$HERMES" plan-save')
        self.assertEqual(self.sent(), b"later")

    def test_does_not_wait_for_an_open_socket(self) -> None:
        # Node gives a child process a socket and leaves it open.
        ours, theirs = socket.socketpair()
        with ours, theirs:
            self.asks()
            started = time.monotonic()
            self.assertEqual(self.run_client("list", stdin=theirs).returncode, 0)
            self.assertLess(time.monotonic() - started, 5)
        self.assertEqual(self.sent(), b"")

    def test_ignores_a_closed_stdin_and_devices(self) -> None:
        for source in ("<&-", "</dev/null", "</dev/zero"):
            self.asks()
            self.assertEqual(self.shell(f'"$HERMES" list {source}').returncode, 0)
            self.assertEqual(self.sent(), b"")

    def test_ignores_a_terminal(self) -> None:
        ours, theirs = os.openpty()
        try:
            self.asks()
            self.assertEqual(self.run_client("list", stdin=theirs).returncode, 0)
        finally:
            os.close(ours)
            os.close(theirs)
        self.assertEqual(self.sent(), b"")

    def test_leaves_input_it_does_not_need_for_the_next_command(self) -> None:
        (self.work / "ids").write_text("a\nb\nc\n")
        for source in ("done < ids", "done < <(cat ids)"):
            self.broker.requests.clear()
            self.shell(f'while read id; do "$HERMES" show "$id"; {source}')
            self.assertEqual([request["argv"][1] for request in self.broker.requests], ["a", "b", "c"])
        self.assertEqual(self.shell('"$HERMES" list < ids; cat ids').stdout, b"a\nb\nc\n")

    def test_a_command_that_reads_its_input_uses_it_up(self) -> None:
        self.asks()
        done = self.shell('printf "a\\nb\\nc\\n" | (read id; "$HERMES" plan-save; cat)')
        self.assertEqual((self.sent(), done.stdout), (b"b\nc\n", b""))

    # ---- files the broker asks for

    def need(self, *paths: str, **options) -> subprocess.CompletedProcess:
        self.broker.requests.clear()
        self.broker.answers = [[{"need": list(paths)}], [{"exit": 0}]]
        return self.run_client("save", **options)

    def test_sends_files_folders_and_what_is_missing(self) -> None:
        (self.work / "a.json").write_bytes(b"\x00\xffA")
        (self.work / "set" / "deep").mkdir(parents=True)
        (self.work / "set" / "b").write_text("B")
        (self.work / "set" / "deep" / "c").write_text("C")
        (self.root / "other").write_text("other")
        done = self.need("a.json", "set", "none", str(self.root / "other"), "../other", input=b"kept")
        self.assertEqual((done.returncode, done.stderr), (0, b""))
        first, second = self.broker.requests
        self.assertEqual(first["files"], {})
        self.assertNotIn("stdin_b64", second)  # nobody asked for it
        self.assertEqual(second["files"], {
            "a.json": {"b64": b64(b"\x00\xffA")}, "none": {"missing": True},
            "set": {"entries": {"b": b64(b"B"), "deep/c": b64(b"C")}},
            str(self.root / "other"): {"b64": b64(b"other")}, "../other": {"b64": b64(b"other")}})

    def test_a_second_round_keeps_the_first_files_and_a_third_stops(self) -> None:
        (self.work / "a").write_text("A")
        (self.work / "b").write_text("B")
        self.broker.answers = [[{"need": ["a"]}], [{"need": ["b"]}], [{"exit": 0}]]
        self.assertEqual(self.run_client("x").returncode, 0)
        self.assertEqual(set(self.broker.requests[2]["files"]), {"a", "b"})
        self.broker.requests.clear()
        self.broker.answers = [[{"need": ["a"]}]]
        done = self.run_client("x")
        self.assertEqual((done.returncode, len(self.broker.requests)), (70, 3))

    def test_never_follows_a_link_out_of_the_work_folder(self) -> None:
        secret = self.root / "secret"
        secret.mkdir()
        (secret / "key").write_text("SECRET")
        (self.work / "link").symlink_to(secret / "key")
        (self.work / "folder").symlink_to(secret)
        for path in ("link", "folder", "folder/key", str(self.work / "link")):
            done = self.need(path)
            self.assertEqual((done.returncode, len(self.broker.requests)), (2, 1), path)
            self.assertIn(b"leads out of", done.stderr)

    def test_follows_a_link_inside_the_work_folder(self) -> None:
        (self.work / "real").write_text("R")
        (self.work / "link").symlink_to("real")
        self.assertEqual(self.need("link").returncode, 0)
        self.assertEqual(self.broker.requests[1]["files"], {"link": {"b64": b64(b"R")}})

    def test_leaves_links_in_a_folder_out(self) -> None:
        (self.root / "secret").write_text("SECRET")
        (self.work / "set").mkdir()
        (self.work / "set" / "ok").write_text("ok")
        (self.work / "set" / "bad").symlink_to(self.root / "secret")
        (self.work / "set" / "up").symlink_to(self.root)
        done = self.need("set")
        self.assertEqual(self.broker.requests[1]["files"], {"set": {"entries": {"ok": b64(b"ok")}}})
        self.assertIn(b"left out: bad, up", done.stderr)

    def test_refuses_what_is_not_a_file(self) -> None:
        os.mkfifo(self.work / "pipe")
        done = self.need("pipe")
        self.assertEqual((done.returncode, len(self.broker.requests)), (2, 1))

    def test_reads_descriptors(self) -> None:
        self.assertEqual(self.need("/dev/stdin", input=b"typed").returncode, 0)
        self.assertEqual(self.broker.requests[1]["files"], {"/dev/stdin": {"b64": b64(b"typed")}})
        self.broker.requests.clear()
        self.broker.answers = [[{"need": ["/dev/fd/7"]}], [{"exit": 0}]]
        self.shell('"$HERMES" save --file /dev/fd/7 7< <(printf made)')
        self.assertEqual(self.broker.requests[1]["files"], {"/dev/fd/7": {"b64": b64(b"made")}})

    # ---- files the broker sends

    def test_saves_files(self) -> None:
        (self.work / "old").write_text("old")
        self.broker.answers = [[{"write": {"path": "old", "b64": b64(b"new"), "mode": 0o600}},
                                {"write": {"path": "made/x.bin", "b64": b64(b"\x00\x01"), "mode": 0o104755}},
                                {"write": {"path": "/dev/stdout", "b64": b64(b"shown"), "mode": 0o644}}, {"exit": 0}]]
        done = self.run_client("export")
        self.assertEqual((done.returncode, done.stdout, done.stderr), (0, b"shown", b""))
        self.assertEqual((self.work / "old").read_bytes(), b"new")
        self.assertEqual((self.work / "old").stat().st_mode & 0o7777, 0o600)
        self.assertEqual((self.work / "made/x.bin").stat().st_mode & 0o7777, 0o755)
        self.assertEqual(sorted(p.name for p in self.work.iterdir()), ["made", "old"])

    def test_a_file_it_cannot_save_fails_the_command(self) -> None:
        (self.root / "victim").write_text("safe")
        (self.work / "link").symlink_to(self.root / "victim")
        (self.work / "folder").mkdir()
        for path in ("link", "folder"):
            self.broker.answers = [[{"write": {"path": path, "b64": b64(b"x"), "mode": 0o644}}, {"exit": 0}]]
            done = self.run_client("export")
            self.assertEqual(done.returncode, 1, path)
            self.assertIn(b"can't save " + path.encode(), done.stderr)
        self.assertEqual((self.root / "victim").read_text(), "safe")

    # ---- a program of the session

    def execute(self, script: str, *, mask: tuple[str, ...] = (), **options) -> subprocess.CompletedProcess:
        self.broker.answers = [[{"exec": {"argv": [sys.executable, "-c", script], "env": {"APP_PASSWORD": "hunter2!"},
                                          "mask": list(mask)}}]]
        return self.run_client("app-login", "run", **options)

    def test_runs_a_program_and_hides_the_password(self) -> None:
        script = ("import os, sys, time\np = os.environ['APP_PASSWORD']\nfor c in 'a ' + p + ' b':\n"
                  "    os.write(1, c.encode()); time.sleep(0.02)\n"
                  "os.write(2, b' err ' + p.encode() + b' hunt')\nsys.exit(9)")
        done = self.execute(script, mask=("hunter2!",))
        self.assertEqual((done.returncode, done.stderr), (9, b""))
        self.assertEqual(done.stdout, b"a [password hidden] b err [password hidden] hunt")

    def test_gives_the_program_the_input(self) -> None:
        for data in (b"typed", b"x" * 200_000):
            done = self.execute("import sys; print(len(sys.stdin.read()))", input=data)
            self.assertEqual(done.stdout, b"%d\n" % len(data))

    def test_a_program_that_cannot_start_or_is_killed(self) -> None:
        self.broker.answers = [[{"exec": {"argv": ["no-such-program"], "env": {}, "mask": []}}]]
        self.assertEqual(self.run_client("x").returncode, 127)
        self.broker.answers = [[{"exec": {"argv": [str(self.work)], "env": {}, "mask": []}}]]
        self.assertEqual(self.run_client("x").returncode, 126)
        self.assertEqual(self.execute("import os; os.kill(os.getpid(), 9)").returncode, 137)

    def test_passes_a_stop_signal_on(self) -> None:
        self.broker.answers = [[{"exec": {"argv": [sys.executable, "-c",
            "import signal, sys, time\nsignal.signal(15, lambda *_: sys.exit(5))\nprint('up', flush=True)\ntime.sleep(20)"],
            "env": {}, "mask": []}}]]
        with subprocess.Popen(self.argv("x"), cwd=self.work, env=self.env(), stdin=subprocess.DEVNULL,
                              stdout=subprocess.PIPE) as process:
            self.assertEqual(process.stdout.readline(), b"up\n")
            process.send_signal(signal.SIGTERM)
            self.assertEqual(process.wait(10), 5)


class MaskTest(unittest.TestCase):
    def test_every_way_to_split_the_text(self) -> None:
        texts = ["hunter2", "hunter2%21", "2h", "é&"]
        plain = "x hunter2 hunter2%21 hunhunter2h é& hunter".encode()
        whole = Mask(texts).feed(plain, last=True)
        self.assertEqual(whole, b"x " + HIDDEN + b" " + HIDDEN + b" hun" + HIDDEN + b"h " + HIDDEN + b" hunter")
        for first in range(len(plain)):
            for second in range(first, len(plain)):
                mask = Mask(texts)
                parts = mask.feed(plain[:first]), mask.feed(plain[first:second]), mask.feed(plain[second:], last=True)
                self.assertEqual(b"".join(parts), whole, (first, second))

    def test_text_that_cannot_be_the_secret_is_not_held_back(self) -> None:
        mask = Mask(["secret"])
        self.assertEqual(mask.feed(b"Password: "), b"Password: ")
        self.assertEqual(Mask([""]).feed(b"plain"), b"plain")


if __name__ == "__main__":
    unittest.main()
