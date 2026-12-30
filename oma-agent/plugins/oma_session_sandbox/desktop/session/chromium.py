"""The command ``chromium`` of a session: chromium.py <program> [its arguments ...]

A browser that is asked to listen on any port gets one of the session's own (OMA_LOCAL_PORTS), as it may use no other."""

import os
import socket
import sys

ANY = "--remote-debugging-port=0"


def free_port():
    first, _, last = os.environ["OMA_LOCAL_PORTS"].partition("-")
    ports = range(int(first), int(last) + 1)
    for n in range(len(ports)):  # it begins at another one in every program: two may ask at the same time
        port = ports[(os.getpid() + n) % len(ports)]
        with socket.socket() as probe:
            probe.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
            try:
                probe.bind(("127.0.0.1", port))
            except OSError:
                continue
            return port
    sys.exit("chromium: all of this session's local ports are in use. End one of its servers first.")


program, *arguments = sys.argv[1:]
if ANY in arguments:
    arguments = [f"--remote-debugging-port={free_port()}" if argument == ANY else argument for argument in arguments]
os.execv(program, [program, *arguments])
