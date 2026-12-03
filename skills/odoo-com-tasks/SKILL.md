---
name: odoo-com-tasks
description: Raw fetch of odoo.com project-management tasks and their chatter via XML-RPC (e.g. https://www.odoo.com/odoo/project/<project_id>/tasks/<task_id>) - a single task by id, or a filtered queue (not closed, state approved, no assignees, priority medium/high/urgent, created in the last N months). Use when asked to fetch or list tasks from an odoo.com project link, or to find unassigned approved tasks needing pickup.
---

# odoo.com project tasks

`odoo.com`'s own project-management instance is a regular Odoo database reachable
over standard XML-RPC (`/xmlrpc/2/common`, `/xmlrpc/2/object`) — same API as any
Odoo instance. `driver.py` in this skill directory wraps that, stdlib only
(`xmlrpc.client`), no install step.

A URL like `https://www.odoo.com/odoo/project/<project_id>/tasks/<task_id>` maps to
`project.task` record id `<task_id>` in project id `<project_id>`.
The todos settings hold the project id the queue uses by default (`project`, set in `/config`).

## Credentials — one-time setup

Never paste an API key into the chat.
The simplest setup is `python3 "$TODOS_KIT/skills/odoo-com-tasks/refresh_api_key.py" --set - --login <your odoo.com email>`.
It asks for the key without echo, checks it, and writes the file below with mode 600.
Two ways to supply credentials, checked in this order (env wins):

1. Env vars: `ODOO_URL` (default `https://www.odoo.com`), `ODOO_DB`, `ODOO_LOGIN`, `ODOO_API_KEY`
2. JSON file at `~/.config/odoo-tasks/credentials.json`:
   ```json
   {"db": "odoo", "login": "you@example.com", "api_key": "..."}
   ```
   Create it with `chmod 600`. It lives outside every git repo in this workspace
   — never put it in a plugin folder or any repo checkout.

Get an API key from the odoo.com account: **Settings → My Profile → Account
Security → New API Key**. The `db` name is usually `odoo` for the main
odoo.com project instance but confirm if auth fails — it's visible in the
backend URL or via `?db=` after logging in through a browser.

Verify setup:
```bash
python3 "$TODOS_KIT/skills/odoo-com-tasks/driver.py" whoami
```

## Fetch a single task

```bash
python3 "$TODOS_KIT/skills/odoo-com-tasks/driver.py" get <task_id>
```
Multiple ids in one call: `get <task_id> <other_task_id>`. Narrow fields with
`--fields name,state,priority,user_ids`.

`get`'s field list does *not* include the chatter/comment log — see below.

## Chatter / comment log

The task description is often not the whole spec — discussion, clarifying
answers, and links frequently live in the chatter thread instead. `get`
never fetches it; use `log` explicitly:

```bash
python3 "$TODOS_KIT/skills/odoo-com-tasks/driver.py" log <task_id>
```

Multiple ids in one call, same as `get`. Reads `mail.message` for the
task's `message_ids`, sorted oldest-first, one array per task id. Defaults
to `message_type` `comment`/`notification` only — stage/state/assignee
tracking noise is filtered out. Pass `--include-tracking` to see that too
(useful for reconstructing a task's history, e.g. who assigned/unassigned
themselves and when). Narrow fields with `--fields date,author_id,body`.

Always check `log` before estimating a task's clarity or open questions —
a question you'd otherwise ask the PO may already be asked (and answered,
or left hanging) in the thread.

## The filtered queue (this project's specific ask)

The recurring query is: **not closed, state = Approved, no assignees, priority
in Medium/High/Urgent, created in the last 3 months, not tagged as a newbie
task** — i.e. approved work that's ready to go but nobody's picked up yet, and
not earmarked for someone new to the codebase.

```bash
python3 "$TODOS_KIT/skills/odoo-com-tasks/driver.py" queue
```

Defaults already match that spec (the project of the todos settings, state label "approved",
priority labels "medium,high,urgent", unassigned only, last 3 months, closed
states excluded, tags containing newbie/newbies/noobie/noobies excluded).
Every part is overridable:

```bash
# different project, different window, keep assigned tasks too
python3 "$TODOS_KIT/skills/odoo-com-tasks/driver.py" queue \
  --project-id <project_id> --months 6 --allow-assigned --order "priority desc, create_date desc"

# include newbie-tagged tasks too
python3 "$TODOS_KIT/skills/odoo-com-tasks/driver.py" queue --exclude-tags ''
```

`--show-domain` prints the resolved Odoo domain to stderr — use it to sanity
check what actually got queried.

### Why state/priority are matched by *label*, not hardcoded codes

`project.task.state` and `project.task.priority` are Odoo `selection` fields
whose underlying string codes are internal and have shifted across Odoo
versions (e.g. state values look like `03_approved`, `1_done` in recent
versions, priority like `'0'..'3'`). The driver never hardcodes those codes.
`queue` calls `fields_get` at runtime and matches your label text
(`--state approved`, `--priority medium,high,urgent`) as a case-insensitive
substring against the live selection labels, so it keeps working across
whatever codes this specific database actually uses.

If a label match ever comes back empty, inspect the real options:
```bash
python3 "$TODOS_KIT/skills/odoo-com-tasks/driver.py" selection state
python3 "$TODOS_KIT/skills/odoo-com-tasks/driver.py" selection priority
```

## Read-only by construction

`Client.execute()` whitelists exactly `read`, `search_read`, `search`,
`search_count`, `fields_get` — any other method name (`write`, `create`,
`unlink`, ...) is refused before the RPC call is made. No command in this
driver ever mutates a record. This is enforced in code, not just convention —
worth knowing since the API key itself carries your full account permissions
(Odoo API keys aren't scope-limited), so the safety boundary here is this
script, not the key.

## Raw access / debugging

- `fields [--filter text]` — dump `project.task` `fields_get()`, optionally
  filtered by substring on field name. Use this to find a field before adding
  a new filter to `queue` or before hand-writing a `search` domain.
- `search '<json domain>'` — arbitrary domain, e.g.
  `search '[["project_id","=",<project_id>],["tag_ids.name","=","opw"]]'`

## Output

Every command prints JSON to stdout (`read`/`search_read` results, or
`fields_get`/`selection` dumps). Pipe through `jq` for shaping, e.g.:
```bash
python3 "$TODOS_KIT/skills/odoo-com-tasks/driver.py" queue \
  --fields id,name,priority,create_date \
  | jq -r '.[] | "\(.id)\t\(.priority)\t\(.name)"'
```
