#!/usr/bin/env bash
# Makes one side of a demo video ready in a minute or two: a copy of the ready-made database, updated to that side's code, served on a port.
# Usage: prepare.sh <task> <side> <odoo_dir> <enterprise_dir> <port> <modules to update, comma-separated> [branch].
# Example: prepare.sh 1234567 before <worktrees>/task-1234567/ui-before/odoo <worktrees>/task-1234567/ui-before/enterprise 8786 l10n_be_hr_payroll master.
# The database is <prefix><task>_vid_<side>, the server log and pid sit in the task's video/logs folder, and admin/admin logs in.
set -euo pipefail
TASK=${1:?task}; SIDE=${2:?side}; CORE=${3:?odoo dir}; ENT=${4:?enterprise dir}; PORT=${5:?port}; MODULES=${6:?modules}; BRANCH=${7:-master}
source "$(dirname "$(realpath "${BASH_SOURCE[0]}")")/../db/lib.sh"
TPL=$(tpl_name "$BRANCH" be)
DB=${PREFIX}${TASK}_vid_${SIDE}
OUT=$TODOS_NOTES/task-$TASK/video/logs
mkdir -p "$OUT"
odoo_env

# grep -q would close the pipe early, and pipefail would count psql's SIGPIPE as a missing template.
if ! psql -lqt | cut -d'|' -f1 | tr -d ' ' | grep -x "$TPL" >/dev/null; then
    echo "Stopped: no ready-made database $TPL; build it first with templates.sh $BRANCH." >&2
    exit 1
fi
if ss -ltn | grep ":$PORT\b" >/dev/null; then
    echo "Stopped: port $PORT is busy; pick another one." >&2
    exit 1
fi

# A copy of the template, with its filestore, in seconds.
"$SCRATCH_CLEAN" db "$DB" >/dev/null
# The shared lock keeps ../db/templates.sh from swapping the template during the copy.
exec 9>"$DBTOOLS/locks/copy_$TPL.lock"
flock -s 9
createdb -T "$TPL" "$DB"
if [ -d "$FS/$TPL" ]; then
    cp -a "$FS/$TPL" "$FS/$DB"
fi
flock -u 9

# Only the modules the task changes are updated to this side's code.
"$CORE/odoo-bin" -d "$DB" --addons-path="$CORE/addons,$ENT" --no-http --max-cron-threads=0 \
    -u "$MODULES" --stop-after-init --log-level=warn > "$OUT/update_$SIDE.log" 2>&1
if grep -q -E " (ERROR|CRITICAL) " "$OUT/update_$SIDE.log"; then
    echo "Stopped: the update logged errors, see $OUT/update_$SIDE.log." >&2
    exit 1
fi

nohup "$CORE/odoo-bin" -d "$DB" --addons-path="$CORE/addons,$ENT" --http-interface=127.0.0.1 --http-port="$PORT" \
    --max-cron-threads=0 --db-filter="^$DB\$" > "$OUT/server_$SIDE.log" 2>&1 &
echo $! > "$OUT/server_$SIDE.pid"
for _ in $(seq 1 90); do
    if curl -s -o /dev/null -w '%{http_code}' "http://127.0.0.1:$PORT/web/login" | grep -q 200; then
        echo "Ready: $SIDE on http://127.0.0.1:$PORT, database $DB, pid $(cat "$OUT/server_$SIDE.pid"), log $OUT/server_$SIDE.log"
        exit 0
    fi
    sleep 1
done
echo "Stopped: the server did not answer within 90 seconds, see $OUT/server_$SIDE.log." >&2
exit 1
