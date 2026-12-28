#!/usr/bin/env bash
# Starts the inner Docker Engine, installs or upgrades OMA from the packed bundle, then starts the stack.
# The container lives as long as the engine does; a stop shuts OMA down before it.
set -euo pipefail
image=/opt/oma-image
data=/var/lib/oma
stack=$data/stack
manifest=$stack/.oma/oma-native-stack.json
port=$OMA_CONSOLE_PORT
log() { printf '==> %s\n' "$*" >&2; }
fail() { printf 'oma: %s\n' "$*" >&2; exit 1; }

[[ $port =~ ^[1-9][0-9]{3,4}$ ]] && (( port >= 1024 && port <= 65535 )) || fail 'OMA_CONSOLE_PORT must be a port from 1024 to 65535.'
unshare --mount true 2>/dev/null || fail 'OMA runs its own Docker Engine in this container. Start it with --privileged.'

engine='' job='' stopping=''
# Bash runs a trap only between foreground commands, so run the long ones in the background and wait.
run() {
    local status=0
    "$@" & job=$!
    wait "$job" || status=$?
    job=''
    return "$status"
}
shutdown() {
    trap '' TERM INT
    if [[ -n $job ]]; then kill -TERM "$job" 2>/dev/null || true; wait "$job" 2>/dev/null || true; fi
    if [[ -n $engine ]] && kill -0 "$engine" 2>/dev/null; then
        if [[ -f $manifest ]]; then oma stop || true; fi
        kill -TERM "$engine" 2>/dev/null || true
        wait "$engine" || true
    fi
}
trap 'stopping=1; exit 0' TERM INT
trap shutdown EXIT

# cgroup v2 only delegates controllers from a cgroup without processes, so move ours to a child first.
if [[ -f /sys/fs/cgroup/cgroup.controllers ]]; then
    mkdir -p /sys/fs/cgroup/init
    xargs -rn1 < /sys/fs/cgroup/cgroup.procs > /sys/fs/cgroup/init/cgroup.procs 2>/dev/null || true
    sed -e 's/ / +/g' -e 's/^/+/' < /sys/fs/cgroup/cgroup.controllers > /sys/fs/cgroup/cgroup.subtree_control || true
fi

# The container's own addresses, before the inner engine adds its bridges.
read -ra addresses <<< "$(hostname -I)"

log 'Starting the Docker Engine'
# A killed container keeps these; the process IDs in them now belong to something else.
rm -f /var/run/docker.pid /var/run/docker/containerd/containerd.pid
dockerd --data-root "$data/docker" > /var/log/dockerd.log 2>&1 & engine=$!
for (( i = 0; ; i++ )); do
    docker info >/dev/null 2>&1 && break
    if (( i == 120 )) || ! kill -0 "$engine" 2>/dev/null; then
        tail -n 30 /var/log/dockerd.log >&2
        fail 'The Docker Engine did not start.'
    fi
    sleep 0.5
done

[[ -d $stack ]] || install -d -m 0755 -o oma -g oma "$stack"
bundle=$(echo "$image"/bundle/*.tar.gz)
load_images() { local file; for file in "$image"/images/*.tar; do docker load --quiet -i "$file" >&2; done; }
# Agents' commands run in containers of an image that would add about 1 GB here, so it is downloaded once instead.
pull_session_image() {
    local ref
    ref=$(tar -xOzf "$bundle" oma-native-stack.json | python3 -c 'import json, sys; print(json.load(sys.stdin).get("session") or "")')
    [[ -n $ref ]] || return 0
    if grep -qs '"enabled": *false' "$stack/.oma/session-sandbox.json"; then return 0; fi
    docker image inspect "$ref" >/dev/null 2>&1 && return 0
    log 'Downloading the image that agent commands run in (about 500 MB)'
    docker pull --quiet "$ref" >&2
}
sandbox=()
[[ ${OMA_SANDBOX:-on} != off ]] || sandbox=(--no-sandbox)
if [[ ! -f $manifest ]]; then
    log "Installing OMA $OMA_IMAGE_VERSION. This happens once and takes a few minutes"
    if [[ ! -e $stack/.oma/config.yaml ]]; then
        [[ -d $stack/.oma ]] || install -d -m 0700 -o oma -g oma "$stack/.oma"
        install -m 0600 -o oma -g oma <(printf 'ports:\n  console: %s\n' "$port") "$stack/.oma/config.yaml"
    fi
    run load_images
    if (( ! ${#sandbox[@]} )); then
        run pull_session_image || fail 'Could not download the image that agent commands run in. Check the connection and start this container again, or start it with -e OMA_SANDBOX=off to run them without the sandbox.'
    fi
    run oma install ${sandbox[@]+"${sandbox[@]}"} --bundle "$bundle"
else
    installed=$(python3 -c 'import json, sys; print(json.load(open(sys.argv[1]))["version"])' "$manifest")
    # A newer image upgrades its volume. An older one leaves it alone: the Console can upgrade OMA by itself.
    if [[ $installed != "$OMA_IMAGE_VERSION" && $(printf '%s\n' "$installed" "$OMA_IMAGE_VERSION" | sort -V | tail -n 1) == "$OMA_IMAGE_VERSION" ]]; then
        log "Upgrading OMA $installed to $OMA_IMAGE_VERSION"
        run load_images
        run pull_session_image || log 'The download failed.'
        run oma upgrade --bundle "$bundle" || log "The upgrade failed, so OMA $installed keeps running. Retry with: docker exec CONTAINER oma upgrade"
    fi
fi

run oma start
# OMA's local mode listens on this container's loopback only, which `docker run -p` can't reach, so relay
# to it. Not earlier: before its first start OMA checks that nothing else uses this port on any address.
for address in "${addresses[@]}"; do
    [[ $address == *:* ]] && continue
    socat "TCP-LISTEN:$port,bind=$address,fork,reuseaddr" "TCP:127.0.0.1:$port" &
done
log "OMA is ready at http://localhost:$port"
wait "$engine" || true
[[ -n $stopping ]] || fail 'The Docker Engine stopped.'
