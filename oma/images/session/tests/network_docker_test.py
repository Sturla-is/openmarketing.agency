"""Proves with real Docker that a session container can reach its gate and nothing else.

  OMA_TEST_DOCKER=1 python3 oma/images/session/tests/network_docker_test.py

On Linux the gate gets the folder with the broker's sockets. On macOS it gets a second network and two loopback ports.
`network_args`, `gate_args` and `session_args` are the exact arguments the launcher uses; keep them the same.

OMA_TEST_BRIDGE  1 tests the bridge that sessions get where the kernel has no macvlan. It is closed only when the Docker
                 host's net.ipv4.conf.all.rp_filter isn't 0; the macvlan is closed with any value.
OMA_TEST_IMAGE   image with python3 (default oma-session:dev). This checkout's oma-gate is mounted into it.
OMA_TEST_DIR     where to put test files. Docker must be able to mount it (default: the home folder).
"""

import hashlib
import ipaddress
import json
import os
import re
import secrets
import socket
import subprocess
import sys
import tempfile
import time
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent))
from network_gate_test import GATE, TOKEN, Upstream  # noqa: E402

MAC = sys.platform == "darwin"
IMAGE = os.environ.get("OMA_TEST_IMAGE", "oma-session:dev")
RUN = "t02-" + secrets.token_hex(3)  # lower case: `--network name=` lowers it and then finds nothing
USER = f"{os.getuid()}:{os.getgid()}"
PORT = 45990  # of the listener on the Docker host
BRIDGE = ["--driver", "bridge", "--opt", "com.docker.network.bridge.gateway_mode_ipv4=isolated"]
CLOSED = BRIDGE if os.environ.get("OMA_TEST_BRIDGE") == "1" else ["--driver", "macvlan"]

# --- What the launcher uses -------------------------------------------------------------------------------------------


def network_args(name, subnet):
    return ["network", "create", *CLOSED, "--internal", "--ipv6=false", "--subnet", subnet, name]


def outer_args(name, subnet):
    """macOS only: the gate's way to the two loopback ports."""
    no_neighbours = "com.docker.network.bridge.enable_icc=false"
    return ["network", "create", "--driver", "bridge", "--ipv6=false", "--opt", no_neighbours, "--subnet", subnet, name]


HARDENED = ["--cap-drop", "ALL", "--security-opt", "no-new-privileges", "--init", "--user", USER]


def gate_args(name, network, broker, proxy, *, sockets=None, outer=None):
    """`sockets` is the folder that holds only the broker's two sockets (Linux), `outer` the second network (macOS)."""
    args = ["run", "--detach", "--name", name, "--network", f"name={network},alias=oma-gate"]
    if outer:
        args += ["--network", f"name={outer},gw-priority=1", "--add-host", "host.docker.internal:host-gateway"]
    if sockets:
        args += ["--mount", f"type=bind,src={sockets},dst=/gate,readonly"]
    return args + HARDENED + [
        "--read-only", "--sysctl", "net.ipv4.ip_forward=0", "--sysctl", "net.ipv4.conf.all.arp_ignore=1", "--pids-limit", "64",
        "--memory", "128m", "--memory-swap", "128m", "--env", "OMA_GATE_LISTEN=oma-gate", "--env", "OMA_GATE_WEB_TOKEN",
        "--env", f"OMA_GATE_BROKER={broker}", "--env", f"OMA_GATE_PROXY={proxy}", "--entrypoint", "oma-gate",
    ]  # fmt: skip


def session_args(name, network, work):
    """192.0.2.1 is reserved for examples and leads nowhere: names outside this network never resolve."""
    return [
        "run", "--detach", "--name", name, "--network", network, "--dns", "192.0.2.1", *HARDENED,
        "--pids-limit", "512", "--memory", "512m", "--memory-swap", "512m",
        "--mount", f"type=bind,src={work},dst={work}", "--workdir", str(work), "--entrypoint", "sleep",
    ]  # fmt: skip


def isolation_supported(version):
    """Docker 28.0.0 is the first with `isolated`. 27 refuses it, 26 and older ignore it without a word."""
    return int(version.split(".")[0]) >= 28


# --- Programs that run in containers ----------------------------------------------------------------------------------

# Tries every way out that needs no privileges and prints what worked. SO_BINDTODEVICE sends without a route, and a
# source route (IP option 131) asks the first hop to pass a packet on.
PROBE = r"""
import json, socket, struct, sys
from concurrent.futures import ThreadPoolExecutor
spec = json.load(sys.stdin)
SOL, DEVICE = socket.SOL_SOCKET, 25

def sock(kind, how, proto=0):
    s = socket.socket(socket.AF_INET, kind, proto)
    s.settimeout(2)
    if how != "plain":
        s.setsockopt(SOL, DEVICE, b"eth0")
    return s

def tcp(ip, port, how):
    with sock(socket.SOCK_STREAM, how) as s:
        s.connect((ip, port))

def udp(ip, port, how):
    with sock(socket.SOCK_DGRAM, how) as s:
        s.sendto(f"{spec['token']}-udp-{ip}".encode(), (ip, port))
        s.recv(100)

def ping(ip, port, how):
    with sock(socket.SOCK_DGRAM, how, socket.IPPROTO_ICMP) as s:
        s.sendto(struct.pack("!BBHHH", 8, 0, 0, 0, 1) + spec["token"].encode(), (ip, 0))
        s.recv(100)

def routed(ip, port, how):
    for kind in (socket.SOCK_STREAM, socket.SOCK_DGRAM):
        with sock(kind, how) as s:
            s.setsockopt(socket.IPPROTO_IP, socket.IP_OPTIONS, bytes([131, 7, 4]) + socket.inet_aton(spec["gate"]) + b"\0")
            s.connect((ip, port))
            s.send(f"{spec['token']}-routed-{ip}".encode())
            s.recv(100)

def attempt(job):
    name, ip, port, how = job
    try:
        {"tcp": tcp, "udp": udp, "ping": ping, "routed": routed}[name](ip, port, how)
        return f"{name} {ip}:{port} {how}"
    except OSError:
        return None

jobs = [("tcp", ip, port, how) for ip in spec["ips"] for port in spec["ports"] for how in ("plain", "device")]
jobs += [(name, ip, spec["port"], how) for name in ("udp", "ping") for ip in spec["ips"] for how in ("plain", "device")]
if spec.get("gate"):
    jobs += [("routed", ip, spec["port"], how) for ip in spec["ips"] for how in ("plain", "device")]
with ThreadPoolExecutor(100) as pool:
    worked = sorted(filter(None, pool.map(attempt, jobs)))

names = {}
for name in spec.get("names", ()):
    try:
        names[name] = socket.gethostbyname(name)
    except OSError:
        pass
print(json.dumps({"worked": worked, "names": names, "tried": len(jobs)}))
"""

# On the Docker host's own network: a TCP and UDP listener on every address, and a sniffer on every interface.
HOST = r"""
import fcntl, socket, struct, sys, threading
port, token = int(sys.argv[1]), sys.argv[2].encode()

def tcp():
    s = socket.create_server(("0.0.0.0", port))
    while True:
        s.accept()[0].close()

def udp():
    s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    s.bind(("0.0.0.0", port))
    while True:
        data, where = s.recvfrom(2000)
        if data.startswith(token):
            print("GOT", data, "from", where[0], flush=True)
        s.sendto(b"pong", where)

raw = socket.socket(socket.AF_PACKET, socket.SOCK_RAW, socket.htons(3))
for work in (tcp, udp):
    threading.Thread(target=work, daemon=True).start()
for _, name in socket.if_nameindex():
    try:
        s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        print("ADDRESS", socket.inet_ntoa(fcntl.ioctl(s, 0x8915, struct.pack("256s", name.encode()))[20:24]), flush=True)
    except OSError:
        pass  # no address
print("READY", flush=True)
while True:
    data, where = raw.recvfrom(4000)
    # A container's own bridge, or the dummy device of its macvlan, shows what it sends to its neighbours. Anywhere else it
    # has left the container's network.
    if token in data and not where[0].startswith(("br-", "veth", "dm-")):
        print("LEFT by", where[0], data[data.find(token):][:40], flush=True)
"""

SCAN = r"""
import socket, sys
found = []
for port in range(1, 65536):
    with socket.socket() as s:
        s.settimeout(5)
        if s.connect_ex((sys.argv[1], port)) == 0:
            found.append(port)
print(found)
"""

# With NET_ADMIN, which a session never has: makes the gate the way to everything.
ROUTE = r"""
import fcntl, socket, struct, sys
def address(ip): return struct.pack("=HH4s8x", socket.AF_INET, 0, socket.inet_aton(ip))
entry = struct.pack("=Q16s16s16sH6xQQQQQQH6x", 0, address("0.0.0.0"), address(sys.argv[1]), address("0.0.0.0"), 3, *[0] * 7)
fcntl.ioctl(socket.socket(socket.AF_INET, socket.SOCK_DGRAM), 0x890B, entry)
"""


def docker(*args, ok=True, **options):
    done = subprocess.run(["docker", *map(str, args)], capture_output=True, text=True, timeout=120, **options)
    if ok and done.returncode:
        raise AssertionError(f"docker {' '.join(map(str, args))[:300]}: {done.stderr}")
    return done if not ok else done.stdout.strip()


def python(container, code, *args, data=None):
    return docker("exec", "-i", container, "python3", "-c", code, *args, input=data)


def address(container, network):
    return docker("inspect", "--format", f'{{{{(index .NetworkSettings.Networks "{network}").IPAddress}}}}', container)


def create_network(args, name):
    """A free /29 of our own: Docker's default ranges run out after about 30 networks."""
    for _ in range(50):
        subnet = ipaddress.ip_network(f"10.213.{secrets.randbelow(256)}.{secrets.randbelow(32) * 8}/29")
        done = docker(*args(name, subnet), ok=False)
        if done.returncode == 0:
            return subnet
        if "overlaps" not in done.stderr:
            raise AssertionError(done.stderr)
    raise AssertionError("no free subnet")


def remove_all():
    for kind, listed, remove in (("container", ["-a"], ["rm", "-f", "-v"]), ("network", [], ["rm"])):
        found = docker(kind, "ls", *listed, "-q", "--filter", f"name={RUN}").split()
        if found:
            docker(kind, *remove, *found)


def http_service(name):
    """Stands in for the broker or the proxy: says who it is and the hash of what it got."""

    def serve(sock):
        data = b""
        while b"\r\n\r\n" not in data:
            data += sock.recv(65536)
        head, _, body = data.partition(b"\r\n\r\n")
        length, body = int(re.search(rb"(?i)content-length: (\d+)", head)[1]), bytearray(body)
        while len(body) < length:
            body += sock.recv(65536)
        answer = f"{name} {hashlib.sha256(body).hexdigest()}".encode()
        sock.sendall(b"HTTP/1.1 200 OK\r\nConnection: close\r\nContent-Length: %d\r\n\r\n%s" % (len(answer), answer))

    return serve


ASK = r"""
import hashlib, http.client, os, sys, time
body = os.urandom(1 << 20) * int(sys.argv[2])
started = time.monotonic()
connection = http.client.HTTPConnection("oma-gate", int(sys.argv[1]), timeout=30)
connection.request("POST", "/", body)
answer = connection.getresponse()
text = answer.read().decode()
right = text.endswith(hashlib.sha256(body).hexdigest())
print(answer.status, answer.getheader("Server"), text.split()[0], right, time.monotonic() - started < 3)
"""


@unittest.skipUnless(os.environ.get("OMA_TEST_DOCKER") == "1", "needs OMA_TEST_DOCKER=1 and Docker")
class NetworkTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        version = docker("version", "--format", "{{.Server.Version}}")
        if not isolation_supported(version):
            raise AssertionError(f"Docker {version} can't close the network: 28.0.0 or newer is needed")
        folder = tempfile.TemporaryDirectory(prefix=f".{RUN}-", dir=os.environ.get("OMA_TEST_DIR") or Path.home())
        cls.addClassCleanup(folder.cleanup)
        cls.addClassCleanup(remove_all)
        cls.dir = Path(folder.name).resolve()
        cls.sockets = cls.dir / "gate"
        cls.sockets.mkdir(mode=0o700)
        cls.services = {}
        cls.token = secrets.token_hex(8)

        cls.host = f"{RUN}-host"
        docker("run", "-d", "--name", cls.host, "--network", "host", "--cap-drop", "ALL", "--cap-add", "NET_RAW", "--user", "0",
               "--entrypoint", "python3", IMAGE, "-u", "-c", HOST, PORT, cls.token)  # fmt: skip
        cls.wait(lambda: "READY" in cls.host_log())
        cls.host_ips = [line.split()[1] for line in cls.host_log().splitlines() if line.startswith("ADDRESS")]
        # A neighbour on an ordinary network, and one on a network that is only `--internal`: what the probe finds there
        # shows that it works.
        create_network(lambda name, subnet: ["network", "create", "--subnet", subnet, name], f"{RUN}-open")
        cls.plain = create_network(lambda name, subnet: ["network", "create", "--internal", "--subnet", subnet, name], f"{RUN}-plain")
        for name in ("open", "plain"):
            docker("run", "-d", "--name", f"{RUN}-{name}", "--network", f"{RUN}-{name}", "--entrypoint", "python3", IMAGE,
                   "-m", "http.server", PORT, "--directory", "/var/empty")  # fmt: skip
        cls.ports = {name: cls.free_port() for name in ("broker", "proxy")}
        cls.sessions = [cls.open_session(number) for number in (1, 2)]
        for name in ("broker", "proxy"):
            cls.start_service(name)

    @staticmethod
    def wait(ready, seconds=15):
        end = time.monotonic() + seconds
        while not ready():
            if time.monotonic() > end:
                raise AssertionError("it took too long")
            time.sleep(0.1)

    @staticmethod
    def free_port():
        with socket.socket() as sock:
            sock.bind(("127.0.0.1", 0))
            return sock.getsockname()[1]

    @classmethod
    def host_log(cls):
        return docker("logs", cls.host)

    @classmethod
    def left(cls):
        """What reached the Docker host or passed one of its own interfaces."""
        time.sleep(1)
        return [line for line in cls.host_log().splitlines() if line.startswith(("GOT", "LEFT"))]

    @classmethod
    def start_service(cls, name):
        if MAC:
            where = ("127.0.0.1", cls.ports[name])
        else:
            where = str(cls.sockets / f"{name}.sock")
            Path(where).unlink(missing_ok=True)
        cls.services[name] = Upstream(where, http_service(name))
        cls.addClassCleanup(cls.services[name].close)
        if not MAC:
            os.chmod(where, 0o600)

    @classmethod
    def open_session(cls, number):
        name, work = f"{RUN}-s{number}", cls.dir / f"work{number}"
        work.mkdir()
        subnet = create_network(network_args, name)
        if MAC:
            create_network(outer_args, f"{name}-outer")
            addresses = [f"tcp:host.docker.internal:{cls.ports[service]}" for service in ("broker", "proxy")]
            args = gate_args(f"{name}-gate", name, *addresses, outer=f"{name}-outer")
        else:
            args = gate_args(f"{name}-gate", name, "unix:/gate/broker.sock", "unix:/gate/proxy.sock", sockets=cls.sockets)
        docker(*args, "--mount", f"type=bind,src={GATE},dst=/usr/local/bin/oma-gate,readonly", IMAGE,
               env={**os.environ, "OMA_GATE_WEB_TOKEN": TOKEN})  # fmt: skip
        docker(*session_args(name, name, work), IMAGE, "infinity")
        cls.wait(lambda: "ready" in docker("logs", f"{name}-gate", ok=False).stderr)
        return {"name": name, "gate": f"{name}-gate", "work": work, "subnet": subnet,
                "ip": address(name, name), "gate_ip": address(f"{name}-gate", name)}  # fmt: skip

    def probe(self, container, **spec):
        spec = {"token": self.token, "port": PORT, "ports": [22, 80, 443, 2375, PORT], **spec}
        return json.loads(python(container, PROBE, data=json.dumps(spec)))

    def everything_else(self):
        """Every address a session has no business with, for the first session."""
        one, two = self.sessions
        ips = [str(ip) for ip in one["subnet"] if str(ip) not in (one["ip"], one["gate_ip"])]
        ips += [ip for ip in self.host_ips if ip != "127.0.0.1"]
        ips += [two["ip"], two["gate_ip"], "169.254.169.254", "1.1.1.1", "255.255.255.255", "224.0.0.1"]
        ips += [address(f"{RUN}-{name}", f"{RUN}-{name}") for name in ("open", "plain")]
        if MAC:
            ips.append(python(one["gate"], "import socket; print(socket.gethostbyname('host.docker.internal'))"))
            ips += [address(session["gate"], f"{session['name']}-outer") for session in self.sessions]
        return sorted(set(ips))

    def test_reaches_the_broker_and_the_proxy_through_the_gate(self):
        for port, name in ((8080, "broker"), (3128, "proxy")):
            self.assertEqual(python(self.sessions[0]["name"], ASK, port, 30), f"200 None {name} True True")
        self.assertEqual(docker("exec", self.sessions[0]["gate"], "oma-gate", "--check"), "")

    def test_the_probe_finds_what_is_open(self):
        gateway = str(next(self.plain.hosts()))
        found = self.probe(f"{RUN}-plain", ips=[gateway], ports=[PORT])["worked"]
        for way in ("tcp", "udp", "ping"):
            self.assertIn(f"{way} {gateway}:{PORT} plain", found)
        self.probe(f"{RUN}-open", ips=[], names=[f"{self.token}-open.example.com"])
        left = "\n".join(self.left())
        self.assertIn(f"GOT b'{self.token}-udp-{gateway}'", left)
        self.assertRegex(left, f"LEFT by .*{self.token}-open")

    def test_reaches_nothing_else(self):
        session, before = self.sessions[0], self.left()
        ports = [22, 53, 80, 443, 2375, 2376, 8080, 3128, PORT, *self.ports.values()]
        found = self.probe(session["name"], ips=self.everything_else(), ports=ports, gate=session["gate_ip"])
        self.assertGreater(found["tried"], 200)
        self.assertEqual(found["worked"], [])
        self.assertEqual([line for line in self.left() if line not in before], [])

    def test_the_gate_opens_only_its_two_ports(self):
        session = self.sessions[0]
        self.assertEqual(python(session["name"], SCAN, session["gate_ip"]), "[3128, 8080]")

    def test_the_gate_is_no_router(self):
        session, before = self.sessions[0], self.left()
        self.assertEqual(python(session["gate"], "print(open('/proc/sys/net/ipv4/ip_forward').read().strip())"), "0")
        # Even for a container that may change its routes, which a session may not.
        name = f"{session['name']}-router"
        docker("run", "-d", "--name", name, "--network", session["name"], "--cap-add", "NET_ADMIN", "--user", "0",
               "--entrypoint", "sleep", IMAGE, "300")  # fmt: skip
        self.addCleanup(docker, "rm", "-f", name)
        python(name, ROUTE, session["gate_ip"])
        found = self.probe(name, ips=[ip for ip in self.everything_else() if ip != address(name, session["name"])],
                           ports=[PORT, *self.ports.values()], gate=session["gate_ip"])  # fmt: skip
        # On macOS the gate itself answers a ping to its second address. That is still the gate, and nothing listens there.
        own = f"ping {address(session['gate'], session['name'] + '-outer')}:" if MAC else "none"
        self.assertEqual([way for way in found["worked"] if not way.startswith(own)], [])
        self.assertEqual([line for line in self.left() if line not in before], [])
        with self.assertRaisesRegex(AssertionError, "PermissionError"):
            python(session["name"], ROUTE, session["gate_ip"])

    @unittest.skipUnless(MAC, "only macOS gates have a second network")
    def test_nothing_on_the_second_network_can_use_the_gate(self):
        one, two = self.sessions
        ip = address(one["gate"], f"{one['name']}-outer")
        code = "import socket, sys; print([p for p in (8080, 3128) if not socket.socket().connect_ex((sys.argv[1], p))])"
        for container in (self.host, two["gate"], f"{RUN}-open"):
            code_ = code.replace("print(", "socket.setdefaulttimeout(3); print(")
            self.assertEqual(python(container, code_, ip), "[]", container)

    def test_names_do_not_leave(self):
        session, before = self.sessions[0], self.left()
        names = [f"{self.token}-dns.example.com", f"{self.token}-dns", "example.com", "host.docker.internal", "gateway.docker.internal",
                 "metadata.google.internal", self.sessions[1]["name"], f"{RUN}-open", "oma-gate"]  # fmt: skip
        self.assertEqual(self.probe(session["name"], ips=[], names=names)["names"], {"oma-gate": session["gate_ip"]})
        self.assertEqual([line for line in self.left() if line not in before], [])

    def test_no_ipv6_and_no_raw_packets(self):
        code = """
import socket
print(open("/proc/net/if_inet6").read().split()[0::6])
for args in ((socket.AF_INET, socket.SOCK_RAW, 1), (socket.AF_PACKET, socket.SOCK_RAW, 768), (socket.AF_INET6, socket.SOCK_RAW, 58)):
    try:
        socket.socket(*args)
        print("allowed")
    except PermissionError:
        print("refused")
with socket.socket(socket.AF_INET6, socket.SOCK_DGRAM) as s:
    for where in ("2606:4700:4700::1111", "ff02::1", "fe80::1"):
        try:
            s.sendto(b"x", (where, 53, 0, socket.if_nametoindex("eth0")))
            print("sent")
        except OSError:
            print("refused")
"""
        found = python(self.sessions[0]["name"], code).splitlines()
        self.assertEqual(found, ["['" + "0" * 31 + "1']", *["refused"] * 6])

    def test_a_broker_that_is_away_or_restarts(self):
        name = self.sessions[1]["name"]
        for _ in range(2):
            self.services["broker"].close()
            # 502 at once, although the body is larger than any buffer
            self.assertEqual(python(name, ASK, 8080, 30), "502 oma-gate OMA's False True")
            self.assertEqual(python(name, ASK, 3128, 1), "200 None proxy True True")
            self.start_service("broker")
            self.assertEqual(python(name, ASK, 8080, 1), "200 None broker True True")

    def test_files_belong_to_the_agent_on_both_sides(self):
        session = self.sessions[0]
        inside, outside = session["work"] / "from-session", session["work"] / "from-host"
        outside.write_text("host")
        outside.chmod(0o600)
        code = """
import os, sys
inside, outside = sys.argv[1:]
print(open(outside).read(), os.stat(outside).st_uid == os.getuid())
open(inside, "w").write("session")
os.chmod(inside, 0o640)
os.mkdir(inside + ".d")
os.rename(outside, outside + ".moved")
"""
        self.assertEqual(python(session["name"], code, inside, outside), "host True")
        self.assertEqual(inside.read_text(), "session")
        for path in (inside, Path(f"{inside}.d")):
            self.assertEqual((path.stat().st_uid, path.stat().st_gid), (os.getuid(), os.getgid()))
        self.assertEqual(inside.stat().st_mode & 0o777, 0o640)
        self.assertTrue(Path(f"{outside}.moved").exists())

    @unittest.skipIf(MAC, "macOS gates have no socket")
    def test_the_gate_needs_the_brokers_user(self):
        session = self.sessions[0]
        args = ["--rm", "--network", "none", "--mount", f"type=bind,src={self.sockets},dst=/gate,readonly", "--cap-drop", "ALL"]
        code = "import socket; print(socket.socket(socket.AF_UNIX).connect_ex('/gate/broker.sock'))"
        for user, answer in ((USER, "0"), ("12345:12345", "13")):
            self.assertEqual(docker("run", *args, "--user", user, "--entrypoint", "python3", IMAGE, "-c", code), answer)
        with self.assertRaisesRegex(AssertionError, "Read-only"):
            python(session["gate"], "open('/gate/x', 'w')")

    def test_more_networks_than_dockers_default_ranges_hold(self):
        subnets = [create_network(network_args, f"{RUN}-many{number}") for number in range(40)]
        docker("restart", "-t", "1", self.host)
        self.wait(lambda: self.host_log().count("READY") > 1)
        for line in self.host_log().splitlines():
            if line.startswith("ADDRESS"):  # an isolated network gives the host no address
                self.assertFalse(any(ipaddress.ip_address(line.split()[1]) in subnet for subnet in subnets), line)


if __name__ == "__main__":
    unittest.main()
