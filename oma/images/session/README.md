# Session image

The container every agent command runs in when session sandboxing is on. The gate beside it uses the same image. It holds
no keys and no OMA data, and it runs as any user ID.

## Build

```
python3 oma/images/session/build.py                          # Docker's own architecture, as oma-session:dev
python3 oma/images/session/build.py --platform linux/amd64,linux/arm64 --tag REPO:TAG --push --metadata-file out.json
```

`build.py` reads the versions, addresses and SHA-256 checksums of Python, Node, npm, pnpm, uv, ffmpeg, ripgrep and Chromium
from `oma-agent/pm/lock.json`, and the build stops when a download doesn't match. Update a tool there, never here. The base
image is pinned by digest in the `Dockerfile`. git, curl, jq, the fonts and Chromium's libraries are Debian's current
versions at build time. A build needs about 5 GB of free disk for Docker, and more on every rebuild until old layers are pruned.

## Start

`--cap-drop ALL --security-opt no-new-privileges --init --user <uid>:<gid>`. The default command sleeps; run commands with
`docker exec`. The gate's command is `oma-gate`.

- **Chromium** can't use its own sandbox here. `chromium` (also `google-chrome`, `$CHROME_PATH`) is a small wrapper that adds
  `--no-sandbox --disable-dev-shm-usage`. A program that starts `/opt/chromium/chrome` itself must pass `--no-sandbox`.
- **Memory:** a 1080p Cinetic render peaked at 1.9 GB with 4 CPUs and 0.9 GB with 2.
- **Fonts** cover Latin, Greek, Cyrillic and emoji. There is no font for Chinese, Japanese, Korean or Indic text.
- The image has no name for the user ID, so `whoami` fails in it. The launcher copies an `/etc/passwd` and `/etc/group` that
  belong to root and name the user `agent` into each session container before it starts.
- `~/.local/bin` comes first on `PATH`; `pip install` and `npm install -g` write there. It goes with the container.

## The gate

`oma-gate` needs `OMA_GATE_BROKER`, `OMA_GATE_PROXY` (each `unix:/path` or `tcp:host:port`) and `OMA_GATE_WEB_TOKEN`, the
session's own token for OMA's web proxy. Give the token by name (`--env OMA_GATE_WEB_TOKEN`), so it's in no process list. The
gate puts it in the first request of each web connection and removes any `Proxy-Authorization` that came with it. Nothing in
the session has the token, and Chromium, which ignores a password in proxy settings, needs none.

## `hermes` and `oma`

Both are `lib/oma_client.py`. It sends the command to the broker at `http://oma-gate:8080` with the pass in `OMA_PASS`, and
repeats the answer: output as it arrives, files, exit code.

| Exit code | Meaning |
| --- | --- |
| the broker's | The command ran, or was refused (2) |
| 2 | A file can't be sent: a link out of its mounted folder, not a normal file, or too large |
| 69 | The broker can't be reached, or went away before the command finished |
| 70 | An answer the client doesn't understand, or a third request for files |
| 75 | From the broker: nothing was done yet. The command waits for the owner's yes, or OMA is busy. stderr says which. After a yes, OMA runs the command itself; `oma approval show <id>` gives the result. Don't run it again while it waits |
| 77 | No pass, or a pass the broker refused |

- Piped input is read only when the broker asks for `/dev/stdin`, which it does for commands that read their input
  (`hermes_cli/oma_broker/stdin_use.py`). So `... | while read id; do hermes ... $id; done` keeps its list.
- Links inside a folder are left out, with a note on stderr.
- For `app-login run` the program's stdout and stderr both arrive on stdout, as they do without the sandbox.

## Test

```
python3 -m unittest discover -s oma/images/session/tests -p 'test_client.py'
python3 -m unittest discover -s oma/images/session/tests -p 'test_build.py'
DOCKER_HOST=... python3 oma/images/session/tests/image_check.py    # the built image in a real container
```
