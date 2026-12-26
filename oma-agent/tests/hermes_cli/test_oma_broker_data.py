"""``oma data``: the caller's own campaign database, read-only, without its secrets."""

import json
import sqlite3

import pytest

from hermes_cli.oma_broker import data_child, table
from hermes_cli.oma_broker.commands import data
from hermes_cli.oma_broker.protocol import Caller, Exit, Output, Request, Session
from hermes_cli.oma_campaigns.storage import connect_campaign_data
from hermes_yaml import safe_dump

TOKEN = "c1a1m" * 8


@pytest.fixture
def home(tmp_path):
    for campaign, text in (("news", "ours"), ("other", "theirs")):
        directory = tmp_path / "oma/campaigns" / campaign
        directory.mkdir(parents=True)
        (directory / "config.yaml").write_text(safe_dump({"id": campaign}))
        for role in ("orchestrator", "analyst", "publisher"):
            (tmp_path / "profiles" / f"{campaign}__{role}").mkdir(parents=True)
        with connect_campaign_data(directory, write=True) as conn:
            conn.execute("INSERT INTO publications (id, revision, status, created_at, updated_at, claim_token) "
                         "VALUES (?, 1, 'publishing', '2026-12-01', '2026-12-01', ?)", (text, TOKEN))
            conn.execute("INSERT INTO publication_revisions VALUES (?, 1, ?)", (text, json.dumps({"text": "a\tb\nc"})))
            conn.execute("INSERT INTO stopped_publications (id, revision, status, stopped_at, stopped_by, publication, draft) "
                         "VALUES ('s', 1, 'failed', '2026', 'owner', ?, '{}')", (json.dumps({"claim_token": TOKEN}),))
            conn.execute("CREATE VIEW everything AS SELECT *, claim_token AS harmless, upper(claim_token) AS big FROM publications")
            conn.execute("CREATE TABLE vault (id INTEGER, api_key TEXT, login_password TEXT)")
            conn.execute("INSERT INTO vault VALUES (1, ?, ?)", (TOKEN, TOKEN))
    return tmp_path


def _caller(home, role="analyst", campaign="news", kind="campaign"):
    profile = f"{campaign}__{role}" if campaign else "default"
    session = Session("s", profile, home / "profiles" / profile if campaign else home, kind, campaign, role, "c")
    return Caller(session, "task", "p")


def _run(home, *argv, **caller):
    out, err, code = b"", b"", None
    for event in table.run(_caller(home, **caller), Request("oma", ("data", *argv), "/work")):
        if isinstance(event, Output):
            out, err = (out + event.data, err) if event.stream == "stdout" else (out, err + event.data)
        elif isinstance(event, Exit):
            code = event.code
    return code, out.decode(), err.decode()


def _rows(home, sql, **caller):
    code, out, err = _run(home, "query", sql, "--json", **caller)
    assert code == 0, err
    return json.loads(out)


def test_a_lead_and_an_analyst_read_their_own_campaign(home):
    for role in ("analyst", "orchestrator"):
        assert _rows(home, "SELECT id, status FROM publications", role=role) == [{"id": "ours", "status": "publishing"}]
    assert _rows(home, "SELECT id FROM publications", campaign="other") == [{"id": "theirs"}]
    assert _rows(home, "WITH n(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM n WHERE x < 3) SELECT sum(x) AS s FROM n") == [{"s": 6}]


@pytest.mark.parametrize("caller", [{"role": "publisher"}, {"campaign": None, "kind": "default", "role": None},
                                    {"campaign": None, "kind": "maintenance", "role": None}])
def test_other_agents_are_refused(home, caller):
    for argv in (("tables",), ("query", "SELECT 1")):
        code, out, err = _run(home, *argv, **caller)
        assert code == 2 and not out and "isn't one of your commands" in err


def test_plain_output_keeps_one_row_on_one_line(home):
    code, out, _ = _run(home, "query", "SELECT json_extract(draft, '$.text') AS text, NULL AS gone FROM publication_revisions")
    assert code == 0 and out == "text\tgone\na\\tb\\nc\t\n"


def test_names_that_repeat_lose_nothing(home):
    assert _rows(home, "SELECT 1 AS a, 2 AS a") == [{"a": 1, "a_2": 2}]


def test_tables_name_what_is_hidden(home):
    code, out, _ = _run(home, "tables", "--json")
    found = {item["table"]: item for item in json.loads(out)}
    assert code == 0 and found["publications"]["hidden"] == ["claim_token"] and found["publications"]["rows"] == 1
    assert "claim_token" not in found["publications"]["columns"]
    assert "publications, 1 rows: seq, id" in _run(home, "tables")[1]


@pytest.mark.parametrize("sql", [
    "SELECT * FROM publications",
    "SELECT claim_token, hex(claim_token), substr(claim_token, 1, 5), length(claim_token) FROM publications",
    'SELECT "claim_token", [CLAIM_TOKEN], p.claim_token || \'\' FROM publications AS p',
    "SELECT * FROM everything",
    "SELECT harmless, big FROM everything",
    "SELECT * FROM (SELECT claim_token AS x FROM publications) UNION SELECT claim_token FROM publications",
    "WITH t AS (SELECT * FROM publications) SELECT * FROM t",
    "SELECT group_concat(claim_token), max(claim_token), json_group_array(claim_token) FROM publications",
    "SELECT id FROM publications WHERE claim_token LIKE 'c1a1m%'",
    "SELECT (SELECT claim_token FROM publications LIMIT 1)",
    "SELECT * FROM stopped_publications",
    "SELECT json_extract(publication, '$.claim_token') FROM stopped_publications",
    "SELECT value FROM stopped_publications, json_each(stopped_publications.publication)",
    "SELECT * FROM vault",
    "WITH safe(a) AS (SELECT claim_token FROM publications) SELECT a, count(*) FROM safe GROUP BY a",
    "SELECT row_number() OVER (ORDER BY claim_token), first_value(claim_token) OVER () FROM publications",
])
def test_secrets_never_appear(home, sql):
    code, out, err = _run(home, "query", sql, "--json")
    assert code == 0, err
    assert "c1a1m" not in out.lower() and TOKEN.encode().hex() not in out.lower()
    if "LIKE" in sql:
        assert json.loads(out) == []  # No answer by guessing either.


@pytest.mark.parametrize("sql", [
    "DELETE FROM publications", "UPDATE publications SET status = 'approved'", "INSERT INTO vault VALUES (2, '', '')",
    "CREATE TABLE x (a)", "CREATE TEMP TABLE x AS SELECT 1", "DROP TABLE vault", "ALTER TABLE vault ADD COLUMN b",
    "ATTACH DATABASE '{other}' AS o", "ATTACH ':memory:' AS o", "DETACH main", "VACUUM INTO '{out}'", "VACUUM", "REINDEX",
    "PRAGMA table_info(publications)", "PRAGMA query_only = OFF", "PRAGMA writable_schema = ON", "PRAGMA journal_mode = WAL",
    "BEGIN", "COMMIT", "SAVEPOINT a", "ANALYZE",
    "SELECT load_extension('/tmp/x')", "SELECT readfile('/etc/passwd')", "SELECT writefile('{out}', 'x')",
    "SELECT * FROM pragma_table_info('publications')", "SELECT * FROM pragma_database_list", "SELECT * FROM sqlite_dbpage",
    "SELECT * FROM dbstat", "SELECT count(*) FROM sqlite_dbpage", "SELECT count(*) FROM pragma_wal_checkpoint",
    "WITH publications AS (SELECT * FROM pragma_database_list) SELECT * FROM publications", "SELECT fts3_tokenizer('simple')", "SELECT zeroblob(1000000000)", "SELECT randomblob(1000000000)",
    "SELECT sqlite_compileoption_get(1)", "WITH x AS (SELECT 1) DELETE FROM publications",
    "SELECT 1; DELETE FROM publications", "SELECT 1; SELECT 2", "", "-- nothing", "SELECT", "SELECT * FROM missing",
    "SELECT * FROM o.publications", "SELECT ?", "SELECT '\ud800'",
])
def test_anything_but_one_reading_statement_is_refused(home, tmp_path, sql):
    other, out_file = home / "oma/campaigns/other/data.sqlite3", tmp_path / "out"
    before = (home / "oma/campaigns/news/data.sqlite3").read_bytes()
    code, out, err = _run(home, "query", sql.replace("{other}", str(other)).replace("{out}", str(out_file)))
    assert code == 1 and not out and err.startswith("oma data: ")
    assert "theirs" not in err and not out_file.exists()
    assert (home / "oma/campaigns/news/data.sqlite3").read_bytes() == before


def test_arguments_cannot_name_another_database(home):
    for argv in (("query", "SELECT 1", "other"), ("query",), ("query", "SELECT 1", "--db", "other"), ("tables", "other"),
                 ("query", "SELECT " + "1," * data.MAX_SQL + "1")):
        code, out, _ = _run(home, *argv)
        assert code == 2 and not out


def test_a_linked_database_is_not_opened(home):
    ours, theirs = (home / "oma/campaigns" / name / "data.sqlite3" for name in ("news", "other"))
    ours.unlink()
    ours.symlink_to(theirs)
    code, out, err = _run(home, "query", "SELECT id FROM publications")
    assert code == 1 and not out and "theirs" not in err and str(home) not in err


def test_a_campaign_without_data_says_so(home):
    (home / "oma/campaigns/news/data.sqlite3").unlink()
    assert _run(home, "tables") == (0, "This campaign has no data yet.\n", "")
    assert _run(home, "tables", "--json")[1] == "[]\n"
    assert _run(home, "query", "SELECT 1")[0] == 1


COUNT = "WITH n(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM n{}) "


def test_rows_and_size_are_limited(home, monkeypatch):
    code, out, err = _run(home, "query", COUNT.format("") + "SELECT x FROM n")
    assert code == 0 and len(out.splitlines()) == data.MAX_ROWS + 1 and f"first {data.MAX_ROWS} rows" in err
    monkeypatch.setattr(data, "MAX_BYTES", 5000)
    code, out, err = _run(home, "query", COUNT.format("") + "SELECT printf('%01000d', x) FROM n")
    assert code == 0 and len(out) < 6000 and "rows are shown" in err


@pytest.mark.parametrize(("sql", "reason"), [
    (COUNT.format("") + "SELECT count(*) FROM n", "took longer than 2 seconds"),
    (COUNT.format("") + "SELECT printf('%01000000d', x) AS big FROM n ORDER BY big", "too much to sort"),
])
def test_a_heavy_query_is_stopped(home, monkeypatch, sql, reason):
    monkeypatch.setattr(data, "SECONDS", 2)
    code, out, err = _run(home, "query", sql)
    assert code == 1 and not out and reason in err


def test_a_step_that_never_returns_is_killed(home, monkeypatch, tmp_path):
    stuck = tmp_path / "stuck.py"
    stuck.write_text("while True: pass")
    monkeypatch.setattr(data, "_CHILD", stuck)
    monkeypatch.setattr(data, "SECONDS", -4)
    code, out, err = _run(home, "query", "SELECT 1")
    assert code == 1 and not out and "took longer" in err


def test_a_named_part_of_a_query_can_be_counted(home):
    assert _rows(home, "WITH p AS (SELECT id FROM publications) SELECT count(*) AS n FROM p") == [{"n": 1}]


def test_one_value_cannot_grow_past_its_limit(home):
    grow = "WITH g(s) AS (SELECT 'xxxxxxxxxx' UNION ALL SELECT s || s FROM g LIMIT 40) SELECT max(length(s)) FROM g"
    assert _run(home, "query", grow)[0] == 1
    assert len(_run(home, "query", "SELECT printf('%0999999999d', 1)")[1]) < 100


def test_a_real_columns_name_decides_what_is_hidden():
    assert all(data_child.hidden("t", name) for name in ("claim_token", "CLAIM_TOKEN", "api_key", "apikey", "client_secret"))
    assert not any(data_child.hidden("paid_calls", name) for name in ("call_key", "note", "at", "author"))


def test_the_database_stays_usable_for_oma(home):
    _rows(home, "SELECT * FROM publications")
    with sqlite3.connect(home / "oma/campaigns/news/data.sqlite3") as conn:
        conn.execute("UPDATE publications SET status = 'approved'")
