---
name: estimate-task
description: Fetch odoo.com tasks, inspect the local odoo/enterprise repos read-only, estimate implementation size and difficulty, and upsert one row per task into the shared task_estimates.db SQLite store for later query and agent-routing use, which the todos pane reads. Use when asked to estimate, triage, size, or score odoo.com tasks, or to build/update the task store.
---

# estimate-task

Triage odoo.com tasks into a shared SQLite store. Read-only against Odoo
source: never edit, run, or test it. This is estimation from reading code,
not implementation.

This store (`task_estimates.db`, at `estimateStore` of `python3 "$TODOS_KIT/tools/todos_config.py" --json`) feeds the "possibly to do" part of the todos pane.
Each row tracks its stage in `pipeline_stage` (`fetched`→`estimated`→`planned`→`implemented`).
Send only the estimate columns in your `upsert` payload; the columns you leave out stay as they were.

`pipeline_stage` writes are monotonic — `task_db.py` rejects a write that
would move a row's stage backward unless the record sets
`"force_stage_regression": true`. This only matters if you're re-running
estimation on a task that's already moved further along; pass the override
only when that regression is actually intended (you've checked with `get`
first and mean to reset it), never as a default.

## Workflow

1. **Fetch tasks** with the `odoo-com-tasks` skill (its `driver.py`) — single
   task by id, or the filtered queue. Don't re-implement XML-RPC/credentials.
   Also fetch each task's chatter with `driver.py log <task_id>` — the
   description alone often isn't the whole spec; open questions may already
   be asked (and answered, or left hanging) in the comment thread. Let what
   you find there shape `po_questions`, `clarity_score`, and `confidence` —
   an unanswered question already on the task is a stronger signal than one
   you'd invent from the description alone.
2. **Inspect** the repos folder of the todos settings (`reposDir`: odoo/, enterprise/) with `grep -rn`/`Read` to find
   the likely modules, files, functions/classes/views/tests involved. Keep it
   proportional — this is triage, not a full implementation plan. No edits,
   no `odoo-bin`, no test runs.
3. **Estimate** per the rules below.
4. **Validate + upsert** via `task_db.py` (below). Each task is its own row
   upsert — send only the tasks you actually (re-)analyzed this run, not the
   whole table. Untouched rows are left exactly as they were; there's no
   full-file replace to accidentally drop them from, and no need to read the
   store first just to carry forward what you're not touching.

## Record shape (payload sent to `task_db.py upsert`)

```json
{
  "task_id": 12345,
  "task_url": "https://www.odoo.com/odoo/project/1/tasks/12345",
  "title": "Example task",
  "pipeline_stage": "estimated",
  "modules": ["account"],
  "likely_changed_files": ["odoo/addons/account/models/account_move.py"],
  "related_functions": ["account.move.action_post"],
  "change_estimate": {"code_lines": 10, "data_lines": 0, "test_lines": 40},
  "difficulty": "S",
  "clarity_score": 4,
  "po_questions": ["Should imported invoices also be covered?"],
  "po_verification_ease": 4,
  "agent_readiness": "needs-clarification",
  "required_expertise": ["backend-python", "accounting", "testing"],
  "risks": ["Accounting regression"],
  "confidence": "medium",
  "summary": "Likely a small posting validation with regression tests.",
  "analyzed_at": "2026-08-12T12:00:00Z"
}
```

Send an array of these (one per task analyzed this run) — `task_db.py`
upserts each independently.

`task_id` is an integer. `task_url` is built as
`<odoo-com-tasks base url>/odoo/project/<project_id>/tasks/<task_id>` (base
url and project id come from the `odoo-com-tasks` fetch, default base
`https://www.odoo.com`). Always set `pipeline_stage: "estimated"` — if the
task is already further along (check with `get` first if unsure), `task_db.py`
rejects the regression by default; only add `"force_stage_regression": true`
if you actually mean to reset it.

`modules`, `likely_changed_files`, `related_functions`, `po_questions`,
`required_expertise`, `risks` are all JSON arrays of strings — use `[]` when
there's nothing to list, never a semicolon-joined string.

### `change_estimate`

Three integer fields: `code_lines`, `data_lines`, `test_lines`. One
approximate integer per category, not a range. No false precision — prefer
`20`/`80`/`250` over `83`. Use `null` for any field with no reliable
estimate — never guess just to fill it in.

- `code_lines`: production Python/JS/TS/SCSS/controllers/models/handwritten
  migration code.
- `data_lines`: XML, CSV, manifests, templates, access files, other
  declarative config.
- `test_lines`: Python/JS tests, tours, test XML/data.

Count logical lines expected added/removed/modified; a replaced line counts
once. Exclude generated files and translations.

### Classification fields

- `difficulty`: `"XS"`/`"S"`/`"M"`/`"L"`/`"XL"` — not line-count alone; weigh
  architecture, affected modules, domain knowledge (accounting/payroll/l10n
  are high-impact — see repo `CLAUDE.md`), regression/security risk,
  migration impact, requirement uncertainty.
- `clarity_score` (1-5 int): 1 = vague, 5 = fully specified.
- `po_questions`: array — only questions whose answer could change scope,
  behavior, or implementation. `[]` if none.
- `po_verification_ease` (1-5 int): 1 = hard for PO to verify, 5 = easy.
- `agent_readiness`: `"ready"` (an implementation agent can start now) /
  `"needs-clarification"` (specific PO answers needed first) / `"human-first"`
  (needs prior human investigation, coordination, or high-impact judgment).
- `required_expertise`: array, e.g. `"backend-python"`, `"frontend-js"`,
  `"views-xml"`, `"accounting"`, `"payroll"`, `"localization"`, `"security"`,
  `"upgrade"`, `"testing"` (add others as fitting).
- `confidence`: `"low"`/`"medium"`/`"high"` — confidence in the estimate
  itself.
- `risks`: array of concrete technical/functional risks.
- `summary`: short string — predicted change + why the estimate lands where
  it does.
- `analyzed_at`: this task's own UTC ISO 8601 timestamp, e.g.
  `"2026-08-12T14:03:00Z"`.

Don't invent details the task doesn't state; surface gaps via
`po_questions`/`agent_readiness`/`confidence` instead. Informational file or
function lists are not claimed exhaustive.

## Writing records: `task_db.py`

Stdlib-only (`sqlite3`+`json`, no deps) helper in this skill dir.
Default DB: the `estimateStore` of the todos settings,
`<reposDir>/task_estimates.db`. Each task in the array is validated and
upserted as its own row/transaction — safe under concurrent writers (WAL
mode + busy timeout), which matters when several sessions write to the same store.

```bash
echo '[
  {
    "task_id": 1234567,
    "task_url": "https://www.odoo.com/odoo/project/<project_id>/tasks/1234567",
    "title": "...",
    "pipeline_stage": "estimated",
    "modules": ["account"],
    "likely_changed_files": [],
    "related_functions": [],
    "change_estimate": {"code_lines": null, "data_lines": null, "test_lines": null},
    "difficulty": "M",
    "clarity_score": 4,
    "po_questions": [],
    "po_verification_ease": 4,
    "agent_readiness": "ready",
    "required_expertise": [],
    "risks": [],
    "confidence": "medium",
    "summary": "...",
    "analyzed_at": "2026-08-12T14:03:00Z"
  }
]' | python3 "$TODOS_KIT/skills/estimate-task/task_db.py" upsert
```

It refuses to write (exits non-zero, prints every issue to stderr, rolls
back the whole batch) if an array field isn't a list of strings, an enum
field holds an out-of-set value, or `clarity_score`/`po_verification_ease`
is outside 1-5. Fix the task object and retry — never silently coerced.
Unlike the old JSON store, fields you omit simply aren't touched — there's
no "every key is required" rule here, since other pipeline stages write
different subsets of columns to the same row.

Other useful subcommands: `get <task_id>...`, `list [--stage] [--difficulty]
[--readiness]` (for finding e.g. every `ready`+unplanned task), `set-stage
<task_id> <stage>`, `export` (dump the whole table as JSON, for a quick
human look or a one-off spreadsheet).

## Final response format

Respond with only:
- the DB path
- number of tasks analyzed this run
- (optional) `task_db.py list` count if the user wants the store's current
  total
