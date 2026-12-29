"""Which addresses a session container may reach: public ones, and never this machine's own.

The other address rules in this repository can't be used here. ``utils.url_safety`` follows a profile's own
``allow_private_urls``, and ``oma_workspace.external_mcp`` checks one HTTPS URL inside its lookup. The IPv4 and IPv6
tables below match ``oma-cli/src/public-access-verifier.ts``.
"""

from __future__ import annotations

from collections.abc import Container
from dataclasses import dataclass
import http.client
from ipaddress import IPv4Address, IPv6Address, ip_address, ip_network
import re

from hermes_platform.host.facts import has_interface_address

Address = IPv4Address | IPv6Address

_REFUSED = tuple((ip_network(network), reason) for network, reason in (
    ("0.0.0.0/8", "an address of this machine"),
    ("127.0.0.0/8", "a loopback address"),
    ("10.0.0.0/8", "a private address"),
    ("172.16.0.0/12", "a private address"),
    ("192.168.0.0/16", "a private address"),
    ("169.254.0.0/16", "a link-local or cloud metadata address"),
    ("100.64.0.0/10", "a shared address of a provider or VPN"),
    ("168.63.129.16/32", "a cloud metadata address"),  # Azure's platform address, inside public space
    ("192.0.0.0/24", "a reserved address"),
    ("192.0.2.0/24", "a documentation address"),
    ("198.51.100.0/24", "a documentation address"),
    ("203.0.113.0/24", "a documentation address"),
    ("198.18.0.0/15", "a benchmark address"),
    ("192.31.196.0/24", "a reserved address"),
    ("192.52.193.0/24", "a reserved address"),
    ("192.88.99.0/24", "a reserved address"),
    ("192.175.48.0/24", "a reserved address"),
    ("224.0.0.0/4", "a multicast address"),
    ("240.0.0.0/4", "a reserved address"),
    ("::1/128", "a loopback address"),
    ("::/128", "an address of this machine"),
    ("fc00::/7", "a private address"),
    ("fe80::/10", "a link-local address"),
    ("fec0::/10", "a private address"),
    ("ff00::/8", "a multicast address"),
    # Forms that carry an IPv4 address. No public site needs them, so they are refused whatever they carry.
    ("::ffff:0:0/96", "an IPv4 address written as IPv6"),
    ("::ffff:0:0:0/96", "an IPv4 address written as IPv6"),
    ("::/96", "an IPv4 address written as IPv6"),
    ("64:ff9b:1::/48", "an IPv4 address written as IPv6"),
    ("2002::/16", "an IPv4 address written as IPv6"),
    ("2001::/32", "an IPv4 address written as IPv6"),
    ("2001::/23", "a reserved address"),
    ("2001:db8::/32", "a documentation address"),
    ("2620:4f:8000::/48", "a reserved address"),
    ("3ffe::/16", "a reserved address"),
    ("3fff::/20", "a documentation address"),
))
_PUBLIC_V6 = ip_network("2000::/3")
# Networks without IPv4 answer every name with this prefix, so what it carries decides.
_NAT64 = ip_network("64:ff9b::/96")

_LABEL = re.compile(r"[a-z0-9_](?:[a-z0-9_-]{0,61}[a-z0-9_])?")
_NUMBER = re.compile(r"[0-9]+|0x[0-9a-f]*")  # a last label some programs read as an IPv4 address: 0x7f000001, 127.1
_LOCAL_NAMES = ("localhost", "localdomain", "local", "internal", "intranet", "private", "corp", "home", "lan",
                "home.arpa", "metadata.goog")


class HostRefused(ValueError):
    """The text says why, for the agent that asked."""


@dataclass(frozen=True, slots=True)
class AppAddress:
    """One address of an installed app or of Traefik, for sessions with ``public+apps``.

    A request for exactly ``host`` and ``port`` is connected to ``ip`` and ``port`` without a lookup. ``host`` is what the
    agent types: ``wordpress.localhost``, ``127.0.0.1`` for private routes, or an app's own domain. ``tls`` is for ports
    that answer HTTPS. On the others only plain ``http://`` requests pass, so the proxy decides the ``Host`` Traefik
    sees: the same Traefik port can also serve the Console.
    """

    host: str
    port: int
    ip: str
    tls: bool = False


def parse_host(text: str) -> Address | str:
    """An address, or a lower-case DNS name in its plain form. Refuses names for local things and odd spellings."""
    host = text.lower()
    if host.startswith("["):
        try:
            address = IPv6Address(host[1:-1] if host.endswith("]") else "")
        except ValueError:
            raise HostRefused("the IPv6 address is not valid") from None
        if address.scope_id:
            raise HostRefused("the IPv6 address names a network interface")
        return address
    if re.fullmatch(r"[0-9]{1,3}(?:\.[0-9]{1,3}){3}", host):
        try:
            return IPv4Address(host)
        except ValueError:
            raise HostRefused("the IPv4 address is not valid") from None
    if host.endswith("."):
        raise HostRefused("the host name ends in a dot; write it without")
    labels = host.split(".")
    if len(host) > 253 or not all(_LABEL.fullmatch(label) for label in labels):
        raise HostRefused("the host name is not valid")
    if _NUMBER.fullmatch(labels[-1]):
        raise HostRefused("the address is written in an unusual form")
    if len(labels) == 1 or any(host == name or host.endswith("." + name) for name in _LOCAL_NAMES):
        raise HostRefused("the name belongs to a local network, not the public web")
    return host


def refusal(address: Address, own: Container[Address] = ()) -> str | None:
    """Why a session may not reach this address, such as ``a private address``. None for a public one."""
    if address in _NAT64:
        return refusal(IPv4Address(int(address) & 0xFFFFFFFF), own)
    for network, reason in _REFUSED:
        if address in network:
            return reason
    if not address.is_global or (address.version == 6 and (address not in _PUBLIC_V6 or address.scope_id)):
        return "a reserved address"
    return "an address of this machine" if address in own else None


def public_address() -> IPv4Address | None:
    """The address the internet sees for this machine. Behind a NAT no interface has it.

    Asks Cloudflare, which OMA's tunnels use already. IPv6 needs no question: those addresses are on an interface.
    """
    # An IPv4 source address keeps the request, and so the answer, on IPv4.
    connection = http.client.HTTPSConnection("www.cloudflare.com", timeout=5, source_address=("0.0.0.0", 0))
    try:
        connection.request("GET", "/cdn-cgi/trace")
        match = re.search(rb"^ip=([0-9.]+)$", connection.getresponse().read(4096), re.MULTILINE)
        address = IPv4Address(match[1].decode()) if match else None
    except (OSError, ValueError, http.client.HTTPException):
        return None
    finally:
        connection.close()
    return address if address and refusal(address) is None else None


class OwnAddresses:
    """Every address of this machine: ``address in own`` asks the interfaces each time, so changes count at once."""

    def __init__(self) -> None:
        self.public: IPv4Address | None = None

    def refresh(self) -> bool:
        """Ask for the public address. Keeps the last known one when there is no answer."""
        found = public_address()
        self.public = found or self.public
        return found is not None

    def __contains__(self, address: object) -> bool:
        return address == self.public or has_interface_address(str(address))


def parse_answers(rows: list[tuple]) -> list[Address]:
    """The addresses in a ``getaddrinfo`` answer, in its order, each once. A scoped address keeps its scope."""
    return list(dict.fromkeys(ip_address(row[4][0]) for row in rows))
