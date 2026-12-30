"""``hermes`` and ``oma`` in a desktop session: the container's client, with this session's own way to the broker."""

import os
import sys

sys.dont_write_bytecode = True
sys.path[:0] = [sys.argv[1], os.path.join(os.path.dirname(__file__), "preload")]

import oma_client  # ty: ignore[unresolved-import]  # the folder is only known now
import oma_folder  # ty: ignore[unresolved-import]  # it works from every folder, as in a container

host, _, port = os.environ["OMA_BROKER_ADDRESS"].rpartition(":")  # health: allow HX005 -- a program of its own, new for each command
oma_client.BROKER = (host, int(port))
sys.exit(oma_client.main(sys.argv[2], sys.argv[3:]))
