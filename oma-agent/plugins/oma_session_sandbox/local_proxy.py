#!/usr/bin/env -S python3 -I
"""Runs inside the containers of Maintenance: decides whether a local address is the container's own or an installed app.

``NO_PROXY=localhost`` also covers ``<app>.localhost`` in curl, Python and others, so no value of it keeps a tool's own
server reachable and lets an app's address go to the web proxy. Here every request comes to this program. A local address
is tried in the container first. When nothing listens there, and for everything else, the gate's web proxy gets it as it is.

It holds no secret and decides nothing about access: the web proxy does. Standard library only, one request per connection.
"""

import asyncio
import re

LISTEN = ("127.0.0.1", 3129)
GATE = ("oma-gate", 3128)
MAX_HEAD = 64 * 1024  # the web proxy's own limit
TARGET = re.compile(rb"(CONNECT) ()(\[[0-9A-Fa-f:.]+\]|[^\s/:?#@]+):([0-9]{1,5})() (HTTP/1\.[01])|"
                    rb"([A-Z]+) (http://)(\[[0-9A-Fa-f:.]+\]|[^\s/:?#@]+)(?::([0-9]{1,5}))?([/?]\S*)? (HTTP/1\.[01])",
                    re.IGNORECASE)
LOCAL = re.compile(r"(?:.+\.)?localhost|127(?:\.[0-9]{1,3}){3}|\[::1\]", re.IGNORECASE)
NOBODY = b"HTTP/1.1 403 Address refused"  # the web proxy's answer for a local address that is no app's
CHUNK = 64 * 1024


async def own_server(host, port):
    """A connection to the container's own server, or None when it has none there."""
    for address in ["127.0.0.1", "::1"] if host.lower().endswith("localhost") else [host.strip("[]")]:
        try:
            return await asyncio.open_connection(address, port)
        except OSError:
            pass
    return None


def direct(method, rest, version, headers):
    """The request as a server expects it, without what is meant for a proxy."""
    path = rest if rest.startswith(b"/") else b"/" + rest
    lines = [line for line in headers.split(b"\r\n") if line]
    names = [line.partition(b":")[0].strip().lower() for line in lines]
    upgrade = b"upgrade" in names
    kept = [line for name, line in zip(names, lines)
            if not name.startswith(b"proxy-") and (upgrade or name not in (b"connection", b"keep-alive"))]
    return b"\r\n".join([b" ".join((method, path, version)), *kept, *([] if upgrade else [b"Connection: close"]), b"", b""])


async def copy(reader, writer):
    while data := await reader.read(CHUNK):
        writer.write(data)
        await writer.drain()
    writer.write_eof()


async def answer(reader, writer, others):
    head = await reader.readuntil(b"\r\n\r\n")
    first, _, headers = head.partition(b"\r\n")
    match, local, there = TARGET.fullmatch(first), False, None
    if match:
        method, _, host, port, rest, version = [part or b"" for part in (match.groups()[:6] if match[1] else match.groups()[6:])]
        local = bool(LOCAL.fullmatch(host.decode("latin-1")))
        if local and 0 < int(port or 80) < 65536:
            there = await own_server(host.decode("latin-1"), int(port or 80))
    if there:
        if method.upper() == b"CONNECT":
            writer.write(b"HTTP/1.1 200 Connection established\r\n\r\n")
        else:
            there[1].write(direct(method, rest, version, headers))
    else:
        there = await asyncio.open_connection(*GATE)
        there[1].write(head)
    others.append(there[1])
    sending = asyncio.create_task(copy(reader, there[1]))
    try:
        if local:
            start = await there[0].read(CHUNK)
            if start.startswith(NOBODY):
                return  # as when nobody listens: a script that waits for its own server must not take this for its answer
            writer.write(start)
        await copy(there[0], writer)
        if match and match[1]:
            await sending  # a tunnel: this side may still be sending
    finally:
        sending.cancel()
        await asyncio.gather(sending, return_exceptions=True)


async def serve(reader, writer):
    others = [writer]
    try:
        await answer(reader, writer, others)
    except (OSError, asyncio.IncompleteReadError, asyncio.LimitOverrunError):
        pass
    finally:
        for other in others:
            other.close()


async def main():
    server = await asyncio.start_server(serve, *LISTEN, limit=MAX_HEAD)
    await server.serve_forever()


if __name__ == "__main__":
    asyncio.run(main())
