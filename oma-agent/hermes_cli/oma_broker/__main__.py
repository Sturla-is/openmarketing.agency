"""``python -m hermes_cli.oma_broker serve``: started by the OMA supervisor as the agent account."""

import argparse
import logging
import sys

from hermes_cli.oma_broker.server import BrokerError, serve


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="oma_broker", description="Runs hermes and oma commands for session containers.")
    parser.add_subparsers(dest="command", required=True).add_parser("serve", help="Listen until stopped")
    parser.parse_args(argv)
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s")
    try:
        serve()
    except BrokerError as error:
        print(f"OMA broker: {error}", file=sys.stderr)
        return 78
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
