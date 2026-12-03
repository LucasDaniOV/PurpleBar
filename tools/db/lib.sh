# Shared by templates.sh, test_db.sh and ../video/prepare.sh; source it, never run it.
# The code sits next to this file, and the state (locks, logs, stamps) in the db folder of the tool state folder of the todos settings.
DBCODE=$(dirname "$(realpath "${BASH_SOURCE[0]}")")
eval "$(python3 -I -B "$DBCODE/../todos_config.py" --shell)"
# Without the settings the prefix would come from the system user, and the scripts would build and copy templates under other names.
if [ "${TODOS_CONFIG_MISSING:-true}" != false ]; then
    echo "Stopped: no todos config yet; start Claude Code once with the todos plugin." >&2
    exit 1
fi
PREFIX=$TODOS_PREFIX
DBTOOLS=$TODOS_STATE/db
# The person's own scratch-clean wins over the kit's, as on the PATH of a session.
SCRATCH_CLEAN=$(command -v scratch-clean || realpath "$DBCODE/../../bin/scratch-clean")
case ${XDG_DATA_HOME:-} in
    /*) FS=$XDG_DATA_HOME/Odoo/filestore ;;
    *) FS=$HOME/.local/share/Odoo/filestore ;;
esac
MAX_AGE=$((3 * 24 * 3600))
# After a failed install, rebuilds of that template wait this long, and copies use the old template meanwhile.
FAIL_WAIT=$((6 * 3600))
# Some locales write decimals with a comma, which printf and bc disagree on.
export LC_NUMERIC=C
mkdir -p "$DBTOOLS/locks" "$DBTOOLS/logs" "$DBTOOLS/stamps" "$FS"

# <prefix>tpl_<variant>_<branch>, dots in the branch become underscores.
tpl_name() {
    # A saas branch has a dash, which scratch-clean refuses in a database name.
    local tag=${1//./_}
    echo "${PREFIX}tpl_${2}_${tag//-/_}"
}

# The Python that runs odoo-bin: the virtualenv and the extra PYTHONPATH of the settings, each when set.
odoo_env() {
    if [ -n "$TODOS_VENV" ]; then
        # shellcheck disable=SC1091
        source "$TODOS_VENV/bin/activate"
    fi
    if [ -n "$TODOS_PYTHONPATH" ]; then
        export PYTHONPATH=$TODOS_PYTHONPATH${PYTHONPATH:+:$PYTHONPATH}
    fi
}

db_exists() {
    psql -d postgres -Atc "SELECT 1 FROM pg_database WHERE datname = '$1'" | grep -qx 1
}

# A template is fresh when its database exists and its stamp is less than three days old.
tpl_fresh() {
    local stamp=$DBTOOLS/stamps/$1.stamp
    db_exists "$1" && [ -f "$stamp" ] && [ $(( $(date +%s) - $(stat -c %Y "$stamp") )) -lt "$MAX_AGE" ]
}

# True when the last install of this template failed less than FAIL_WAIT ago and no good build came after it.
tpl_failed_recently() {
    local failed=$DBTOOLS/stamps/$1.failed stamp=$DBTOOLS/stamps/$1.stamp
    [ -f "$failed" ] && [ $(( $(date +%s) - $(stat -c %Y "$failed") )) -lt "$FAIL_WAIT" ] \
        && { [ ! -f "$stamp" ] || [ "$failed" -nt "$stamp" ]; }
}

# The build line of a template's stamp, or "no stamp".
tpl_built() {
    local stamp=$DBTOOLS/stamps/$1.stamp
    if [ -f "$stamp" ]; then
        grep -o 'built=[^ ]*' "$stamp"
    else
        echo "no stamp"
    fi
}

# The Odoo series of an odoo checkout, for example 20.0 or 20.1 for master.
serie_of() {
    python3 -c 'import sys; ns = {}; exec(sys.stdin.read(), ns); print(ns["serie"])' < "$1/odoo/release.py"
}

# Prints the modules of a comma-separated list that are not installed in a database, with their state.
not_installed() {
    local installed m state
    installed=$(psql -d "$1" -Atc "SELECT name || ' ' || state FROM ir_module_module")
    for m in ${2//,/ }; do
        if ! grep -qx "$m installed" <<< "$installed"; then
            state=$(grep "^$m " <<< "$installed" | cut -d' ' -f2) || true
            echo "$m (${state:-not found})"
        fi
    done
}

# Stops when the disk that holds the databases and filestores has less than 8 GB free.
disk_guard() {
    local free
    # df returns 1 when one of the paths is missing, and still prints the others.
    free=$(df --output=avail -B1 "$FS" "$HOME" /var/lib/postgresql 2>/dev/null | tail -n +2 | tr -d ' ' | sort -n | head -1) || true
    if ! [[ $free =~ ^[0-9]+$ ]]; then
        echo "Stopped: df gave no free space figure for $FS and $HOME." >&2
        exit 1
    fi
    if [ "$free" -lt $((8 * 1024 ** 3)) ]; then
        echo "Stopped: only $((free / 1024 ** 3)) GB free on disk, and a test database needs at least 8 GB. Free some space first." >&2
        exit 1
    fi
}
