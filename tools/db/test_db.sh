#!/usr/bin/env bash
# Makes a test database for a task in seconds: a copy of the ready-made template, updated to the task's code.
# Usage: test_db.sh <task> <purpose> <branch> <odoo_dir> <enterprise_dir> <modules comma-separated> [be|nightly].
# Example: test_db.sh 1234567 iter master <worktrees>/task-1234567/odoo <worktrees>/task-1234567/enterprise l10n_be_hr_payroll.
# When the template is missing or older than three days, it builds it first, which takes about ten minutes.
# Progress goes to stderr; the last line on stdout is the database name, <prefix><task>_<purpose>.
# A copy updated with -u is for iterations only: the one runbot-like run of a task stays a fresh install with demo data.
set -euo pipefail
USAGE="usage: test_db.sh <task> <purpose> <branch> <odoo_dir> <enterprise_dir> <modules> [be|nightly]"
TASK=${1:?$USAGE}; PURPOSE=${2:?$USAGE}; BRANCH=${3:?$USAGE}; CORE=${4:?$USAGE}; ENT=${5:?$USAGE}; MODULES=${6:?$USAGE}
VARIANT=${7:-be}
source "$(dirname "$(realpath "${BASH_SOURCE[0]}")")/lib.sh"
CORE=$(realpath "$CORE"); ENT=$(realpath "$ENT")
DB=${PREFIX}${TASK}_${PURPOSE}
TPL=$(tpl_name "$BRANCH" "$VARIANT")
LOG=$DBTOOLS/logs/test_db_$DB.log

if ! [[ $DB =~ ^${PREFIX}[a-z0-9_]+$ ]]; then
    echo "Stopped: $DB is not a valid name; use lowercase letters, digits and underscores in task and purpose." >&2
    exit 1
fi
if [ ! -x "$CORE/odoo-bin" ] || [ ! -d "$ENT/web_enterprise" ]; then
    echo "Stopped: $CORE must be an odoo checkout and $ENT an enterprise checkout." >&2
    exit 1
fi
if db_exists "$DB"; then
    echo "Stopped: $DB already exists; drop it with scratch-clean db $DB, or pick another purpose." >&2
    exit 1
fi
for M in ${MODULES//,/ }; do
    if ! [[ $M =~ ^[a-z0-9_]+$ ]]; then
        echo "Stopped: $M is not a module name." >&2
        exit 1
    fi
    if [ ! -f "$CORE/addons/$M/__manifest__.py" ] && [ ! -f "$ENT/$M/__manifest__.py" ]; then
        echo "Stopped: no module $M in $CORE/addons or $ENT." >&2
        exit 1
    fi
done
disk_guard

# The worktrees must be on the template's branch: same Odoo series, and no more than a task's worth of commits off it.
git -C "$CORE" rev-parse -q --verify "origin/$BRANCH" >/dev/null || git -C "$CORE" fetch -q origin "$BRANCH"
git -C "$ENT" rev-parse -q --verify "origin/$BRANCH" >/dev/null || git -C "$ENT" fetch -q origin "$BRANCH"
WANT=$(git -C "$CORE" show "origin/$BRANCH:odoo/release.py" | python3 -c 'import sys; ns = {}; exec(sys.stdin.read(), ns); print(ns["serie"])')
HAVE=$(serie_of "$CORE")
if [ "$WANT" != "$HAVE" ]; then
    echo "Stopped: $CORE is Odoo $HAVE, but the $BRANCH template is Odoo $WANT; pass the worktree's own branch." >&2
    exit 1
fi
for REPO in "$CORE" "$ENT"; do
    AHEAD=$(git -C "$REPO" rev-list --count "origin/$BRANCH..HEAD")
    if [ "$AHEAD" -gt 300 ]; then
        git -C "$REPO" fetch -q origin "$BRANCH"
        AHEAD=$(git -C "$REPO" rev-list --count "origin/$BRANCH..HEAD")
    fi
    if [ "$AHEAD" -gt 300 ]; then
        echo "Stopped: $REPO has $AHEAD commits that origin/$BRANCH does not have, so it is not on $BRANCH." >&2
        exit 1
    fi
done

TPL_LOG=$DBTOOLS/logs/template_$TPL.log
if ! tpl_fresh "$TPL"; then
    if tpl_failed_recently "$TPL" && db_exists "$TPL"; then
        echo "Using the old $TPL ($(tpl_built "$TPL")): its rebuild failed at $(date -r "$DBTOOLS/stamps/$TPL.failed" +%H:%M), see $TPL_LOG." >&2
    else
        if ! tpl_failed_recently "$TPL"; then
            echo "Building the $BRANCH $VARIANT template, about 10 minutes." >&2
        fi
        if ! "$DBCODE/templates.sh" "$BRANCH" "$VARIANT" --if-stale >&2; then
            if ! db_exists "$TPL"; then
                echo "Stopped: the $TPL build failed and there is no old template to copy, see $TPL_LOG." >&2
                exit 1
            fi
            echo "The rebuild of $TPL failed, see $TPL_LOG; copying the old template ($(tpl_built "$TPL"))." >&2
        fi
    fi
fi

# A copy of the template with its filestore; the shared lock keeps a rebuild from swapping the template meanwhile.
START=$(date +%s.%N)
exec 9>"$DBTOOLS/locks/copy_$TPL.lock"
flock -s 9
if ! createdb -T "$TPL" "$DB"; then
    echo "Stopped: the copy failed; a server or shell still connected to $TPL blocks it." >&2
    exit 1
fi
if [ -d "$FS/$TPL" ]; then
    cp -a "$FS/$TPL" "$FS/$DB"
fi
flock -u 9
COPIED=$(date +%s.%N)
printf 'Copied %s to %s in %.1f s.\n' "$TPL" "$DB" "$(echo "$COPIED - $START" | bc)" >&2
# The series check reads the copy, since a session on the template would block other copies.
TPL_SERIE=$(psql -d "$DB" -Atc "SELECT latest_version FROM ir_module_module WHERE name = 'base'" | cut -d. -f1,2)
if [ "$TPL_SERIE" != "$HAVE" ]; then
    "$SCRATCH_CLEAN" db "$DB" >/dev/null
    echo "Stopped: $TPL holds Odoo $TPL_SERIE, but $CORE is Odoo $HAVE; the copy is dropped." >&2
    exit 1
fi

# Modules the template has are updated to the worktree code; the others are installed, with demo data like the template.
INSTALLED=$(psql -d "$DB" -Atc "SELECT name FROM ir_module_module WHERE state = 'installed'")
UPDATE=; INSTALL=
for M in ${MODULES//,/ }; do
    if grep -qx "$M" <<< "$INSTALLED"; then
        UPDATE=${UPDATE:+$UPDATE,}$M
    else
        INSTALL=${INSTALL:+$INSTALL,}$M
    fi
done
if [ -n "$INSTALL" ]; then
    echo "Not in the template, installing: $INSTALL." >&2
fi
odoo_env
RC=0
"$CORE/odoo-bin" -d "$DB" --addons-path="$CORE/addons,$ENT" --no-http --max-cron-threads=0 \
    ${UPDATE:+-u "$UPDATE"} ${INSTALL:+-i "$INSTALL"} --stop-after-init --log-level=warn > "$LOG" 2>&1 || RC=$?
if [ "$RC" != 0 ] || grep -q -E " (ERROR|CRITICAL) " "$LOG"; then
    echo "Stopped: the update failed (exit $RC), see $LOG; the database $DB stays for a look." >&2
    exit 1
fi
MISSING=$(not_installed "$DB" "$MODULES" | paste -sd, -)
if [ -n "$MISSING" ]; then
    echo "Stopped: not installed after the update: $MISSING; see $LOG, the database $DB stays for a look." >&2
    exit 1
fi
printf 'Updated %s in %.1f s; log %s.\n' "${UPDATE:-nothing}${INSTALL:+, installed $INSTALL}" "$(echo "$(date +%s.%N) - $COPIED" | bc)" "$LOG" >&2
echo "$DB"
