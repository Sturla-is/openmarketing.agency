"""The local ports of a desktop session, without a sandbox: how OMA gives them out, and how programs find them."""

from __future__ import annotations

import json
import os
import shutil
import socket
import subprocess
import sys
from pathlib import Path

import pytest

pytestmark = pytest.mark.skipif(sys.platform != "darwin", reason="so far only a Mac has these")

if sys.platform == "darwin":
    from plugins.oma_session_sandbox.desktop import local_ports as module
    from plugins.oma_session_sandbox.desktop.local_ports import SIZE, LocalPorts
    from plugins.oma_session_sandbox.settings import SandboxError

SESSION = Path(__file__).resolve().parents[2] / "plugins" / "oma_session_sandbox" / "desktop" / "session"
LOCAL = "127.0.0.1"


def _nobody() -> None:
    raise AssertionError("no session had to end")


def _bind(address: str, port: int, family: int = socket.AF_INET) -> socket.socket:
    """As a program would that tries everything."""
    one = socket.socket(family)
    for option in (socket.SO_REUSEADDR, socket.SO_REUSEPORT):
        one.setsockopt(socket.SOL_SOCKET, option, 1)
    try:
        one.bind((address, port))
        one.listen()
    except OSError:
        one.close()
        raise
    return one


@pytest.fixture
def ports():
    made = LocalPorts()
    yield made
    made.free(list(made._held))


def test_only_127_0_0_1_is_left_of_a_block(ports):
    block = ports.take(_nobody)
    assert len(block) == SIZE and block[-1] < 49152
    for port in block:
        _bind(LOCAL, port).close()
    others = module._addresses()
    for address in ("0.0.0.0", *others):
        with pytest.raises(OSError, match="in use"):
            _bind(address, block[0])
    ports.free(block)
    for address in ("0.0.0.0", *others):  # so it was the block that refused them
        _bind(address, block[0]).close()


def test_two_sessions_get_no_port_together(ports):
    blocks = [ports.take(_nobody) for _ in range(12)]
    assert len({port for block in blocks for port in block}) == 12 * SIZE


@pytest.mark.parametrize(("address", "family"), [(LOCAL, socket.AF_INET), ("0.0.0.0", socket.AF_INET), ("::", socket.AF_INET6)])
def test_a_block_with_a_program_of_the_owner_in_it_is_not_given(ports, monkeypatch, address, family):
    with _bind(address, 0, family) as theirs:
        port = theirs.getsockname()[1]
        monkeypatch.setattr(module, "_FIRST", port)
        monkeypatch.setattr(module, "_END", port + 1)
        with pytest.raises(SandboxError, match="no local ports"):
            ports.take(_nobody)
        assert not ports._held  # and nothing of it is kept


def test_another_oma_gets_another_block(ports, monkeypatch):
    block, other = ports.take(_nobody), LocalPorts()
    monkeypatch.setattr(module, "_FIRST", block[0])
    monkeypatch.setattr(module, "_END", block[0] + 1)
    with pytest.raises(SandboxError):
        other.take(_nobody)


def test_the_ports_of_an_earlier_run_are_kept_from_new_sessions(ports, monkeypatch):
    with _bind(LOCAL, 0) as left:  # by a program that runs on
        port = left.getsockname()[1]
        ports.hold([port])
        with pytest.raises(OSError):
            _bind("0.0.0.0", port)
    monkeypatch.setattr(module, "_FIRST", port)
    monkeypatch.setattr(module, "_END", port + 1)
    with pytest.raises(SandboxError):
        ports.take(_nobody)


def test_a_block_that_a_session_has_is_not_held_for_an_earlier_run(ports):
    block = ports.take(_nobody)
    assert ports.hold([*block, 19_999]) == (19_999,) and ports.hold([19_999]) == ()


def test_a_new_address_of_this_mac_is_held_too(monkeypatch):
    here: set[str] = set()
    ports, ended = LocalPorts(lambda: here), []
    block = ports.take(lambda: ended.append(1))
    try:
        here |= module._addresses() or {LOCAL}
        address = min(here)
        ports.look_again()
        with pytest.raises(OSError, match="in use"):
            _bind(address, block[0])
        assert not ended
        ports.free(block)

        here.clear()
        block = ports.take(lambda: ended.append(1))
        with _bind(address, block[3]):  # a program of the session was faster
            here.add(address)
            ports.look_again()
            assert ended == [1]  # so that session ends
    finally:
        ports.free(block)


# --- what programs do with them


def _env(block: tuple[int, ...], **more: str) -> dict[str, str]:
    return {"PATH": os.environ["PATH"], "HOME": os.environ["HOME"], "OMA_LOCAL_PORTS": f"{block[0]}-{block[-1]}",
            "PYTHONPATH": str(SESSION / "preload"), "NODE_OPTIONS": f"--require {json.dumps(str(SESSION / 'preload' / 'ports.cjs'))}", **more}


def _run(argv: list[str], env: dict[str, str], folder: Path | None = None) -> dict:
    ran = subprocess.run(argv, env=env, cwd=folder, capture_output=True, text=True, timeout=30, check=False)
    assert ran.returncode == 0, ran.stderr
    return json.loads(ran.stdout)


PYTHON = r"""
import asyncio, http.server, json, socket, socketserver, sys, threading
block = range(*map(int, sys.argv[1:]))
said = {}
def server(*address, make=http.server.HTTPServer):
    one = make(address, http.server.SimpleHTTPRequestHandler)
    threading.Thread(target=one.serve_forever, daemon=True).start()
    return one.server_address
said["own"] = server("127.0.0.1", block[-1])
said["any"] = server("127.0.0.1", 0)
said["name"] = server("localhost", 0)
said["all"] = server("", 0, make=socketserver.TCPServer)
said["zeros"] = server("0.0.0.0", 0)
bare = socket.socket()  # without the option that OMA's own hold asks for
bare.bind(("", 0))
said["bare"] = bare.getsockname()
said["name reached"] = socket.create_connection(("localhost", said["any"][1]), 3).getpeername()
with socket.socket() as one:
    one.settimeout(3)
    said["raw reached"] = one.connect_ex(("LOCALHOST", said["any"][1]))
said["numbers"] = [socket.gethostbyname("localhost"), socket.getaddrinfo("localhost", 80)[0][4][0]]
async def main():
    one = await asyncio.start_server(lambda *_: None, None, 0)
    said["asyncio"] = one.sockets[0].getsockname()
asyncio.run(main())
with socket.socket() as one, socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as other:  # not ours to change
    one.bind(("127.0.0.1", int(sys.argv[2]) + 5000)); said["elsewhere"] = one.getsockname()
    other.bind(("127.0.0.1", 0)); said["udp"] = other.getsockname()
print(json.dumps(said))
"""

NODE = r"""
import http, { createServer } from 'node:http';
import net from 'node:net';
import dns, { lookup } from 'node:dns';
import { lookup as later } from 'node:dns/promises';
import { promisify } from 'node:util';
const [, , , end] = process.argv.map(Number), said = {}, open = [];
const listen = (...args) => new Promise((ok, no) => {
  const one = createServer((_, answer) => answer.end('hi')); open.push(one);
  one.once('error', no); one.listen(...args, () => { const { address, port } = one.address(); ok([address, port]); });
});
said.own = await listen(end - 1, 511);
said.any = await listen(0, '127.0.0.1');
said.bare = await listen();
said.none = await listen(0);
said.name = await listen({ port: 0, host: 'localhost' });
said.zeros = await listen('0', '0.0.0.0');
said.all = await listen({ port: 0, host: '::' });
said.elsewhere = await listen(end + 5000, '127.0.0.1');
said.file = await new Promise((ok) => { const one = net.createServer(); open.push(one); one.listen('socket', () => ok(one.address())); });
said.taken = await listen(said.any[1]).catch((error) => error.code);
said.reached = await (await fetch(`http://localhost:${said.any[1]}/`)).text();
said.asked = await new Promise((ok) => http.get({ host: 'localhost', port: said.any[1] }, (answer) => { answer.resume(); ok(answer.statusCode); }));
said.numbers = [(await promisify(lookup)('localhost')).address, (await later('LOCALHOST')).address, (await promisify(dns.lookup)('localhost', { all: true }))[0].address];
try { net.createServer().listen({}); } catch (error) { said.wrong = error.code; }
console.log(JSON.stringify(said));
process.exit(0);
"""


def _check(said: dict, block: tuple[int, ...], names: tuple[str, ...]) -> None:
    got = [said[name] for name in names]
    assert all(address == LOCAL and port in block for address, port in got), got
    assert len({port for _, port in got}) == len(got)
    assert said["own"] == [LOCAL, block[-1]]
    assert said["elsewhere"] == [LOCAL, block[-1] + 5001]  # a port that isn't one of the session's is for the kernel to refuse
    assert set(said["numbers"]) == {LOCAL}


def test_python_programs_find_the_ports(ports):
    block = ports.take(_nobody)
    said = _run([sys.executable, "-c", PYTHON, str(block[0]), str(block[-1] + 1)], _env(block))
    _check(said, block, ("any", "name", "all", "zeros", "bare", "asyncio"))
    assert said["name reached"] == said["any"] and said["raw reached"] == 0
    assert said["udp"][1] not in block


@pytest.mark.skipif(shutil.which("node") is None, reason="no Node here")
def test_node_programs_find_the_ports(ports, tmp_path):
    block, program = ports.take(_nobody), tmp_path / "ask.mjs"
    program.write_text(NODE)
    said = _run([str(shutil.which("node")), str(program), str(block[0]), str(block[-1] + 1)], _env(block), tmp_path)
    _check(said, block, ("any", "bare", "none", "name", "zeros", "all"))
    assert said["taken"] == "EADDRINUSE" and said["reached"] == "hi" and said["asked"] == 200
    assert said["file"] == "socket" and said["wrong"] == "ERR_INVALID_ARG_VALUE"


def test_without_the_ports_nothing_changes():
    code = "import socket; one = socket.create_server(('', 0)); print('[%r, %d]' % (socket.socket.bind.__objclass__.__module__ == '_socket', one.getsockname()[1]))"
    env = {**_env((1, 2)), "OMA_LOCAL_PORTS": ""}
    ran = subprocess.run([sys.executable, "-c", code], env=env, capture_output=True, text=True, timeout=30, check=True)
    assert ran.stdout.startswith("[True, ")
    assert int(ran.stdout.split()[1][:-1]) >= 49152


def test_the_browser_gets_a_port_that_is_free(ports, tmp_path):
    block, browser = ports.take(_nobody), tmp_path / "a browser"
    browser.write_text(f'#!{sys.executable}\nimport json, sys\nprint(json.dumps(sys.argv[1:]))\n')
    browser.chmod(0o700)
    start = [sys.executable, "-I", "-S", str(SESSION / "chromium.py"), str(browser), "--first"]
    taken = [_bind(LOCAL, port) for port in block[:-1]]
    try:
        assert _run([*start, "--remote-debugging-port=0", "x y"], _env(block)) == ["--first", f"--remote-debugging-port={block[-1]}", "x y"]
        for others in (["--remote-debugging-port=9222"], ["--remote-debugging-pipe"]):
            assert _run([*start, *others], _env(block)) == ["--first", *others]
        taken.append(_bind(LOCAL, block[-1]))
        full = subprocess.run([*start, "--remote-debugging-port=0"], env=_env(block), capture_output=True, text=True, timeout=30, check=False)
        assert full.returncode == 1 and "End one of its servers" in full.stderr
    finally:
        for one in taken:
            one.close()


@pytest.mark.skipif(shutil.which("node") is None, reason="no Node here")
@pytest.mark.parametrize(("name", "words", "more", "heard"), [
    ("chrome-headless-shell", ["--one", "about:blank"], {}, ["--proxy-server=http://127.0.0.1:1", "--one", "about:blank"]),
    ("chrome-headless-shell", ["--proxy-server=http://127.0.0.1:2"], {}, ["--proxy-server=http://127.0.0.1:2"]),
    ("chrome-headless-shell", ["--one"], {"HTTPS_PROXY": ""}, ["--one"]),
    ("something-else", ["--one"], {}, ["--one"])])
def test_a_browser_that_a_node_program_brings_hears_of_the_web_proxy(tmp_path, name, words, more, heard):
    browser = tmp_path / name
    browser.write_text(f"#!{sys.executable}\nimport json, sys\nprint(json.dumps(sys.argv[1:]))\n")
    browser.chmod(0o700)
    for start in ("spawn(...what, { stdio: 'inherit' })", "execFile(...what, (_, said) => process.stdout.write(said))"):
        code = f"const what = {json.dumps([str(browser), words])}; require('node:child_process').{start}"
        assert _run([str(shutil.which("node")), "-e", code], _env((1, 2), **{"HTTPS_PROXY": "http://127.0.0.1:1", **more})) == heard
