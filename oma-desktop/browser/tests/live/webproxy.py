"""OMA's real web proxy for the live tests, for the browser's session only. Prints its port; ends with its input.

It also answers http://late-form.example/ with a page of the tests, so that they don't depend on how a site changes. The
proxy refuses every address of this computer, so this one name is answered here, in the tests' process, and nowhere else.
"""

import asyncio
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from ipaddress import ip_address
import logging
from pathlib import Path
import socket
import sys
import threading

from hermes_cli.oma_broker import webproxy
from hermes_cli.oma_broker.webproxy import BROWSER, serve

NAME = "late-form.example"  # nobody can own a name that ends in .example
connect, lookup = webproxy._connect, webproxy._lookup


class Page(BaseHTTPRequestHandler):
    def do_GET(self) -> None:
        body = Path(__file__).with_name("late-form.html").read_bytes()
        self.send_response(200)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, *_args: object) -> None:
        pass


async def connect_or_page(addresses, target):
    if target.host == NAME:
        return await asyncio.open_connection("127.0.0.1", pages.server_port, limit=webproxy.MAX_HEAD)
    return await connect(addresses, target)


pages = ThreadingHTTPServer(("127.0.0.1", 0), Page)
threading.Thread(target=pages.serve_forever, daemon=True).start()
webproxy._connect = connect_or_page
webproxy._lookup = lambda host, port: [ip_address("1.1.1.1")] if host == NAME else lookup(host, port)

logging.basicConfig(level=logging.INFO, stream=sys.stderr)
token, listener = sys.argv[1], socket.create_server(("127.0.0.1", 0))
proxy = serve([listener], lambda given: BROWSER if given == token else None)
print(listener.getsockname()[1], flush=True)
sys.stdin.read()
proxy.close()
