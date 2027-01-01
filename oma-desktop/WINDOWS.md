# OMA for Windows

The same app as on a Mac, for Windows 10 (version 2004) and later with an x64 processor. It comes from the Microsoft Store, which signs it, so
nobody has to buy a certificate and Windows shows no warning. [packaging/README.md](packaging/README.md#the-windows-app-for-the-microsoft-store)
says how to build and submit it.

## What is missing

| What | What happens without it | What it needs |
| --- | --- | --- |
| **The sandbox of agents' commands** | No command of an agent runs: OMA never runs one outside its sandbox. Cards of campaigns wait, and onboarding says so and doesn't start, because its research runs as such cards. Chat works | An AppContainer and a shell that runs in one: see [below](#the-sandbox-still-to-be-built) |
| The agents' browser | Agents have no browser | `oma-desktop/browser` for Windows |
| Limits on heavy work | Heavy work runs without a queue, and Settings doesn’t ask how much of the computer OMA may use | `hermes_cli.oma_desktop` for Windows |
| Sign in with a Claude subscription in the Console | An API key works | A terminal for it: `claude_sign_in.py` uses a Unix one |
| Checks of the built app | `npm run check` is for the Mac | The same for the installed package |

### The sandbox, still to be built

`@anthropic-ai/sandbox-runtime`, which the Mac uses, has a program for Windows too (`vendor/srt-win`). OMA can't use it: an administrator has to
allow it once, and [the Store accepts no app that needs one for any part of it](https://learn.microsoft.com/en-us/windows/msix/desktop/desktop-to-uwp-prepare).

An AppContainer needs no administrator. A trial with Python, Node and Git on Windows 11 showed what a program in one can do:

- It reads Windows, `Program Files` and the folders that OMA gives the container, and writes only where OMA lets it. Other files of the person are refused.
- It can listen on a port and connect to it, also from a program it started. Every other port of the computer and every network are refused, so a session's way out
  has to go through pipes that it gets at its start.
- It can't end a program outside.
- Git's `bash` doesn't start (`0xC0000142`), so the payload needs a shell that is a plain Windows program.

## What is different from a Mac

| Part | On a Mac | On Windows |
| --- | --- | --- |
| Files | `~/Library/Application Support/OMA` | `%USERPROFILE%\.oma-desktop`. Not in `AppData`: Windows moves that folder for an app from the Store to a place with a long name, and a path may have only 260 letters |
| Private files | Mode `0600` | The access list of OMA's folder: only this person, the system and administrators (`helper/windows.ts`) |
| Stopping leftovers | `ps`, and a signal to what is proven to be OMA's | A job object around the helper: Windows ends all of it when the app is gone. Each part has a job of its own too |
| Asking a part to stop | A signal | An event (`OMA_STOP_EVENT`) for Python, and the end of its input for Node |
| The broker's address | A Unix socket, and the user behind it | A port of this computer with a random key, in a file that only this person can read |
| Locks | `flock` | `LockFileEx`, through `hermes_cli/oma_files.py` |
| Start at login | A login item | The Store's package has it in its manifest, off at first. The person turns it on in Windows' settings, and OMA's menu opens them |
| Menu bar | A template icon | The icon beside the clock |
| Version | As in `oma/versions.yaml` | The Store takes no version that starts with 0, so the package has one more in the first number: 0.3.1 is 1.3.1.0. OMA itself shows 0.3.1 |

When the person removes the app, their data stays in `%USERPROFILE%\.oma-desktop`. They can delete that folder.

## In the code

Everything here is behind a check for Windows, and Linux and macOS do what they did before.

| Where | What |
| --- | --- |
| `src/platform/windows.ts`, `helper/windows.ts` | The app's side, and what only a program with access to Windows' own functions can do |
| `oma-cli/src/{windows,file-access}.ts` | Jobs, stop events and the access list for the parts |
| `oma-agent/hermes_cli/{oma_files,oma_files_windows}.py` | Files relative to an open folder, locks and private files, under the names that `os` and `fcntl` have |
| `oma-agent/hermes_cli/oma_broker/local_socket.py` | The broker's port and key |
| `oma-agent/hermes_cli/oma_desktop/stop.py` | The stop event |

Some of the agent's tests are for Unix only, such as those with file modes, signals or shell scripts, and fail on Windows.
