# oma: the whole OMA stack in one image, installed and run by the released `oma` CLI.
#
# OMA runs a native Agent beside containers (Console, Traefik, catalog apps), so this image has its own
# Docker Engine and the container must run with --privileged. It never uses the host's Docker socket.
#
# The build packs the CLI, the matching stack bundle and the bundle's third-party images. `oma install`
# itself runs when a container first starts, offline from those files: it creates the installation's
# secret keys, which must never be in an image that other people can pull.
#
# Build with `make build-image` (oma/build.sh oma), which passes the versions from oma/versions.yaml.
FROM ubuntu:24.04@sha256:562111b88caa79c71391c0c4d3c2114a7d5c35915c20561fd893cb1e07929e6b AS base
ENV DEBIAN_FRONTEND=noninteractive
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates curl \
    && rm -rf /var/lib/apt/lists/*

FROM base AS pack
RUN apt-get update && apt-get install -y --no-install-recommends skopeo && rm -rf /var/lib/apt/lists/*
WORKDIR /pack
ARG TARGETARCH
ARG OMA_RELEASE_URL=https://release.openmarketing.agency
ARG OMA_CLI_VERSION
RUN set -eu; : "${OMA_CLI_VERSION:?Build with make build-image}"; \
    asset="oma-cli-v$OMA_CLI_VERSION-linux-$TARGETARCH.tar.gz"; \
    curl -fsSL --retry 3 --remote-name-all "$OMA_RELEASE_URL/oma-cli/versions/$OMA_CLI_VERSION/{$asset,SHA256SUMS}"; \
    sha256sum --check --strict --ignore-missing SHA256SUMS; \
    tar -xzf "$asset" oma; \
    rm "$asset" SHA256SUMS; \
    test "$(./oma --version)" = "$OMA_CLI_VERSION"
# The bundle doesn't contain Traefik and BusyBox, and an offline install needs them under their exact
# digests. Read those from the CLI that will ask for them, so the two can't drift apart.
RUN set -eu; mkdir images; \
    for name in busybox traefik; do \
        ref=$(grep -aoE "$name:[a-z0-9.]+@sha256:[0-9a-f]{64}" oma | sort -u); \
        test "$(printf '%s\n' "$ref" | wc -l)" = 1; \
        skopeo copy --all --retry-times 3 "docker://docker.io/library/$name@${ref#*@}" \
            "oci-archive:images/$name.tar:docker.io/library/${ref%@*}"; \
    done
ARG OMA_VERSION
RUN set -eu; : "${OMA_VERSION:?Build with make build-image}"; \
    asset="oma-v$OMA_VERSION-linux-$TARGETARCH.tar.gz"; \
    ./oma versions | grep -qxF "$OMA_VERSION"; \
    mkdir bundle; cd bundle; \
    curl -fsSL --retry 3 --remote-name-all "$OMA_RELEASE_URL/versions/$OMA_VERSION/{$asset,$asset.sha256}"; \
    sha256sum --check --strict "$asset.sha256"

FROM base
RUN curl -fsSL https://download.docker.com/linux/ubuntu/gpg -o /etc/apt/keyrings/docker.asc \
    && echo "deb [signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/ubuntu noble stable" \
        > /etc/apt/sources.list.d/docker.list \
    && apt-get update && apt-get install -y --no-install-recommends \
        docker-ce docker-ce-cli containerd.io docker-compose-plugin iptables \
        git libnspr4 libnss3 procps python3 socat tini unzip xz-utils \
    && rm -rf /var/lib/apt/lists/*

# OMA refuses to run its Agent as root. The bundle's owner is this account, in the inner engine's group.
RUN userdel --remove ubuntu \
    && useradd --uid 1000 --user-group --create-home --shell /bin/bash --groups docker oma \
    && install -d -m 0755 /var/lib/oma /opt/oma-image
COPY --from=pack /pack/bundle /opt/oma-image/bundle
COPY --from=pack /pack/images /opt/oma-image/images
COPY --from=pack /pack/oma /tmp/oma
RUN setpriv --reuid=oma --regid=oma --init-groups env HOME=/home/oma /tmp/oma cli install && rm /tmp/oma
COPY --chmod=0755 oma.sh /usr/local/bin/oma
COPY --chmod=0755 entrypoint.sh /opt/oma-image/entrypoint.sh

ARG OMA_VERSION
ENV OMA_IMAGE_VERSION=${OMA_VERSION} OMA_CONSOLE_PORT=3000
# One volume for the installation and the inner engine's data, so neither can be lost without the other.
VOLUME /var/lib/oma
WORKDIR /var/lib/oma
EXPOSE 3000
STOPSIGNAL SIGTERM
HEALTHCHECK --interval=15s --timeout=10s --start-period=15m --retries=4 \
    CMD curl -fsS -o /dev/null -H "Host: localhost:$OMA_CONSOLE_PORT" "http://127.0.0.1:$OMA_CONSOLE_PORT/health/ready"
ENTRYPOINT ["/usr/bin/tini", "--", "/opt/oma-image/entrypoint.sh"]
