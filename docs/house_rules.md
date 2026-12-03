# House rules

The rules the hand-over workflow and the pane's prompts lean on.
With the `guard` setting on, a short form of the first part goes into the system prompt of every session.
Odoo's own coding rules come first: the `odoo-guidelines`, `odoo-web-guidelines`, `odoo-review` and `odoo-security` skills, when they are installed.

In this file, `<prefix>`, `<worktrees>`, `<notes>` and `<kit>` are the scratch database prefix, the worktrees folder, the notes folder and the kit folder of the todos settings (`todos_config.py --json` prints them).

## Nothing goes out without the person

- Never push, post, comment, open or edit a pull request, or write to odoo.com. Such steps stay drafts, and the person sends them.
- Never commit unless the person asked for it. A hand-over's send script makes the commit and the push when the person runs it.
- Write a script that pushes or posts with the Write tool, and never run it, not even with a flag that promises a dry run.
- Every draft (a reply, a note to a tester, a pull request text) goes into a file under `<notes>/task-<id>/`, and the person sends it.
- When a pull request is wanted, write its body to a file and give the compare link; the person opens the pull request.
- No AI attribution anywhere: no `Co-Authored-By` naming an AI, no "Generated with" line, no session link, in commits, pull request texts or messages.

## Scratch work

- Scratch databases are named `<prefix><task>_<purpose>`, such as `ann_1234567_iter`.
  Drop them with `scratch-clean db <name>`, which also removes their filestore.
- Never drop a `<prefix>tpl_*` database: other agents copy them (see `<kit>/docs/db.md`).
- Scratch files and folders go under `/tmp/claude-<uid>/`; delete them with `scratch-clean dir <path>`, never with `rm -rf`.
- Task worktrees live in `<worktrees>/task-<id>/<repo>`, made with `git worktree add` from a fresh `origin/<target>`, and removed with `git worktree remove`.
- Check a worktree's `git status` before touching it, and never discard uncommitted work.
- Run test servers on the ports the settings give, checked free with `ss` first, and with `--http-interface=127.0.0.1`.
- No "Claude" in the names of records, branches, databases or files.

## Browser

- A browser runs headless only, never in a window on the screen.
- `odoo-browser` drives a shared headless Chrome for remote pages such as runbot or a linked document: open your own tab with `odoo-browser tab new <url>`, read it with `odoo-browser snapshot -i`, and finish with `odoo-browser close`, which closes only your tab.
- On a sign-in page, ask the person to run `odoo-browser-login` and sign in, then try again; never run it yourself.
- Local test servers are filmed and checked with the video kit (`<kit>/docs/video.md`), not with `odoo-browser`.

## Which branch takes what

Stable means any released branch (`19.0`, `saas-19.x`, ...).

| Change | Current supported stable | `master` |
|---|---|---|
| Bug fix | yes, on the oldest supported version that has the bug | no, it forward-ports on its own |
| Localization | yes | yes |
| Feature or unstable change | no | yes |

- Never send the same patch to several branches; stable fixes forward-port on their own.
- In stable: no signature change, no incompatible data-model change, keep XML ids, and no edit of existing translatable terms.
- In an existing file, its current style wins: never reformat untouched lines.

## The change

- Minimal diff: the smallest correct change, and one test class with shared setup, one test per spec rule plus the repro.
- Mutation-check every new test: break the fix, see the test go red, put the fix back.
- Runbot fails a build on any WARNING or ERROR log line even when all tests pass: count them in every run.
- Code comments: one sentence per line, each ending with a dot.
- Before handing a change over, run `odoo-review` on the diff, and `odoo-security` when sudo, SQL, domains built from input, routes or markup appear.

## Commit message and pull request text

Subject: `[TAG] module: short imperative summary`, ideally under 50 characters, completing "if applied, this commit will ...".
The module is the technical addon name; several modules are comma-separated, or `module*` for a family.
Tags: `[FIX]`, `[IMP]`, `[REF]`, `[PERF]`, `[ADD]` for a new module, `[REM]`, `[REV]`, `[MOV]`, `[MERGE]`, `[I18N]`, `[CLN]`, `[LINT]`, `[REL]`.

The body, skipped for a trivial one-line change:

```
Steps to reproduce:
- First user action.
- Observe the failure.

One sentence for the cause.

One sentence for the fix and test.

task-1234567
```

- Plain words: describe behavior, not framework mechanism, and say why rather than what the diff shows.
- The reference only when it is real: `task-<id>`, `Fixes #<n>` or `opw-<n>`; never invent one.
- The pull request text follows the same shape: the user-visible issue, the fix, the tests, and any upgrade impact.
- No filler ("this ensures that", "in order to"), no narration of how the fix was made, no chained "so X, which Y" sentences.
- `review.py check` keeps commit and pull request texts at 70 words or less (see `<kit>/docs/review_schema.md`).
