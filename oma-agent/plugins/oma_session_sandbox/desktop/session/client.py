"""``hermes`` and ``oma`` in a desktop session: the container's client, with this session's own way to the broker."""

import os
import sys

sys.dont_write_bytecode = True
sys.path.insert(0, sys.argv[1])

import oma_client  # ty: ignore[unresolved-import]  # the folder is only known now

host, _, port = os.environ["OMA_BROKER_ADDRESS"].rpartition(":")
oma_client.BROKER = (host, int(port))
sys.exit(oma_client.main(sys.argv[2], sys.argv[3:]))
