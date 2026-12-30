"""OMA's real web proxy for the live tests, for the browser's session only. Prints its port; ends with its input."""

import logging
import socket
import sys

from hermes_cli.oma_broker.webproxy import BROWSER, serve

logging.basicConfig(level=logging.INFO, stream=sys.stderr)
token, listener = sys.argv[1], socket.create_server(("127.0.0.1", 0))
proxy = serve([listener], lambda given: BROWSER if given == token else None)
print(listener.getsockname()[1], flush=True)
sys.stdin.read()
proxy.close()
