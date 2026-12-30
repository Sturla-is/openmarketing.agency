# The browser of OMA Desktop

OMA's own browser on a person's computer, without Docker: [Camofox](https://github.com/jo-inc/camofox-browser) with
Camoufox, the same versions as on a server. Agents use it as they do there, through `CAMOFOX_URL`. It is closed off from
the computer's network and files, and it can show itself as a normal window when a person has to sign in or solve a check.

```
agents, Workspace ──► front  http://127.0.0.1:<port>   (src/front.mjs; needs the key)
                        ├─ background server            headless, starts at the first request, stops when idle
                        └─ window server                only while a person has a window
                             │   both run in a Seatbelt profile (src/platform/darwin.mjs)
                             └──► gate (src/gate.mjs) ──► the broker's web proxy ──► the internet
```

## How the app's helper starts it

One service, beside the broker, the gateway and the Console:

```
<OMA_DESKTOP_NODE> <payload>/browser/bin/start.mjs
```

| Variable | |
| --- | --- |
| `OMA_DESKTOP_DIR` | The data folder. Required |
| `CAMOFOX_URL` | `http://127.0.0.1:<a free port that the app picked>`. Required; any other host is refused |
| `OMA_DESKTOP_CAMOFOX` | The installed Camofox server, `<payload>/camofox`. Required |
| `CAMOUFOX_EXECUTABLE_PATH` | The browser program, as the packaging part's `prepare()` gives it. Required |
| `OMA_BROKER_DIR` | By default `<OMA_DESKTOP_DIR>/.oma/sandbox/run`. The proxy's `access.json` is read from `../camofox` |
| `OMA_DESKTOP_NODE` | Node 22.21 or later. By default the Node that runs the starter |
| `OMA_DESKTOP_RUN` | Passed on to the browser, so that the app finds one that is left after a crash |

Nothing else of the environment reaches the browser.

1. **Start** it in any order with the broker: until the broker runs, pages just don't open. It needs `CAMOFOX_URL`'s port free.
2. **Ready**: it prints `{"event":"ready","url":"http://127.0.0.1:…"}` within a second. `GET <CAMOFOX_URL>/health` answers `200` from
   then on, without a key, also while the browser itself is closed.
3. **The key**: it makes `<OMA_DESKTOP_DIR>/.oma/camofox.key` (64 hexadecimal characters, mode `0600`) when there is none, or when
   others could read it. The same file and format as on a server.
4. **The agents**: set `ports.camofox` for `nativeAgent()` and call its `configureCamofox(true)` after the browser is ready and
   before `agent.start()`. It gives these to the default agent and to every installed campaign's agents; no other code is needed:
   - `CAMOFOX_URL` = the same `http://127.0.0.1:<port>`
   - `CAMOFOX_API_KEY` = what is in `camofox.key`

   Do it again when the port or the key has changed. So keep the port from one start to the next.
5. **Stop** with `SIGTERM`: it saves every sign-in and ends, usually in about a second, at most in 38. Its browsers are in process groups of
   their own, so a signal to the service's group reaches only the starter, which stops them in order. On Windows, close its input
   instead; elsewhere that works with `--stdin`. A stop also ends a start that is still under way, and nothing starts after it.

For the packaging part: call `installPlugins('<payload>/camofox')` from `scripts/prepare.mjs` when the payload is built, and copy `bin`,
`src` and `package.json` of this folder to `<payload>/browser`. It needs no packages of its own.

## A window for a person

Ask the same address, with `Authorization: Bearer <key>`:

| Request | |
| --- | --- |
| `POST /oma/window {"userId", "open": true, "url"?}` | Shows the role's pages in a window, at `url` when it has none. Again: to the front |
| `POST /oma/window {"userId", "open": false}` | The person is done: the window goes away and the page stays as it is for the agent |
| `POST /oma/window {"userId", "close": true}` | Closes the window and hands the role back at once |
| `GET /oma/window?userId=…` | `{"state": "closed" \| "opening" \| "open" \| "done" \| "closing", "error"?}` |
| `GET /oma/window` | `{"windows": [{"identity", "state"}]}` |

`userId` is a role's browser identity, `oma-<campaign>__<role>`. A `POST` answers at once. Approvals does all this through
`directory_live.py`; the app needs it only for its own menu. In one process with Node, `src/index.mjs` has the same as
`start()`, `stop()`, `status()`, `openWindow(identity, { url })` and `closeWindow(identity)`.

Camofox shows windows for all roles or for none, and two servers must not write the same profile. So a role belongs to one server at a
time: its session closes there, which saves the sign-in, and opens on the other. All its tabs move, with their ids and what is typed in
their forms, also when the person closes the window instead of pressing Done. What else a page keeps only in its memory is lost by the
move, as with a reload: a chosen file, the text in an editor that is no plain form field, the step in a form of many steps.

A page may draw its form late, or build it again after a moment, with other ids or empty. So a field is found by its id, or by its place
among the fields with the same name and type; when that isn't clear, nothing is written. For ten seconds a rebuilt empty field gets the
last text of the old one, until somebody presses a key or clicks in the page. A page that empties a field without replacing it keeps it empty.

Each page has a window of its own, and the person may close any of them. Such a page stays in `GET /tabs`, and opens again when an agent
asks for it or the person presses "Show the window". So does a page that didn't open after a move, because its site or the network was
down: after three tries it is gone. All of a role's pages are in one list, `src/role-pages.mjs`, also those that the agent opens while the
window is there. The list has ten places, as many as Camofox gives a role: when there are more pages, the oldest one that isn't open goes.

A move waits for the role's requests under way, up to a minute. When one takes longer, the window doesn't open and nothing is cut off. A
window that hangs while it closes keeps its role until it is really out. Meanwhile the role's requests wait, and other windows stay. After
20 seconds the window browser ends for all of them: it saves every sign-in, and all pages go back to the background.

When a browser server has ended, also by a crash, something of its browser may still run for some seconds. Until that is gone, none of
its roles opens on the other server, and the ended one doesn't start again. Only a clear list of the system's processes proves that it is
gone. Without one, OMA asks again for nine seconds. Then the move fails: the window doesn't open, or the role waits for its way back and
an agent hears "try again". The next request asks the system anew.

`completeBrowser` gives the browser the name that a person sees in the Dock, "OMA Browser". Its signature covers only its programs, so
nothing has to be signed again. The browser's own menus still say Camoufox in a few places ("About", "Quit").

## What closes it off

- **Network**: the kernel lets the browser and everything it starts reach one port, the gate. The gate adds the broker's token, and the
  broker's proxy refuses this computer, its network and cloud metadata. WebRTC may not go around the proxy.
- **Files**: it reads the system, itself and its own data; it writes only its profiles and temporary files. Not the keys in `.oma`, not
  the person's files, not the keychain.
- **Other programs**: it can't signal them, script them or start apps.

macOS can't put a sandbox inside another, so Firefox's own page sandboxes are off, and this one takes their place for the whole browser.

`src/processes.mjs` is the only code that signals a process by its number. It does so only for one that our own server started,
with the same start time as when we noted it. Whatever is unclear keeps running. Change it only together with its tests.

## Work on it

```sh
npm ci --ignore-scripts                                # without scripts: Camofox's own would download a browser to ~/Library/Caches
node scripts/prepare.mjs /some/folder/camoufox         # OMA's plugins, the browser and its ad blocker, all checked
npm test
OMA_TEST_BROWSER_DIR=/some/folder/camoufox OMA_TEST_PYTHON=<oma-agent's python> npm run test:live
```

`npm run test:live` opens real browsers on public pages, with made-up roles and no account. Its checks come with a control that shows
that the same page does reach the target without the lock. This and every run from source need a Node without shared libraries in other
folders, such as the one from nodejs.org: the closed-off server can't read them, so Homebrew's Node doesn't start there.

Windows: `src/platform/win32.mjs` says what is missing. Until the browser can be closed off there, it refuses to start.
