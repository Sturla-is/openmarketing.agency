#!/bin/sh
# Starts OMA's CAPTCHA solver in an installed release (oma/build-native-agent.sh puts it at captcha/bin/oma-captcha): on the
# release's own Python, with the solver's own packages. Nothing of the calling agent's Python gets in (-I), and nothing is
# written into the release, which is read-only (-B).
home=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd -P) || exit 1
for python in "$home"/../tools/python-*/bin/python3; do
  [ -x "$python" ] || continue
  exec "$python" -I -B -c 'import sys; sys.path.insert(0, sys.argv.pop(1)); from oma_captcha.cli import main; sys.exit(main())' \
    "$home/lib" "$@"
done
echo "OMA's CAPTCHA solver found no Python in this release." >&2
exit 1
