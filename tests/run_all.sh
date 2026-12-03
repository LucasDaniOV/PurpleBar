#!/bin/bash
# Runs every suite of the repo and prints one line per suite.
# Usage: bash tests/run_all.sh <scratch folder>, with a folder of its own under the scratch root.
# HOME, CLAUDE_CONFIG_DIR and TODOS_CONFIG point into the scratch folder, so no suite reads or writes the machine's own settings.
set -uo pipefail

if [ $# -ne 1 ] || [ -z "$1" ]; then
    echo "Usage: bash tests/run_all.sh <scratch folder>" >&2
    exit 2
fi
ROOT="$(cd "$(dirname "$(readlink -f "${BASH_SOURCE[0]}")")/.." && pwd)"
SCRATCH="$(mkdir -p "$1" && cd "$1" && pwd)"
mkdir -p "$SCRATCH/home" "$SCRATCH/cfg" "$SCRATCH/logs"
export HOME="$SCRATCH/home"
export CLAUDE_CONFIG_DIR="$SCRATCH/cfg"
export TODOS_CONFIG="$SCRATCH/config.json"
export PYTHONDONTWRITEBYTECODE=1
unset TODOS_DIR TODOS_FILE TODOS_HOOK_LOG REVIEW_WORKTREES GH_TOKEN GITHUB_TOKEN ODOO_URL ODOO_DB ODOO_LOGIN ODOO_API_KEY
cd "$ROOT" || exit 2
FAILED=0

# Prints the suite's line, and keeps its whole output in the logs folder.
report() {
    local name="$1" ok="$2" summary="$3"
    if [ "$ok" = 1 ]; then
        printf 'ok      %-10s %s\n' "$name" "$summary"
    else
        printf 'FAILED  %-10s %s (log: %s)\n' "$name" "$summary" "$SCRATCH/logs/$name.log"
        FAILED=1
    fi
}

claude plugin validate . > "$SCRATCH/logs/validate.log" 2>&1
grep -q 'Validation passed' "$SCRATCH/logs/validate.log" && ok=1 || ok=0
report validate "$ok" "$(tail -n 1 "$SCRATCH/logs/validate.log")"

claude plugin test . > "$SCRATCH/logs/mod.log" 2>&1
code=$?
pass="$(grep -oE '^ *[0-9]+ pass' "$SCRATCH/logs/mod.log" | tail -n 1 | tr -dc 0-9)"
fail="$(grep -oE '^ *[0-9]+ fail' "$SCRATCH/logs/mod.log" | tail -n 1 | tr -dc 0-9)"
[ "$code" = 0 ] && [ "${fail:-1}" = 0 ] && ok=1 || ok=0
report mod "$ok" "${pass:-?} pass, ${fail:-?} fail"

python3 -m unittest discover -s tests/python > "$SCRATCH/logs/python.log" 2>&1
code=$?
ran="$(grep -oE '^Ran [0-9]+ tests' "$SCRATCH/logs/python.log" | tr -dc 0-9)"
skipped="$(grep -oE 'skipped=[0-9]+' "$SCRATCH/logs/python.log" | tr -dc 0-9)"
[ "$code" = 0 ] && ok=1 || ok=0
report python "$ok" "${ran:-?} run, ${skipped:-0} skipped, $(tail -n 1 "$SCRATCH/logs/python.log")"

bash tests/shell/test_push_lib.sh > "$SCRATCH/logs/push_lib.log" 2>&1
code=$?
[ "$code" = 0 ] && grep -q '^all passed' "$SCRATCH/logs/push_lib.log" && ok=1 || ok=0
report push_lib "$ok" "$(grep -c '^ok' "$SCRATCH/logs/push_lib.log") ok, $(tail -n 1 "$SCRATCH/logs/push_lib.log")"

if [ -f tests/js/check_workflow.mjs ]; then
    node tests/js/check_workflow.mjs > "$SCRATCH/logs/workflow.log" 2>&1 && ok=1 || ok=0
    report workflow "$ok" "$(tail -n 1 "$SCRATCH/logs/workflow.log")"
fi

if [ -f tests/sim_colleague.sh ]; then
    bash tests/sim_colleague.sh "$SCRATCH/colleague" > "$SCRATCH/logs/colleague.log" 2>&1 && ok=1 || ok=0
    report colleague "$ok" "$(tail -n 1 "$SCRATCH/logs/colleague.log")"
fi

exit "$FAILED"
