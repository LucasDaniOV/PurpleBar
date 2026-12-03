#!/usr/bin/env bash
# Builds <prefix>tpl_be_<branch>, the ready-made Belgian payroll database that prepare.sh copies.
# Usage: templates.sh <branch>, for example templates.sh master or templates.sh 20.0.
# The build itself lives in ../db/templates.sh, shared with test_db.sh; docs/db.md of the kit says more.
exec "$(dirname "$(realpath "${BASH_SOURCE[0]}")")/../db/templates.sh" "${1:?usage: templates.sh <branch>}" be
