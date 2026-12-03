# Ready-made test databases

Installing Belgian payroll with demo data takes about ten minutes.
These scripts install it once per branch into a template, then copy the template for each task in seconds.
They live in `<kit>/tools/db/`, where `<kit>` is the kit folder the todos settings name (`todos_config.py get kit`).

In this file:

- `<prefix>` is the scratch database prefix of the settings: your Odoo login and an underscore, such as `ann_`.
- `<worktrees>` and `<repos>` are the worktrees and repos folders of the settings.
- `<state>` is the state folder of the settings; the scripts keep their logs, stamps and locks in `<state>/db/`.

Every script stops with "Stopped: no todos config yet" until the todos plugin has written its settings once.
They need `odoo-bin`'s Python: they activate the virtualenv of the settings when there is one, and add its extra PYTHONPATH.

## Accuracy rule

A copied template updated with `-u` is for iterations only: trying a fix, running one test class, filming a video.
The one runbot-like run per task stays a fresh install with demo data (`-i <modules> --with-demo --test-enable` on an empty database).
Reason: `-u` on an old database can hide what a fresh install shows, such as data files that only load at install, demo records, `post_init_hook`s and new required fields.

## Scripts

- `test_db.sh <task> <purpose> <branch> <odoo_dir> <enterprise_dir> <modules> [be|nightly]` makes `<prefix><task>_<purpose>`.
  1. It stops when the disk has less than 8 GB free, or when `<prefix><task>_<purpose>` already exists (it never drops a database).
  2. It stops when the worktrees are not on `<branch>`: see "Branch check" below.
  3. When the template is missing or its stamp is more than three days old, it prints "Building the <branch> <variant> template, about 10 minutes." and calls `templates.sh <branch> <variant> --if-stale`.
  4. It copies the template database and its filestore (`createdb -T`, then `cp -a`).
  5. It runs `odoo-bin -u <modules> --stop-after-init` from the task worktrees, with no tests.
     A module the template does not have is installed instead (`-i`), with demo data like the rest; it says so.
  6. Progress goes to stderr, and the last stdout line is the database name, so `DB=$(test_db.sh ...)` works.
  The update log is `<state>/db/logs/test_db_<database>.log`.
  A non-zero odoo-bin exit, an ERROR or CRITICAL line, or a requested module not in state `installed` (for example `uninstallable`) stops the script and keeps the database for a look.
- `templates.sh <branch> <be|nightly> [--if-stale]` builds `<prefix>tpl_<variant>_<branch>`, dots in the branch becoming underscores.
  It checks out fresh detached worktrees of `origin/<branch>` in `<worktrees>/db-tpl/<branch>/{odoo,enterprise}`, from the `odoo` and `enterprise` repos in `<repos>` (it stops if they have local changes).
  It installs into `<name>_new` with `--with-demo`, like runbot, and renames to the real name only once the install has no ERROR or CRITICAL line, so a failed build leaves the old template in place.
  Log: `<state>/db/logs/template_<name>.log`; stamp: `<state>/db/stamps/<name>.stamp` (build time, branch, Odoo series, both commits, modules).
  With `--if-stale` it does nothing when the template is fresh.
  A failed install (non-zero exit, ERROR or CRITICAL line, or a module not installed) writes `<state>/db/stamps/<name>.failed`.
  For six hours after that, `test_db.sh` copies the old template with a one-line warning instead of retrying the build, and `--if-stale` refuses to rebuild.
  With no old template, `test_db.sh` stops with the log path; `templates.sh` without `--if-stale` always builds.
- `lib.sh` holds the shared helpers (settings, names, freshness, disk guard); the scripts source it.
- `<kit>/tools/video/templates.sh <branch>` calls `templates.sh <branch> be`, and `<kit>/tools/video/prepare.sh` copies the same `<prefix>tpl_be_<branch>`.

## Variants

- `be`: `web_enterprise`, `l10n_be_hr_payroll`, `l10n_be_hr_contract_salary`, `l10n_be_hr_payroll_account`, `hr_payroll_account_iso20022`, `l10n_be_hr_payroll_attendance`, each only when the branch has it.
  Integrations stay out (expense, sign, fleet, tax filing, payroll providers): `test_db.sh` installs them on the copy when a task names them.
- `nightly`: `be` plus `test_l10n_be_hr_payroll_account`.
  Its demo data and `post_init_hook` (`generate_payslips`) add leaves and payslips, like runbot's nightly database; expect a longer build than `be`.

A task outside Belgian payroll still works: `test_db.sh` installs its modules on the copy, with demo data.

## Database names

- Templates: `<prefix>tpl_be_20_0`, `<prefix>tpl_be_master`, `<prefix>tpl_nightly_20_0`, and so on.
  Never run a server or a shell on a template: an open connection blocks every copy.
- Copies: `<prefix><task>_<purpose>`; remove them with `scratch-clean db <prefix><task>_<purpose>`.
  `scratch-clean` drops only `<prefix>*` databases, with their filestores.

## Build on demand

There is no timer and no service: a laptop is often off at night, and a missed timer would start a ten-minute build right at login.
The first `test_db.sh` call of a branch after three days builds the template; later calls copy it.
To get ahead, run `templates.sh <branch> be` in the background when a task starts.

## Lock

- Builds of one branch take `<state>/db/locks/build_<branch>.lock` (flock): a second build waits, printing "Waiting for another <branch> template build to finish."
  Once it gets the lock, `--if-stale` checks the template again, so the waiting agent copies the template the first one just built instead of rebuilding it.
- Copies take `<state>/db/locks/copy_<template>.lock` shared, and a build takes it exclusive only to drop the old template and rename the new one.
  A rebuild never swaps the template in the middle of a copy, and copies keep working during the ten-minute install.

## Branch check

- The Odoo series in `<odoo_dir>/odoo/release.py` must match the one on `origin/<branch>` and the one in the template, for example `20.0`, or the next series for master.
  The template's series is read from the `base` module version on the copy, never on the template, and a mismatch drops the copy.
- Each worktree may have at most 300 commits that `origin/<branch>` lacks (it fetches once before refusing); a 20.0 worktree checked against master fails this.
- Limit: master and the next saas branch share a series for a while, so between those two only the commit count tells them apart.

## Disk guard

Both scripts stop when the disk that holds the databases and filestores has less than 8 GiB free, counted in bytes.
They also stop when `df` gives no figure.
A `be` template is about 130 MB of database plus 13 MB of filestore, and each copy is the same size; the template worktrees are about 2 GB per branch.

## Typical times (20.0, be, on a laptop)

- First call with the template missing: about 5.5 minutes in all, a 264 s template install plus about 35 s for the copy and `-u`.
- Second call, template there: 38 s in all; the copy took 4 to 6.5 s and `-u l10n_be_hr_payroll` about 31 s.
- One test class of 3 tests on the copy: 10 s.
- Fresh install of `l10n_be_hr_payroll` alone with demo data, for comparison: 87 s.
- A second `templates.sh 20.0 be --if-stale` started during the build waits on the lock, then says "Template <prefix>tpl_be_20_0 is fresh, nothing to build."

## Needs

PostgreSQL client tools (`psql`, `createdb`, `dropdb`) on PATH with a role that may create databases, `flock`, `git`, and the Odoo and Enterprise repos in `<repos>`.
