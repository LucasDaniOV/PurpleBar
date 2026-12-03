# Hand-over workflow

File: `<kit>/workflows/handover.js`, listed as `todos:handover`.
The pane starts it with "do it yourself in a subagent" (`x` then `2` on a todo), and the `todos:pane` skill says how to fill its args.
It takes one task end to end: lead, review, tests, demo video, fix, hand-over, the check and send scripts, the practice run, and `review.json` with next steps.
Nobody commits, pushes or posts, and no agent runs the send script.

## What it does

1. **Scout** (Sonnet, medium effort, about 5 minutes, read-only).
   It reads the task memory file when one is given, the notes folder, the live task and every PR the brief names (with `pr_state.py`, else `gh pr view`).
   It says go, decide or stop, the size S, M or L, the facts the lead needs, and the likely reviewer and tester.
   - Stop (already fixed upstream, someone else did it, nothing left): the workflow ends at once and returns the reason.
   - Decide (a choice only the person can make): the lead builds the recommended option, and the hand-over asks the question with that option marked recommended.
     A decide verdict that comes without the question stops the workflow too, so an open choice never gets lost.
   - Reviewer: the task tag `review-<login>`, else the reviewers of the module's recent merged PRs in odoo/odoo and odoo/enterprise (one `gh api graphql` search). Tester: the tag `validation-<login>`.
2. **Lead** (Opus, high).
   It works on copies of a ready-made database (`<kit>/tools/db/test_db.sh`, see `db.md`), which take seconds instead of a 10-minute install, and runs only the test classes it touches plus the repro test.
   When that script is missing or stops (branch, disk, a failed update), it falls back to a fresh install instead of repairing it.
   It writes the commit message, the PR body, the check script and the send script, and runs the practice run.
3. **Check** (Opus, high; max when the brief says "security" or `security` is true, but not for "social security" alone).
   One review, as the likely reviewer would do it: his profile in `<notes>/reviewers/<login>.md` and the checklist `<notes>/reviewers/CHECKLIST.md` when they exist, and `house_rules.md`.
   Each finding names who would flag it ("reviewer: test too specific").
4. **Fix** (Opus, high), at most one round.
   Size S skips it unless a blocker or a major came up; its minor findings go to the person as notes in the HANDOFF.
   If the fix would need another review (a blocker or major still open, a test still failing, or a reworked design), the workflow stops there.
   The hand-over then writes the open findings and a "redesign" step, with no push step and no practice run: after the second fix of a fix comes a redesign.
5. **Proof**, on the final code: the tests agent (Sonnet) and the video agent (Sonnet) in parallel.
   The tests agent runs the touched test classes and the classes that call the changed code, the runbot way, on database copies; runbot runs the whole module on the PR.
   The video agent films the change before and after as `video.md` says.
   A blocker or major from the tests leaves no push step: the hand-over writes a `proof-fix` step instead.
   A missing video does not block the push; the HANDOFF just says there is no video.
6. **Hand-over** (Opus, medium): the HANDOFF with a table of the minutes per phase, the practice run, `review.json` with next steps (see `review_schema.md`), and a summary of at most 8 lines.
   When `review.json` is there from an earlier round, it first moves the answered decisions and the posted or obsolete drafts to `review_archive_<mmdd>.json`.

If the review or the tests return nothing, or the fix agent returns nothing, there is no push step and no practice run: the hand-over says which agent did not answer and writes a "rerun" step.
Every agent reports its start and end time.

## Args

`python3 -I -B <kit>/tools/todos_config.py handover-args` prints the part that comes from the settings.
A run without one of the needed args stops at once and returns `{ error: "missing args: ..." }`.

| Arg | Needed | What it is |
|---|---|---|
| `task` | yes | odoo.com task number, like `"1234567"` |
| `tag` | yes | round tag for file names, usually the date as mmdd, like `"0105"` |
| `target` | yes | target branch, like `"master"` or `"19.0"` |
| `brief` | yes | what the task is and what to do, in plain words |
| `kit`, `notes`, `prefix`, `repos`, `worktrees` | yes | from `handover-args`: the kit folder, the notes folder, the scratch database prefix, the repos folder and the worktrees folder |
| `leadPorts`, `testPorts`, `browserPorts` | yes | from `handover-args`: the ports of the lead and the fix agent, of the tests agent and of the video agent |
| `venv`, `pythonPath` | no | from `handover-args`: the virtualenv for `odoo-bin`, and a folder put on `PYTHONPATH` for the tours (else websocket-client must be in the virtualenv) |
| `memory` | no | path of a task memory file the agents read first |
| `voice` | no | a file or a note that shows how the person writes, for the drafts; without it, drafts are short plain sentences |
| `leadSteps` | no | the lead's work steps; without it: find the cause, make the task worktrees, a failing test, the smallest fix |
| `browserSteps` | no | the story the video films; without it, the one key flow of the brief |
| `testRuns` | no | extra runs for the tests agent |
| `prs` | no | PR refs the scout reads, like `["odoo/enterprise#1234"]`; else the scout takes them from the brief |
| `models` | no | per-role model, like `{ "review": "opus", "tests": "haiku" }`; keys `scout`, `lead`, `review`, `tests`, `browser`, `fix`, `handover` |
| `effort` | no | per-role effort, same keys, values `low`, `medium`, `high`, `xhigh`, `max` |
| `security` | no | `true` puts the review on max effort |

Default models: scout, tests and browser on Sonnet; lead, review, fix and hand-over on Opus.
The pane's Models line (the `mixes` setting) gives the `models` arg.

## What it returns

- With a needed arg missing: `{ error }`; with no answer from the scout or the lead: `{ error }` too, plus the scout's answer when there is one.
- On stop: `{ stopped: true, reason, scout }`, also when the scout said decide without giving the question.
- Otherwise: `{ summary, stuck, blocked, missing, size, scout, lead, review, tests, browser, fix, timing }`.
  `stuck` is true when the fix round left findings that need a redesign, or the fix agent returned nothing.
  `blocked` is true when there is no push step this round, and `missing` lists the check agents (review, tests) that returned nothing.
  `timing` holds the start and end times of the scout, review, tests, browser and fix agents.
  The lead gives its times on the first and last lines of its text; the hand-over puts its own only in the HANDOFF table, so the summary stays short.

## What it relies on

- The kit: `tools/db/test_db.sh` and `templates.sh`, `tools/video/prepare.sh` and the video tools, `tools/review/review.py`, `push_lib.sh` and `pr_state.py`, and the docs `db.md`, `video.md`, `review_schema.md` and `house_rules.md`.
- The skills `odoo-com-tasks` and `run-odoo-enterprise` of this plugin; `odoo-review` and `odoo-security` when installed, else the review does their part by hand and says so.
- Optional, skipped while missing: the reviewer profiles `<notes>/reviewers/<login>.md` and the checklist `<notes>/reviewers/CHECKLIST.md`.

## Without the Workflow tool

`<kit>/tools/handover_step.mjs` runs the same workflow one step at a time, so a session without the Workflow tool gets the same agents, prompts, models and conditions:

1. Write the args as JSON to `<notes>/task-<id>/handover_<tag>/args.json`.
2. Run `node <kit>/tools/handover_step.mjs <notes>/task-<id>/handover_<tag>`.
   It prints `{ "done": false, "next": [...] }` with the agents to start now: one, or the tests and the video agents together.
   Each has a `role`, `model`, `effort`, a `prompt` file and an `answer` file.
3. Start each listed agent as a background agent with its model, the task number in its description, and the prompt "Read <prompt file> and do what it says."
   The prompt file ends by asking the agent to write its answer to the answer file.
4. Wait until every listed agent ended.
   When an agent ended without writing its answer file, write its final answer there yourself; when it died, write `null` to `answer_<role>.json`.
5. Run the step again, until it prints `{ "done": true, ... }` with the summary; `result.json` in the folder holds the whole return value.

Each run replays the workflow from the answers already in the folder, so it is safe to run again after a pause.

## Checked

`tests/js/check_workflow.mjs` runs the workflow on stub agents through every path: go, stop, decide with and without a question, a small task with only minors, a fix that needs another review, a dead review, tests, video, fix, scout or lead, a red final run, missing args, model and effort overrides and the security effort.
It also checks that `meta` is a pure literal with the phase titles the script uses, that the script calls no clock and no random number, that no prompt holds an unset value or a home path, that every kit file a prompt names ships with the kit, and that the step runner gives the same prompts as the workflow.
