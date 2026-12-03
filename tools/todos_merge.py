#!/usr/bin/env python3
"""Write a new todo sweep into todos.json without losing what is already there.

Usage: python3 "$TODOS_KIT/tools/todos_merge.py" NEW.json [--keep-checked] [--drop-open]

NEW.json holds the new sweep as {"checked", "note", "items"}.
An item keeps the done, removed, delegated, ready, waiting, kept and started flags it had, unless the new item sets them itself.
It keeps its review file the same way, as review.py sync wrote it, and counts the open decisions in that file again.
An item that comes back after it was archived gets its flags from the archive the same way.
Items the new sweep leaves out move to todos_archive.json with the date they left.
The old file is copied to todos_backups/ first, and the last 30 copies are kept.
With --keep-checked the file keeps the time of the last refresh, for a write that is not a refresh.
A sweep that leaves out 3 or more open rows writes nothing, since it is most likely a file that holds only the changed rows; --drop-open writes it anyway.
"""
import glob
import json
import os
import shutil
import sys
import tempfile
import time

# The kit may be a plugin folder that sessions watch, so no bytecode is written next to its files.
sys.dont_write_bytecode = True
sys.path.insert(0, os.path.dirname(os.path.realpath(__file__)))
import todos_config  # noqa: E402

# TODOS_DIR names another notes folder, which the tests use.
NOTES = os.environ.get('TODOS_DIR') or todos_config.load()['notesDir']
FILE = os.path.join(NOTES, 'todos.json')
ARCHIVE = os.path.join(NOTES, 'todos_archive.json')
BACKUPS = os.path.join(NOTES, 'todos_backups')
# kept marks a row the owner brought back with u, which the pane then never marks done by itself.
# started names the step of Claude's the pane handed over last, so no session starts it again.
FLAGS = ('done', 'removed', 'delegated', 'ready', 'waiting', 'kept', 'started', 'run')
# The task tags the last refresh read: a row whose task carries the MVP tag gets mvp.
TAGS = os.path.join(NOTES, 'todos_task_tags.json')
# A count of 0 open decisions is a value to keep, unlike a false flag.
REVIEW = ('review', 'decisions')
KEEP = 30


def read(path):
    if not os.path.exists(path):
        return {'items': []}
    with open(path) as f:
        return json.load(f)


# The pane writes the owner's answers into the review file, so its count beats one a sweep copied before he answered.
def open_decisions(path):
    try:
        with open(os.path.expanduser(path), encoding='utf-8') as f:
            decisions = json.load(f).get('decisions') or []
    except (OSError, ValueError, AttributeError):
        return None
    if not isinstance(decisions, list):
        return None
    return sum(1 for decision in decisions if isinstance(decision, dict) and not decision.get('answer'))


# The pane polls the file, so it must never see one half written.
def write(path, data):
    fd, tmp = tempfile.mkstemp(dir=os.path.dirname(path), prefix='.todos-', suffix='.json')
    with os.fdopen(fd, 'w') as f:
        json.dump(data, f, indent=1, ensure_ascii=False)
        f.write('\n')
    os.replace(tmp, path)


# A refresh that wrote only its changed rows would archive every other open row.
MOST_OPEN_DROPPED = 2


def main(new_path, keep_checked=False, drop_open=False):
    with open(new_path) as f:
        new = json.load(f)
    ids = [item['id'] for item in new['items']]
    if len(ids) != len(set(ids)):
        sys.exit('Two items share an id; nothing was written.')
    old = read(FILE)
    leaving = [item['id'] for item in old['items'] if item['id'] not in set(ids) and not item.get('done') and not item.get('removed')]
    if len(leaving) > MOST_OPEN_DROPPED and not drop_open:
        sys.exit(f'The new sweep leaves out {len(leaving)} open rows ({", ".join(leaving)}); nothing was written. '
                 'A sweep holds the whole list: start from every current row. Add --drop-open if they really are finished.')
    archive = read(ARCHIVE)
    stamp = time.strftime('%Y-%m-%d %H:%M:%S')
    os.makedirs(NOTES, exist_ok=True)
    # The refresh compares against checkedAt, and the pane shows checked.
    new['checkedAt'] = time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime())
    new['checked'] = time.strftime('%d %b %Y %H:%M')
    # A new stamp would hide the news since the last refresh from the next one, and end the pane's refreshing state.
    if keep_checked:
        new.update({key: old[key] for key in ('checkedAt', 'checked') if key in old})

    if os.path.exists(FILE):
        os.makedirs(BACKUPS, exist_ok=True)
        shutil.copy2(FILE, os.path.join(BACKUPS, f'todos-{time.strftime("%Y%m%d-%H%M%S")}-{time.time_ns() % 10**9:09d}.json'))
        for stale in sorted(glob.glob(os.path.join(BACKUPS, 'todos-*.json')))[:-KEEP]:
            os.remove(stale)

    tags = read(TAGS) if os.path.exists(TAGS) else {}
    known = {item['id']: item for item in archive['items']}
    known.update({item['id']: item for item in old['items']})
    for item in new['items']:
        before = known.get(item['id'], {})
        for flag in FLAGS:
            if flag not in item and before.get(flag):
                item[flag] = before[flag]
        for key in REVIEW:
            if key not in item and key in before:
                item[key] = before[key]
        known_tags = [tags[str(t)] for t in item.get('tasks', []) if str(t) in tags]
        if known_tags:
            if any(tag.strip().upper() == 'MVP' for one in known_tags for tag in one):
                item['mvp'] = True
            else:
                item.pop('mvp', None)
        elif before.get('mvp') and 'mvp' not in item:
            item['mvp'] = True
        count = open_decisions(item['review']) if item.get('review') else None
        if count is not None:
            item['decisions'] = count

    kept = set(ids)
    gone = [dict(item, archived=stamp) for item in old['items'] if item['id'] not in kept]
    if gone:
        archive['items'].extend(gone)
        write(ARCHIVE, archive)
    write(FILE, new)
    print(f'{len(new["items"])} items written, {len(gone)} moved to the archive, old file backed up.')


if __name__ == '__main__':
    args = [arg for arg in sys.argv[1:] if arg not in ('--keep-checked', '--drop-open')]
    if len(args) != 1:
        sys.exit(__doc__)
    main(args[0], keep_checked='--keep-checked' in sys.argv[1:], drop_open='--drop-open' in sys.argv[1:])
