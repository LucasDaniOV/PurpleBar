# PurpleBar

A todo pane beside the Claude Code chat, for Odoo R&D work.
It lists your open odoo.com tasks and pull requests, with what others wait on first.
One key hands a task to Claude in the background, which leaves a review page with the proof and the drafts.
Nothing goes out without you.

![The list, a task's details, then its review page playing the fix's video](docs/media/demo.gif)

<img src="docs/media/list.png" alt="The list of tasks and pull requests" width="49%"> <img src="docs/media/review.png" alt="A review page with one decision left" width="49%">

## Install

You need read access to this repo, and a git credential: an SSH key, or `gh auth login` then `gh auth setup-git`.

```
claude plugin install todos --marketplace <owner>/PurpleBar --config login=<your odoo login> --config reposDir=~/src --config project=<project id>
```

`<owner>` is the GitHub account in this repo's URL.
`reposDir` is the folder with your `odoo`, `enterprise` and `upgrade` checkouts.
`project` is the odoo.com project whose free tasks show under the list, or `0` for none.
Then start a new Claude Code session and type `/todos`.

It needs Claude Code 2.1.334 or newer, Python 3.10 or newer, git and `gh`.
Test databases and demo videos need more: see [docs/setup.md](docs/setup.md).

## odoo.com key

Make a key at https://www.odoo.com/my/security (New API Key), and write it into `~/.config/odoo-tasks/credentials.json`, readable by you only (`chmod 600`):

```json
{"db": "odoo", "login": "<your odoo.com email>", "api_key": "<the key>"}
```

Never paste the key in the chat.
Press `c` in the pane to check the key, GitHub, your checkouts and the tools the kit uses.

## Keys

`r` refresh, `j`/`k` move, Enter details, `m` review page, `x` choices, `u` undo, `e` estimate, `c` connections.

After `x`: `1` done, `2` hand it to Claude, `3` not needed, `4` what is this, `5` message Claude about it.

## Safety

Claude never pushes, posts, comments or writes to odoo.com: those steps stay drafts, and you send them.
A hook blocks any command of Claude's that would, and a send script runs only when you run it.

## More

Every setting, the kit, update and uninstall: [docs/setup.md](docs/setup.md).
