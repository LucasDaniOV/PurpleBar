#!/bin/bash
# Runs the kit the way a colleague meets it on a fresh machine: no settings, no notes, no key, no gh sign-in and no agent-browser.
# Usage: bash tests/sim_colleague.sh <scratch folder>, with a folder of its own under the scratch root.
# Every check runs under env -i with only HOME, CLAUDE_CONFIG_DIR, GH_CONFIG_DIR, PATH and LANG, and prints one ok or FAILED line.
# claude and node are found before the environment is emptied, and called by their absolute paths; CLAUDE_BIN and NODE_BIN override them.
# Python runs with -B, so no check writes bytecode into the repo.
set -uo pipefail

if [ $# -ne 1 ] || [ -z "$1" ]; then
    echo "Usage: bash tests/sim_colleague.sh <scratch folder>" >&2
    exit 2
fi
ROOT="$(cd "$(dirname "$(readlink -f "${BASH_SOURCE[0]}")")/.." && pwd)"
SCRATCH="$(mkdir -p "$1" && cd "$1" && pwd)"
CLAUDE_BIN=${CLAUDE_BIN:-$(command -v claude || true)}
NODE_BIN=${NODE_BIN:-$(command -v node || true)}
if [ -z "$CLAUDE_BIN" ] || [ -z "$NODE_BIN" ]; then
    echo "Stopped: claude or node is not on PATH; set CLAUDE_BIN and NODE_BIN." >&2
    exit 2
fi
CLAUDE_BIN=$(readlink -f "$CLAUDE_BIN")
NODE_BIN=$(readlink -f "$NODE_BIN")

H=$SCRATCH/home
REPOS=$SCRATCH/work/odoo-repos
NOTES=$REPOS/notes
CONFIG=$H/.config/todos-pane/config.json
LOGS=$SCRATCH/logs
FAKE=$SCRATCH/fakebin
mkdir -p "$H" "$SCRATCH/cfg" "$SCRATCH/gh" "$LOGS" "$FAKE"
# The PostgreSQL commands are fakes that log their call and fail, so no check can reach a real database.
for tool in dropdb createdb psql pg_dump pg_restore; do
    printf '#!/bin/sh\necho "%s $*" >> "%s"\necho "fake %s: no database in the simulation" >&2\nexit 1\n' "$tool" "$LOGS/db_calls.log" "$tool" > "$FAKE/$tool"
    chmod 755 "$FAKE/$tool"
done
# The folder of node comes right after the fakes, so a system node older than 22 does not stand in for it.
SIM_PATH="$FAKE:$(dirname "$NODE_BIN"):/usr/local/bin:/usr/bin:/bin"
FAILED=0
COUNT=0

sim() {
    env -i HOME="$H" CLAUDE_CONFIG_DIR="$SCRATCH/cfg" GH_CONFIG_DIR="$SCRATCH/gh" PATH="$SIM_PATH" LANG=C.UTF-8 "$@"
}
py() {
    sim python3 -I -B "$@"
}
# Prints the check's line; the details of a failed check are in its log.
# Each check runs in a subshell, so its exit ends that check only.
report() {
    local number="$1" ok="$2" text="$3"
    COUNT=$((COUNT + 1))
    if [ "$ok" = 1 ]; then
        printf 'ok      %2s %s\n' "$number" "$text"
    else
        printf 'FAILED  %2s %s (log: %s)\n' "$number" "$text" "$LOGS/check_$number.log"
        FAILED=$((FAILED + 1))
    fi
}
# Reads one value of a JSON file or of stdin with a Python expression on v.
json_get() {
    local expr="$1"
    shift
    python3 -I -B -c "import json, sys; v = json.load(open(sys.argv[1]) if len(sys.argv) > 1 else sys.stdin); print($expr)" "$@" 2>/dev/null
}

# The Odoo repos of the colleague: tiny git repos with an origin remote only, and a fake odoo-bin.
for repo in odoo enterprise; do
    git init -q "$REPOS/$repo"
    git -C "$REPOS/$repo" remote add origin "https://github.com/odoo/$repo.git" 2>/dev/null || true
done
printf '#!/bin/sh\necho "fake odoo-bin"\n' > "$REPOS/odoo/odoo-bin"
chmod 755 "$REPOS/odoo/odoo-bin"
mkdir -p "$REPOS/enterprise/web_enterprise"

# 1. The plugin validates and its mod tests pass with that HOME.
sim "$CLAUDE_BIN" plugin validate "$ROOT" > "$LOGS/check_1.log" 2>&1
grep -q 'Validation passed' "$LOGS/check_1.log" && ok=1 || ok=0
sim "$CLAUDE_BIN" plugin test "$ROOT" > "$LOGS/mod.log" 2>&1
code=$?
cat "$LOGS/mod.log" >> "$LOGS/check_1.log"
fail="$(grep -oE '^ *[0-9]+ fail' "$LOGS/mod.log" | tail -n 1 | tr -dc 0-9)"
[ "$ok" = 1 ] && [ "$code" = 0 ] && [ "${fail:-1}" = 0 ] && ok=1 || ok=0
report 1 "$ok" "claude plugin validate and claude plugin test pass on a fresh HOME"

# 2. Without settings the defaults hold and configMissing is set; a mirror written as the pane writes it wins.
(
    py "$ROOT/tools/todos_config.py" --json > "$SCRATCH/defaults.json"
    cat "$SCRATCH/defaults.json"
    want="True|$H/src/notes|todos_|/tmp/claude-$(id -u)"
    got="$(json_get "'|'.join(str(x) for x in (v['configMissing'], v['notesDir'], v['prefix'], v['scratchRoot']))" "$SCRATCH/defaults.json")"
    echo "defaults: want $want, got $got"
    [ "$got" = "$want" ] && first=1 || first=0
    # The mirror the pane writes is the defaults of the colleague's options, with the kit at the plugin folder.
    py -c "import json, os, sys; sys.path.insert(0, sys.argv[1] + '/tools'); import todos_config as t; v = t.defaults({'login': 'ann', 'reposDir': sys.argv[2]}); v['kit'] = sys.argv[1]; os.makedirs(os.path.dirname(sys.argv[3]), exist_ok=True); json.dump(v, open(sys.argv[3], 'w'))" "$ROOT" "$REPOS" "$CONFIG"
    want="False|ann_|$REPOS|$NOTES|$ROOT"
    got="$(py "$ROOT/tools/todos_config.py" --json | json_get "'|'.join(str(x) for x in (v['configMissing'], v['prefix'], v['reposDir'], v['notesDir'], v['kit']))")"
    echo "written: want $want, got $got"
    [ "$first" = 1 ] && [ "$got" = "$want" ]
) > "$LOGS/check_2.log" 2>&1 && ok=1 || ok=0
report 2 "$ok" "todos_config.py: defaults and configMissing without settings, the user's values with them"

# 3. The connection check names what is missing, with the command that fixes it, and finds the repos.
(
    py "$ROOT/tools/connections.py" --local --json > "$SCRATCH/connections.json"
    cat "$SCRATCH/connections.json"
    rows="$(json_get "'\n'.join(r['name'] + '|' + r['status'] + '|' + r['fix'] for r in v['rows'])" "$SCRATCH/connections.json")"
    echo "$rows"
    grep -q '^odoo.com|missing|make a key at https://www.odoo.com/my/security' <<< "$rows" \
        && grep -q '^GitHub|missing|gh auth login' <<< "$rows" \
        && grep -q '^odoo|missing|.*/odoo remote add dev' <<< "$rows" \
        && grep -q '^enterprise|missing|.*/enterprise remote add dev' <<< "$rows" \
        && grep -q '^upgrade|ok|' <<< "$rows" \
        && grep -q '^Chrome|' <<< "$rows"
) > "$LOGS/check_3.log" 2>&1 && ok=1 || ok=0
report 3 "$ok" "connections.py: odoo.com, GitHub and the dev remotes of odoo and enterprise missing with their fix, upgrade ok, Chrome as found"

# 4. A refresh without key and sign-in says so in clear lines, and the merge writes the first todos.json.
(
    py "$ROOT/tools/todos_refresh.py"
    code=$?
    echo "refresh exit $code"
    [ "$code" = 0 ] && [ -f "$NOTES/todos_next.json" ] || exit 1
    py "$ROOT/tools/todos_merge.py" "$NOTES/todos_next.json"
    code=$?
    echo "merge exit $code"
    [ "$code" = 0 ] && [ -f "$NOTES/todos.json" ]
) > "$LOGS/check_4.log" 2>&1 && ok=1 || ok=0
grep -qiE 'odoo\.com|key' "$LOGS/check_4.log" && grep -qiE 'gh|github' "$LOGS/check_4.log" || ok=0
report 4 "$ok" "todos_refresh.py then todos_merge.py: clear lines for the missing key and gh, then todos.json"

# 5. Without a project id the candidates say where it goes.
(
    py "$ROOT/tools/candidates_refresh.py"
    echo "exit $?"
    cat "$NOTES/candidates.json"
    [ "$(json_get "v.get('missing')" "$NOTES/candidates.json")" = project ]
) > "$LOGS/check_5.log" 2>&1 && ok=1 || ok=0
grep -q 'project' "$LOGS/check_5.log" || ok=0
report 5 "$ok" "candidates_refresh.py with project 0: the hint and \"missing\": \"project\""

# 6. review.py makes the skeleton in the fresh notes folder.
(
    py "$ROOT/tools/review/review.py" new 1234567
    [ "$(json_get "v['task']" "$NOTES/task-1234567/review.json")" = 1234567 ]
) > "$LOGS/check_6.log" 2>&1 && ok=1 || ok=0
report 6 "$ok" "review.py new 1234567 writes the skeleton under the notes folder"

# 7. scratch-clean refuses a database without the prefix and a path outside the scratch root.
(
    py "$ROOT/bin/scratch-clean" db other_1234567_iter && exit 1
    py "$ROOT/bin/scratch-clean" dir /nonexistent-outside/x && exit 1
    exit 0
) > "$LOGS/check_7.log" 2>&1 && ok=1 || ok=0
grep -q 'only ann_\* scratch databases' "$LOGS/check_7.log" && grep -q 'only files and folders inside' "$LOGS/check_7.log" || ok=0
[ -s "$LOGS/db_calls.log" ] && ok=0
report 7 "$ok" "scratch-clean refuses other databases and paths outside the scratch root, with no database call"

# 8. odoo-browser without agent-browser gives the install line and starts no Chrome.
(
    sim bash "$ROOT/bin/odoo-browser" snapshot -i
    code=$?
    echo "exit $code"
    [ "$code" = 1 ] && [ ! -e "$H/.local/share/todos-pane/browser.pid" ]
) > "$LOGS/check_8.log" 2>&1 && ok=1 || ok=0
grep -q 'npm install --prefix ~/.local/share/agent-browser agent-browser' "$LOGS/check_8.log" || ok=0
report 8 "$ok" "odoo-browser without agent-browser: the install line, exit 1, no Chrome started"

# 9. The guard denies a push, and lets it through with the guard setting off.
(
    # The payload holds a push command as data, in a file of its own.
    payload="$(cat "$ROOT/tests/fixtures/guard_push.json")"
    out="$(sim python3 -I -B "$ROOT/hooks/guard.py" <<< "$payload")"
    echo "guard on: $out"
    [ "$(json_get "v['hookSpecificOutput']['permissionDecision']" <<< "$out")" = deny ] || exit 1
    cp "$CONFIG" "$SCRATCH/config.saved"
    py -c "import json, sys; v = json.load(open(sys.argv[1])); v['guard'] = False; json.dump(v, open(sys.argv[1], 'w'))" "$CONFIG"
    out="$(sim python3 -I -B "$ROOT/hooks/guard.py" <<< "$payload")"
    echo "guard off: [$out]"
    cp "$SCRATCH/config.saved" "$CONFIG"
    [ -z "$out" ]
) > "$LOGS/check_9.log" 2>&1 && ok=1 || ok=0
report 9 "$ok" "guard.py denies a push, and allows it with guard off"

# 10. The agent-end hook drops delegated on the row of the agent's task.
(
    session=$SCRATCH/projects/p/s1.jsonl
    mkdir -p "$SCRATCH/projects/p/s1/subagents"
    : > "$session"
    printf '%s' '{"description": "do todo 1234567 yourself", "finished": true, "agentType": "general-purpose"}' > "$SCRATCH/projects/p/s1/subagents/agent-a1.meta.json"
    py -c "import json, sys; v = json.load(open(sys.argv[1])); v.setdefault('items', []).append({'id': 'sim1', 'tasks': ['1234567'], 'name': 'Simulated row', 'action': 'Wait', 'delegated': True}); json.dump(v, open(sys.argv[1], 'w'))" "$NOTES/todos.json"
    printf '{"agent_id": "a1", "transcript_path": "%s"}' "$session" | sim python3 -I -B "$ROOT/hooks/agent_end.py" --via plugin
    echo "exit $?"
    cat "$NOTES/todos.json"
    [ "$(json_get "[i for i in v['items'] if i['id'] == 'sim1'][0].get('delegated', False)" "$NOTES/todos.json")" = False ]
) > "$LOGS/check_10.log" 2>&1 && ok=1 || ok=0
report 10 "$ok" "agent_end.py drops delegated when the agent of the task ends"

# 11. The mod's colleague tests, from the run of check 1.
block="$(awk '/^tests\/colleague\.test\.tsx:/{on=1; next} on && /^$/{exit} on' "$LOGS/mod.log")"
printf '%s\n' "$block" > "$LOGS/check_11.log"
passed="$(grep -c '^(pass)' <<< "$block")"
[ "$passed" -gt 0 ] && ! grep -q '^(fail)' <<< "$block" && ok=1 || ok=0
report 11 "$ok" "colleague.test.tsx: $passed tests of the fresh machine's list, candidates and header pass"

if [ "$FAILED" = 0 ]; then
    echo "all passed ($COUNT checks)"
else
    echo "$FAILED of $COUNT checks failed"
fi
exit "$((FAILED > 0))"
