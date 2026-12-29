"""Run one query on a campaign database opened read-only, in a process of its own.

``commands/data.py`` starts this file with ``python -I -S`` and nothing in its environment, so it only uses the standard
library. The request is one JSON object on stdin, the answer one on stdout: ``{"columns", "rows", "truncated"}``,
``{"tables"}`` or ``{"error"}``. A process of its own can be stopped inside one slow SQLite step, and its limit on file
size also covers the temporary files SQLite sorts in.
"""

import json
import re
import sqlite3
import sys
import time

#: Claim tokens and anything named like a secret read as NULL, wherever a query or a view uses them.
SECRET = re.compile(r"token|secret|passw|credential|cookie|api_?key|private_?key|session_?id", re.IGNORECASE)
#: The whole row of a stopped publication as JSON, with its claim token inside.
HIDDEN = frozenset({("stopped_publications", "publication")})
FUNCTIONS = frozenset("""
    abs avg changes char coalesce concat concat_ws count cume_dist date datetime dense_rank first_value format glob
    group_concat hex if ifnull iif instr json json_array json_array_length json_each json_error_position json_extract
    json_group_array json_group_object json_insert json_object json_patch json_pretty json_quote json_remove json_replace
    json_set json_tree json_type json_valid julianday lag last_value lead length like likelihood likely lower ltrim max min
    nth_value ntile nullif octet_length percent_rank printf quote rank replace round row_number rtrim sign strftime
    string_agg substr substring sum time timediff total trim typeof unicode unixepoch unistr unlikely upper
    ceil ceiling floor ln log log10 log2 mod pow power sqrt trunc exp -> ->>
""".split())
MAX_VALUE = 2 * 1024 * 1024
MAX_FILE = 64 * 1024 * 1024


def hidden(table: str, column: str) -> bool:
    return (table.lower(), column.lower()) in HIDDEN or bool(SECRET.search(column))


def _limit_process(seconds: int) -> None:
    try:
        import resource
        import signal
    except ImportError:  # Windows, where OMA's agents don't run
        return
    signal.signal(signal.SIGXFSZ, signal.SIG_IGN)  # SQLite then reports a full disk instead
    resource.setrlimit(resource.RLIMIT_FSIZE, (MAX_FILE, MAX_FILE))
    resource.setrlimit(resource.RLIMIT_CORE, (0, 0))
    resource.setrlimit(resource.RLIMIT_CPU, (seconds + 1, seconds + 2))


def _open(uri: str) -> sqlite3.Connection:
    conn = sqlite3.connect(uri, uri=True, timeout=5)
    conn.execute("PRAGMA query_only = ON")
    conn.execute("PRAGMA trusted_schema = OFF")
    conn.text_factory = lambda data: data.decode("utf-8", "replace")
    for limit, value in ((sqlite3.SQLITE_LIMIT_LENGTH, MAX_VALUE), (sqlite3.SQLITE_LIMIT_ATTACHED, 0),
                         (sqlite3.SQLITE_LIMIT_LIKE_PATTERN_LENGTH, 1000), (sqlite3.SQLITE_LIMIT_COMPOUND_SELECT, 50),
                         (sqlite3.SQLITE_LIMIT_WORKER_THREADS, 0)):
        conn.setlimit(limit, value)
    return conn


def _names(conn: sqlite3.Connection) -> list[str]:
    return [name for (name,) in conn.execute(
        "SELECT name FROM sqlite_schema WHERE type IN ('table', 'view') AND name NOT LIKE 'sqlite\\_%' ESCAPE '\\' ORDER BY name")]


def tables(conn: sqlite3.Connection) -> dict:
    found = []
    for name in _names(conn):
        quoted = name.replace('"', '""')
        columns = [row[1] for row in conn.execute(f'PRAGMA table_info("{quoted}")')]
        found.append({"table": name, "rows": conn.execute(f'SELECT count(*) FROM "{quoted}"').fetchone()[0],
                      "columns": [column for column in columns if not hidden(name, column)],
                      "hidden": [column for column in columns if hidden(name, column)]})
    return {"tables": found}


def _authorizer(known: frozenset[str], refused: list[str]):
    readable = known | {"sqlite_schema", "sqlite_master", "json_each", "json_tree"}

    def allow(action, first, second, _database, _view):
        if action in (sqlite3.SQLITE_SELECT, sqlite3.SQLITE_RECURSIVE):
            return sqlite3.SQLITE_OK
        if action == sqlite3.SQLITE_READ:
            table = (first or "").lower()
            # ``count(*)`` names no column. Only then can the name be one the query itself gave with WITH.
            named_here = not second and not table.startswith(("sqlite_", "pragma_", "dbstat"))
            if table not in readable and not named_here:
                refused.append(f"{first} can't be read.")
                return sqlite3.SQLITE_DENY
            return sqlite3.SQLITE_IGNORE if hidden(first, second or "") else sqlite3.SQLITE_OK
        if action == sqlite3.SQLITE_FUNCTION:
            if (second or "").lower() in FUNCTIONS:
                return sqlite3.SQLITE_OK
            refused.append(f"The function {second} can't be used here.")
            return sqlite3.SQLITE_DENY
        refused.append("Only a SELECT can run here: it reads, and changes nothing.")
        return sqlite3.SQLITE_DENY
    return allow


def query(conn: sqlite3.Connection, sql: str, *, max_rows: int, max_bytes: int, seconds: float) -> dict:
    refused: list[str] = []
    conn.set_authorizer(_authorizer(frozenset(name.lower() for name in _names(conn)), refused))
    deadline = time.monotonic() + seconds
    conn.set_progress_handler(lambda: time.monotonic() > deadline, 1000)
    try:
        cursor = conn.execute(sql)
        if cursor.description is None:
            return {"error": "Only a SELECT can run here: it reads, and changes nothing."}
        rows, size = [], 0
        for row in cursor:
            values = [f"x'{value.hex()}'" if isinstance(value, bytes) else value for value in row]
            size += len(json.dumps(values, ensure_ascii=False).encode())
            if len(rows) == max_rows or size > max_bytes:
                return {"columns": [item[0] for item in cursor.description], "rows": rows, "truncated": True}
            rows.append(values)
        return {"columns": [item[0] for item in cursor.description], "rows": rows, "truncated": False}
    except (sqlite3.Error, sqlite3.Warning, MemoryError, ValueError) as error:
        if refused:
            return {"error": refused[0]}
        if time.monotonic() > deadline:
            return {"error": f"The query took longer than {seconds:g} seconds. Read fewer rows, or join less."}
        if "disk I/O" in str(error) or "disk is full" in str(error):
            return {"error": "The query has too much to sort or keep. Read fewer rows or shorter columns."}
        return {"error": str(error) or type(error).__name__}


def main() -> int:
    request = json.loads(sys.stdin.buffer.read())
    _limit_process(int(request["seconds"]) + 1)
    try:
        conn = _open(request["uri"])
        answer = tables(conn) if request["sql"] is None else query(
            conn, request["sql"], max_rows=request["max_rows"], max_bytes=request["max_bytes"], seconds=request["seconds"])
    except sqlite3.Error as error:
        answer = {"error": f"The campaign's data can't be read: {error}"}
    sys.stdout.buffer.write(json.dumps(answer, ensure_ascii=False).encode("utf-8", "replace"))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
