#!/bin/bash
# Sourced by every send script of a hand-over: source "$TODOS_KIT/tools/review/push_lib.sh".
# Each thing that goes out runs through the function send, which records it in the review file right after.
# A second run of the same script then skips what already went out.
# This file holds no command that sends and has no practice mode.
# The practice run is the check script, which the send script runs first.

REVIEW_PY="${REVIEW_PY:-$(dirname "$(readlink -f "${BASH_SOURCE[0]}")")/review.py}"
REVIEW_TASK=""
# The run steps this run already asked review.py about.
REVIEW_READY=""

# review_task <task> names the task whose review file the sends are recorded in.
review_task() {
    REVIEW_TASK="$1"
}

# send "<plain label>" <step>[.<part>] -- <command...> runs the command once and records it.
send() {
    local label="${1:-}" step="${2:-}" state="" code=0 why="" had_e=0
    if [ -z "$REVIEW_TASK" ]; then
        echo "STOPPED at: $label (the script must call review_task <task> first)"
        exit 2
    fi
    if [ "${3:-}" != "--" ] || [ $# -lt 4 ]; then
        echo "STOPPED at: $label (write it as: send \"label\" step.part -- command)"
        exit 2
    fi
    shift 3
    # The owner may start the script long after the page offered it.
    # So the practice run is checked again here, against both scripts as they are now.
    case " $REVIEW_READY " in
        *" ${step%%.*} "*) ;;
        *)
            if ! why="$(python3 "$REVIEW_PY" ready "$REVIEW_TASK" "${step%%.*}" "${BASH_SOURCE[1]:-}" 2>&1)" || [ "$why" != "ready" ]; then
                echo "STOPPED before: $label ($why), nothing more was sent, so hand the task back to Claude"
                exit 4
            fi
            REVIEW_READY="$REVIEW_READY ${step%%.*}"
            ;;
    esac
    # Only the word decides: a review.py that crashes also ends with 1, and must never read as open.
    state="$(python3 "$REVIEW_PY" state "$REVIEW_TASK" "$step" 2>/dev/null || true)"
    if [ "$state" = "done" ]; then
        echo "already done: $label"
        return 0
    fi
    # A send that the review file cannot record would go out again on the next run.
    if [ "$state" != "open" ]; then
        echo "STOPPED at: $label (the review file of task $REVIEW_TASK has no step $step)"
        exit 2
    fi
    echo "$label"
    # Inside an || list the shell ignores set -e, and a helper that fails halfway would count as sent.
    case $- in *e*) had_e=1 ;; esac
    set +e
    ( set -e; "$@" )
    code=$?
    [ "$had_e" -eq 1 ] && set -e
    if [ "$code" -ne 0 ]; then
        echo "STOPPED at: $label"
        exit "$code"
    fi
    if ! python3 "$REVIEW_PY" done "$REVIEW_TASK" "$step" --by script >/dev/null; then
        echo "STOPPED after: $label went out but could not be recorded, so do not run this again and tell Claude"
        exit 3
    fi
}
