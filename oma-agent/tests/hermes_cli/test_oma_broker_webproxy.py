"""The session sandbox's web proxy: what it refuses, and that it passes the rest on unchanged.

Real sockets on both sides. Only the name lookup and the last step of connecting are replaced: a public address leads to
a site on this machine, and every address the proxy tried is recorded.
"""

import base64
from contextlib import contextmanager
from ipaddress import IPv4Address, ip_address, ip_network
import logging
from pathlib import Path
import socket
import threading

from hypothesis import given, strategies as st
import pytest

from hermes_cli.oma_broker import addresses, webproxy
from hermes_cli.oma_broker.addresses import AppAddress, HostRefused, parse_host, refusal
from hermes_cli.oma_broker.protocol import Session
from tests.waiting import wait_until

pytestmark = pytest.mark.platforms("posix")

PUBLIC, PUBLIC_V6 = "93.184.216.34", "2606:2800:220:1::1"
OWN_PUBLIC = "81.2.69.160"
TOKENS = {"public": "a" * 64, "public+apps": "b" * 64, "none": "c" * 64, "camofox": "e" * 64}


# Addresses and names

@pytest.mark.parametrize("address", [
    "0.0.0.0", "127.0.0.1", "127.8.8.8", "10.0.0.1", "172.16.0.1", "172.31.255.255", "192.168.1.1", "169.254.169.254",
    "169.254.170.2", "100.64.0.1", "100.100.100.200", "168.63.129.16", "192.0.0.192", "192.0.2.1", "198.51.100.1",
    "203.0.113.1", "198.18.0.1", "198.19.255.255", "192.88.99.1", "224.0.0.1", "239.1.1.1", "240.0.0.1", "255.255.255.255",
    "::", "::1", "fe80::1", "fec0::1", "fc00::1", "fd00:ec2::254", "ff02::1", "2001:db8::1", "3fff::1", "100::1",
    "2001:2::1", "2001:20::1", "4000::1", "fe80::1%lo0", "2606:2800:220:1::1%en0",
    "::ffff:127.0.0.1", "::ffff:169.254.169.254", "::ffff:0:10.0.0.1", "::10.0.0.1", "2002:7f00:1::", "2002:a9fe:a9fe::1",
    "2001:0:4136:e378:8000:63bf:3fff:fdd2", "64:ff9b::7f00:1", "64:ff9b::a9fe:a9fe", "64:ff9b:1::a00:1", OWN_PUBLIC,
    "64:ff9b::5102:45a0",
])
def test_addresses_that_are_not_public_are_refused(address):
    assert refusal(ip_address(address), {IPv4Address(OWN_PUBLIC)})


@pytest.mark.parametrize("address", [PUBLIC, PUBLIC_V6, "1.1.1.1", "172.32.0.1", "100.128.0.1", "64:ff9b::101:101"])
def test_public_addresses_are_allowed(address):
    assert refusal(ip_address(address), {IPv4Address(OWN_PUBLIC)}) is None


@given(st.integers(0, 2**32 - 1))
def test_an_ipv4_address_inside_ipv6_is_never_allowed_when_it_is_refused_alone(number):
    if refusal(IPv4Address(number)):
        for network in ("::ffff:0:0/96", "::ffff:0:0:0/96", "64:ff9b::/96", "::/96"):
            assert refusal(ip_network(network)[number])
        assert refusal(ip_network("2002::/16")[number << 80])


def test_own_addresses_are_the_interfaces_and_the_public_one(monkeypatch):
    own = addresses.OwnAddresses()
    assert ip_address("127.0.0.1") in own
    assert ip_address(OWN_PUBLIC) not in own
    monkeypatch.setattr(addresses, "public_address", lambda: IPv4Address(OWN_PUBLIC))
    assert own.refresh() and ip_address(OWN_PUBLIC) in own
    monkeypatch.setattr(addresses, "public_address", lambda: None)
    assert not own.refresh()
    assert ip_address(OWN_PUBLIC) in own  # no answer doesn't forget it


@pytest.mark.parametrize("host", [
    "localhost", "LOCALHOST", "app.localhost", "router.local", "metadata.google.internal", "metadata.goog", "nas.lan",
    "x.home.arpa", "traefik", "example.com.", "localhost.", "127.0.0.1.",
    "2130706433", "0x7f000001", "017700000001", "0x7f.0.0.1", "0177.0.0.1", "127.1", "127.0.1", "1.2.3.4.5", "256.1.1.1",
    "example.0x1", "[::1", "[::1%lo0]", "[127.0.0.1]", "exa mple.com", "-a.com", "a..com", "", ".", "a" * 64 + ".com",
    "a." * 127 + "com", "ex\xe4mple.com",
])
def test_local_and_odd_host_names_are_refused(host):
    with pytest.raises(HostRefused):
        parse_host(host)


def test_plain_names_and_addresses_are_read():
    assert parse_host("Registry.NPMjs.org") == "registry.npmjs.org"
    assert parse_host("_dmarc.xn--bcher-kva.example") == "_dmarc.xn--bcher-kva.example"
    assert parse_host("[2606:4700::1111]") == ip_address("2606:4700::1111")


# The running proxy

class Site:
    """A server on this machine that stands in for a public site. ``answer(connection, received)`` writes the reply."""

    def __init__(self):
        self.received = []
        self.answer = lambda peer, data: peer.sendall(b"HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\nok")
        self._listener = socket.create_server(("127.0.0.1", 0))
        self.port = self._listener.getsockname()[1]
        threading.Thread(target=self._accept, daemon=True).start()

    def _accept(self):
        while True:
            try:
                peer, _ = self._listener.accept()
            except OSError:
                return
            threading.Thread(target=self._serve, args=(peer,), daemon=True).start()

    def _serve(self, peer):
        with peer:
            peer.settimeout(10)
            try:
                data = read_head(peer)
                self.received.append(data)
                self.answer(peer, data)
            except OSError:
                pass

    def close(self):
        self._listener.close()


class World:
    """One running proxy with its name server, its site and the addresses it connected to."""

    def __init__(self, monkeypatch):
        self.sessions = {TOKENS[web]: Session(f"s-{web}", "writer", Path("/none"), "campaign", "c1", "publisher", "chat", web)
                         for web in TOKENS} | {TOKENS["camofox"]: webproxy.BROWSER}
        self.names = {"example.com": [PUBLIC]}
        self.lookups, self.dialled, self.apps = [], [], []
        self.copies, self.asked = {}, []  # each campaign's running app copy, and whose the proxy asked for
        self.site = Site()
        dial = webproxy._dial

        def look_up(host, port):
            self.lookups.append(host)
            return [ip_address(item) for item in self.names.get(host, [])]

        async def dial_site(address, port):
            self.dialled.append((str(address), port))
            return await dial(ip_address("127.0.0.1"), self.site.port)

        monkeypatch.setattr(webproxy, "_lookup", look_up)
        monkeypatch.setattr(webproxy, "_dial", dial_site)
        monkeypatch.setattr(addresses, "public_address", lambda: IPv4Address(OWN_PUBLIC))
        listener = socket.socket()
        listener.bind(("127.0.0.1", 0))
        self.address = listener.getsockname()
        self.proxy = webproxy.serve([listener], self.sessions.get, app_addresses=lambda: self.apps, app_copy=self.copy)

    def copy(self, campaign):
        self.asked.append(campaign)
        return self.copies[campaign]

    def open(self):
        return socket.create_connection(self.address, timeout=10)

    def send(self, data):
        with self.open() as client:
            client.sendall(data)
            return read_all(client)

    def get(self, url, web="public", extra=""):
        return self.send(f"GET {url} HTTP/1.1\r\n{auth(web)}{extra}\r\n".encode("latin-1"))

    def connect(self, target, web="public"):
        client = self.open()
        client.sendall(f"CONNECT {target} HTTP/1.1\r\nHost: {target}\r\n{auth(web)}\r\n".encode())
        return client, read_head(client)

    def refused(self, target, web="public"):
        client, answer = self.connect(target, web)
        with client:
            return answer + read_all(client)


def auth(web):
    return "Proxy-Authorization: Basic " + base64.b64encode(f"session:{TOKENS[web]}".encode()).decode() + "\r\n"


def read_head(sock):
    data = b""
    while b"\r\n\r\n" not in data and (more := sock.recv(65536)):
        data += more
    return data


def read_all(sock):
    data = b""
    while more := sock.recv(65536):
        data += more
    return data


@pytest.fixture
def world(monkeypatch):
    world = World(monkeypatch)
    yield world
    world.proxy.close()
    world.site.close()
    assert not world.proxy.alive


def test_plain_http_and_tunnels_reach_a_public_site(world):
    answer = world.get("http://Example.com/a?b=c")
    assert answer.startswith(b"HTTP/1.1 200 OK\r\n") and answer.endswith(b"\r\n\r\nok")
    client, head = world.connect("example.com:443")
    with client:
        assert head == b"HTTP/1.1 200 Connection established\r\n\r\n"
        client.sendall(b"anything\r\n\r\n")
        assert read_all(client).endswith(b"ok")
    assert world.site.received[1] == b"anything\r\n\r\n"
    assert world.dialled == [(PUBLIC, 80), (PUBLIC, 443)]


@pytest.mark.parametrize("answers", [[PUBLIC, "10.0.0.5"], ["127.0.0.1", PUBLIC], [PUBLIC, "::1"], [PUBLIC_V6, "fd00::1"],
                                     [PUBLIC, "169.254.169.254"], [PUBLIC, OWN_PUBLIC]])
def test_one_address_that_is_not_public_refuses_the_whole_name(world, answers):
    world.names["mixed.example"] = answers
    assert b" 403 " in world.refused("mixed.example:443")
    assert b"its name leads to" in world.get("http://mixed.example/")
    assert not world.dialled


def test_a_bad_address_past_the_ones_tried_still_refuses(world):
    world.names["long.example"] = [f"93.184.216.{number}" for number in range(1, 20)] + ["10.0.0.1"]
    assert b" 403 " in world.refused("long.example:443")


def test_the_name_is_looked_up_once_and_the_checked_address_is_used(world, monkeypatch):
    answers = iter([[PUBLIC], ["127.0.0.1"], ["127.0.0.1"]])
    lookups = []
    monkeypatch.setattr(webproxy, "_lookup",
                        lambda host, port: lookups.append(host) or [ip_address(item) for item in next(answers)])
    assert world.get("http://rebind.example/").endswith(b"ok")
    assert lookups == ["rebind.example"] and world.dialled == [(PUBLIC, 80)]
    assert b" 403 " in world.get("http://rebind.example/")  # the next request is checked again
    assert len(world.dialled) == 1


@pytest.mark.parametrize("host", ["127.0.0.1", "[::1]", "169.254.169.254", "[::ffff:127.0.0.1]", OWN_PUBLIC, "localhost",
                                  "0x7f000001", "2130706433", "wordpress.localhost", "metadata.google.internal"])
def test_local_targets_are_refused_without_a_lookup(world, host):
    assert b" 403 " in world.refused(f"{host}:443")
    assert b" 403 " in world.get(f"http://{host}/")
    assert not world.lookups and not world.dialled


@pytest.mark.parametrize("port", [22, 25, 465, 587, 2525, 3306, 5432, 6379, 6667, 3389, 9418])
def test_ports_that_are_not_for_the_web_are_refused(world, port):
    assert f"Port {port} is refused".encode() in world.refused(f"example.com:{port}")
    assert f"Port {port} is refused".encode() in world.get(f"http://{PUBLIC}:{port}/")
    assert not world.lookups and not world.dialled


def test_a_missing_or_wrong_token_is_asked_for(world):
    wrong = base64.b64encode(b"session:" + b"d" * 64).decode()
    for line in ("", f"Proxy-Authorization: Basic {wrong}\r\n", "Proxy-Authorization: Basic %%\r\n",
                 f"Proxy-Authorization: Bearer {TOKENS['public']}\r\n", f"Authorization: Basic {wrong}\r\n"):
        answer = world.send(f"CONNECT example.com:443 HTTP/1.1\r\n{line}\r\n".encode())
        assert answer.startswith(b"HTTP/1.1 407 ") and b"Proxy-Authenticate: Basic " in answer
    assert not world.lookups


def test_a_session_without_web_access_reaches_nothing(world):
    world.apps = [AppAddress("wordpress.localhost", 8080, "127.0.0.1")]
    for url in ("http://example.com/", "http://wordpress.localhost:8080/"):
        assert b"This session has no web access" in world.get(url, "none")
    assert not world.lookups and not world.dialled


# App addresses

def test_only_maintenance_reaches_app_addresses_and_only_the_listed_ones(world):
    world.apps = [AppAddress("wordpress.localhost", 8080, "127.0.0.1"), AppAddress("127.0.0.1", 8090, "127.0.0.1")]
    assert world.get("http://wordpress.localhost:8080/", "public+apps").endswith(b"ok")
    assert world.get("http://127.0.0.1:8090/umami/", "public+apps").endswith(b"ok")
    assert world.dialled == [("127.0.0.1", 8080), ("127.0.0.1", 8090)] and not world.lookups
    for url in ("http://127.0.0.1:8080/", "http://localhost:8080/", "http://wordpress.localhost:8443/"):
        assert b" 403 " in world.get(url, "public+apps")
    assert b" 403 " in world.get("http://wordpress.localhost:8080/")
    assert len(world.dialled) == 2


def test_an_app_request_cannot_name_another_host_on_traefik(world):
    world.apps = [AppAddress("wordpress.localhost", 8080, "127.0.0.1"), AppAddress("shop.example", 443, "127.0.0.1", tls=True)]
    world.get("http://wordpress.localhost:8080/", "public+apps", "Host: localhost\r\n")
    assert world.site.received[0].lower().count(b"\r\nhost: ") == 1
    assert b"\r\nHost: wordpress.localhost:8080\r\n" in world.site.received[0]
    assert b" 403 " in world.refused("wordpress.localhost:8080", "public+apps")  # a tunnel would hide the Host
    client, head = world.connect("shop.example:443", "public+apps")
    client.close()
    assert b" 200 " in head


# A campaign's own app copy

def test_a_campaign_reaches_its_own_running_app_copy_and_no_other_address(world):
    world.copies = {"c1": [AppAddress("c1-app", 5000, "127.0.0.1")], "c2": [AppAddress("c2-app", 5001, "127.0.0.1")]}
    assert world.get("http://C1-app:5000/a").endswith(b"ok")
    assert b"\r\nHost: c1-app:5000\r\n" in world.site.received[0]
    client, head = world.connect("c1-app:5000")  # a page's WebSocket, and Node's fetch
    client.close()
    assert b" 200 " in head and world.dialled == [("127.0.0.1", 5000)] * 2
    world.asked.clear()
    for target in ("c2-app:5001", "127.0.0.1:5000", "localhost:5000", "c1-app.localhost:5000", "x.c1-app:5000", "c1-app.:5000"):
        assert b" 403 " in world.get(f"http://{target}/") and b" 403 " in world.refused(target)
    assert not world.asked  # another campaign's copy isn't even looked up
    for target in ("c1-app:5001", "c1-app:80", "c1-app:22"):
        assert b"oma app-copy start" in world.get(f"http://{target}/")
    world.copies["c1"] = []  # it stopped
    assert b"oma app-copy start" in world.get("http://c1-app:5000/") and b" 403 " in world.refused("c1-app:5000")
    world.copies = {}  # the host service doesn't answer
    assert b" 403 " in world.get("http://c1-app:5000/")
    assert len(world.dialled) == 2 and not world.lookups


def test_only_campaign_sessions_with_web_access_have_an_app_copy(world):
    world.copies = {"c1": [AppAddress("c1-app", 5000, "127.0.0.1")]}
    maintenance = Session("s-m", "maintenance", Path("/none"), "maintenance", None, None, "chat", "public+apps")
    default = Session("s-d", "default", Path("/none"), "default", None, None, "chat")
    for session in (maintenance, default):
        world.sessions[TOKENS["public"]] = session
        assert b" 403 " in world.get("http://c1-app:5000/")
    for web in ("none", "camofox"):
        assert b" 403 " in world.get("http://c1-app:5000/", web)
    assert not world.asked and not world.dialled


# Camofox, the agents' browser

def test_the_browser_reaches_the_public_web_and_no_private_address(world):
    world.names |= {"rebound.example": ["192.168.1.1"], "metadata.example": ["169.254.169.254"], "own.example": [OWN_PUBLIC]}
    assert world.get("http://example.com/", "camofox").endswith(b"ok")
    for host in ("127.0.0.1", "[::1]", "localhost", "172.17.0.1", "169.254.169.254", OWN_PUBLIC, "camofox-gate", "host.docker.internal",
                 "wordpress.localhost", "rebound.example", "metadata.example", "own.example"):
        assert b" 403 " in world.get(f"http://{host}/", "camofox")
        assert b" 403 " in world.refused(f"{host}:443", "camofox")
    assert world.dialled == [(PUBLIC, 80)]


def test_the_browser_may_use_high_ports_and_no_other_service(world):
    client, head = world.connect("example.com:3000", "camofox")
    client.close()
    assert b" 200 " in head
    for port in (22, 25, 465, 587, 993):
        assert f"Port {port} is refused".encode() in world.refused(f"example.com:{port}", "camofox")


def test_the_browser_opens_an_installed_app_at_its_own_domain_only(world):
    world.names |= {"shop.example": [OWN_PUBLIC], "evil.example": [OWN_PUBLIC], "moved.example": ["10.0.0.7"], "loop.example": ["127.0.0.1"]}
    world.apps = [AppAddress("127.0.0.1", 8090, "127.0.0.1"), AppAddress("wordpress.localhost", 3000, "127.0.0.1"),
                  *(AppAddress(host, 8080, "127.0.0.1") for host in ("Shop.example", "moved.example", "loop.example"))]
    for port in (443, 8080):  # HTTPS too, where the owner's own proxy stands in front of Traefik
        client, head = world.connect(f"shop.example:{port}", "camofox")
        client.close()
        assert b" 200 " in head
    assert world.dialled == [(OWN_PUBLIC, 443), (OWN_PUBLIC, 8080)]  # as a visitor does, never through loopback
    for target in ("shop.example:3000", "shop.example:8888", "evil.example:8080", "moved.example:8080", "loop.example:8080", f"{OWN_PUBLIC}:8080",
                   "127.0.0.1:8090", "wordpress.localhost:3000"):
        assert b" 403 " in world.refused(target, "camofox")
    assert b" 403 " in world.refused("shop.example:443")  # a session of an agent still can't
    world.apps = None
    assert b" 403 " in world.refused("shop.example:443", "camofox")
    assert len(world.dialled) == 2


def test_a_broken_app_list_gives_no_app_access(world):
    world.apps = None
    assert b" 403 " in world.get("http://wordpress.localhost:8080/", "public+apps")
    assert world.get("http://example.com/", "public+apps").endswith(b"ok")


# HTTP

@pytest.mark.parametrize("request_text", [
    "POST http://example.com/ HTTP/1.1\r\nContent-Length: 5\r\nTransfer-Encoding: chunked\r\n{auth}\r\n0\r\n\r\n",
    "POST http://example.com/ HTTP/1.1\r\nContent-Length: 5\r\nContent-Length: 6\r\n{auth}\r\nhello",
    "POST http://example.com/ HTTP/1.1\r\nContent-Length: +5\r\n{auth}\r\nhello",
    "POST http://example.com/ HTTP/1.1\r\nTransfer-Encoding: xchunked\r\n{auth}\r\n0\r\n\r\n",
    "POST http://example.com/ HTTP/1.1\r\nTransfer-Encoding: chunked\r\nTransfer-Encoding: identity\r\n{auth}\r\n0\r\n\r\n",
    "GET http://example.com/ HTTP/1.1\r\nTransfer-Encoding : chunked\r\n{auth}\r\n",
    "GET http://example.com/ HTTP/1.1\r\nX: a\r\n folded\r\n{auth}\r\n",
    "GET http://example.com/ HTTP/1.1\r\nX: a\nHost: b\r\n{auth}\r\n",
    "GET http://example.com/ HTTP/1.1\r\nX: a\rY: b\r\n{auth}\r\n",
    "GET http://example.com/ HTTP/1.1\r\nX: a\x00b\r\n{auth}\r\n",
    "GET http://example.com/ HTTP/1.1\r\n{auth}{auth}\r\n",
    "GET http://example.com/ x HTTP/1.1\r\n{auth}\r\n",
    "GET http://example.com/ HTTP/2.0\r\n{auth}\r\n",
    "GET http://example.com@127.0.0.1/ HTTP/1.1\r\n{auth}\r\n",
    "GET http://127.0.0.1\\@example.com/ HTTP/1.1\r\n{auth}\r\n",
    "GET http://127.0.0.1#example.com/ HTTP/1.1\r\n{auth}\r\n",
    "GET http://%3127.0.0.1/ HTTP/1.1\r\n{auth}\r\n",
    "GET http://example.com:99999/ HTTP/1.1\r\n{auth}\r\n",
    "GET https://example.com/ HTTP/1.1\r\n{auth}\r\n",
    "GET ftp://example.com/ HTTP/1.1\r\n{auth}\r\n",
    "GET / HTTP/1.1\r\nHost: example.com\r\n{auth}\r\n",
    "CONNECT example.com HTTP/1.1\r\n{auth}\r\n",
    "CONNECT http://example.com:443 HTTP/1.1\r\n{auth}\r\n",
    "CONNECT example.com:443@127.0.0.1:80 HTTP/1.1\r\n{auth}\r\n",
    "CONNECT example.com:443 HTTP/1.1\r\nContent-Length: 5\r\n{auth}\r\nhello",
])
def test_requests_two_programs_could_read_differently_are_refused(world, request_text):
    answer = world.send(request_text.replace("{auth}", auth("public")).encode("latin-1"))
    assert answer.startswith(b"HTTP/1.1 400 ")
    assert not world.lookups and not world.dialled


def test_headers_for_the_proxy_stay_with_the_proxy(world):
    world.site.answer = lambda peer, data: peer.sendall(
        b"HTTP/1.1 200 OK\r\nConnection: keep-alive, X-Hop\r\nX-Hop: 1\r\nKeep-Alive: timeout=5\r\nUpgrade: h2c\r\n"
        b"Set-Cookie: a=1\r\nSet-Cookie: b=2\r\nContent-Length: 2\r\n\r\nok")
    answer = world.get("http://example.com:8080?q=1", extra="Host: other.example\r\nConnection: X-Secret, close\r\n"
                       "X-Secret: 1\r\nTE: trailers\r\nUpgrade: websocket\r\nProxy-Connection: keep-alive\r\nX-Kept: yes\r\n")
    assert world.site.received == [b"GET /?q=1 HTTP/1.1\r\nHost: example.com:8080\r\nX-Kept: yes\r\nConnection: close\r\n\r\n"]
    assert answer == (b"HTTP/1.1 200 OK\r\nSet-Cookie: a=1\r\nSet-Cookie: b=2\r\nContent-Length: 2\r\n"
                      b"Connection: close\r\n\r\nok")


def test_a_second_request_behind_the_first_is_dropped(world):
    second = f"GET http://127.0.0.1/ HTTP/1.1\r\n{auth('public')}\r\n"
    answer = world.send(f"GET http://example.com/ HTTP/1.1\r\n{auth('public')}\r\n{second}".encode())
    assert answer.count(b"HTTP/1.1") == 1
    assert len(world.site.received) == 1 and b"127.0.0.1" not in world.site.received[0]


def test_a_chunked_upload_is_written_again(world):
    bodies = []

    def answer(peer, data):
        while not data.endswith(b"0\r\n\r\n"):
            data += peer.recv(65536)
        bodies.append(data.partition(b"\r\n\r\n")[2])
        peer.sendall(b"HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n2;x=y\r\nok\r\n0\r\nX-Trailer: 1\r\n\r\n")

    world.site.answer = answer
    reply = world.send(f"POST http://example.com/ HTTP/1.1\r\nTransfer-Encoding: chunked\r\n{auth('public')}\r\n"
                       "005;a=\"b\"\r\nhello\r\n0\r\nContent-Length: 9\r\n\r\n".encode())
    assert bodies == [b"5\r\nhello\r\n0\r\n\r\n"]
    assert reply.endswith(b"\r\n\r\n2\r\nok\r\n0\r\n\r\n")


def test_a_broken_chunk_never_completes_the_request(world):
    ended = threading.Event()

    def answer(peer, data):
        while more := peer.recv(65536):
            data += more
        if b"0\r\n\r\n" not in data:
            ended.set()

    world.site.answer = answer
    reply = world.send(f"POST http://example.com/ HTTP/1.1\r\nTransfer-Encoding: chunked\r\n{auth('public')}\r\n"
                       "5\r\nhelloGET / HTTP/1.1\r\n0\r\n\r\n".encode())
    assert reply.startswith(b"HTTP/1.1 400 ")
    assert ended.wait(10)


def test_expect_continue_works(world):
    def answer(peer, data):
        peer.sendall(b"HTTP/1.1 100 Continue\r\n\r\n")
        body = peer.recv(5)
        peer.sendall(b"HTTP/1.1 200 OK\r\nContent-Length: 5\r\n\r\n" + body)

    world.site.answer = answer
    with world.open() as client:
        client.sendall(f"PUT http://example.com/ HTTP/1.1\r\nExpect: 100-continue\r\nContent-Length: 5\r\n{auth('public')}\r\n"
                       .encode())
        assert read_head(client) == b"HTTP/1.1 100 Continue\r\n\r\n"
        client.sendall(b"hello")
        assert read_all(client).endswith(b"\r\n\r\nhello")


@pytest.mark.parametrize("reply", [
    b"HTTP/1.1 200 OK\r\nContent-Length: 2\r\nTransfer-Encoding: chunked\r\n\r\nok", b"HTTP/1.1 101 Switching\r\n\r\n",
    b"SSH-2.0-OpenSSH_9.9\r\n\r\n", b"", b"HTTP/1.1 200 OK\r\nBad Header: x\r\n\r\n",
    b"HTTP/1.1 200 OK\r\nContent-Length: 1\r\nContent-Length: 2\r\n\r\nok",
])
def test_an_unclear_answer_is_not_passed_on(world, reply):
    world.site.answer = lambda peer, data: peer.sendall(reply)
    assert world.get("http://example.com/").startswith(b"HTTP/1.1 502 ")


def test_answers_without_a_body_do_not_wait_for_one(world):
    release = threading.Event()

    def answer(peer, data):
        peer.sendall(b"HTTP/1.1 200 OK\r\nContent-Length: 500\r\n\r\n")
        release.wait(20)

    world.site.answer = answer
    head = world.send(f"HEAD http://example.com/ HTTP/1.1\r\n{auth('public')}\r\n".encode())
    release.set()
    assert head.endswith(b"Content-Length: 500\r\nConnection: close\r\n\r\n")


def test_headers_have_a_limit(world):
    assert b" 431 " in world.get("http://example.com/", extra="X: y\r\n" * 201)
    assert b" 431 " in world.get("http://example.com/" + "a" * webproxy.MAX_HEAD)
    assert not world.dialled


# Connections

def test_a_tunnel_stays_open_one_way(world):
    def answer(peer, data):
        while more := peer.recv(65536):  # until the client is done sending
            data += more
        peer.sendall(b"got %d" % len(data))

    world.site.answer = answer
    client, _ = world.connect("example.com:443")
    with client:
        client.sendall(b"\r\n\r\n" + b"x" * 1000)
        client.shutdown(socket.SHUT_WR)
        assert read_all(client) == b"got 1004"


def test_a_slow_reader_holds_the_sender_back(world):
    size, sent, stalled = 64 * 1024 * 1024, [0], threading.Event()

    def answer(peer, data):
        peer.settimeout(1)
        block = memoryview(bytes(1024 * 1024))
        while sent[0] < size:
            try:
                sent[0] += peer.send(block)
            except TimeoutError:
                stalled.set()
                peer.settimeout(20)

    world.site.answer = answer
    client, _ = world.connect("example.com:443")
    with client:
        client.sendall(b"\r\n\r\n")
        assert stalled.wait(20)
        assert sent[0] < size / 2
        received = 0
        while more := client.recv(1024 * 1024):
            received += len(more)
        assert received == sent[0] >= size


@contextmanager
def open_tunnel(world, web="public"):
    done = threading.Event()
    world.site.answer = lambda peer, data: done.wait(20)
    client, head = world.connect("example.com:443", web)
    with client:
        assert b" 200 " in head
        yield client
    done.set()


def cut(client):
    try:
        return client.recv(1) == b""
    except ConnectionResetError:
        return True


def test_a_tunnel_ends_with_its_session(world):
    with open_tunnel(world) as client:
        world.proxy.end_session("s-none")
        client.sendall(b"still open\r\n\r\n")
        wait_until(lambda: world.site.received == [b"still open\r\n\r\n"])
        world.proxy.end_session("s-public")
        assert cut(client)


def test_open_tunnels_are_checked_against_the_live_sessions(monkeypatch):
    monkeypatch.setattr(webproxy, "CHECK_SESSIONS", 0.05)
    world = World(monkeypatch)
    try:
        with open_tunnel(world) as client:
            del world.sessions[TOKENS["public"]]
            assert cut(client)
        assert b" 407 " in world.get("http://example.com/")
    finally:
        world.proxy.close()
        world.site.close()


def test_a_silent_connection_is_closed(world, monkeypatch):
    monkeypatch.setattr(webproxy, "HEAD_TIMEOUT", 0.05)
    with world.open() as client:
        client.sendall(b"GET http://exa")
        assert read_all(client).startswith(b"HTTP/1.1 408 ")
    monkeypatch.setattr(webproxy, "HEAD_TIMEOUT", 10)
    monkeypatch.setattr(webproxy, "IDLE_TIMEOUT", 0.05)
    with open_tunnel(world) as client:
        assert cut(client)
    hold = threading.Event()
    world.site.answer = lambda peer, data: hold.wait(20)
    assert world.get("http://example.com/").startswith(b"HTTP/1.1 504 ")
    hold.set()


def test_one_session_cannot_take_every_connection(world, monkeypatch):
    monkeypatch.setattr(webproxy, "SESSION_CONNECTIONS", 1)
    with open_tunnel(world):
        assert b"already has 1 open web connections" in world.refused("example.com:443")
        with open_tunnel(world, "public+apps"):
            pass
    wait_until(lambda: not world.proxy._proxy._active)
    with open_tunnel(world):
        pass


def test_silent_connections_cannot_lock_others_out(world, monkeypatch):
    monkeypatch.setattr(webproxy, "WAITING_CONNECTIONS", 3)
    silent = [world.open() for _ in range(8)]
    try:
        assert cut(silent[0])
        assert world.get("http://example.com/").endswith(b"ok")
    finally:
        for client in silent:
            client.close()


def test_a_site_that_cannot_be_reached_is_explained(world, monkeypatch):
    async def refuse(address, port):
        world.dialled.append(str(address))
        raise ConnectionRefusedError

    monkeypatch.setattr(webproxy, "_dial", refuse)
    world.names["example.com"] = [PUBLIC_V6, PUBLIC]
    assert b" 502 " in world.refused("example.com:443")
    assert world.dialled == [PUBLIC_V6, PUBLIC]
    assert b"No address was found for gone.example" in world.get("http://gone.example/")


def test_logs_hold_no_paths_headers_or_tokens(world, caplog):
    caplog.set_level(logging.DEBUG)
    world.get("http://example.com/private-path?key=hidden", extra="X-Key: hidden\r\n")
    world.get("http://127.0.0.1/private-path?key=hidden", extra="X-Key: hidden\r\n")
    world.get("http://127.0.0.1/private-path HTTP/1.1 hidden")
    assert "s-public" in caplog.text and "127.0.0.1 is refused" in caplog.text
    for text in ("private-path", "hidden", TOKENS["public"], auth("public").split()[-1]):
        assert text not in caplog.text


def test_unix_sockets_and_a_clean_stop(monkeypatch, tmp_path):
    monkeypatch.setattr(addresses, "public_address", lambda: None)
    monkeypatch.chdir(tmp_path)  # a relative path stays under the length limit of a socket's name
    listener = socket.socket(socket.AF_UNIX)
    listener.bind("proxy.sock")
    proxy = webproxy.serve([listener], lambda token: None)
    with socket.socket(socket.AF_UNIX) as client:
        client.settimeout(10)
        client.connect("proxy.sock")
        client.sendall(b"CONNECT example.com:443 HTTP/1.1\r\n\r\n")
        assert read_all(client).startswith(b"HTTP/1.1 407 ")
    waiting = [socket.socket(socket.AF_UNIX) for _ in range(20)]
    for client in waiting:  # the last ones are still on their way in when it stops
        client.settimeout(10)
        client.connect("proxy.sock")
    proxy.close()
    proxy.close()
    proxy.end_session("any")
    assert not proxy.alive
    for client in waiting:
        assert cut(client)
        client.close()
    with socket.socket(socket.AF_UNIX) as late, pytest.raises(OSError):
        late.connect("proxy.sock")


def test_a_socket_it_cannot_use_is_reported_at_once():
    with pytest.raises((OSError, ValueError)):
        webproxy.serve([socket.socket(socket.AF_INET, socket.SOCK_DGRAM)], lambda token: None)
