"""Tests `oma-gate` by itself, without Docker: python3 oma/images/session/tests/network_gate_test.py"""

import base64
import hashlib
import os
import signal
import socket
import subprocess
import sys
import tempfile
import threading
import time
import unittest
from pathlib import Path

GATE = Path(__file__).resolve().parents[1] / "bin/oma-gate"
TOKEN = "f" * 64
SIGNED = b"Proxy-Authorization: Basic " + base64.b64encode(f"session:{TOKEN}".encode())
ASK = b"GET http://a.example/ HTTP/1.1\r\nHost: a.example\r\n\r\n"


def free_port():
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        return sock.getsockname()[1]


def read_all(sock):
    data = bytearray()
    while chunk := sock.recv(65536):
        data += chunk
    return bytes(data)


class Upstream:
    """A listener that hands every connection to `serve` in a thread of its own."""

    def __init__(self, address, serve, queue=64, wait=0):
        self.sock = socket.socket(socket.AF_UNIX if isinstance(address, str) else socket.AF_INET)
        if not isinstance(address, str):
            self.sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        self.sock.bind(address)
        self.sock.listen(queue)
        self.serve = serve
        threading.Timer(wait, self._accept).start()

    def _accept(self):
        while True:
            try:
                conn, _ = self.sock.accept()
            except OSError:
                return
            threading.Thread(target=self._run, args=(conn,), daemon=True).start()

    def _run(self, conn):
        with conn:
            try:
                self.serve(conn)
            except OSError:
                pass

    def close(self):
        # shutdown wakes the accept above on Linux; on macOS close does.
        try:
            self.sock.shutdown(socket.SHUT_RDWR)
        except OSError:
            pass
        self.sock.close()


def echo_after_end(conn):
    """Answers only once the client has finished sending: needs a working half-close."""
    data = read_all(conn)
    conn.sendall(b"got " + hashlib.sha256(data).hexdigest().encode() + b" " + data[:20])


class GateTest(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.TemporaryDirectory(dir="/tmp")
        self.addCleanup(self.dir.cleanup)
        self.broker_path = f"{self.dir.name}/broker.sock"
        self.proxy_port = free_port()
        self.ports = [free_port(), free_port()]
        self.env = {
            "PATH": os.environ["PATH"],
            "OMA_GATE_BROKER": f"unix:{self.broker_path}",
            "OMA_GATE_PROXY": f"tcp:127.0.0.1:{self.proxy_port}",
            "OMA_GATE_WEB_TOKEN": TOKEN,
            "OMA_GATE_LISTEN": "127.0.0.1",
            "OMA_GATE_PORTS": ",".join(map(str, self.ports)),
        }

    def upstream(self, address, serve):
        up = Upstream(address, serve)
        self.addCleanup(up.close)
        return up

    def broker(self, serve):
        Path(self.broker_path).unlink(missing_ok=True)
        return self.upstream(self.broker_path, serve)

    def gate(self, **env):
        self.log = open(f"{self.dir.name}/log", "w+")
        self.addCleanup(self.log.close)
        proc = subprocess.Popen([sys.executable, str(GATE)], env={**self.env, **env}, stderr=self.log)
        self.addCleanup(lambda: (proc.poll() is None and proc.kill(), proc.wait()))
        for _ in range(100):
            if "ready" in self.logged():
                return proc
            time.sleep(0.05)
        self.fail(f"the gate didn't start: {self.logged()}")

    def logged(self):
        return Path(f"{self.dir.name}/log").read_text()

    def connect(self, port=0, timeout=10):
        sock = socket.create_connection(("127.0.0.1", self.ports[port]), timeout)
        self.addCleanup(sock.close)
        return sock

    def ask(self, data=b"hello", port=0):
        sock = self.connect(port)
        sock.sendall(data)
        sock.shutdown(socket.SHUT_WR)
        return read_all(sock)

    def test_passes_bytes_both_ways_and_half_closes(self):
        self.broker(echo_after_end)
        self.upstream(("127.0.0.1", self.proxy_port), echo_after_end)
        self.gate()
        big = os.urandom(1 << 20) * 30
        head = b"POST http://a.example/ HTTP/1.1\r\n"
        for port, sent, arrives in ((0, big, big), (1, head + b"\r\n" + big, head + SIGNED + b"\r\n\r\n" + big)):
            self.assertEqual(self.ask(sent, port), b"got " + hashlib.sha256(arrives).hexdigest().encode() + b" " + arrives[:20])

    def web(self):
        """What the web proxy gets. It takes one head and leaves the rest of the connection to the test."""
        heads = []

        def serve(conn):
            data = b""
            while b"\r\n\r\n" not in data:
                data += conn.recv(65536)
            heads.append(data)
            conn.sendall(b"HTTP/1.1 200 OK\r\n\r\n")
            while more := conn.recv(100):
                conn.sendall(more)

        self.upstream(("127.0.0.1", self.proxy_port), serve)
        self.gate()
        return heads

    def test_puts_the_session_token_in_every_web_request(self):
        heads = self.web()
        first = b"CONNECT a.example:443 HTTP/1.1"
        for lines, kept in (
            ([], []),
            ([b"Host: a", b"X: Proxy-Authorization: mine"], [b"Host: a", b"X: Proxy-Authorization: mine"]),
            ([b"Proxy-Authorization: Basic b3RoZXI=", b"Host: a", b"PROXY-authorization:x", b"proxy-authorization : y"], [b"Host: a"]),
        ):
            self.ask(b"\r\n".join([first, *lines, b"", b""]), 1)
            self.assertEqual(heads.pop(), b"\r\n".join([first, SIGNED, *kept, b"", b""]))

    def test_only_the_first_head_of_a_connection_is_touched(self):
        # A tunnel, or a second request behind the first: the web proxy never takes one, so it isn't signed either.
        heads = self.web()
        self.assertEqual(self.ask(ASK + ASK, 1).split(b"\r\n\r\n", 1)[0], b"HTTP/1.1 200 OK")
        self.assertEqual(heads.pop().count(SIGNED), 1)
        sock = self.connect(1)
        for part in (b"CONNECT a.example:443 HT", b"TP/1.1\r\nHost: a\r\n", b"\r\n"):
            sock.sendall(part)
            time.sleep(0.05)
        self.assertEqual(sock.recv(100), b"HTTP/1.1 200 OK\r\n\r\n")
        sock.sendall(ASK)
        self.assertEqual(sock.recv(100), ASK)

    def test_a_web_request_that_is_cut_or_too_large_is_refused(self):
        heads = self.web()
        self.assertTrue(self.ask(ASK[:-2], 1).startswith(b"HTTP/1.1 400 "))
        self.assertTrue(self.ask(ASK[:-2] + b"X: " + b"x" * 70_000 + b"\r\n\r\n", 1).startswith(b"HTTP/1.1 431 "))
        self.assertTrue(self.ask(b"\n\n" * 40_000, 1).startswith(b"HTTP/1.1 431 "))
        self.assertEqual(self.ask(b"", 1), b"")
        self.assertEqual(heads, [])

    def test_answer_streams_while_the_request_is_still_open(self):
        self.broker(lambda conn: [conn.sendall(conn.recv(100)) for _ in range(3)])
        self.gate()
        sock = self.connect()
        for word in (b"one", b"two", b"three"):
            sock.sendall(word)
            self.assertEqual(sock.recv(100), word)

    def test_upstream_may_finish_first(self):
        got = []

        def serve(conn):
            conn.sendall(b"done")
            conn.shutdown(socket.SHUT_WR)
            got.append(read_all(conn))

        self.broker(serve)
        self.gate()
        sock = self.connect()
        self.assertEqual(read_all(sock), b"done")
        sock.sendall(b"late")
        sock.close()
        for _ in range(100):
            if got:
                break
            time.sleep(0.02)
        self.assertEqual(got, [b"late"])

    def test_missing_then_restarted_upstream(self):
        proc = self.gate()
        started = time.monotonic()
        for port, name in ((0, b"broker"), (1, b"web proxy")):
            # More than any socket buffer: the answer must arrive although nobody wants the request.
            answer = self.ask(ASK + b"x" * (20 << 20), port)
            self.assertTrue(answer.startswith(b"HTTP/1.1 502 Bad Gateway\r\nServer: oma-gate\r\n"), answer)
            self.assertIn(b"OMA's " + name + b" isn't answering", answer)
        self.assertLess(time.monotonic() - started, 5)
        for _ in range(2):
            up = self.broker(echo_after_end)
            self.assertTrue(self.ask().startswith(b"got "))
            up.close()
            self.assertIn(b"502", self.ask())
        self.assertIsNone(proc.poll())
        self.assertEqual(self.logged().count("broker can't be reached"), 3)  # once for each time it went away
        self.assertNotIn("xxx", self.logged())

    def test_upstream_that_hangs_up_without_a_word_is_a_502(self):
        self.broker(lambda conn: conn.recv(10))
        self.gate()
        self.assertTrue(self.ask().startswith(b"HTTP/1.1 502 "))

    def test_early_refusal_reaches_a_client_that_is_still_sending(self):
        def refuse(conn):
            conn.recv(10)
            conn.sendall(b"HTTP/1.1 401 No\r\n\r\n")

        self.broker(refuse)
        self.gate()
        for size in (100, 100_000, 20 << 20):
            self.assertEqual(self.ask(b"x" * size), b"HTTP/1.1 401 No\r\n\r\n", size)
        port = free_port()
        self.upstream(("127.0.0.1", port), refuse)
        self.ports = [free_port(), free_port()]
        self.gate(OMA_GATE_BROKER=f"tcp:127.0.0.1:{port}", OMA_GATE_PORTS=",".join(map(str, self.ports)))
        for size in (100, 100_000, 20 << 20):
            self.assertEqual(self.ask(b"x" * size), b"HTTP/1.1 401 No\r\n\r\n", size)

    def test_broken_answer_is_not_a_clean_end(self):
        def serve(conn):
            conn.recv(10)
            conn.sendall(b"half")
            time.sleep(0.2)
            conn.setsockopt(socket.SOL_SOCKET, socket.SO_LINGER, b"\1\0\0\0\0\0\0\0")

        self.upstream(("127.0.0.1", self.proxy_port), serve)
        self.gate()
        sock = self.connect(1)
        sock.sendall(ASK)
        self.assertEqual(sock.recv(4), b"half")
        with self.assertRaises(ConnectionResetError):
            sock.recv(4)

    def test_back_pressure(self):
        sent = []

        def serve(conn):
            conn.settimeout(1)
            try:
                while True:
                    sent.append(conn.send(b"y" * 65536))
            except socket.timeout:
                pass

        self.broker(serve)
        self.gate()
        sock = self.connect()
        time.sleep(1.5)
        self.assertLess(sum(sent), 30 << 20)  # a reader that doesn't read stops the writer
        total = len(read_all(sock))
        self.assertEqual(total, sum(sent))

    def test_many_connections_and_the_limit(self):
        self.broker(echo_after_end)
        self.upstream(("127.0.0.1", self.proxy_port), echo_after_end)
        self.gate(OMA_GATE_LIMIT="100")
        held = [self.connect() for _ in range(100)]
        for sock in held:
            sock.sendall(b"hello")
        self.assertTrue(self.ask(b"x" * (5 << 20)).startswith(b"HTTP/1.1 503 "))
        self.assertTrue(self.ask(ASK, port=1).startswith(b"got "))  # the other port has its own limit
        for sock in held:
            sock.shutdown(socket.SHUT_WR)
        for sock in held:
            self.assertTrue(read_all(sock).startswith(b"got "))
        self.assertTrue(self.ask().startswith(b"got "))

    @unittest.skipUnless(sys.platform == "linux", "the gate runs on Linux; macOS refuses instead of queueing")
    def test_waits_for_a_busy_broker_to_take_the_connection(self):
        self.addCleanup(Upstream(self.broker_path, echo_after_end, queue=1, wait=1).close)
        self.gate()
        socks = [self.connect() for _ in range(20)]
        for sock in socks:
            sock.sendall(b"hello")
            sock.shutdown(socket.SHUT_WR)
        for sock in socks:
            self.assertTrue(read_all(sock).startswith(b"got "))

    def test_idle_connection_ends_but_a_busy_one_does_not(self):
        def serve(conn):
            for _ in range(8):
                conn.sendall(b".")
                time.sleep(0.25)
            time.sleep(30)

        self.broker(serve)
        self.gate(OMA_GATE_IDLE="1")
        sock, started = self.connect(), time.monotonic()
        data = b""
        with self.assertRaises(ConnectionResetError):
            while True:
                data += sock.recv(10)
        self.assertEqual(data, b"." * 8)
        self.assertLess(time.monotonic() - started, 5)

    def test_stops_on_a_signal_and_lets_a_short_answer_finish(self):
        def serve(conn):
            conn.recv(10)
            time.sleep(1)
            conn.sendall(b"finished")

        self.broker(serve)
        proc = self.gate()
        sock = self.connect()
        sock.sendall(b"hello")
        time.sleep(0.2)
        proc.send_signal(signal.SIGTERM)
        self.assertEqual(sock.recv(100), b"finished")
        with self.assertRaises(OSError):
            self.connect()
        sock.close()
        self.assertEqual(proc.wait(5), 0)

    def test_a_stuck_connection_does_not_block_stopping(self):
        self.broker(lambda conn: time.sleep(60))
        proc = self.gate()
        self.connect().sendall(b"hello")
        time.sleep(0.2)
        proc.terminate()
        self.assertEqual(proc.wait(8), 0)

    def test_check_and_bad_settings(self):
        def run(*args, **env):
            done = subprocess.run([sys.executable, str(GATE), *args], env={**self.env, **env}, capture_output=True, text=True, timeout=20)
            return done.returncode, done.stderr

        self.assertEqual(run("--check")[1].count("can't be reached"), 4)
        self.gate()
        code, text = run("--check")
        self.assertEqual((code, text.count("can't be reached")), (1, 2))
        self.broker(echo_after_end)
        self.upstream(("127.0.0.1", self.proxy_port), echo_after_end)
        self.assertEqual(run("--check"), (0, ""))
        for value in ("", "http://x", "unix:relative", "tcp:host", "tcp:host:0", "tcp::80"):
            self.assertEqual(run(OMA_GATE_BROKER=value)[0], 2, value)
        self.assertEqual(run(OMA_GATE_IDLE="soon")[0], 2)
        for value in ("", "a b", "a\r\nX: y"):
            self.assertEqual(run(OMA_GATE_WEB_TOKEN=value)[0], 2, value)
        self.assertEqual(run("--help")[0], 2)
        self.assertEqual(run()[0], 1)  # the ports are taken


if __name__ == "__main__":
    unittest.main()
