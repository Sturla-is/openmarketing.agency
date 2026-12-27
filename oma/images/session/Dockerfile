# syntax=docker/dockerfile:1
# oma-session: the container an agent's commands run in, and the gate beside it. No keys and no OMA data.
#
# Build with `python3 oma/images/session/build.py`: it takes the tools' versions, addresses and checksums from
# oma-agent/pm/lock.json. README.md says what is in the image and how to start it.
FROM debian:13-slim@sha256:faa19aad47c2bab02ff384beff2e98af8a452d6a089015a639b502e123d48979 AS base

# ---------- OMA's pinned tools: downloaded, checked and unpacked on the build machine's own architecture
FROM --platform=$BUILDPLATFORM base AS tools
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates curl jq unzip xz-utils \
    && rm -rf /var/lib/apt/lists/*
ARG TARGETARCH
# {"arm64": {"node": [{"url", "sha256"}], ...}, "amd64": {...}}
ARG TOOLS
RUN <<'EOF'
set -eu
fetch() { # name of the download, tool, which of its files
    file=$(printf '%s' "$TOOLS" | jq -ec --arg arch "$TARGETARCH" --arg tool "$2" --argjson n "$3" '.[$arch][$tool][$n]')
    curl -fsSL --retry 5 --retry-all-errors -o "$1" "$(printf '%s' "$file" | jq -er .url)"
    printf '%s  %s\n' "$(printf '%s' "$file" | jq -er .sha256)" "$1" | sha256sum -c - >&2
}
mkdir /get && cd /get
fetch python.tgz python 0
fetch node.txz node 0
fetch npm.tgz npm 0
fetch pnpm.tgz pnpm 0
fetch pnpm-launcher.tgz pnpm 1
fetch uv.tgz uv 0
fetch rg.tgz ripgrep 0
fetch ffmpeg.txz ffmpeg 0
fetch chromium.zip chromium 0
EOF
RUN <<'EOF'
set -eu
mkdir -p /out/bin /out/ffmpeg /out/node/lib/node_modules/npm /out/pnpm && cd /get

tar -xzf python.tgz -C /out  # makes /out/python
(cd /out/python/lib/python3.*/ && rm -rf test idlelib turtledemo tkinter config-*/*.a lib-dynload/_tkinter* \
    ../itcl* ../tcl* ../tk* ../thread* ../libtcl* ../libtk* ../libpython3*.so*)  # python3 has libpython built in

tar -xJf node.txz --strip-components=1 -C /out/node --wildcards --no-wildcards-match-slash '*/bin/node' '*/LICENSE'
tar -xzf npm.tgz --strip-components=1 -C /out/node/lib/node_modules/npm
for name in npm npx; do ln -s "../lib/node_modules/npm/bin/$name-cli.js" "/out/node/bin/$name"; done

tar -xzf pnpm.tgz --strip-components=1 -C /out/pnpm
tar -xzf pnpm-launcher.tgz --strip-components=1 -C /out/pnpm package/dist  # node-gyp, which pnpm looks for beside itself

tar -xzf uv.tgz --strip-components=1 -C /out/bin
tar -xzf rg.tgz --strip-components=1 -C /out/bin --wildcards '*/rg'
tar -xJf ffmpeg.txz --strip-components=2 -C /out/ffmpeg --wildcards '*/bin/ffmpeg' '*/bin/ffprobe'

unzip -q chromium.zip -d /out && mv /out/chrome-linux* /out/chromium
find /out/chromium/locales -type f ! -name 'en-US*' -delete
rm -rf /out/chromium/chrome_sandbox /out/chromium/chrome-sandbox /out/chromium/WidevineCdm

chown -R 0:0 /out
chmod -R a+rX,go-w /out
EOF

# ---------- the image
FROM base
# libgl1 is for OpenCV, which the clip skill uses. Mesa's graphics driver comes with it and with libgbm1, and takes
# 180 MB: nothing here has a graphics card, and Chromium draws with its own software driver.
RUN apt-get update && apt-get install -y --no-install-recommends \
      ca-certificates curl file git jq less procps tzdata unzip xz-utils zip \
      fontconfig fonts-dejavu-core fonts-liberation fonts-noto-color-emoji \
      libasound2t64 libatk-bridge2.0-0t64 libatk1.0-0t64 libatspi2.0-0t64 libcairo2 libcups2t64 libdbus-1-3 \
      libdrm2 libexpat1 libgbm1 libgl1 libglib2.0-0t64 libnspr4 libnss3 libpango-1.0-0 libudev1 libx11-6 libxcb1 \
      libxcomposite1 libxdamage1 libxext6 libxfixes3 libxkbcommon0 libxrandr2 \
    && dpkg --purge --force-depends libglx-mesa0 libgl1-mesa-dri mesa-libgallium libllvm19 libz3-4 \
    && rm -rf /var/lib/apt/lists/* /var/cache/* /var/log/*

COPY --from=tools /out/chromium /opt/chromium
COPY --from=tools /out/ffmpeg /usr/local/bin/
COPY --from=tools /out/python /opt/python
COPY --from=tools /out/node /opt/node
COPY --from=tools /out/pnpm /opt/pnpm
COPY --from=tools /out/bin /usr/local/bin/
COPY --chmod=755 lib /opt/oma/lib/
COPY --chmod=755 bin /opt/oma/bin/

# Links in /usr/local/bin, because a login shell sets PATH anew. The home folder is open to any user ID: the
# container runs as the agent's own, which isn't known here. OMA's folders have the same path as on the host, and OMA can
# be installed below root's home, so that user may pass through /root, but not look into it.
RUN ln -s /opt/python/bin/python3 /opt/python/bin/pip3 /opt/node/bin/node /opt/node/bin/npm /opt/node/bin/npx \
      /opt/pnpm/pnpm /opt/oma/bin/* /usr/local/bin/ \
    && ln -s python3 /usr/local/bin/python && ln -s pip3 /usr/local/bin/pip \
    && ln -s chromium /usr/local/bin/google-chrome \
    && echo 'PATH="$HOME/.local/bin:$PATH"' > /etc/profile.d/oma.sh \
    && install -d -m 1777 /home/agent \
    && chmod 711 /root

ENV HOME=/home/agent LANG=C.UTF-8 \
    PATH=/home/agent/.local/bin:/usr/local/bin:/usr/bin:/bin \
    NPM_CONFIG_PREFIX=/home/agent/.local NPM_CONFIG_UPDATE_NOTIFIER=false PIP_DISABLE_PIP_VERSION_CHECK=1 \
    CHROME_PATH=/usr/local/bin/chromium PUPPETEER_EXECUTABLE_PATH=/usr/local/bin/chromium
WORKDIR /home/agent
USER 65534:65534
CMD ["sleep", "infinity"]
