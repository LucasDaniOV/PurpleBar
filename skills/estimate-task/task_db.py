#!/usr/bin/env python3
"""SQLite-backed store for odoo.com task metadata.
Tracks estimate, plan pointer, implementation outcome, and pipeline stage.
Stdlib only (sqlite3 + json).

Replaces the old json_store.py whole-file-overwrite model.
That model raced under concurrent writers (read-whole-file, edit array, write-whole-file, last writer wins).
That was a real failure mode once several pipeline skills started running in parallel worktrees against the same store.
Every write here is a single row UPSERT, safe under concurrent callers (WAL mode + busy timeout).
Each pipeline stage only has to send the columns it actually knows about -- estimate doesn't know target_branch, plan doesn't know actual_code_lines, etc.
Existing columns not mentioned in a given upsert are left untouched, not nulled out.

Schema columns live in one place, COLUMN_DEFS.
`connect()` auto-adds any column present in COLUMN_DEFS but missing from an already-created table (`ALTER TABLE ... ADD COLUMN`), so extending the schema here is enough -- no separate manual migration step against the live DB.

`pipeline_stage` transitions are monotonic by default (fetched < estimated < planned < implemented).
A write that would move a row's stage backward is rejected unless the record carries `"force_stage_regression": true`.
This stops an accidental re-run of an earlier stage from silently clobbering a row that has since moved further along.
WAL mode only protects against SQLite file corruption under concurrent writers, it says nothing about workflow ordering -- this guard is what protects that.

`migrate-json` is a one-time import from the old task_estimates.json shape.
It is NOT intended to run against a DB that already has planned/implemented rows: it defaults every record's pipeline_stage to "estimated".
The monotonic-stage guard above will now reject any such row that already moved past "estimated", so a stray re-run aborts loudly instead of silently regressing state.
Only ever run it once, against an empty/fresh DB.
"""
import argparse
import datetime
import json
import os
import sqlite3
import sys

# The kit may be a plugin folder that sessions watch, so no bytecode is written next to its files.
sys.dont_write_bytecode = True


def configured_store():
    """The estimates store of the todos settings, or task_estimates.db in ~/src when the kit is not beside this file."""
    tools = os.path.join(os.path.dirname(os.path.dirname(os.path.dirname(os.path.realpath(__file__)))), "tools")
    sys.path.insert(0, tools)
    try:
        import todos_config
        return todos_config.load()["estimateStore"]
    except ImportError:
        return os.path.expanduser("~/src/task_estimates.db")
    finally:
        sys.path.remove(tools)


DEFAULT_DB = configured_store()

DIFFICULTIES = {"XS", "S", "M", "L", "XL"}
READINESS = {"ready", "needs-clarification", "human-first"}
CONFIDENCE = {"low", "medium", "high"}
STAGES = {"fetched", "estimated", "planned", "implemented"}

# Ordinal rank per stage, used to detect a backward pipeline_stage write.
STAGE_ORDER = {"fetched": 0, "estimated": 1, "planned": 2, "implemented": 3}

JSON_LIST_FIELDS = (
    "modules", "likely_changed_files", "related_functions",
    "po_questions", "required_expertise", "risks",
)

# Single source of truth for the table shape, as (column name, SQL type/constraint) pairs.
# connect() both creates the table from this and auto-adds any column missing from an existing table.
COLUMN_DEFS = [
    ("task_id", "INTEGER PRIMARY KEY"),
    ("project_id", "INTEGER"),
    ("task_url", "TEXT"),
    ("title", "TEXT"),
    ("pipeline_stage", "TEXT"),
    ("modules_json", "TEXT"),
    ("likely_changed_files_json", "TEXT"),
    ("related_functions_json", "TEXT"),
    ("code_lines", "INTEGER"),
    ("data_lines", "INTEGER"),
    ("test_lines", "INTEGER"),
    ("actual_code_lines", "INTEGER"),
    ("actual_data_lines", "INTEGER"),
    ("actual_test_lines", "INTEGER"),
    ("difficulty", "TEXT"),
    ("clarity_score", "INTEGER"),
    ("po_questions_json", "TEXT"),
    ("po_verification_ease", "INTEGER"),
    ("agent_readiness", "TEXT"),
    ("required_expertise_json", "TEXT"),
    ("confidence", "TEXT"),
    ("risks_json", "TEXT"),
    ("summary", "TEXT"),
    ("analyzed_at", "TEXT"),
    ("target_branch", "TEXT"),
    ("branch_name", "TEXT"),
    ("plan_file_path", "TEXT"),
    # Revision-pinning: what the plan was written against.
    # A later stage can then detect a stale plan instead of silently executing against drift.
    ("task_revision", "TEXT"),
    ("base_sha", "TEXT"),
    ("plan_hash", "TEXT"),
    ("worktree_path", "TEXT"),
    ("implemented_at", "TEXT"),
    # Richer outcome recording, beyond raw LOC, for the estimator calibration loop.
    ("duration_seconds", "INTEGER"),
    ("plan_drift", "TEXT"),
    ("test_failures", "INTEGER"),
    ("review_iterations", "INTEGER"),
    ("human_intervention", "TEXT"),
    ("updated_at", "TEXT"),
]

# Maps a JSON payload key -> plain (non-list) DB column.
# JSON-list fields (JSON_LIST_FIELDS) are handled separately, serialized into their _json column.
FIELD_TO_COLUMN = {
    "project_id": "project_id",
    "task_url": "task_url",
    "title": "title",
    "pipeline_stage": "pipeline_stage",
    "code_lines": "code_lines",
    "data_lines": "data_lines",
    "test_lines": "test_lines",
    "actual_code_lines": "actual_code_lines",
    "actual_data_lines": "actual_data_lines",
    "actual_test_lines": "actual_test_lines",
    "difficulty": "difficulty",
    "clarity_score": "clarity_score",
    "po_verification_ease": "po_verification_ease",
    "agent_readiness": "agent_readiness",
    "confidence": "confidence",
    "summary": "summary",
    "analyzed_at": "analyzed_at",
    "target_branch": "target_branch",
    "branch_name": "branch_name",
    "plan_file_path": "plan_file_path",
    "task_revision": "task_revision",
    "base_sha": "base_sha",
    "plan_hash": "plan_hash",
    "worktree_path": "worktree_path",
    "implemented_at": "implemented_at",
    "duration_seconds": "duration_seconds",
    "plan_drift": "plan_drift",
    "test_failures": "test_failures",
    "review_iterations": "review_iterations",
    "human_intervention": "human_intervention",
}

INT_OR_NULL_FIELDS = (
    "code_lines", "data_lines", "test_lines",
    "actual_code_lines", "actual_data_lines", "actual_test_lines",
    "duration_seconds", "test_failures", "review_iterations",
)


def now_iso():
    return datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def _create_table_sql():
    cols = ",\n    ".join(f"{name} {sqltype}" for name, sqltype in COLUMN_DEFS)
    return f"CREATE TABLE IF NOT EXISTS tasks (\n    {cols}\n);"


def _migrate_columns(conn):
    # ALTER TABLE ADD COLUMN can't carry PRIMARY KEY/constraints.
    # task_id is always present from the original CREATE TABLE, so it never reaches this path.
    # Only newly-added plain columns do.
    existing = {row[1] for row in conn.execute("PRAGMA table_info(tasks)")}
    for name, sqltype in COLUMN_DEFS:
        if name in existing:
            continue
        base_type = sqltype.split()[0]
        conn.execute(f"ALTER TABLE tasks ADD COLUMN {name} {base_type}")


def connect(db_path):
    # busy_timeout lets a concurrent writer block-and-retry instead of erroring outright.
    # WAL lets readers proceed while a writer holds the lock.
    # Both matter once this is hit from parallel worktree sessions.
    conn = sqlite3.connect(db_path, timeout=30)
    conn.execute("PRAGMA journal_mode=WAL")
    conn.execute("PRAGMA busy_timeout=30000")
    conn.execute(_create_table_sql())
    _migrate_columns(conn)
    conn.commit()
    return conn


def validate_field(key, value, errors, task_id):
    if key == "difficulty" and value not in DIFFICULTIES:
        errors.append(f"{task_id}: difficulty must be one of {sorted(DIFFICULTIES)}")
    if key == "agent_readiness" and value not in READINESS:
        errors.append(f"{task_id}: agent_readiness must be one of {sorted(READINESS)}")
    if key == "confidence" and value not in CONFIDENCE:
        errors.append(f"{task_id}: confidence must be one of {sorted(CONFIDENCE)}")
    if key == "pipeline_stage" and value not in STAGES:
        errors.append(f"{task_id}: pipeline_stage must be one of {sorted(STAGES)}")
    if key in ("clarity_score", "po_verification_ease"):
        if not isinstance(value, int) or isinstance(value, bool) or not (1 <= value <= 5):
            errors.append(f"{task_id}: {key} must be an integer 1-5")
    if key in INT_OR_NULL_FIELDS:
        if value is not None and (not isinstance(value, int) or isinstance(value, bool)):
            errors.append(f"{task_id}: {key} must be an integer or null")
    if key in JSON_LIST_FIELDS:
        if not isinstance(value, list) or not all(isinstance(v, str) for v in value):
            errors.append(f"{task_id}: {key} must be a list of strings")


def flatten_change_estimates(rec):
    """Mutates rec in place.
    Unnests change_estimate/actual_change_estimate (the estimate skill's existing nested shape) into flat columns.
    """
    ce = rec.pop("change_estimate", None)
    if ce is not None:
        for k in ("code_lines", "data_lines", "test_lines"):
            if k in ce:
                rec[k] = ce[k]
    actual_ce = rec.pop("actual_change_estimate", None)
    if actual_ce is not None:
        for k in ("code_lines", "data_lines", "test_lines"):
            if k in actual_ce:
                rec[f"actual_{k}"] = actual_ce[k]


def _stage_regression_error(conn, task_id, new_stage, force):
    """Returns an error string if new_stage would move task_id's pipeline_stage backward, else None.
    force=True bypasses the check -- for a caller that has verified (e.g. via `get`) that the regression is intentional.
    """
    if force or new_stage not in STAGE_ORDER:
        return None
    row = conn.execute(
        "SELECT pipeline_stage FROM tasks WHERE task_id = ?", (task_id,)
    ).fetchone()
    current = row[0] if row else None
    if current in STAGE_ORDER and STAGE_ORDER[new_stage] < STAGE_ORDER[current]:
        return (
            f"{task_id}: pipeline_stage regression blocked ({current} -> {new_stage}); "
            f'pass "force_stage_regression": true on the record to override'
        )
    return None


def upsert_records(conn, records, validate=True):
    """Upserts each record as its own row. Returns (upserted_ids, errors).
    Caller commits/rolls back.
    """
    errors = []
    upserted = []
    for rec in records:
        rec = dict(rec)
        task_id = rec.get("task_id")
        if not isinstance(task_id, int):
            errors.append(f"{task_id}: task_id must be an integer")
            continue

        force = bool(rec.pop("force_stage_regression", False))
        flatten_change_estimates(rec)

        columns = ["task_id", "updated_at"]
        values = [task_id, now_iso()]
        for key, value in rec.items():
            if key == "task_id":
                continue
            if key in JSON_LIST_FIELDS:
                if validate:
                    validate_field(key, value, errors, task_id)
                columns.append(f"{key}_json")
                values.append(json.dumps(value))
            elif key in FIELD_TO_COLUMN:
                if validate:
                    validate_field(key, value, errors, task_id)
                columns.append(FIELD_TO_COLUMN[key])
                values.append(value)
            else:
                errors.append(f"{task_id}: unknown field {key!r}")

        if "pipeline_stage" in rec:
            err = _stage_regression_error(conn, task_id, rec["pipeline_stage"], force)
            if err:
                errors.append(err)

        if any(e.startswith(f"{task_id}:") for e in errors):
            continue

        placeholders = ", ".join("?" for _ in columns)
        col_list = ", ".join(columns)
        update_clause = ", ".join(f"{c}=excluded.{c}" for c in columns if c != "task_id")
        conn.execute(
            f"INSERT INTO tasks ({col_list}) VALUES ({placeholders}) "
            f"ON CONFLICT(task_id) DO UPDATE SET {update_clause}",
            values,
        )
        upserted.append(task_id)

    return upserted, errors


def cmd_init(args):
    connect(args.db).close()
    print(json.dumps({"db": args.db, "initialized": True}))


def cmd_upsert(args):
    payload = json.load(sys.stdin)
    records = payload if isinstance(payload, list) else [payload]

    conn = connect(args.db)
    upserted, errors = upsert_records(conn, records)

    if errors:
        conn.rollback()
        conn.close()
        for e in errors:
            print(f"ERROR: {e}", file=sys.stderr)
        sys.exit(1)

    conn.commit()
    conn.close()
    print(json.dumps({"db": args.db, "upserted": upserted}))


def row_to_dict(row, columns):
    d = dict(zip(columns, row))
    for field in JSON_LIST_FIELDS:
        col = f"{field}_json"
        if col in d:
            raw = d.pop(col)
            d[field] = json.loads(raw) if raw else []
    return d


def cmd_get(args):
    conn = connect(args.db)
    placeholders = ",".join("?" for _ in args.task_ids)
    cur = conn.execute(f"SELECT * FROM tasks WHERE task_id IN ({placeholders})", args.task_ids)
    columns = [c[0] for c in cur.description]
    rows = [row_to_dict(r, columns) for r in cur.fetchall()]
    conn.close()
    print(json.dumps(rows, indent=2))


def cmd_list(args):
    conn = connect(args.db)
    clauses, params = [], []
    if args.stage:
        clauses.append("pipeline_stage = ?")
        params.append(args.stage)
    if args.difficulty:
        clauses.append("difficulty = ?")
        params.append(args.difficulty)
    if args.readiness:
        clauses.append("agent_readiness = ?")
        params.append(args.readiness)
    where = f"WHERE {' AND '.join(clauses)}" if clauses else ""
    cur = conn.execute(
        f"SELECT task_id, title, pipeline_stage, difficulty, clarity_score, "
        f"agent_readiness, target_branch FROM tasks {where} ORDER BY task_id",
        params,
    )
    columns = [c[0] for c in cur.description]
    rows = [dict(zip(columns, r)) for r in cur.fetchall()]
    conn.close()
    print(json.dumps(rows, indent=2))


def cmd_set_stage(args):
    if args.stage not in STAGES:
        sys.exit(f"stage must be one of {sorted(STAGES)}")
    conn = connect(args.db)
    err = _stage_regression_error(conn, args.task_id, args.stage, args.force)
    if err:
        conn.close()
        sys.exit(err)
    conn.execute(
        "INSERT INTO tasks (task_id, pipeline_stage, updated_at) VALUES (?, ?, ?) "
        "ON CONFLICT(task_id) DO UPDATE SET pipeline_stage=excluded.pipeline_stage, "
        "updated_at=excluded.updated_at",
        (args.task_id, args.stage, now_iso()),
    )
    conn.commit()
    conn.close()
    print(json.dumps({"task_id": args.task_id, "pipeline_stage": args.stage}))


def cmd_export(args):
    conn = connect(args.db)
    cur = conn.execute("SELECT * FROM tasks ORDER BY task_id")
    columns = [c[0] for c in cur.description]
    rows = [row_to_dict(r, columns) for r in cur.fetchall()]
    conn.close()
    print(json.dumps(rows, indent=2))


def cmd_migrate_json(args):
    with open(args.json_path) as f:
        store = json.load(f)
    tasks = store["tasks"] if isinstance(store, dict) else store
    for t in tasks:
        t.setdefault("pipeline_stage", "estimated")

    conn = connect(args.db)
    # validate=False: the old JSON store already validated these on write.
    # Some historical records may also predate a field being added since.
    # The monotonic-stage guard still runs regardless of validate.
    # An accidental re-run against a non-empty DB therefore still aborts loudly.
    upserted, errors = upsert_records(conn, tasks, validate=False)
    if errors:
        conn.rollback()
        conn.close()
        for e in errors:
            print(f"ERROR: {e}", file=sys.stderr)
        sys.exit(1)
    conn.commit()
    conn.close()
    print(json.dumps({"db": args.db, "migrated": upserted}))


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--db", default=DEFAULT_DB)
    sub = p.add_subparsers(dest="cmd", required=True)

    sub.add_parser("init", help="Create the DB/table if not present").set_defaults(func=cmd_init)

    up = sub.add_parser("upsert", help="Upsert one or more task records (JSON object/array on stdin)")
    up.set_defaults(func=cmd_upsert)

    g = sub.add_parser("get", help="Fetch one or more tasks by id")
    g.add_argument("task_ids", type=int, nargs="+")
    g.set_defaults(func=cmd_get)

    ls = sub.add_parser("list", help="List tasks, optionally filtered")
    ls.add_argument("--stage", choices=sorted(STAGES))
    ls.add_argument("--difficulty", choices=sorted(DIFFICULTIES))
    ls.add_argument("--readiness", choices=sorted(READINESS))
    ls.set_defaults(func=cmd_list)

    ss = sub.add_parser("set-stage", help="Update just the pipeline_stage column")
    ss.add_argument("task_id", type=int)
    ss.add_argument("stage")
    ss.add_argument("--force", action="store_true", help="Allow moving pipeline_stage backward")
    ss.set_defaults(func=cmd_set_stage)

    ex = sub.add_parser("export", help="Dump the whole table as a JSON array")
    ex.set_defaults(func=cmd_export)

    mj = sub.add_parser("migrate-json", help="One-time import from the old task_estimates.json shape")
    mj.add_argument("json_path")
    mj.set_defaults(func=cmd_migrate_json)

    args = p.parse_args()
    args.func(args)


if __name__ == "__main__":
    main()
