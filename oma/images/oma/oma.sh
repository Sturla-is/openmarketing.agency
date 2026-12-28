#!/bin/sh
# `docker exec CONTAINER oma ...` runs as root, but the stack belongs to the oma account and the CLI
# works on the current directory. Run the real CLI as that account, from the installation.
set -eu
cli=/home/oma/.local/bin/oma
if [ "$(id -u)" != 0 ]; then exec "$cli" "$@"; fi
cd /var/lib/oma/stack
exec setpriv --reuid=oma --regid=oma --init-groups env HOME=/home/oma USER=oma LOGNAME=oma "$cli" "$@"
