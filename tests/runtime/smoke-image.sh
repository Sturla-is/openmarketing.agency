#!/usr/bin/env bash
# Install OMA from the all-in-one image into a new volume, then check that a stop and a kill both recover.
# Usage: tests/runtime/smoke-image.sh IMAGE [UPGRADE_IMAGE]
set -euo pipefail
image=${1:?Usage: tests/runtime/smoke-image.sh IMAGE [UPGRADE_IMAGE]}
upgrade=${2:-}
name=oma-image-smoke-$$
port=${OMA_SMOKE_PORT:-3900}
cleanup() {
  local status=$?
  if (( status != 0 )); then
    docker logs --tail 80 "$name" >&2 || true
    docker exec "$name" tail -n 40 /var/log/dockerd.log >&2 || true
  fi
  docker rm --force --volumes "$name" >/dev/null 2>&1 || true
  docker volume rm "$name" >/dev/null 2>&1 || true
  exit "$status"
}
trap cleanup EXIT

start() {
  docker run --detach --name "$name" --privileged --stop-timeout 120 --env "OMA_CONSOLE_PORT=$port" --env DO_NOT_TRACK=1 \
    --publish "127.0.0.1:$port:$port" --volume "$name:/var/lib/oma" "$1" >/dev/null
}
packed_version() { docker image inspect --format '{{range .Config.Env}}{{println .}}{{end}}' "$1" | sed -n 's/^OMA_IMAGE_VERSION=//p'; }
stack_ready() {
  docker exec "$name" oma status --output json 2>/dev/null |
    python3 -c 'import json, sys; s = json.load(sys.stdin); sys.exit(not (s["ready"] and s["version"] == sys.argv[1]))' "$1" 2>/dev/null
}
console_ready() {
  curl --noproxy '*' -fsS --max-time 10 "http://localhost:$port/health/ready" 2>/dev/null |
    python3 -c 'import json, sys; s = json.load(sys.stdin); sys.exit(not (s["status"] == s["database"] == "ok"))' 2>/dev/null
}
# Ready means every service of the expected release, seen through the CLI, and the Console from this host.
# After a kill the engine restarts the Console by itself, so the stack can be ready before the port is.
check() {
  local deadline=$(( SECONDS + 900 ))
  until stack_ready "$1" && console_ready; do
    if [[ $(docker inspect --format '{{.State.Running}}' "$name") != true ]]; then printf 'The container stopped.\n' >&2; return 1; fi
    if (( SECONDS > deadline )); then printf 'OMA %s was not ready in time.\n' "$1" >&2; return 1; fi
    sleep 3
  done
}
keys() { docker exec "$name" sh -c 'cd /var/lib/oma/stack/.oma && sha256sum keys/*.key console/.signing-key'; }

# The image must not carry an installation: its keys would be the same for everyone.
test -z "$(docker run --rm --entrypoint find "$image" /var/lib/oma /home/oma /opt/oma-image -name '*.key' -o -name .oma)"
if docker run --rm "$image" 2>/dev/null; then printf 'The image must refuse to run without --privileged.\n' >&2; exit 1; fi

version=$(packed_version "$image")
start "$image"
check "$version"
before=$(keys)
printf 'First start passed (%ss)\n' "$SECONDS"

docker stop "$name" >/dev/null
test "$(docker inspect --format '{{.State.ExitCode}}' "$name")" = 0
docker start "$name" >/dev/null
check "$version"
printf 'Stop and start passed (%ss)\n' "$SECONDS"

docker kill "$name" >/dev/null
docker start "$name" >/dev/null
check "$version"
printf 'Kill and start passed (%ss)\n' "$SECONDS"

if [[ -n $upgrade ]]; then
  docker stop "$name" >/dev/null
  docker rm "$name" >/dev/null
  start "$upgrade"
  check "$(packed_version "$upgrade")"
  printf 'Upgrade passed (%ss)\n' "$SECONDS"
fi
test "$before" = "$(keys)"
printf 'OMA image smoke passed\n'
