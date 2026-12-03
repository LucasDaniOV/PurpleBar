#!/usr/bin/env python3
"""SubagentStop hook: clear the "agent on it" mark of a todo row when the agent working on it ends.

Without it, rows kept showing "in progress, agent on it" once their agent had finished.
It reads the hook input on stdin, finds the finished agent's description in its .meta.json, and takes the task numbers in it.
Every row of todos.json in the notes folder whose tasks hold one of them loses `delegated`, unless another agent on the same task still runs.
Workflow agents and the pane's own page agents are skipped, since a workflow keeps its row until the whole run ends.
Each call writes one log line that names its caller: --via plugin from the plugin's hooks.json, settings otherwise.
It never fails the session: any error is logged and the hook exits 0.
"""
import datetime
import glob
import json
import os
import re
import sys
import tempfile

# The kit may be a plugin folder that sessions watch, so no bytecode is written next to its files.
sys.dont_write_bytecode = True
sys.path.insert(0, os.path.join(os.path.dirname(os.path.dirname(os.path.realpath(__file__))), 'tools'))
import todos_config  # noqa: E402

NOTES = todos_config.load()['notesDir']
# TODOS_FILE and TODOS_HOOK_LOG name other files, which the tests use.
TODOS = os.environ.get('TODOS_FILE', os.path.join(NOTES, 'todos.json'))
LOG = os.environ.get('TODOS_HOOK_LOG', os.path.join(NOTES, 'todos_subagent_stop.log'))
VIA = sys.argv[sys.argv.index('--via') + 1] if '--via' in sys.argv[1:-1] else 'settings'
TASK = re.compile(r'(?<!\d)(\d{7})(?!\d)')
SKIP_TYPES = {'todos:review'}


def log(text):
    os.makedirs(os.path.dirname(LOG), exist_ok=True)
    with open(LOG, 'a', encoding='utf-8') as f:
        f.write(f"{datetime.datetime.now(datetime.timezone.utc):%Y-%m-%dT%H:%M:%SZ} via {VIA}: {text}\n")


def meta_path(data):
    """The .meta.json of the finished agent, from the hook input, or None."""
    agent_path = data.get('agent_transcript_path') or ''
    if agent_path.endswith('.jsonl'):
        candidate = agent_path[:-len('.jsonl')] + '.meta.json'
        if os.path.isfile(candidate):
            return candidate
    agent_id = data.get('agent_id') or ''
    session_path = data.get('transcript_path') or ''
    if agent_id and session_path.endswith('.jsonl'):
        folder = session_path[:-len('.jsonl')]
        for candidate in (os.path.join(folder, 'subagents', f'agent-{agent_id}.meta.json'),
                          os.path.join(folder, 'subagents', f'{agent_id}.meta.json')):
            if os.path.isfile(candidate):
                return candidate
    return None


def running_tasks(subagents_dir, own_meta):
    """Task numbers of the other agents of the session that have not finished."""
    tasks = set()
    for path in glob.glob(os.path.join(subagents_dir, '*.meta.json')):
        if os.path.samefile(path, own_meta):
            continue
        try:
            with open(path, encoding='utf-8') as f:
                meta = json.load(f)
        except (OSError, ValueError):
            continue
        if not meta.get('finished') and meta.get('agentType') not in SKIP_TYPES:
            tasks |= set(TASK.findall(meta.get('description') or ''))
    return tasks


def main():
    raw = sys.stdin.read()
    data = json.loads(raw or '{}')
    path = meta_path(data)
    if not path:
        log(f"no meta found, input keys {sorted(data)}")
        return
    if f'{os.sep}workflows{os.sep}' in path:
        log('a workflow agent ended, its row stays until the run ends')
        return
    with open(path, encoding='utf-8') as f:
        meta = json.load(f)
    if meta.get('agentType') in SKIP_TYPES:
        log(f"{meta.get('agentType')} agent ended, skipped")
        return
    tasks = set(TASK.findall(meta.get('description') or ''))
    if not tasks:
        log(f"{meta.get('description')!r} ended, no task number in it")
        return
    tasks -= running_tasks(os.path.dirname(path), path)
    if not tasks:
        log(f"{meta.get('description')!r}: another agent still works on the same task, row kept")
        return
    if not os.path.exists(TODOS):
        log(f"{meta.get('description')!r} ended, no todo list yet")
        return
    with open(TODOS, encoding='utf-8') as f:
        todos = json.load(f)
    cleared = []
    for item in todos.get('items', []):
        if not item.get('delegated') or not tasks & set(item.get('tasks') or []):
            continue
        # A workflow owns its row until the whole run ends: its run is a task output file of a workflow.
        if re.search(r'/tasks/w[a-z0-9]+\.output$', item.get('run') or ''):
            continue
        item.pop('delegated', None)
        item.pop('run', None)
        cleared.append(item.get('id'))
    if not cleared:
        log(f"{meta.get('description')!r} ended, no delegated row of tasks {', '.join(sorted(tasks))}")
        return
    fd, tmp = tempfile.mkstemp(dir=os.path.dirname(TODOS), prefix='.todos-', suffix='.json')
    with os.fdopen(fd, 'w', encoding='utf-8') as f:
        json.dump(todos, f, indent=1, ensure_ascii=False)
        f.write('\n')
    os.chmod(tmp, 0o664)
    os.replace(tmp, TODOS)
    log(f"{meta.get('description')!r} ended: cleared delegated on {', '.join(cleared)}")


if __name__ == '__main__':
    try:
        main()
    except Exception as error:
        try:
            log(f"error {type(error).__name__}: {error}")
        except OSError:
            pass
    sys.exit(0)
