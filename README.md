# todos

## 1. What it is

A todo pane beside the Claude Code chat for Odoo R&D work: what others wait on first, then work in progress.
It comes with the kit its prompts use: refresh scripts, review pages, push checks, hand-over workflow, test databases and demo videos.

## 2. Needs

- Claude Code 2.1.334 or newer.
- Python 3.10 or newer, git, and the GitHub CLI (`gh`).
- PostgreSQL client tools, `flock`, `ss` and `bc` for the test databases.
- node 22 or newer, Google Chrome or Chromium, and ffmpeg for the demo videos.
- agent-browser, for `odoo-browser`: `npm install --prefix ~/.local/share/agent-browser agent-browser`.
- The Odoo repos side by side in one folder: `odoo`, `enterprise`, and `upgrade` when you have access.

## 3. Install

The repository is private.
You need read access to it on GitHub, and a git credential on this machine: an SSH key, or `gh auth login` then `gh auth setup-git`.
The install never asks for a password or a token.

In Claude Code:

```
/plugin install todos --marketplace <owner>/todos-pane
```

`<owner>` is the GitHub account in the URL you were given.
Answer `y` to add the marketplace, press Enter for the user scope, then fill in the three settings it asks (section 4).

From a shell, with the three settings on the line:

```
claude plugin install todos --marketplace <owner>/todos-pane --config login=jdoe --config reposDir=~/src --config project=<project id>
```

Then start a new Claude Code session before anything else.
That first start links the kit to `~/.local/share/todos-pane/kit` and writes the copy of the settings the scripts read (section 4).
Before that first start the kit link does not exist, and a script of the kit run by hand reads only the default settings.

## 4. Settings

The install asks for three settings, and `/config` changes them any time:

| Setting | Default | What it does |
|---|---|---|
| Odoo login (`login`) | empty | Your short Odoo login, such as `jdoe`. The header shows it, and scratch databases start with it. |
| Odoo repos folder (`reposDir`) | `~/src` | The folder that holds odoo, enterprise and upgrade. |
| odoo.com project id (`project`) | `0` | The project whose approved tasks nobody took yet show under the todos. `0` turns that list off. |

Every other setting has a default, and you change it in `~/.config/todos-pane/settings.json`, a JSON file you write yourself:

| Key | Default | What it does |
|---|---|---|
| `notesDir` | `<repos>/notes` | The todo list, the task notes and the drafts. |
| `stateDir` | `<notes>/state` | Locks, logs and stamps of the database tools. |
| `mixes` | Opus only, Opus lead with mixed helpers, Sonnet only | The models a hand-over can run on: `label \| line for the brief`, or `label \| line \| note`. At most 9. |
| `transcriptDirs` | none | Extra folders to read workflow records from. |
| `ports` | `8781-8789` | The ports agents use for test and demo servers. |
| `opener` | `xdg-open` | Opens a video, a picture or a folder. |
| `editor` | the opener | Opens a draft for editing. |
| `guard` | `true` | Adds the workspace rules to the system prompt and blocks any command of Claude's that pushes or posts. |
| `venv` | `<repos>/odoo-venv` when it exists | The virtualenv for `odoo-bin`. |
| `pythonPath` | empty | A folder put on `PYTHONPATH` for test runs. |
| `showNewbieTasks` | `false` | Also lists the newbie-tagged tasks nobody took yet. |
| `skillLine` | `true` | Ends every prompt of the pane with "Follow the todos:pane skill.". |
| `handoverWorkflow` | `true` | Names the `todos:handover` workflow in the brief of a hand-over. |
| `names` | none | Your own name for a script or skill the prompts name, such as `{"todos:estimate-task": "my-estimate-skill"}`. |

`names` takes these keys: `tools/todos_refresh.py`, `tools/todos_merge.py`, `tools/candidates_refresh.py`, `tools/review/review.py`, `docs/review_schema.md`, `skills/odoo-com-tasks/driver.py`, `todos:estimate-task` and `shared browser`.
`login`, `reposDir` and `project` may go in the file too.
A value set in `/config` wins over the file, unless it is the default.
For example:

```json
{
  "notesDir": "~/work/notes",
  "mixes": ["Small | small: the lead and every helper run on Sonnet."],
  "editor": "gedit"
}
```

The pane reads the file at each session start, and a toast names any key it does not know and any value of the wrong kind.
It then copies the settings the scripts need to `~/.config/todos-pane/config.json`, and every script of the kit reads that copy.
Never edit that copy: edit `settings.json` or `/config`, then start a new session.

In a terminal that draws pictures, the list starts with the Odoo logo and your login, which the first session start draws with node 22 and headless Chrome into `~/.config/todos-pane/logo-<login>.png` (without them, your login shows as text).
Delete that file to have the next start draw it again, or put a PNG of your own there.
`assets/odoo_logo.svg` is Odoo's own logo, copied from `odoo/addons/web/static/img` of the odoo repository.

## 5. Connections

Open the pane with `/todos`, then press `c`.
Each row says ok, missing or failed, where it found the thing, and one command or step that fixes it:

- odoo.com: the API key file `~/.config/odoo-tasks/credentials.json` (mode 600), or the `ODOO_URL`, `ODOO_DB`, `ODOO_LOGIN` and `ODOO_API_KEY` variables; the row names the one whose key the scripts use.
  The key is no plugin setting, since the scripts that call odoo.com cannot read what Claude Code keeps for a plugin; a file only you can read holds it instead.
  Make a key at https://www.odoo.com/my/security (New API Key), then store it from a shell:
  `python3 ~/.local/share/todos-pane/kit/skills/odoo-com-tasks/refresh_api_key.py --set - --login <your odoo.com email>`, and paste the key at its prompt.
  Never paste the key in the chat.
- GitHub: `gh` signed in (`gh auth login`, then `gh auth setup-git`).
- odoo, enterprise and upgrade: each checkout in the repos folder and the remote its branches are pushed to.
  odoo and enterprise push to a `dev` remote on the `odoo-dev` forks, for Odoo staff with access to those forks; upgrade pushes to `odoo/upgrade` itself, and is optional.
- Chrome or Chromium, ffmpeg and agent-browser, which a plain Linux lacks: where each is found, with the version of Chrome and ffmpeg.

The check at each start makes no network call.
`t` in the view also calls odoo.com and GitHub and starts Chrome headless.

## 6. First refresh

Press `r` in the pane.
Claude runs the refresh, and the notes folder and `todos.json` appear.
The "possibly to do" list needs the project id; `e` then estimates every task in it.

## 7. Daily use

- `j`/`k` move, Enter shows the details, `m` opens the review page, `x` shows the choices, `u` undoes, `r` refreshes, `e` estimates, `c` shows the connections.
- The choices of `x`: `1` done, `2` hand it over to Claude in the background, `3` not needed, `4` what is this, `5` message Claude about it.
- A run line in a review page is meant for you: type `!` in the chat, then paste the line.
- Without the pane, `SWEEP_OUT=<folder> python3 ~/.local/share/todos-pane/kit/tools/waiting_sweep/tasks.py` lists your open odoo.com tasks, and `prs.py [<GitHub login>]` next to it lists the open pull requests that involve you; both write their JSON into `SWEEP_OUT`.
- To go from the pane back to the chat with `ctrl+x tab`, add this to `~/.claude/keybindings.json`:

```json
{ "bindings": [{ "context": "Pane", "bindings": { "ctrl+x tab": "abovePrompt:leave" } }] }
```

## 8. Hand-overs and the kit

The kit sits at `~/.local/share/todos-pane/kit`, a link the pane keeps pointing at the installed plugin.
Its docs folder holds the long form of each part.

- **Hand-over** (`x` then `2`, then a model mix): Claude runs the `todos:handover` workflow on that one task.
  A scout reads the live task first and stops when nothing is left; then a lead does the work, a review reads it as the likely reviewer would, one fix round at most, the tests and a demo video, and a hand-over that writes the review page.
  Nothing is committed, pushed or posted: you get a check script, a send script and drafts.
  Without the Workflow tool, Claude runs the same steps as plain background agents through `tools/handover_step.mjs`.
  `docs/HANDOVER.md` has the args, the defaults (Opus for the lead, the review, the fix and the hand-over; Sonnet for the rest) and what it returns.
- **Review pages** (`m`): one `review.json` per task in the notes folder, with the decisions to take, the proof, the drafts and the next steps (`docs/review_schema.md`).
  A push step is offered only after a practice run of its check script, with a Before and an After picture of the change and short commit and PR texts.
- **Test databases**: `tools/db/test_db.sh` copies a ready-made database of the branch in seconds instead of a ten-minute install, and builds the template on first use (`docs/db.md`).
  Scratch databases start with your login, and `scratch-clean db` drops them with their filestore; `scratch-clean dir` deletes scratch folders under `/tmp/claude-<uid>`.
  The kit's commands (`scratch-clean`, `odoo-browser`, `odoo-browser-login`) are on the PATH of Claude Code only: type them after `!` in the chat, or run them from a shell as `~/.local/share/todos-pane/kit/bin/<command>`.
  When a command of the same name is already on your PATH, the kit's copy hands over to it.
- **Demo videos**: `tools/video/` films the change before and after in headless Chrome, with captions whose numbers are checked on the screen (`docs/video.md`).
- **Browser**: `odoo-browser` runs agent-browser against a headless Chrome with a profile of its own, for pages such as runbot.
  Run `! odoo-browser-login` yourself once to sign in to runbot and Google in a normal window; Claude never runs it.
- **Rules**: `docs/house_rules.md` lists the rules the prompts lean on: nothing goes out without you, scratch names, the branch table, the commit message shape.
- **Odoo's own skills**: the review step uses `odoo-review`, and `odoo-security` for sudo, SQL or routes, when they are installed; without them it does their part by hand and says so.
  The plugin brings `todos:run-odoo-enterprise` (run, test and screenshot Odoo), `todos:odoo-com-tasks` and `todos:estimate-task`.

## 9. Safety

- Claude never pushes, posts, comments or writes to odoo.com: such steps stay drafts, and you send them.
- With the `guard` setting on, a hook blocks any command of Claude's that pushes or posts, and the system prompt carries the workspace rules.
- A send script only runs when you run it.
  Claude may run it with `DRY=1` in front, and only when the script itself checks `DRY`.

## 10. Update

```
claude plugin update todos@todos-pane
```

Then quit and start again every Claude Code session, so each one loads the new version.

## 11. Uninstall

```
claude plugin uninstall todos@todos-pane
claude plugin marketplace remove todos-pane
```

Your notes folder, `~/.config/todos-pane` (the settings), `~/.local/share/todos-pane` (the kit link and the browser profile with your runbot and Google sign-ins) and the key file `~/.config/odoo-tasks/credentials.json` stay.
To delete all but the notes folder:

```
rm -rf ~/.config/todos-pane ~/.local/share/todos-pane ~/.config/odoo-tasks/credentials.json
```

## 12. Working on the kit

```
bash tests/run_all.sh /tmp/todos-tests
```

It runs every suite with a scratch HOME under the folder you give, and prints one line per suite.
The last two run the hand-over workflow on stub agents (`tests/js/check_workflow.mjs`), and the kit as a new machine meets it, with no settings, key or GitHub sign-in (`tests/sim_colleague.sh`).
