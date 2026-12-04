# PurpleBar

A todo pane beside the Claude Code chat, for Odoo R&D work.
It lists your open odoo.com tasks and pull requests, with what others wait on first.
One key hands a task to Claude in the background, which leaves a review page with the proof and the drafts.
Nothing goes out without you.

![The list, a task's details, then its review page playing the fix's video](docs/media/demo.gif)

<img src="docs/media/list.png" alt="The list of tasks and pull requests" width="49%"> <img src="docs/media/review.png" alt="A review page with one decision left" width="49%">

## Install

Paste this repo's URL into Claude Code and say: "Read this repo, check my machine, then install and set up the plugin with me."

## Keys

`r` refresh, `j`/`k` move, Enter details, `m` review page, `x` choices, `u` undo, `e` estimate, `c` connections.

After `x`: `1` done, `2` hand it to Claude, `3` not needed, `4` what is this, `5` message Claude about it.

## Safety

Claude never pushes, posts, comments or writes to odoo.com: those steps stay drafts, and you send them.
A hook blocks any command of Claude's that would, and a send script runs only when you run it.

## More

The install steps, every setting, the kit, update and uninstall: [docs/setup.md](docs/setup.md).
