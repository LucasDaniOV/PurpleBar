---
name: run-odoo-enterprise
description: Run, launch, start, screenshot, or drive the Odoo Enterprise server from the Odoo repos folder — boot odoo-bin with Community core, log into the web client, click through views, take screenshots, call model methods over JSON-RPC, probe the registry with odoo-bin shell, and run Python tests with --test-tags. Use when asked to run the app, see a change working in the real UI, screenshot a view, or verify behaviour by running rather than reading.
---

# Run Odoo Enterprise

`enterprise/` is **not** a standalone app: it is ~835 addon modules that only run when
loaded alongside the Odoo **Community** checkout (`odoo/odoo-bin`). Running it
means booting a Postgres-backed Odoo server with `--addons-path` pointing at both
checkouts, then driving it.

All paths below are relative to the **repos folder** of the todos settings
(`python3 -I -B "$TODOS_KIT/tools/todos_config.py" get reposDir`, holding `odoo/` and
`enterprise/` as siblings — not either repo itself). `$TODOS_KIT` is the kit
folder; when it is unset, use `${XDG_DATA_HOME:-$HOME/.local/share}/todos-pane/kit`.
The driver is at `$TODOS_KIT/skills/run-odoo-enterprise/driver.mjs` — zero
dependencies, no `npm install`, no `package.json`. It talks to the server two ways:

| Surface | What it uses | Use it for |
|---|---|---|
| **JSON-RPC** (`rpc`) | node's global `fetch` | models, computes, onchanges — the layer most PRs here touch |
| **CDP** (`shot`, `repl`) | `google-chrome --headless=new` over node's global `WebSocket` | views, Owl widgets, screenshots |

For pure-Python probing that never goes near HTTP, use `odoo-bin shell` (below).

## Prerequisites

Check them once; the Connections view of the todos pane (`c`) checks them too:

```bash
psql --version            # PostgreSQL, local socket auth as your own user
google-chrome --version   # or chromium (set CHROME_BIN) — used headless, no display needed
node --version            # needs >=22 for global fetch + WebSocket
python3 --version         # with Odoo's deps importable: the virtualenv of the settings (venv)
```

There is **no build step**. Python needs no compilation; JS/SCSS asset bundles are
compiled by the running server on first page load (~5s, then cached in the DB).

## The two checkouts must be in sync

`odoo-bin` comes from the Community repo at `odoo/` (sibling of `enterprise/` under
the repos folder). If you're working from a task worktree `<worktrees>/task-<id>/enterprise/`
(the worktrees folder of the settings), use its sibling `<worktrees>/task-<id>/odoo/` as `CORE`
when it exists, else the main `odoo/`.
The worktree itself is `ENT`, so adjust `CORE`/`ENT` below accordingly.

**Check this first — a stale Community checkout breaks the Enterprise web client
in a way that looks like a bug in your code.** See Gotchas.

```bash
git -C odoo log -1 --format='%h %ad' --date=short
git -C enterprise log -1 --format='%h %ad' --date=short
```

Blast radius when they are out of sync (measured, not guessed): the server still
boots, JSON-RPC still works, `odoo-bin shell` still works, and Python tests still
pass — **only the web-client UI fails to mount**. So if you only need to verify
model behaviour, a skew won't stop you; if you need a screenshot, fix it first.
`driver.mjs smoke` detects this case and prints the fix.

## Run (agent path)

### 1. Start the server

Pick a port nobody else is on, such as one of the ports of the settings (8069 is
the default the human path uses; the commands below use **8169** so they never
collide with a server the user is running). Keep the PID — see the `pkill` trap in
Gotchas.

```bash
CORE=odoo ENT=enterprise
nohup $CORE/odoo-bin -d <database> --addons-path=$CORE/addons,$ENT \
  -p 8169 --gevent-port 8172 --max-cron-threads=0 \
  > /tmp/odoo.log 2>&1 &
echo $! > /tmp/odoo.pid
sleep 25 && curl -s -o /dev/null -w '%{http_code}\n' http://127.0.0.1:8169/web/login   # -> 200
```

Boot on an existing DB is ~15s ("Registry loaded in 0.8s" in the log, plus import
time). `--max-cron-threads=0` stops background cron jobs from mutating data under you.

### 2. Smoke it

One command proves the whole stack: RPC works, Enterprise addons are really
loaded, the web client mounts, and a screenshot lands on disk.

```bash
RUN_ODOO_DB=<database> node "$TODOS_KIT/skills/run-odoo-enterprise/driver.mjs" smoke /tmp/smoke.png
```

Verified output shape:

```json
{
  "ok": true,
  "server_version": "19.5a1+e",
  "enterprise_addons_loaded": true,
  "installed_modules": 35,
  "page_title": "Settings",
  "screenshot": "/tmp/smoke.png",
  "pageErrors": []
}
```

`"+e"` on the version is proof Enterprise addons are actually **installed** on
this DB — **not** just present on `--addons-path`. Verified: booting with
`enterprise` on the addons-path against a DB where `web_enterprise` had never
been `-i`'d gave `"server_version": "19.5a1"` and `"enterprise_addons_loaded":
false`; running `-i web_enterprise` once and rebooting flipped it to `"+e"` /
`true` with the navbar switching to the dark Enterprise theme. Being on the
path only makes the module *installable* — `web_enterprise` is `auto_install`
on `web`, but that auto-install only fires during an actual `-i`/`-u` pass, not
a plain boot. If you need Enterprise confirmed loaded, `-i` something enterprise
first (`web_enterprise`, or whatever module you're actually testing).
**`pageErrors` must be `[]`**; it collects console errors, thrown exceptions
and Owl crashes, and a broken view still screenshots as a plausible-looking
page.

### 3. Screenshot a view

Every driver command needs `RUN_ODOO_DB=<database>` in front, or exported once (see
the env vars below). By action XML id (what you want after editing a view), or by raw URL:

```bash
node "$TODOS_KIT/skills/run-odoo-enterprise/driver.mjs" shot /tmp/payruns.png hr_payroll.action_hr_payslip_run
node "$TODOS_KIT/skills/run-odoo-enterprise/driver.mjs" shot /tmp/x.png http://127.0.0.1:8169/odoo/settings
```

**Then actually open the PNG.** A crashed Owl component renders as an empty
`<body class="o_web_client">` — 15 bytes of HTML that still produces a screenshot.

### 4. Call a model method (no browser)

```bash
node "$TODOS_KIT/skills/run-odoo-enterprise/driver.mjs" rpc hr.payslip search_count '[[]]'
node "$TODOS_KIT/skills/run-odoo-enterprise/driver.mjs" rpc ir.module.module search_read \
  '[[["state","=","installed"]],["name"]]' '{"limit":5}'
```

### 5. Drive the UI (REPL)

Line-oriented over stdin — pipe a script, or run it under tmux and `send-keys`.
Commands run strictly in order, so piping the whole flow at once works:

```
goto <action-xmlid|url>       click <selector>          clicktext <selector>|<text>
type <selector>|<text>        waitfor <js-expression>   eval <js-expression>
shot <path>                   rpc <model> <method> <argsJson> [kwargsJson]
errors                        quit
```

This exact flow was run and produced the screenshot below — it opens the Payroll
pay-run view, clicks **New**, opens the date picker and picks the 15th, and
verifies the field actually changed:

```bash
printf 'goto hr_payroll.action_hr_payslip_run
click .o-kanban-button-new
waitfor document.querySelector(".o_form_view")
eval document.querySelector("#date_start_0").innerText
click #date_start_0
waitfor document.querySelector(".o_datetime_picker")
clicktext .o_datetime_picker .o_date_item_cell|15
eval document.querySelector("#date_start_0").innerText
shot /tmp/form.png
errors
quit
' | node "$TODOS_KIT/skills/run-odoo-enterprise/driver.mjs" repl
```

Output: `OK "Jul 1"` … `OK "Jul 15"` … `OK []` — the dialog renders "Period Jul 15 → Jul 31".

Env vars: `RUN_ODOO_DB` (needed: the database to drive), `RUN_ODOO_URL` (default
`http://127.0.0.1:8169`), `RUN_ODOO_LOGIN`/`RUN_ODOO_PASSWORD` (default `admin`/`admin`),
`CDP_PORT` (default 9222), `CHROME_BIN`. The driver never reads `ODOO_URL`, `ODOO_DB` or
`ODOO_LOGIN`: those name the odoo.com account of the `todos:odoo-com-tasks` skill.

### 6. Stop

```bash
kill "$(cat /tmp/odoo.pid)"
```

## Direct invocation — `odoo-bin shell`

The fastest way to prove a claim about model behaviour. No HTTP, no browser; runs
against a live DB. Feed it a script on stdin and **end with `env.cr.rollback()`**
if it writes:

```bash
cat > /tmp/probe.py <<'EOF'
Payslip = env['hr.payslip']
print("PROBE count:", Payslip.search_count([]))
print("PROBE BE structures:", env['hr.payroll.structure'].search_count([('country_id.code','=','BE')]))
env.cr.rollback()
EOF
$CORE/odoo-bin shell -d <database> --addons-path=$CORE/addons,$ENT \
  --no-http --log-level=warn < /tmp/probe.py
```

Verified output: `PROBE count: 0`, `PROBE BE structures: 10`. Prefix your prints
with a marker like `PROBE` and grep for it — Odoo's own logging is noisy.

## Databases

Reuse an existing DB when you can; a fresh one costs minutes.

```bash
psql -lqt | cut -d'|' -f1        # what's already here
```

Creating one from scratch (verified; `web_enterprise` + `hr_payroll` took ~4 min):

```bash
$CORE/odoo-bin -d <newdb> --addons-path=$CORE/addons,$ENT --no-http \
  --max-cron-threads=0 -i web_enterprise,hr_payroll --stop-after-init
```

Odoo creates the database itself — no `createdb` needed. Add `--with-demo` for demo
data. Login is `admin` / `admin`.

**Do not point these commands at the user's working database** (the one they use
day to day) — `-u`/`-i` rewrite its data records. Use a scratch DB, named
`<prefix><task>_<purpose>` with the scratch database prefix of the settings.

## Test

Tests are selected by `--test-tags`, and **only run for modules being installed or
updated**: fresh DB → `-i`, DB where the module's already installed → `-u`. They are
not interchangeable — `-i` on an already-installed module is a silent no-op:
`--test-tags` matches nothing, no error, just `0 failed, 0 error(s) of 0 tests`.
Verified: same DB, same `--test-tags`, `-i <module>` gave `of 0 tests`; switching to
`-u <module>` on that same DB brought it back to `of 1 tests`. Read `of 0 tests` as
"already installed," not "tag didn't match."

```bash
$CORE/odoo-bin -d <scratchdb> --addons-path=$CORE/addons,$ENT --no-http \
  --max-cron-threads=0 -u <module> --stop-after-init \
  --test-tags '/<module>:<TestClass>.<test_method>'
```

Verified run (fresh DB, ~1 min including the install):

```bash
$CORE/odoo-bin -d <prefix><task>_demo --addons-path=$CORE/addons,$ENT --no-http \
  --max-cron-threads=0 -i l10n_be_hr_payroll --stop-after-init \
  --test-tags '/l10n_be_hr_payroll:TestWhitelistFromTemplate'
# -> 1 post-tests in 0.35s, 318 queries
# -> 0 failed, 0 error(s) of 1 tests when loading database '<prefix><task>_demo'
```

Selectors: `/module` (whole module), `:TestClass`, `.test_method`, `-tag` to exclude.
Most Enterprise tests are `@tagged('post_install', '-at_install')`.

Do **not** add `--log-level=warn` when running tests — result lines are logged at
INFO and you would see nothing at all.

### Iterating on a failing test (fix, re-run, fix, re-run)

When editing code and re-running the same test repeatedly, don't try to reuse one DB
with `-u` between edits — the `-i`-vs-`-u` gotcha above means it's easy to silently
get `of 0 tests` after a typo. Simpler and just as fast: drop and recreate a scratch
DB every iteration, `-i` fresh each time.

```bash
scratch-clean db <scratchdb>
CORE=odoo ENT=enterprise
$CORE/odoo-bin -d <scratchdb> --addons-path=$CORE/addons,$ENT --no-http \
  --max-cron-threads=0 -i <module> --stop-after-init \
  --test-tags '/<module>:<TestClass>' 2>&1 | tail -40
```

Reuse the same `<scratchdb>` name across iterations (the leading `scratch-clean db`
drops it with its filestore, and does nothing when it is not there) rather than
inventing a new name per attempt — same effect,
one less thing to track. `tail -40` (not a separate `grep`+log-file round trip) is
usually enough to see the failure and the `X failed, Y error(s)` line in one shot.

When `ruff` is not on PATH, `python3 -m py_compile <file>` checks the syntax.

## Gotchas

- **Stale Community checkout ⇒ blank Enterprise web client.** Enterprise master's
  `EnterpriseNavBar` uses `signal.ref()`; older Community `NavBar` still uses
  `useRef` and doesn't define `menuApps` at all. The page then renders as
  `<body class="o_web_client">` with **empty text** and the console shows
  `OwlError: Ref is undefined or null … at EnterpriseNavBar`. Nothing is wrong
  with your code — the Community checkout is behind. Fix: `git -C odoo pull`.
  The driver surfaces this as `waitFor timed out … page state: {"text":""}` plus
  the OwlError in `errors`.
- **`-u <one-module>` against a DB built on a different core version fails on
  xpath.** Updating one module leaves *other* modules' parent views at their old
  definition, so an Enterprise xpath can't find its anchor —
  `Element '<xpath expr="//label[@for='name']">' cannot be located in parent view`
  while loading `l10n_be_hr_payroll/views/hr_leave_views.xml`. It is a stale-DB
  problem, not a code bug: the same modules install cleanly into a **fresh** DB.
  Fix: use a fresh DB, or `-u all` once after changing core versions.
- **`pkill -f odoo-bin` kills your own shell.** The pattern matches the `bash -c`
  process running it (its command line contains the string), so the whole tool
  call dies with exit 144. Use a PID file, or the bracket trick: `pkill -f "[o]doo-bin"`.
- **An anonymous RPC call already sets a `session_id` cookie.** "I have a cookie"
  does not mean "I am logged in" — calling e.g. `/web/webclient/version_info`
  first and then assuming a session gets you
  `SessionExpiredException: user is not connected`. The driver tracks auth with a
  separate flag.
- **`search_read` with `limit: 0` returns zero records**, not "no limit". Omit the
  kwarg entirely.
- **Date fields are `<button>`s, not `<input>`s** (19.5). `.o_field_widget[name=date_start] input`
  matches nothing; the element is `button#date_start_0`, and you change it by
  clicking it and then clicking a day in `.o_datetime_picker .o_date_item_cell`.
  That is why the driver has `clicktext`.
- **The New button's class depends on the view type**: `.o-kanban-button-new` in
  kanban, `.o_list_button_add` in list. Check which view the action opens.
- **Selectors contain spaces**, so the REPL's `type` and `clicktext` split on a
  literal `|`: `type <selector>|<text>`.
- **`/json/new` needs `PUT`** on modern Chrome; a GET returns 405.
- The web client is fully async: after `goto`, poll with `waitfor` rather than
  assuming the view is mounted. The driver's `waitFor` dumps the page's URL,
  title, body class and text on timeout, which is what tells you which failure
  you are looking at.

## Troubleshooting

| Symptom | Cause / fix |
|---|---|
| `waitFor timed out … page state: {"text":""}` + `OwlError: Ref is undefined or null` | Community checkout older than Enterprise. `git -C odoo pull`. |
| `smoke` says `"enterprise_addons_loaded": false` despite `enterprise` on `--addons-path` | Being on the path doesn't install it. `-i web_enterprise` (or your target module) once, then reboot. |
| `SessionExpiredException: user is not connected` | Authenticate before `call_kw`; a cookie alone is not a session. |
| `ParseError … cannot be located in parent view` on `-u` | Stale DB vs. core version. Fresh DB, or `-u all`. |
| Tool call dies, exit 144, no output | Your `pkill -f` matched itself. Use `[o]doo-bin`. |
| Test command prints no results | You passed `--log-level=warn`; results are INFO. |
| `of 0 tests`, no error | Used `-i` on a module already installed on that DB — silent no-op. Use `-u` instead. |
| `chrome devtools endpoint never came up` | Another Chrome holds `CDP_PORT`. Set `CDP_PORT=9223`. |
| Screenshot is a dark empty page | Read `pageErrors` — an Owl crash still screenshots. |

## Run (human path)

```bash
odoo/odoo-bin -d <database> --addons-path=odoo/addons,enterprise --with-demo
```

Serves on <http://localhost:8069>, log in as `admin`/`admin`, Ctrl-C to stop. This
is for the person at their own desktop; an agent never opens a browser window and
uses the driver instead.
