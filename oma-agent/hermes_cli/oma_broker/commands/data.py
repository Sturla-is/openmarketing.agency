"""``oma data``: an analyst or team lead reads its own campaign's database, and nothing else.

The query runs in ``data_child.py``, a process of its own without keys, on the database opened read-only.
"""

from __future__ import annotations

from collections.abc import Iterator
import json
from pathlib import Path
import subprocess
import sys

from hermes_constants import get_default_hermes_root

from ..protocol import Caller, Event, Exit, Output, Refused, Request, Rule
from ..table import agent_roles, find

MAX_SQL, MAX_ROWS, MAX_BYTES, SECONDS = 20_000, 1000, 2 * 1024 * 1024, 10
_CHILD = Path(__file__).resolve().parent.parent / "data_child.py"


def _database(caller: Caller) -> Path | None:
    """The caller's own campaign database. No argument can name another."""
    from hermes_cli.oma_campaigns.analytics import campaign_dir
    from hermes_cli.oma_campaigns.storage import _DATA_NAME, _LEGACY_NAME, _existing_file

    if not caller.session.campaign_id:
        raise Refused("Only a campaign's own agents can read its data.")
    try:
        directory = campaign_dir(get_default_hermes_root(home=caller.session.home), caller.session.campaign_id)
        return _existing_file(directory, _DATA_NAME) or _existing_file(directory, _LEGACY_NAME)
    except (ValueError, OSError):
        raise Refused("This campaign's data can't be read.", 1) from None


def _ask(database: Path, sql: str | None) -> dict:
    request = {"uri": database.as_uri() + "?mode=ro", "sql": sql, "max_rows": MAX_ROWS, "max_bytes": MAX_BYTES,
               "seconds": SECONDS}
    try:
        done = subprocess.run([sys.executable, "-I", "-S", str(_CHILD)], input=json.dumps(request).encode(),
                              capture_output=True, timeout=SECONDS + 5, env={}, cwd="/", check=False)
        answer = json.loads(done.stdout)
    except subprocess.TimeoutExpired:
        answer = {"error": f"The query took longer than {SECONDS} seconds. Read fewer rows, or join less."}
    except ValueError:
        answer = {"error": "The query used too much time or memory. Read fewer rows, or join less."}
    if "error" in answer:
        raise Refused(f"oma data: {answer['error']}", 1)
    return answer


def _cell(value: object) -> str:
    if value is None:
        return ""
    return str(value).replace("\\", "\\\\").replace("\t", "\\t").replace("\r", "\\r").replace("\n", "\\n")


def _records(columns: list[str], rows: list[list]) -> list[dict]:
    """Rows as objects. A name the query returns twice gets a number, so no value is lost."""
    names: list[str] = []
    for column in columns:
        name, number = column, 2
        while name in names:
            name, number = f"{column}_{number}", number + 1
        names.append(name)
    return [dict(zip(names, row, strict=True)) for row in rows]


def _print(text: str) -> Output:
    return Output("stdout", (text + "\n").encode("utf-8", "replace"))


def _tables(caller: Caller, request: Request) -> Iterator[Event]:
    _rule, parsed = find(request, caller)
    database = _database(caller)
    found = _ask(database, None)["tables"] if database else []
    if parsed.args.has("--json"):
        yield _print(json.dumps(found, indent=2, ensure_ascii=False))
    elif not found:
        yield _print("This campaign has no data yet.")
    for item in found if not parsed.args.has("--json") else []:
        hidden = f" (hidden: {', '.join(item['hidden'])})" if item["hidden"] else ""
        yield _print(f"{item['table']}, {item['rows']} rows: {', '.join(item['columns'])}{hidden}")
    yield Exit(0)


def _query(caller: Caller, request: Request) -> Iterator[Event]:
    _rule, parsed = find(request, caller)
    if len(parsed.args.positionals) != 1:
        raise Refused('Give one query in quotes: oma data query "SELECT id, status FROM publications".')
    sql = parsed.args.positionals[0]
    if len(sql) > MAX_SQL:
        raise Refused(f"A query has at most {MAX_SQL} characters.")
    database = _database(caller)
    if database is None:
        raise Refused("This campaign has no data yet.", 1)
    answer = _ask(database, sql)
    if parsed.args.has("--json"):
        yield _print(json.dumps(_records(answer["columns"], answer["rows"]), indent=2, ensure_ascii=False))
    else:
        yield _print("\n".join("\t".join(map(_cell, row)) for row in [answer["columns"], *answer["rows"]]))
    if answer["truncated"]:
        yield Output("stderr", (f"Only the first {len(answer['rows'])} rows are shown. Use LIMIT and OFFSET, or fewer "
                                "columns, for the rest.\n").encode())
    yield Exit(0)


def rules() -> list[Rule]:
    allowed = agent_roles("orchestrator", "analyst")
    return [
        Rule("oma", ("data", "tables"), _tables, allowed, options=frozenset({"--json"}),
             help="List the tables and columns of your campaign's database"),
        Rule("oma", ("data", "query"), _query, allowed, options=frozenset({"--json"}), positionals=1,
             help="Read your campaign's database with one SELECT: tab-separated lines, or JSON with --json"),
    ]
