#!/usr/bin/env bash
# Builds the ready-made test database <prefix>tpl_<variant>_<branch> that test_db.sh and the demo videos copy.
# Usage: templates.sh <branch> <variant> [--if-stale], for example templates.sh 20.0 be.
# Variant be holds the Belgian payroll modules with demo data, the way runbot installs them.
# Variant nightly adds test_l10n_be_hr_payroll_account, whose demo data holds leaves and payslips like runbot's nightly database.
# With --if-stale it does nothing when the template exists and is less than three days old, which is how test_db.sh calls it.
# The be build takes about ten minutes, so run it in the background.
set -euo pipefail
USAGE="usage: templates.sh <branch> <be|nightly> [--if-stale]"
BRANCH=${1:?$USAGE}
VARIANT=${2:?$USAGE}
IF_STALE=${3:-}
source "$(dirname "$(realpath "${BASH_SOURCE[0]}")")/lib.sh"
case $VARIANT in
    be|nightly) ;;
    *) echo "Stopped: unknown variant $VARIANT; $USAGE" >&2; exit 1 ;;
esac
TAG=${BRANCH//./_}
DB=$(tpl_name "$BRANCH" "$VARIANT")
NEW=${DB}_new
W=$TODOS_WORKTREES/db-tpl/$BRANCH
LOG=$DBTOOLS/logs/template_$DB.log

# One build per branch at a time, since both variants share the branch checkouts; a second caller waits here.
exec 8>"$DBTOOLS/locks/build_$TAG.lock"
if ! flock -n 8; then
    echo "Waiting for another $BRANCH template build to finish." >&2
    flock 8
fi
# The build that held the lock may have just made this template, so check again.
if [ "$IF_STALE" = --if-stale ] && tpl_fresh "$DB"; then
    echo "Template $DB is fresh, nothing to build." >&2
    exit 0
fi
# A waiting caller must not repeat an install that just failed; a call without --if-stale always builds.
if [ "$IF_STALE" = --if-stale ] && tpl_failed_recently "$DB"; then
    echo "Not rebuilding $DB: its install failed at $(date -r "$DBTOOLS/stamps/$DB.failed" +%H:%M), see $LOG." >&2
    exit 1
fi
disk_guard
odoo_env

# Fresh detached checkouts of the branch in both repositories, fetched in the same minute.
mkdir -p "$W"
for REPO in odoo enterprise; do
    git -C "$TODOS_REPOS/$REPO" fetch -q origin "$BRANCH"
    if [ -d "$W/$REPO" ]; then
        if [ -n "$(git -C "$W/$REPO" status --porcelain)" ]; then
            echo "Stopped: $W/$REPO has local changes, and this script never discards them." >&2
            exit 1
        fi
        git -C "$W/$REPO" checkout -q --detach "origin/$BRANCH"
    else
        git -C "$TODOS_REPOS/$REPO" worktree add -q --detach "$W/$REPO" "origin/$BRANCH"
    fi
done

# The Belgian payroll core, as far as the branch has it.
# Integrations (expense, sign, fleet, tax filing, payroll providers) stay out; test_db.sh installs them on the copy when a task names them.
MODULES=web_enterprise
for M in l10n_be_hr_payroll l10n_be_hr_contract_salary l10n_be_hr_payroll_account hr_payroll_account_iso20022 l10n_be_hr_payroll_attendance; do
    if [ -f "$W/enterprise/$M/__manifest__.py" ]; then
        MODULES=$MODULES,$M
    fi
done
if [ "$VARIANT" = nightly ]; then
    if [ ! -f "$W/enterprise/test_l10n_be_hr_payroll_account/__manifest__.py" ]; then
        echo "Stopped: $BRANCH has no test_l10n_be_hr_payroll_account, so there is no nightly variant." >&2
        exit 1
    fi
    MODULES=$MODULES,test_l10n_be_hr_payroll_account
fi

# Master loads test data only when asked, and the copies run tests, so the template asks for it where the flag exists.
TEST_DATA=
if grep -q -- "--with-test-data" "$W/odoo/odoo/tools/config.py"; then
    TEST_DATA=--with-test-data
fi
"$SCRATCH_CLEAN" db "$NEW" >/dev/null
echo "Installing $MODULES with demo data into $NEW; log $LOG." >&2
START=$(date +%s)
RC=0
"$W/odoo/odoo-bin" -d "$NEW" --addons-path="$W/odoo/addons,$W/enterprise" --no-http --max-cron-threads=0 \
    --with-demo $TEST_DATA -i "$MODULES" --stop-after-init --log-level=warn > "$LOG" 2>&1 || RC=$?
MISSING=
if db_exists "$NEW"; then
    MISSING=$(not_installed "$NEW" "$MODULES" | paste -sd, -)
fi
if [ "$RC" != 0 ] || grep -q -E " (ERROR|CRITICAL) " "$LOG" || ! db_exists "$NEW" || [ -n "$MISSING" ]; then
    # The marker makes test_db.sh copy the old template for a few hours instead of retrying this install.
    touch "$DBTOOLS/stamps/$DB.failed"
    echo "Stopped: the install failed (exit $RC${MISSING:+, not installed: $MISSING}), see $LOG; the old template stays." >&2
    exit 1
fi
echo "Install took $(( $(date +%s) - START )) s." >&2

# The new template replaces the old one only once it is complete, and never while test_db.sh copies the old one.
exec 9>"$DBTOOLS/locks/copy_$DB.lock"
flock 9
"$SCRATCH_CLEAN" db "$DB" >/dev/null
psql -q -d postgres -c "ALTER DATABASE \"$NEW\" RENAME TO \"$DB\""
if [ -d "$FS/$NEW" ]; then
    mv "$FS/$NEW" "$FS/$DB"
fi
printf 'built=%s branch=%s serie=%s odoo=%s enterprise=%s test_data=%s modules=%s\n' "$(date -u +%Y-%m-%dT%H:%MZ)" "$BRANCH" \
    "$(serie_of "$W/odoo")" "$(git -C "$W/odoo" rev-parse --short=12 HEAD)" "$(git -C "$W/enterprise" rev-parse --short=12 HEAD)" \
    "${TEST_DATA:+yes}" "$MODULES" > "$DBTOOLS/stamps/$DB.stamp"
flock -u 9
echo "Template $DB ready: $(cat "$DBTOOLS/stamps/$DB.stamp")" >&2
