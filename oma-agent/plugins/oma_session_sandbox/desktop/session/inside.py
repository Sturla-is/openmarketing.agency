"""Runs in the sandbox of one desktop session, for as long as the session lasts, starts its commands there and ends them.

All commands of a session have to be in one sandbox: only then can a later command see and end what an earlier one left
running, as in a container. And a signal that is sent from in here can't reach a program outside: macOS refuses it.

A request is eight bytes with a length and that much JSON, {do, ...}:

  start  {id, argv, env, cwd, script}, and files with it: the command's input, its output and, when it isn't the same, its
         errors. It waits
  go     {id}: the other side has written down which program that is, so now it runs
  end    {id}: end that command and all it started
  alive  {n}: which commands run or left something running
  close  end everything, then this program. The same happens when the other side is gone

Each answer is a line of JSON: {ready}, {id, pid}, {id, error}, {id, code} or {n, alive}. Nothing outside trusts them with
more than this session's own affairs. Standard library only.
"""

import json
import logging
import os
import signal
import socket
import subprocess
import sys
import threading
from contextlib import suppress
from pathlib import Path

sys.dont_write_bytecode = True
sys.path.insert(0, str(Path(__file__).resolve().parent))

from programs import LATER_S, NoAnswer, Record, end, follow  # ty: ignore[unresolved-import]  # this folder is all there is
from table import MacTable  # ty: ignore[unresolved-import]

HEAD = 8
# The command's own program waits for a word on the file with the number $1. Without it, nothing of the command runs.
WAIT = 'IFS= read -r word <&"$1" && [ "$word" = go ] || exit 126; eval "exec $1<&-"; shift; exec "$@"'


class Inside:
    def __init__(self, channel, table):
        self.channel, self.sending = channel, threading.Lock()
        self.record = Record(table, table.ask(os.getpid()))
        self.running, self.waiting, self.changed = set(), {}, threading.Event()

    def say(self, **words):
        with self.sending, suppress(OSError):
            self.channel.sendall(json.dumps(words).encode() + b"\n")

    def serve(self):
        threading.Thread(target=follow, daemon=True, args=(
            self.record, self.changed, lambda: self.running or self.record.programs(), lambda: LATER_S)).start()
        self.say(ready=True)
        while (request := read(self.channel)) is not None:
            words, files = request
            if words["do"] == "start":
                self.start(words, files)
            elif words["do"] == "go":
                self.go(words["id"], b"go\n")
            elif words["do"] == "alive":
                self.look()
                self.say(n=words["n"], alive=sorted(self.record.commands() | self.running))
            elif words["do"] == "end":
                self.go(words["id"], b"")  # one that still waits for its word ends without having run
                threading.Thread(target=self.end, args=(words["id"],), daemon=True).start()
            else:
                break
        for name in list(self.waiting):
            self.go(name, b"")
        self.end(None)

    def start(self, words, files):
        name, (word, wait), children = words["id"], os.pipe(), []

        def start():
            children.append(subprocess.Popen(
                ["/bin/sh", "-c", WAIT, "sh", str(word), *words["argv"]], env=words["env"], cwd=words["cwd"], stdin=files[0],
                stdout=files[1], stderr=files[-1], pass_fds=[word],
                start_new_session=True))  # detached-spawn: ok — our record ends it
            return children[0].pid

        self.waiting[name] = wait
        try:
            if words["script"] is not None:  # too long for a command line
                with open(words["argv"][-1], "x", encoding="utf-8", errors="surrogateescape") as file:
                    file.write(words["script"])
            if self.record.start(name, start) is None:
                raise OSError("macOS doesn't confirm that this session started it")
        except (OSError, ValueError, IndexError) as error:
            self.go(name, b"")
            self.say(id=name, error=f"{type(error).__name__}: {error}")
            return
        finally:
            for file in (word, *files):
                os.close(file)
        self.running.add(name)
        self.changed.set()
        self.say(id=name, pid=children[0].pid)
        threading.Thread(target=self.wait, args=(name, children[0]), daemon=True).start()

    def go(self, name, word):
        if (file := self.waiting.pop(name, None)) is not None:
            with suppress(OSError):  # it was ended while it waited
                os.write(file, word)
            os.close(file)
        self.changed.set()

    def wait(self, name, child):
        os.waitid(os.P_PID, child.pid, os.WEXITED | os.WNOWAIT)
        self.look()  # before its pid is free again
        code = child.wait()
        self.running.discard(name)
        self.say(id=name, code=code)

    def look(self):
        with suppress(NoAnswer):
            self.record.look()

    def end(self, name):
        try:
            end(self.record, name)
        except NoAnswer:
            logging.error("macOS doesn't say what runs, so nothing was ended")


def read(channel):
    try:
        head, files, _, _ = socket.recv_fds(channel, HEAD, 3)
        head += rest(channel, HEAD - len(head)) if head else b""
        body = rest(channel, int.from_bytes(head, "big")) if len(head) == HEAD else b""
    except OSError:
        return None
    return (json.loads(body), files) if body else None


def rest(channel, size):
    parts = []
    while size > 0 and (part := channel.recv(min(size, 1 << 20))):
        parts.append(part)
        size -= len(part)
    return b"" if size else b"".join(parts)


def main(channel):
    for name in (signal.SIGTERM, signal.SIGINT, signal.SIGHUP):
        signal.signal(name, lambda *_: None)  # the agent's own `pkill python` ends its programs, not this one
    signal.signal(signal.SIGPIPE, signal.SIG_IGN)
    Inside(channel, MacTable()).serve()


if __name__ == "__main__":
    main(socket.socket(fileno=int(sys.argv[1])))
