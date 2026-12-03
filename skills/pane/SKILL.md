---
name: pane
description: "How to answer the todos pane: every prompt that starts with 'From the todos pane:' or 'About todo', the refresh, hand-overs, estimates, review pages, demo videos and push checks."
---

# The todos pane

The pane lists the person's open work beside the chat.
It writes prompts into the chat, and this skill says how to answer them.
Each section below matches one kind of prompt.

## 1. Where things are

- `$TODOS_KIT` is the stable path of the kit: the tools, the docs and the skills of this plugin.
  Where it is unset, such as in a shell outside Claude Code, the kit is `${XDG_DATA_HOME:-$HOME/.local/share}/todos-pane/kit`.
- `python3 -I -B "$TODOS_KIT/tools/todos_config.py" --json` prints every folder and value of the settings.
  Read paths there, never guess them.
- The person sets the login, the repos folder and the project in `/config`, and every other setting in `~/.config/todos-pane/settings.json`.
  A change there applies at the next session start.
- The notes folder (`notesDir`) holds:
  - `todos.json`, the list the pane draws;
  - `todos_next.json`, the copy a refresh edits;
  - `todos_archive.json`, the rows a refresh left out, with the date they left;
  - `todos_backups/`, the last 30 copies of `todos.json`;
  - `candidates.json`, the tasks nobody took yet, and `todos_task_tags.json`, the tags of every task a refresh read;
  - one `task-<id>/` folder per task, with its HANDOFF notes, drafts, `review.json`, scripts and videos.
- The odoo.com key lives in `~/.config/odoo-tasks/credentials.json` or the `ODOO_*` variables.
  Never print it, and never ask the person to paste it in the chat.
- Read odoo.com through the `todos:odoo-com-tasks` skill only.

## 2. A todo item

Each row of `todos.json` has:

- `id`, `rank`, `effort`, `tasks` (task numbers as strings), `name`, `prs`, `action`, and optional `details` and `links`;
- the flags `done`, `removed`, `delegated`, `run`, `ready`, `waiting`, `mvp`, `kept`, `review` and `decisions`.

Name an item by its task numbers and its name, such as `1234567 (Fix the payslip label)`.
Never name it by its place in the list, since the list moves.

## 3. Refresh (`r`)

Four steps and nothing else:

1. Run `python3 "$TODOS_KIT/tools/todos_refresh.py"`.
   It is one read-only pass over GitHub and odoo.com.
   It copies `todos.json` to `todos_next.json` and prints the news since the last refresh; `*` marks news.
2. Edit `todos_next.json` so that it holds the whole list.
   Keep every row, rewrite the rows with news, add new ones, and leave out only finished ones.
   The merge archives every row left out, and it refuses a file that leaves out 3 or more open rows.
3. Name each task or pull request you leave out on purpose in the file's `note`.
   The next refresh then keeps it quiet until it has news.
4. Run `python3 "$TODOS_KIT/tools/todos_merge.py" <notes>/todos_next.json`, then answer in a few lines: what changed and what needs the person.

A refresh is a quick pass over the digest: no browser, no code reading and no subagents.
When what a review step waits for has happened (tests green, pull request merged, the reviewer answered), close it with `python3 "$TODOS_KIT/tools/review/review.py" done <task> <step>`.
A row the pane took off while it waited comes back with `done: false`, and with `waiting: true` when it needs the person.

## 4. Ranking

- `rank` orders the list, and the pane draws open rows by rank.
- Rows whose task carries the MVP tag get `mvp` from the merge and come first.
- Then what another person waits on: a review comment, a tester's question, a forward-port that needs the developer.
- Then work in progress, smaller effort first.
- `action` says the next step in words, and never holds a command line.

Team rules such as review tags or what each stage means are the person's own.
They belong in the person's CLAUDE.md, not here.

## 5. The x choices

- `1` done, `3` not needed (`removed`) and `u` (undo) are the pane's own; nothing to do.
- `2` hand-over: see section 6.
- `4` wtf: answer in the chat in a few plain lines from the item and its notes: what it is, why it is on the list, what comes next.
  Change nothing.
- `5` message: the person's own words about that item; answer it as any message.

## 6. Hand-over (x then 2)

The prompt starts with "From the todos pane: do todo ... yourself in a background subagent".
The press of x then 2 is the person's explicit request for that one hand-over, which is the request the Workflow tool needs.
It never stands for any other item, and never for a later one.

1. Run the `todos:handover` workflow with these args (`$TODOS_KIT/docs/HANDOVER.md` lists them all):
   - `task`, `tag` (today as mmdd), `target` (the branch the task names, or the oldest supported stable for a fix, `master` for a feature), and `brief` (the prompt's lines);
   - `models` and `effort` from the prompt's Models line, and its note when it has one;
   - when known: `memory` (a task memory file), `voice` (a file that shows how the person writes replies), `prs`, `security`, `testRuns`, `leadSteps` (the lead's work steps) and `browserSteps` (the story the video films);
   - the fixed part, as printed by `python3 -I -B "$TODOS_KIT/tools/todos_config.py" handover-args`: `kit`, `notes`, `prefix`, `repos`, `worktrees`, `venv`, `pythonPath`, `leadPorts`, `testPorts`, `browserPorts`.
   When `todos_config.py --json` says `configMissing: true`, stop: the scratch database names would be wrong.
   Say that the settings were never written, and that starting Claude Code once with the plugin writes them.
2. Without the Workflow tool, run the same workflow one step at a time with `$TODOS_KIT/tools/handover_step.mjs`, as "Without the Workflow tool" in `HANDOVER.md` says:
   - write the args to `<notes>/task-<id>/handover_<tag>/args.json`;
   - run `node "$TODOS_KIT/tools/handover_step.mjs" <that folder>`, and start each agent it lists as a background agent with its model and the prompt "Read <prompt file> and do what it says.";
   - when an agent ended without writing its answer file, write its final answer there; when it died, write `null` to `answer_<role>.json`;
   - run the step again until it prints `"done": true`.
   The step runner keeps the workflow's order, prompts, models and conditions, so never write those prompts yourself.
   Do not assume nested subagents.
3. Put the task number in the description of every agent, so the pane can see who works on what.
4. Set `delegated: true` on the item when an agent or workflow starts, and set `run` to the output file of the workflow run.
   With the step runner, leave `run` unset: the agent-end hook drops `delegated` when the last agent of the task ends, so set it again at the start of each step.
5. When it ends, drop `delegated` and `run`.
   Set `done: true` only when nothing is left for the person; else rewrite `action` to what is left.

Nothing is sent, posted or pushed: such steps stay drafts for the person.

## 7. Flags and estimates

Flags:

- A `delegated` item with no agent running is stale: clear it.
- `done: true` only when nothing is left for the person.
- Never rewrite a `removed` item unless its task changed.

Estimates (`x` on a candidate, `e` for all of them):

1. One quick inline pass per task with the `todos:estimate-task` skill: minutes, no workflow, no extra agents.
2. Then run `python3 "$TODOS_KIT/tools/candidates_refresh.py" --local`.
3. Then one line per task: the size and why, whether an agent can do it alone, and any question for the product owner.

Without a project id in the settings there are no candidates, and the pane says where to set it.

## 8. Review pages and push checks

Every hand-over ends with `<notes>/task-<id>/review.json`, the pages the pane shows on `m`.
Read `$TODOS_KIT/docs/review_schema.md` whole before writing or changing one.

The page keys send their own prompts, and each prompt's lines say what to do:

- `g` on "Claude continues": "do the next step of task ..." or "continue task ... with my answers in its review".
- `g` on a run step that is not ready: "task ... is not ready to run: ...", which asks for a new practice run.
- `g` on an older review without steps: "task ... has an older review that lists no next steps".
- `g` on a review that a refresh brought back: "every step of task ... is done, but the todo list says it waits for me again", or "task ... waits for ..., but the todo list says it now waits for me" while a wait step is still open.
- `c` on any page: "change something in task ..., noted on the review page ...".
- On a row without a review: "write the review page for todo ... from the notes that exist".

Each of them is one small agent on that task, never a workflow, and never a rework of the task beyond what the step or the note asks.
A question typed on a page goes to the pane's own review agent, which answers on the page: nothing to do in the chat.

The tools, in `$TODOS_KIT/tools/review/`:

- `review.py new <task>` writes a skeleton; `review.py check <path>` prints every problem and warning; `review.py sync` marks the todo items.
- `review.py scan <check script>` reads a check script without running it: run the check script only when it says `ok`.
- `review.py practice <task> <step> --ok|--fail --output <log>` records the practice run; never write `practice` by hand.
- `review.py done`, `state` and `ready` mark and read steps; `push_lib.sh` is sourced by every send script.

The push checks, which `review.py` applies before a practice run counts and before a push goes out:

- The commit message and the PR body files hold at most 70 words each, and `proof.commit` and `proof.pr_body` hold the same texts.
- `proof.media` holds a "Before ..." item and an "After ..." item, and the After one is newer than the last change of the code in `<worktrees>/task-<id>/`.
- A message the person sends is at most 4 short sentences and 70 words, with no list and no colon; a GitHub reply or comment stays at 50 words; a PR body is checked only past 300 words.
- A check script sends nothing, and the send script runs it first, on a line of its own.

Never run a send script, with or without `DRY`: the person runs it from the page.

## 9. Steps the pane hands over by itself

When a review's current step is Claude's, the pane sends the prompt that `g` would send, once per step or per answer.
That happens for a `claude` step, for an answer that asks for more work, and for a run step whose practice run no longer holds.
Such a prompt starts with this line, word for word:

`Sent by the todos pane by itself; nobody typed it.`

The person's answer on the review page, or their earlier hand-over of the task, asked for that one step.
Do that step as the prompt's lines say, with one small agent and never a workflow, and nothing beyond it.
It never covers a push, a post or another task.
When the step is unclear, write a decision into the review file instead of guessing, and drop `delegated`.

## 10. Demo videos

The video agent of a hand-over follows `$TODOS_KIT/docs/video.md`; read it whole before filming by hand.

- Copy `$TODOS_KIT/tools/video/film_example.mjs` to `<notes>/task-<id>/video/film.mjs` and rewrite its story; keep a `check()` before every caption that shows a number.
- Prepare both sides with `$TODOS_KIT/tools/video/prepare.sh`, on two of the browser ports, in parallel.
- Encode with `encode.mjs`, then look at the contact sheet and run `cuts_check.py` before calling the video done.
- Put the `pane_frames` folder that `encode.mjs` writes next to the video first in `proof.media`, titled "Video: <what it shows>": the pane plays it.
- Headless Chrome only; no web page and no artifact.

## 11. Test databases

`$TODOS_KIT/docs/db.md` says how the ready-made databases work.

- `$TODOS_KIT/tools/db/test_db.sh <task> <purpose> <branch> <odoo_dir> <enterprise_dir> <modules> [be|nightly]` copies the ready-made database of the branch in seconds and prints its name on the last line.
- `$TODOS_KIT/tools/db/templates.sh <branch> be --if-stale` builds a missing or stale template, in about 10 minutes; run it in the background.
- Copies are named `<prefix><task>_<purpose>`; drop them with `scratch-clean db`, never a `<prefix>tpl_*` template.
- A copy updated with `-u` is for quick runs only; the one runbot-like run stays a fresh install with demo data.
- When a script stops (branch, disk, a failed update), say its line and fall back to a fresh install; never repair the script during a task.

## 12. Never

- Push, post, comment, open or edit a pull request, or write to odoo.com.
- Run a send script: the person runs it.
- Open a browser window on the screen, or run `odoo-browser-login`.
- Drop a `<prefix>tpl_*` database.
- Delete with `rm -rf`: use `scratch-clean db` or `scratch-clean dir`.
