#!/usr/bin/env python3
"""The one reader of the todos pane settings, for every script of the kit.

The pane writes its settings to <XDG_CONFIG_HOME or ~/.config>/todos-pane/config.json at each load.
TODOS_CONFIG names another file, which the tests use.
Without that file this module computes the defaults the pane computes, and sets configMissing.

Usage:
  todos_config.py --json            every value as JSON
  todos_config.py get KEY           one value; a list or an object as JSON
  todos_config.py --shell           shell assignments, for eval "$(python3 -I -B todos_config.py --shell)"
  todos_config.py handover-args     the fixed args of a hand-over workflow, as JSON
"""
import json
import os
import re
import shlex
import sys

VERSION = 1
PLUGIN = 'todos 0.2.0'
MISSING = 'No todos config yet: start Claude Code once with the todos plugin.'
DEFAULT_MIXES = [
    'Opus only | Opus only: the lead agent and every helper agent run on Opus.',
    'Opus lead, mixed helpers | mix: the lead on Opus, reviews on Opus, mechanical runs on Sonnet or Haiku.',
    'Sonnet only | Sonnet only: the lead agent and every helper agent run on Sonnet.',
]
DEFAULT_PORTS = '8781-8789'
MOST_MIXES = 9
# The names the shell form gives each value, for the kit's bash scripts.
SHELL_NAMES = {
    'kit': 'TODOS_KIT',
    'login': 'TODOS_LOGIN',
    'prefix': 'TODOS_PREFIX',
    'reposDir': 'TODOS_REPOS',
    'worktrees': 'TODOS_WORKTREES',
    'notesDir': 'TODOS_NOTES',
    'stateDir': 'TODOS_STATE',
    'project': 'TODOS_PROJECT',
    'ports': 'TODOS_PORTS',
    'opener': 'TODOS_OPENER',
    'editor': 'TODOS_EDITOR',
    'guard': 'TODOS_GUARD',
    'venv': 'TODOS_VENV',
    'pythonPath': 'TODOS_PYTHONPATH',
    'estimateStore': 'TODOS_ESTIMATES',
    'scratchRoot': 'TODOS_SCRATCH',
    'configMissing': 'TODOS_CONFIG_MISSING',
}


def home():
    return os.environ.get('HOME') or os.path.expanduser('~')


def expand(path, base=None):
    """A path with ~ written out, and without a trailing slash."""
    base = home() if base is None else base
    path = (path or '').strip()
    if path == '~':
        path = base
    elif path.startswith('~/'):
        path = base + path[1:]
    return re.sub(r'(.)/+$', r'\1', path)


def xdg(name, fallback):
    value = os.environ.get(name, '')
    return value if value.startswith('/') else os.path.join(home(), fallback)


def config_path():
    return os.environ.get('TODOS_CONFIG') or os.path.join(xdg('XDG_CONFIG_HOME', '.config'), 'todos-pane', 'config.json')


def prefix_of(login, user):
    """The scratch database prefix: the login, else the system user, else todos, as a safe lowercase name."""
    name = (login or user or 'todos').lower()
    return re.sub(r'[^a-z0-9_]', '_', name) + '_'


def parse_mixes(lines):
    """The mixes of label | line | note entries; an entry without a line is left out."""
    mixes = []
    for entry in lines or []:
        parts = [part.strip() for part in str(entry).split(' | ', 2)]
        if len(parts) < 2 or not parts[0] or not parts[1]:
            continue
        mixes.append({'label': parts[0], 'line': parts[1], 'note': parts[2] if len(parts) > 2 else ''})
    return mixes[:MOST_MIXES]


def defaults(options=None):
    """The settings the pane computes from these options and this environment, as its mirror holds them."""
    options = options or {}
    base = home()
    repos = expand(options.get('reposDir') or '~/src', base)
    notes = expand(options.get('notesDir') or '', base) or repos + '/notes'
    state = expand(options.get('stateDir') or '', base) or notes + '/state'
    config_dir = expand(os.environ.get('CLAUDE_CONFIG_DIR', '') or '~/.claude', base)
    transcripts = []
    seen = set()
    for folder in [expand(one, base) for one in options.get('transcriptDirs') or []] + [config_dir + '/projects']:
        real = os.path.realpath(folder)
        if folder and real not in seen:
            seen.add(real)
            transcripts.append(folder)
    venv = expand(options.get('venv') or '', base)
    if not venv and os.path.isdir(repos + '/odoo-venv'):
        venv = repos + '/odoo-venv'
    opener = (options.get('opener') or '').strip() or 'xdg-open'
    login = (options.get('login') or '').strip()
    return {
        'version': VERSION,
        'plugin': PLUGIN,
        'kit': os.path.join(xdg('XDG_DATA_HOME', '.local/share'), 'todos-pane', 'kit'),
        'login': login,
        'prefix': prefix_of(login, os.environ.get('USER', '')),
        'reposDir': repos,
        'worktrees': repos + '/worktrees',
        'notesDir': notes,
        'stateDir': state,
        'project': int(options.get('project') or 0),
        'mixes': parse_mixes(options.get('mixes')) or parse_mixes(DEFAULT_MIXES),
        'transcriptDirs': transcripts,
        'ports': (options.get('ports') or '').strip() or DEFAULT_PORTS,
        'opener': opener,
        'editor': (options.get('editor') or '').strip() or opener,
        'guard': bool(options.get('guard', True)),
        'venv': venv,
        'pythonPath': (options.get('pythonPath') or '').strip(),
        'showNewbieTasks': bool(options.get('showNewbieTasks', False)),
        'estimateStore': repos + '/task_estimates.db',
    }


def load():
    """The settings as the pane last wrote them, each missing key filled with its default."""
    path = config_path()
    values = defaults()
    try:
        with open(path, encoding='utf-8') as f:
            written = json.load(f)
        if not isinstance(written, dict):
            raise ValueError('not an object')
        values.update(written)
        values['configMissing'] = False
    except (OSError, ValueError):
        values['configMissing'] = True
    values['configPath'] = path
    values['scratchRoot'] = f'/tmp/claude-{os.getuid()}'
    return values


def need(values):
    """Stop the script when the pane never wrote its settings, which hold the user's login and project."""
    if values.get('configMissing'):
        sys.exit(MISSING)
    return values


def ports_of(text):
    """Every port of a range like 8781-8789 or a list like 8781,8790-8792."""
    found = []
    for part in re.split(r'[,\s]+', text or ''):
        bounds = part.split('-')
        if len(bounds) == 2 and all(one.isdigit() for one in bounds):
            found.extend(range(int(bounds[0]), int(bounds[1]) + 1))
        elif part.isdigit():
            found.append(int(part))
    return found


def span(ports):
    """A run of ports written as a range, or as a list when it has gaps."""
    if not ports:
        return ''
    if ports == list(range(ports[0], ports[-1] + 1)):
        return str(ports[0]) if len(ports) == 1 else f'{ports[0]}-{ports[-1]}'
    return ','.join(map(str, ports))


def handover_args(values):
    """The args of a hand-over that come from the settings: the lead gets the first two ports, the tests the next three, the browser the rest."""
    ports = ports_of(values['ports'])
    return {
        'kit': values['kit'],
        'notes': values['notesDir'],
        'prefix': values['prefix'],
        'repos': values['reposDir'],
        'worktrees': values['worktrees'],
        'venv': values['venv'],
        'pythonPath': values['pythonPath'],
        'leadPorts': span(ports[:2]),
        'testPorts': span(ports[2:5]),
        'browserPorts': span(ports[5:]),
    }


def text_of(value):
    if isinstance(value, bool):
        return 'true' if value else 'false'
    if isinstance(value, (list, dict)):
        return json.dumps(value, ensure_ascii=False)
    return str(value)


def main(args):
    values = load()
    if args == ['--json']:
        print(json.dumps(values, indent=1, ensure_ascii=False))
    elif len(args) == 2 and args[0] == 'get' and args[1] in values:
        print(text_of(values[args[1]]))
    elif args == ['--shell']:
        for key, name in SHELL_NAMES.items():
            print(f'{name}={shlex.quote(text_of(values[key]))}')
    elif args == ['handover-args']:
        print(json.dumps(handover_args(values), indent=1, ensure_ascii=False))
    else:
        sys.exit(__doc__)


if __name__ == '__main__':
    main(sys.argv[1:])
