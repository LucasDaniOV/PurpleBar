#!/bin/bash
# Tests push_lib.sh with fake commands that only write a line to a log, so nothing is ever sent.
# Run: bash tests/shell/test_push_lib.sh, from the repo root.
set -u

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../tools/review" && pwd)"
WORK="$(mktemp -d)"
export TODOS_DIR="$WORK"
# No task worktrees, and a 1 by 1 Before and After picture: the browser proof every push needs.
export REVIEW_WORKTREES="$WORK/no_worktrees"
LOG="$WORK/sent.log"
FAILED=0

mkdir -p "$WORK/task-1" "$WORK/no_worktrees"
for name in before after; do
    printf '\x89PNG\r\n\x1a\n' > "$WORK/$name.png"
done
echo 'echo check' > "$WORK/check.sh"

# The fake send script: part b fails while the file fail_b exists.
# While half_b exists, its first command fails and its second would still write the line.
write_script() {
    cat > "$WORK/fake_send.sh" <<'SH'
set -euo pipefail
source "$LIB"
review_task "${TASK:-1}"
bash "$WORK/check.sh"
fake_out() { echo "$1" >> "$LOG"; }
fake_b() {
    if [ -e "$WORK/fail_b" ]; then return 7; fi
    if [ -e "$WORK/half_b" ]; then false; fi
    echo b >> "$LOG"
}
send "First thing" out.a -- fake_out a
send "Second thing" out.b -- fake_b
echo "end reached"
SH
}

# A review whose run step names the two scripts, with a practice run recorded on them as they are.
reset() {
    : > "$LOG"
    write_script
    cat > "$WORK/task-1/review.json" <<JSON
{"task": "1", "updated": "2026-11-19T12:00:00Z",
 "proof": {"media": [{"title": "Before: blocked", "image": "$WORK/before.png"}, {"title": "After: paid", "image": "$WORK/after.png"}]},
 "next": [
 {"id": "out", "kind": "run", "label": "Upload", "send": "$WORK/fake_send.sh", "check": "$WORK/check.sh", "practice": null, "done": null,
  "parts": [{"id": "a", "label": "First", "done": null}, {"id": "b", "label": "Second", "done": null}]}
]}
JSON
    python3 "$HERE/review.py" practice 1 out --ok > /dev/null || { echo "FAIL: the practice run of the fake scripts was refused"; FAILED=1; }
}

run() {
    OUT="$(LIB="$HERE/push_lib.sh" WORK="$WORK" LOG="$LOG" REVIEW_PY="${FAKE_PY:-}" bash "$WORK/fake_send.sh" 2>&1)"
    CODE=$?
}

expect() {
    if [ "$2" = "$3" ]; then
        echo "ok: $1"
    else
        echo "FAIL: $1: wanted '$3', got '$2'"
        FAILED=1
    fi
}

has() {
    case "$2" in
        *"$3"*) echo "ok: $1" ;;
        *) echo "FAIL: $1: '$3' not in '$2'"; FAILED=1 ;;
    esac
}

state() {
    python3 "$HERE/review.py" state 1 "$1"
}

reset
run
expect "a full run ends with 0" "$CODE" 0
expect "both commands ran once, in order" "$(tr '\n' ' ' < "$LOG")" "a b "
has "the label is printed" "$OUT" "First thing"
expect "part a is recorded" "$(state out.a)" done
expect "the step is done after its last part" "$(state out)" done

run
expect "a second run ends with 0" "$CODE" 0
expect "a second run sends nothing again" "$(tr '\n' ' ' < "$LOG")" "a b "
has "a second run says so" "$OUT" "already done: First thing"

reset
touch "$WORK/fail_b"
run
expect "a failing command gives its exit code" "$CODE" 7
has "it names where it stopped" "$OUT" "STOPPED at: Second thing"
expect "the script stops there" "${OUT##*end reached*}" "$OUT"
expect "the part sent before the failure is recorded" "$(state out.a)" done
expect "the failed part stays open" "$(state out.b)" open
expect "the step stays open" "$(state out)" open

mv "$WORK/fail_b" "$WORK/fail_b.off"
run
expect "the run after a failure ends with 0" "$CODE" 0
expect "it sends only what was left" "$(tr '\n' ' ' < "$LOG")" "a b "

reset
touch "$WORK/half_b"
run
rm "$WORK/half_b"
expect "a helper whose first command fails stops the script" "$CODE" 1
expect "and the rest of the helper did not run" "$(tr '\n' ' ' < "$LOG")" "a "
expect "and its part stays open" "$(state out.b)" open

reset
echo '# changed after the practice run' >> "$WORK/fake_send.sh"
run
expect "a script changed after its practice run stops before the first send" "$CODE" 4
expect "and sends nothing" "$(tr '\n' ' ' < "$LOG")" ""
has "and says why" "$OUT" "a script changed after its practice run"

reset
python3 "$HERE/review.py" practice 1 out --fail > /dev/null
run
expect "a failed practice run stops before the first send" "$CODE" 4
expect "and sends nothing either" "$(tr '\n' ' ' < "$LOG")" ""

# A review.py that crashes ends with 1, as it does for an open step, and that must not read as open.
reset
python3 "$HERE/review.py" done 1 out.a > /dev/null
cat > "$WORK/broken.py" <<'PY'
import sys
if sys.argv[1] == 'ready':
    print('ready')
else:
    sys.exit('boom')
PY
FAKE_PY="$WORK/broken.py"
run
FAKE_PY=""
expect "a review.py that cannot say the state stops the script" "$CODE" 2
expect "and a part already sent is not sent again" "$(tr '\n' ' ' < "$LOG")" ""

reset
OUT="$(LIB="$HERE/push_lib.sh" WORK="$WORK" bash -c 'set -euo pipefail; source "$LIB"; send "Lost" out.a -- touch "$WORK/never"' 2>&1)"
CODE=$?
expect "a send without a task stops" "$CODE" 2
has "and says what the script lacks" "$OUT" "must call review_task"
expect "and runs nothing" "$([ -e "$WORK/never" ] && echo ran || echo not)" not

reset
chmod a-w "$WORK/task-1"
run
chmod u+w "$WORK/task-1"
expect "a send that cannot be recorded stops with 3" "$CODE" 3
has "and warns not to run again" "$OUT" "do not run this again"
expect "nothing after it ran" "$(tr '\n' ' ' < "$LOG")" "a "

expect "the lib holds no practice mode" "$(grep -c 'DRY' "$HERE/push_lib.sh")" 0

rm -rf "$WORK"
if [ "$FAILED" -ne 0 ]; then
    echo "FAILED"
    exit 1
fi
echo "all passed"
