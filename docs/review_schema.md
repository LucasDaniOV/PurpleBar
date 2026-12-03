# review.json: what the review pages show

One file per task: `<notes>/task-<id>/review.json`, plain JSON, version 2, where `<notes>` is the notes folder of the todos settings.
Claude writes it when a task is handed over; the todo pane shows it and writes back the person's answers, chat and "I sent it" marks.
Every version 2 field is optional, so an older file (with `proof.command` and `verdict`, without `next`) stays valid and is shown as an "older hand-over".

Tools in `<kit>/tools/review/`, where `<kit>` is the kit folder of the settings:
- `review.py new <task>` writes a skeleton, `review.py check <path>` lists every problem, `review.py sync` marks the todo items.
- `review.py scan <check script>` reads a check script without running it: run it before every run of a check script, and run the script only when it says `ok`.
- `review.py practice <task> <step> --ok|--fail [--output FILE]` records a run of the check script, and refuses a script pair that breaks a rule below.
- `review.py done <task> <step>[.<part>] [--by script|owner]` marks a step or one part done; `review.py state <task> <step>[.<part>]` says `done` or `open`.
- `review.py ready <task> <step>` says whether the practice run of a run step still holds; `push_lib.sh` asks it before the first send.
- `push_lib.sh` is sourced by every send script; `record_frames.mjs` records a browser clip.

```json
{
  "task": "1234567",
  "updated": "2026-01-05T12:00:00Z",
  "summary": "one or two plain lines: what changed and why",
  "context": ["<notes>/task-1234567/HANDOFF_0105.md"],
  "decisions": [
    {
      "id": "target",
      "question": "Upload the fix as it is?",
      "context": "two to four short plain lines the person needs to decide",
      "media": [{ "title": "short", "frames": "<dir>", "image": "<png>", "caption": "what to look at" }],
      "options": [
        { "id": "yes", "label": "Yes, upload it", "effect": "what happens then", "then": "go" },
        { "id": "no", "label": "No, change the fix", "effect": "what happens then", "then": "work" }
      ],
      "recommended": "yes",
      "answer": null
    }
  ],
  "proof": {
    "tests": [{ "name": "Belgian payroll tests", "result": "all 1,000 pass", "note": "optional" }],
    "media": [
      { "title": "Before: two boxes", "image": "<png>", "caption": "what to look at" },
      { "title": "After: one box per type", "image": "<png>", "caption": "what to look at" }
    ],
    "commit": "<commit message file>",
    "pr_body": "<pull request text file>",
    "replies": [{ "where": "file:line and the reviewer's words", "file": "<reply text file>", "gist": "one line", "posted": false }]
  },
  "next": [
    {
      "id": "push", "kind": "run", "label": "Upload the fix and open the pull request", "tail": "run push",
      "send": "<notes>/task-1234567/send_0105.sh",
      "check": "<notes>/task-1234567/check_0105.sh",
      "does": ["Uploads one change to your branch.", "Opens one pull request on saas-19.4."],
      "practice": null,
      "parts": [
        { "id": "upload", "label": "Upload the change", "done": null },
        { "id": "pr", "label": "Open the pull request", "done": null }
      ],
      "done": null
    },
    { "id": "tester", "kind": "send", "label": "Tell the tester it is ready", "to": "the tester", "where": "the odoo.com task", "draft": "<file>", "gist": "one line", "verify": ["one line per claim"], "done": null },
    { "id": "green", "kind": "wait", "label": "Tests on the pull request", "when": "the tests to go green", "done": null }
  ],
  "chat": { "decision:target": [{ "role": "user", "text": "...", "at": "2026-01-05T12:01:00Z" }] }
}
```

## Fields

- `task` and `updated` are required; every other field is optional.
- `updated`: UTC time of the last write by Claude, ending in `Z`.
- `context`: the files Claude reads to answer a question about the task: the HANDOFF, the diff, the main logs.
- `decisions`: only what the person alone can decide; a finished task has none.
  - `id`: letters, digits, `-` or `_`, unique in the file.
  - `options`: 2 to 4, each with `id` (never `other`), `label`, `effect` and `then`; `recommended` is one option id.
  - `then`: `"go"` when the scripts on file may run after this answer, `"work"` when the answer asks for more work first. `check` refuses an option without it in a file that has `next`. The pane shows it on the option as "go ahead" or "more work first".
  - `answer`: null until the person answers, then `{ "option": "<option id or other>", "text": "<free text, may be empty>", "at": "<UTC>", "taken": null }`.
  - `answer.taken`: the agent that did the work an answer asked for sets it to the UTC time. The pane never sets it.
- A media item has a `title`, a `caption`, and `frames`, `image` or both.
  - Title a picture of the old behavior "Before ..." and one of the new behavior "After ...".
  - `caption` says what to look at; the pane also shows it where the terminal cannot draw pixels.
  - `image`: one PNG of at most 2 MiB.
  - `frames`: a folder with `frame-0001.png`, `frame-0002.png`, ... (each at most 2 MiB), `frames.json` = `{ "fps": 4, "width": <px>, "height": <px>, "count": <n> }`, and `video.mp4` when ffmpeg was installed.
    The demo video's frames folder is `pane_frames`, which `<kit>/tools/video/encode.mjs` writes next to the video.
- `proof.tests`: one row per run, `result` with the counts.
- `proof.replies`: one file per drafted reply, holding only the text to post (no "Draft ..., not sent" heading, no quoted line: the person copies the file whole), shown as a page, with a one-line `gist`. A reply the person must send by hand is also a `send` step naming the same file.
- `next`: the steps that move the task on, in order. Every step has:
  - `id`: letters, digits, `-` or `_`, unique in the file.
  - `kind`: `run`, `send`, `do`, `wait` or `claude`.
  - `label`: what the step does, plain, at most 8 words. Optional `tail`: at most 3 words, shown at the end of the todo row.
  - `done`: null, or `{ "at": "<UTC>", "by": "script" | "owner" }`.
  - Optional `optional: true`: see "How to write it".
- A `run` step is a script the person starts:
  - `send`: the send script. `check`: the check script, which sends nothing.
  - `does`: 0 to 3 plain lines on what goes out.
  - `practice`: null, or `{ "at", "ok", "hash", "output" }` as `review.py practice` writes it. Never write it by hand.
  - `proof_code`: written by `review.py practice` with a passed run, so a move onto a newer base keeps the browser proof of the same change. Never write it by hand.
  - `parts`: the sends inside the script, in order, each `{ "id", "label", "done" }`. The script marks each one right after it went out.
- A `send` step is a text the person sends by hand: `to` (who), `where` (the odoo.com task, the pull request, ...), `draft` (a file holding exactly the text), `gist` and `verify` (see "How to write it").
  - Optional `post`: `{ "kind": "github-reply" | "github-comment" | "github-pr-body", "repo": "odoo/<odoo|enterprise|upgrade>", "pr": <number>, "reply_to": <review comment id, for a reply> }`.
    With it, the page offers `p`: the first press arms it, the second posts the draft file with `gh` and marks the step sent.
    The pane never posts on its own.
- A `do` step is something only the person does by hand that is neither a message nor a script, such as clicking Rebuild on runbot or setting the task state on odoo.com: `how` (what to do, one or two short plain sentences) and an optional `link` (where to do it). The person marks it done with `d` on the page.
- A `wait` step is something nobody here can speed up: `when` completes "waits for ...", like "the tests to go green".
  The todo refresh closes it with `review.py done <task> <id>` once that happened, or the person does with `h` on the page. Until then no step after it shows.
  A row that waits has nothing for the person, so it leaves the person's list. Never use a wait step for something the person must do: write a `do` step.
- A `claude` step is work for Claude: `why`, one plain line.
- `chat`: page id to messages, each `{ "role": "user" | "claude", "text": "...", "at": "<UTC>" }`.
- A version 2 file writes no `proof.command` and no `verdict`. `check` refuses `next` together with `proof.command`.

## Page ids

`decision:<id>`, `proof:summary`, `proof:media`, `proof:tests`, `proof:commit`, `proof:pr_body`, `proof:reply:<n>`, `next`.
In `proof:reply:<n>`, `n` is the reply's index in `proof.replies`, counted from 0.
The pages `proof:command` and `verdict` are gone; chat saved under them in an older file stays valid and is not shown.

## Which step the pane shows

The last page, "Next step", shows exactly one thing, and the todo row names it. The first rule that fits wins:

1. A decision has no answer: "N decisions still open".
2. An answer asks for work and has no `taken`: "Claude continues". That is an answer whose option says `"then": "work"`, or another answer with text.
3. Else the first step of `next` that is not done: run this, send this, do this by hand, waits for, or Claude continues.
4. Every step is done: nothing is left, and the row marks itself done. A file with no steps shows the todo's action.

A row whose step waits marks itself done too, as nothing is left for the person, unless a refresh after the wait began says the row waits for the person.

An older file without `next` has no steps: the pane makes none up from its replies and its `proof.command`.
Its Next step page shows the todo's action and one key, which asks Claude to write `next` and the two scripts.
While the todo item is `delegated`, the page offers nothing to run, copy or mark, so drop that flag when the agent ends.

A run step is offered only when its practice run passed and both scripts are the same as then.
A practice run is recorded as passed, and `review.py ready` lets a push go out, only when these two push rules hold:
- Browser proof: `proof.media` has a "Before ..." item and an "After ..." item, and the After image or first frame is newer than the last change of the non-test code in the task worktrees on a branch (`<worktrees>/task-<id>/*`, the worktrees folder of the settings).
- Short texts: every `COMMIT_MSG*`, `PR_BODY*` and `PR_TITLE*` file the send script names has at most 70 words, and `proof.commit` and `proof.pr_body` hold those same texts word for word.
`review.py check` warns about both while the run step is open.
Otherwise the page says why and the only key hands the step back to Claude.

## The script pair of a run step

Each hand-over has two scripts next to the review file, written with the Write tool.

`check_<tag>.sh` holds every check and nothing that sends: a fresh fetch, the change still applies, the branch on the server is where it was seen, the files to post exist.
`review.py check` refuses a check script with an upload, a `gh` write, a `curl` that writes or an odoo.com write in it.
It also refuses one that runs another script, sets `DRY=`, sources `push_lib.sh` or holds a `send` line, since such a line could send out of its sight.
A printing line (`echo`, `printf`, ...) that chains another command with `&&`, `||`, `;` or `|` is read like any other line.

`send_<tag>.sh` runs the check script first, then only `send` lines and read-backs.
It sources `push_lib.sh` by its full path in the kit, written out:

```bash
#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")"
source <kit>/tools/review/push_lib.sh
review_task 1234567
bash check_0105.sh
send "Upload the change" push.upload -- git -C "$WT" push dev "$BRANCH"
send "Open the pull request" push.pr -- gh pr create --repo odoo/enterprise --base saas-19.4 --head "odoo-dev:$BRANCH" --title "$(head -1 COMMIT_MSG_0105.txt)" --body-file PR_BODY_0105.md
gh pr view "$BRANCH" --repo odoo/enterprise --json url,state
```

- `send "<plain label>" <step>.<part> -- <command>` runs the command, then marks that part done in the review file. On a second run it prints "already done" and skips it, so the script is safe to run twice.
- A command that fails stops the script with "STOPPED at: <label>".
- `set -euo pipefail` comes before the check line, and the check runs on a line of its own (`bash <check script>`, no `||`, no `&`), so a failed check stops the sends.
- Nothing that sends stands outside a `send` line, and the script runs no other script.
- Each `send` line names `<this step's id>.<one of its part ids>`, and each part has its send line.
- Before the first send, `send` asks `review.py ready`: when a script changed after the practice run, it stops with "STOPPED before: ..." and nothing goes out.
- A text that gets posted is read from its file when the script runs, never pasted into the script.
- There is no DRY mode. The practice run is the check script: `review.py scan` it, run only that one, save its output, then `review.py practice <task> <step> --ok --output <log>` (or `--fail`).
- Nobody but the person runs a send script. Any change to either script after the practice run needs a new one.

## Writing it

- Paths are absolute or start with `~/`; Claude writes absolute ones.
- Write a temporary file in the same folder and rename it over review.json, since the pane polls the file.
- When rewriting a file, keep `chat`, every `answer` and every `done` you did not set. The person and the send scripts wrote them.
- A new round (a new push, a forward-port copy, another review) moves the finished round's answered decisions and its posted or obsolete replies to `review_archive_<mmdd>.json` next to the file, so the pages show only what is open now.
  A message that was never sent would otherwise still show on the review of the next round.
- `review.py practice` and `review.py done` change only their own field, so use them instead of editing those fields.
- Run `review.py check` and fix every problem. A line starting with `warning:` does not fail the check, but fix it too when you can.
- In todos.json, `review.py sync` gives each item whose task has a review file `"review": "<absolute path>"` and `"decisions": <open decisions>`; a review that is gone becomes `"review": null`.

The pane draws `summary`, each decision's `context` (one bullet per line), the pull request text, each reply and Claude's chat answers as markdown: use **bold** for the key fact and `code` for names, keep it short.

## How to write it

The person reads it in a terminal and decides in seconds.
Write for someone who may be new to the module: say each business term in plain words.
- Every text is fast to read, accurate, and keeps the critical facts: say each in the shortest, most direct way, and drop the rest.
- No error codes, line numbers, commit hashes or file paths unless the person needs them to act.
- A Claude step's `why` and a wait step's `when`: at most 2 short sentences, what is wrong and what happens next; the pane shows no more and `review.py check` warns past that.
- Every send step and every reply carries `gist`: one line on what the message asks or says ("Asks the tester 2 yes/no questions"); the pane shows it in place of the whole text until f.
- Every send step carries `verify`: one line per claim of the message saying where the person checks it before sending (a quote of the spec with its section, a test, a picture caption, a comment and where it is); the pane shows it under the draft and never sends it.
- A message the person sends (a reply, a note to a tester, the PO or a reviewer) is at most 4 short sentences and 70 words, in the person's own voice (the voice file a hand-over names, when there is one): one question or one fact, no list, no colon, no heading, no greeting on a line of its own. A GitHub reply or comment stays at 50 words. Details go in the PR or the task, not in the message. `review.py check` warns past those limits, on a list line and on a colon. A PR body keeps the house shape and is checked only past 300 words.
- `optional: true` marks a step that does not block the task (a nice-to-have); the pane never makes it the current step and a task with only optional steps open counts as done.
- Plain words. No git or CI jargon (amend, head, rebase, r+, DRY, forward-port, runbot) unless it is explained in three words. Say "push", "PR", "practice run", "tests".
- No file or script names in a question, context, option, summary, step label or `does` line.
- Question: one line, at most 12 words, ending with "?".
- Context: at most 3 bullets of one short sentence each (20 words at most): what happens today, why it matters, what we propose.
- **Bold** the one key fact of each bullet.
- Option label: at most 5 words. Effect: one short sentence on what happens next for the person.
- Step label: at most 8 plain words, saying what the step does ("Upload the fix and open the pull request"). The label of a part says what its one command does.
- `does`: at most 3 lines, one short sentence each, on what goes out and where.
- Summary: at most 3 bullets: what was wrong, what changed, what is left.
- Tests: a plain name ("Belgian payroll tests") and a short result ("all 1,200 pass"). A note only when something is off, saying why it is fine.
- Technical details stay in the files listed under "context": Claude reads them when the person asks on the page.
