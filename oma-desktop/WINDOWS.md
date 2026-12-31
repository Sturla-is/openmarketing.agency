# Windows: what is missing

Nothing here is built. `src/platform/windows.ts` says so for each part, and this is the list of what works only on Unix today.
Line numbers are from the commit that added this file.

## In the app (`src/platform`)

| Part | On a Mac | On Windows |
| --- | --- | --- |
| Files | `~/Library/Application Support/OMA` | `%LOCALAPPDATA%\OMA` |
| Sandbox | `sandbox-exec` through `@anthropic-ai/sandbox-runtime` | To be chosen: that package has its own Windows program (`vendor/srt-win`) |
| Process priority | `taskpolicy -b` | Background priority class |
| Stopping leftovers | `ps` with each process's environment | A job object around the helper: the system ends all of it with the app |
| Start at login | Login item | The same Electron call |
| Menu bar | Template icon | Icon beside the clock, as a coloured `.ico` |
| Power | Electron `powerMonitor` | The same events |

The app's own tests check file modes (`0600`), which Windows doesn't have; there the folder's access list has to do it.

## In the helper: `oma-cli/src`

| Where | What |
| --- | --- |
| `file-lock.ts:1,43-50` | `flock` of the C library through `bun:ffi` |
| `native-agent.ts:32,480` | Fixed `PATH` of `/usr/bin:/bin` |
| `native-agent.ts:80-81,93` | User and group numbers; only Linux and macOS |
| `native-agent.ts:206-208,222-291,386-388,467-476` | File owners, modes and `O_NOFOLLOW` as the check that a file is private |
| `native-agent.ts:65`, `foreground-supervisor.ts:40`, `owned-process-group.ts:6` | Stopping a part with its process group |
| `foreground-supervisor.ts:55-57` | A log must have mode `0600` |
| `sandbox-runtime.ts:47-119` | Folders with modes, a Unix socket for the broker, a symbolic link when its path is too long |
| `installation-directory.ts:6-17` | Owners and modes of every folder above |

The bundle's own launcher `agent/bin/hermes` is a shell script, and so is its build, `oma/build-native-agent.sh`.

## In the agent: `oma-agent`

The broker and its clients, `hermes_cli/oma_broker` and `plugins/oma_session_sandbox`:

| Where | What |
| --- | --- |
| `oma_broker/server.py:190`, `jobs.py:358`, `webproxy.py:248`; `oma_session_sandbox/broker.py:58`; `oma_workspace/sandbox_approvals.py:37` | Unix sockets |
| `oma_broker/server.py:177,213-215,598`, `jobs.py:268` | Who is on the other end of a socket: user and process number. Loopback ports need a key in its place |
| `oma_broker/server.py:276`, `jobs.py:326`; `oma_session_sandbox/runs.py:29`; `oma_workspace/uploads.py:285`, `claude_sign_in.py:205` | `flock` |
| `oma_broker/server.py:712-716`, `data_child.py:38-45`, `webproxy.py:475` | `umask` and limits of the `resource` module |
| `oma_broker/runner.py:56,274`; `oma_session_sandbox/backend.py:194`; `oma_workspace/process.py:17,30` | A new session for a command, and a signal to its group |
| `oma_session_sandbox/container.py:89,387` | User and group numbers |
| `oma_session_sandbox/passes.py:22-27`; `gateway/lifecycle_ledger.py:66-71`; `oma_workspace/campaign_activity.py:86` | `/proc` |
| `oma_workspace/paths.py:39`, `app_api.py:205`, `openscreen_files.py:84-182`, `campaign_activity.py:51` | Opening files relative to an open folder (`dir_fd`, `O_DIRECTORY`, `O_NOFOLLOW`) |
| `oma_workspace/integration_bindings.py:428-459` | Owner and mode as the check that a key is private; a key on `/proc/self/fd/0` |

Agents' commands run in `bash`. Windows needs one in the payload, or another shell and prompts that fit it.

## In the Console

A search found no Unix-only program or path in it. Its account command (`scripts/owner-bootstrap.ts`) runs in plain Node.
