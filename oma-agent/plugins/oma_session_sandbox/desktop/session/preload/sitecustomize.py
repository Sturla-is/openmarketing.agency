"""Runs first in every Python program of a session (PYTHONPATH), as ``ports.cjs`` does in Node: the session may only listen
on 127.0.0.1, on the ports in OMA_LOCAL_PORTS ("20000-20015"). So whoever asks for any port gets one of those, and whoever
asks for all addresses gets that one. The system's service for names is closed too, so ``localhost`` is answered here.
"""

import os

import oma_folder  # ty: ignore[unresolved-import]  # beside this file

_HOST = "127.0.0.1"
_first, _, _last = os.environ.get("OMA_LOCAL_PORTS", "").partition("-")  # health: allow HX005 -- a session's ports never change

if _last:
    import errno
    import socket

    _PORTS = range(int(_first), int(_last) + 1)
    _bind, _connect, _connect_ex = socket.socket.bind, socket.socket.connect, socket.socket.connect_ex
    _getaddrinfo, _gethostbyname = socket.getaddrinfo, socket.gethostbyname

    def _local(name):
        return isinstance(name, str) and name.lower().rstrip(".") == "localhost"

    def _there(of, address):
        """*address* of an IPv4 socket with a number in place of the name."""
        if of.family == socket.AF_INET and isinstance(address, tuple) and address and _local(address[0]):
            return (_HOST, *address[1:])
        return address

    def bind(self, address):
        address = _there(self, address)
        if self.family != socket.AF_INET or self.type != socket.SOCK_STREAM or not isinstance(address, tuple) or len(address) != 2:
            return _bind(self, address)
        host, port = address
        if port != 0 and port not in _PORTS:
            return _bind(self, address)
        host = _HOST if host in ("", "0.0.0.0") else host
        self.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)  # OMA holds the port on the Mac's other addresses
        if port != 0:
            return _bind(self, (host, port))
        for n in range(len(_PORTS)):  # it begins at another one in every program: two may ask at the same time
            try:
                return _bind(self, (host, _PORTS[(os.getpid() + n) % len(_PORTS)]))
            except OSError as error:
                if error.errno != errno.EADDRINUSE or n == len(_PORTS) - 1:
                    raise

    def connect(self, address):
        return _connect(self, _there(self, address))

    def connect_ex(self, address):
        return _connect_ex(self, _there(self, address))

    def getaddrinfo(host, port, family=0, type=0, proto=0, flags=0):
        if (_local(host) or host in (None, "", b"")) and family in (0, socket.AF_INET):
            host = _HOST
        return _getaddrinfo(host, port, family, type, proto, flags)

    def gethostbyname(name):
        return _HOST if _local(name) else _gethostbyname(name)

    socket.socket.bind, socket.socket.connect, socket.socket.connect_ex = bind, connect, connect_ex
    socket.getaddrinfo, socket.gethostbyname = getaddrinfo, gethostbyname  # ty: ignore[invalid-assignment]
