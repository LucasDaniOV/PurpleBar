#!/usr/bin/env python3
"""Checks the five connections the todos kit needs: odoo.com, GitHub, the git remotes, the repos folder and Chrome.

Each row says ok, missing or failed, what was found, and one command or step that fixes it.
--local reads files and runs version commands only; without it the check also calls odoo.com and GitHub and starts Chrome headless.
Nothing here writes, and the odoo.com key is never printed.

Usage:
  connections.py [--local] [--json]
"""
import json
import os
import re
import shutil
import socket
import stat
import subprocess
import sys
import tempfile
import time
import xmlrpc.client

# The kit may be a plugin folder that sessions watch, so no bytecode is written next to its files.
sys.dont_write_bytecode = True
sys.path.insert(0, os.path.dirname(os.path.realpath(__file__)))
import todos_config  # noqa: E402

KEY_FILE = os.path.join(todos_config.home(), '.config', 'odoo-tasks', 'credentials.json')
CHROMES = ('google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser')
AGENT_BROWSER = '~/.local/share/agent-browser/node_modules/.bin/agent-browser'
# The file of the settings beyond the three of /config, where the pane reads it.
SETTINGS_FILE = os.path.join(todos_config.xdg('XDG_CONFIG_HOME', '.config'), 'todos-pane', 'settings.json')
REPOS = ('odoo', 'enterprise', 'upgrade')
NODE_MIN = 22
ORDER = {'ok': 0, 'missing': 1, 'failed': 2}


def tilde(path):
    home = todos_config.home()
    return '~' + path[len(home):] if path.startswith(home + '/') else path


def run(argv, timeout=10, cwd=None):
    """The exit code and the output of a command, or 127 and why when it could not run."""
    try:
        done = subprocess.run(argv, capture_output=True, text=True, timeout=timeout, cwd=cwd, stdin=subprocess.DEVNULL)
    except (OSError, subprocess.TimeoutExpired) as error:
        return 127, '', str(error)
    return done.returncode, done.stdout, done.stderr


def row(name, problems, details):
    """One row: the worst status of its problems, every detail, and the fix of the first problem with that status."""
    status = max((one[0] for one in problems), key=ORDER.get, default='ok')
    fix = next((one[1] for one in problems if one[0] == status), '')
    return {'name': name, 'status': status, 'details': ' · '.join(one for one in details if one), 'fix': fix if status != 'ok' else ''}


def odoo_com(values, full):
    key_fix = f"python3 {tilde(values['kit'])}/skills/odoo-com-tasks/refresh_api_key.py --set - --login <your odoo.com email>"
    creds, source, problems, details = {}, '', [], []
    if os.path.exists(KEY_FILE):
        try:
            with open(KEY_FILE, encoding='utf-8') as f:
                creds = json.load(f)
            source = 'key file'
        except (OSError, ValueError) as error:
            problems.append(('failed', key_fix))
            details.append(f'{tilde(KEY_FILE)} cannot be read: {error}')
        mode = stat.S_IMODE(os.stat(KEY_FILE).st_mode)
        if mode & 0o077:
            problems.append(('failed', f'chmod 600 {tilde(KEY_FILE)}'))
            details.append(f'key file mode {mode:o}, readable by others')
        elif source:
            source = 'key file, mode 600'
    for key, env in (('url', 'ODOO_URL'), ('db', 'ODOO_DB'), ('login', 'ODOO_LOGIN'), ('api_key', 'ODOO_API_KEY')):
        if os.environ.get(env):
            creds[key] = os.environ[env]
            if key == 'api_key':
                source = 'ODOO_API_KEY'
    url = creds.get('url') or 'https://www.odoo.com'
    if not creds.get('api_key'):
        return row('odoo.com', [('missing', key_fix)], ['no key file and no ODOO_API_KEY'])
    missing = [key for key in ('login', 'db') if not creds.get(key)]
    if missing:
        problems.append(('missing', key_fix))
        details.append('no ' + ' and no '.join('database' if key == 'db' else key for key in missing))
    else:
        details.insert(0, f"{creds['login']}, database {creds['db']}")
    details.append(source)
    if full and not missing:
        socket.setdefaulttimeout(15)
        started = time.monotonic()
        try:
            common = xmlrpc.client.ServerProxy(f'{url}/xmlrpc/2/common')
            uid = common.authenticate(creds['db'], creds['login'], creds['api_key'], {})
            if not uid:
                raise PermissionError('the key or the login was refused')
            models = xmlrpc.client.ServerProxy(f'{url}/xmlrpc/2/object')
            models.execute_kw(creds['db'], uid, creds['api_key'], 'res.users', 'read', [[uid]], {'fields': ['login']})
            details.append(f'test call {time.monotonic() - started:.1f} s')
        except (OSError, xmlrpc.client.Error, PermissionError) as error:
            problems.append(('failed', key_fix))
            details.append(f'test call failed: {str(error)[:120]}')
    return row('odoo.com', problems, details)


def github(full):
    fix = 'gh auth login, then gh auth setup-git'
    if not shutil.which('gh'):
        return row('GitHub', [('missing', 'install the GitHub CLI (gh), then gh auth login and gh auth setup-git')], ['gh is not on PATH'])
    problems, details = [], []
    if os.environ.get('GH_TOKEN') or os.environ.get('GITHUB_TOKEN'):
        details.append('gh uses the token of GH_TOKEN or GITHUB_TOKEN')
    else:
        code, out, _ = run(['gh', 'config', 'get', '-h', 'github.com', 'user'])
        if code != 0 or not out.strip():
            return row('GitHub', [('missing', fix)], ['gh is not signed in'])
        details.append(f'gh signed in as {out.strip()}')
    if full:
        code, _, err = run(['gh', 'auth', 'status', '--hostname', 'github.com'], timeout=30)
        if code != 0:
            problems.append(('failed', fix))
            details.append(f"gh auth status failed: {(err.strip().splitlines() or ['no answer'])[-1][:120]}")
        else:
            readable = []
            for repo in ('odoo/odoo', 'odoo/enterprise'):
                code, out, _ = run(['gh', 'api', f'repos/{repo}', '--jq', '.permissions.pull'], timeout=30)
                if code == 0 and out.strip() == 'true':
                    readable.append(repo)
                else:
                    problems.append(('failed', f'ask for read access to {repo} on GitHub'))
                    details.append(f'cannot read {repo}')
            if readable:
                details.append('reads ' + ' and '.join(readable))
    return row('GitHub', problems, details)


def checkouts(values):
    """The Odoo repos found in the repos folder, as git checkouts."""
    return [name for name in REPOS if os.path.exists(os.path.join(values['reposDir'], name, '.git'))]


def git_remotes(values):
    found = checkouts(values)
    if not found:
        return row('git remotes', [('missing', 'see the repos folder row')], [f"no odoo, enterprise or upgrade checkout in {tilde(values['reposDir'])}"])
    details, lacking = [], []
    for name in found:
        code, out, _ = run(['git', '-C', os.path.join(values['reposDir'], name), 'remote', '-v'])
        # Branches of odoo and enterprise go to the odoo-dev forks, and upgrade branches go to odoo/upgrade itself.
        owners = 'odoo-dev|odoo' if name == 'upgrade' else 'odoo-dev'
        hit = next((line.split() for line in out.splitlines() if re.search(rf'[:/]({owners})/{name}(\.git)?\s', line)), None) if code == 0 else None
        if hit:
            details.append(f"{name}: {hit[0]} → {re.search(rf'({owners})/{name}', hit[1]).group(0)}")
        else:
            lacking.append(name)
    if not lacking:
        return row('git remotes', [], details)
    first = lacking[0]
    fix = f"git -C {tilde(values['reposDir'])}/{first} remote add dev git@github.com:odoo-dev/{first}.git"
    if len(lacking) > 1:
        fix += f" (same for {', '.join(lacking[1:])})"
    return row('git remotes', [('missing', fix)], [f"{' and '.join(lacking)} {'has' if len(lacking) == 1 else 'have'} no remote on odoo-dev"] + details)


def repos_folder(values):
    repos = values['reposDir']

    def clone(name):
        return f'git clone git@github.com:odoo/{name}.git {tilde(repos)}/{name}, or set the folder in /config'
    if not os.path.isdir(repos):
        return row('repos folder', [('missing', clone('odoo') + ', then the same for enterprise')], [f'{tilde(repos)} does not exist'])
    problems, present = [], []
    for name, marker in (('odoo', 'odoo-bin'), ('enterprise', 'web_enterprise'), ('upgrade', '')):
        if os.path.exists(os.path.join(repos, name, marker)):
            present.append(name)
        elif name != 'upgrade':
            problems.append(('missing', clone(name)))
    details = [f"{tilde(repos)}: {', '.join(present) or 'no Odoo repo'}"]
    if 'upgrade' not in present:
        details.append('no upgrade (optional)')
    for name in ('odoo', 'enterprise'):
        if name not in present:
            details.append(f'no {name}')
    venv = values.get('venv') or ''
    if venv and not os.path.isdir(venv):
        problems.append(('missing', f'python3 -m venv {tilde(venv)}, then install odoo/requirements.txt into it, or clear venv in {tilde(SETTINGS_FILE)}'))
        details.append(f'venv {tilde(venv)} does not exist')
    else:
        details.append(f'venv {tilde(venv)}' if venv else 'no venv')
    return row('repos folder', problems, details)


def chrome(full):
    binary = next((one for one in CHROMES if shutil.which(one)), '')
    problems, details = [], []
    if not binary:
        problems.append(('missing', 'install Google Chrome; the video kit runs it headless, never in a window'))
        details.append('no google-chrome or chromium on PATH')
    else:
        _, out, _ = run([binary, '--version'])
        version = re.search(r'(\d+)\.', out)
        details.append(f"{binary} {version.group(1) if version else ''}".strip())
    if shutil.which('ffmpeg'):
        _, out, _ = run(['ffmpeg', '-version'])
        version = re.search(r'version n?(\d+\.\d+)', out)
        details.append(f"ffmpeg {version.group(1) if version else ''}".strip())
    else:
        problems.append(('missing', 'install ffmpeg with the system package manager'))
        details.append('no ffmpeg')
    node_major = 0
    if shutil.which('node'):
        _, out, _ = run(['node', '--version'])
        found = re.match(r'v(\d+)', out.strip())
        node_major = int(found.group(1)) if found else 0
    if node_major >= NODE_MIN:
        details.append(f'node {node_major}')
    else:
        problems.append(('missing', f'install node {NODE_MIN} or newer'))
        details.append(f'node {node_major} is older than {NODE_MIN}' if node_major else 'no node')
    # odoo-browser takes agent-browser from PATH, else from the folder its install line fills.
    if shutil.which('agent-browser') or os.access(os.path.expanduser(AGENT_BROWSER), os.X_OK):
        details.append('agent-browser')
    else:
        problems.append(('missing', 'npm install --prefix ~/.local/share/agent-browser agent-browser'))
        details.append('no agent-browser')
    if full and binary:
        # A profile of its own keeps the check away from a Chrome the person has open.
        profile = tempfile.mkdtemp(prefix='todos-chrome-')
        try:
            code, out, err = run([binary, '--headless=new', f'--user-data-dir={profile}', '--no-first-run', '--dump-dom', 'about:blank'], timeout=20)
        finally:
            shutil.rmtree(profile, ignore_errors=True)
        if code == 0 and '<html' in out:
            details[0] += ' runs headless'
        else:
            problems.append(('failed', f'run {binary} --headless=new --dump-dom about:blank and read its error'))
            details.append(f"headless start failed: {(err.strip().splitlines() or ['no answer'])[-1][:120]}")
    return row('Chrome', problems, details)


def check(full):
    values = todos_config.load()
    return {
        'tested': time.strftime('%H:%M'),
        'full': full,
        'rows': [odoo_com(values, full), github(full), git_remotes(values), repos_folder(values), chrome(full)],
    }


def main(args):
    unknown = [one for one in args if one not in ('--local', '--json')]
    if unknown:
        sys.exit(__doc__)
    result = check('--local' not in args)
    if '--json' in args:
        print(json.dumps(result, ensure_ascii=False))
        return 0
    width = max(len(one['name']) for one in result['rows']) + 2
    for one in result['rows']:
        print(f"{one['name']:<{width}}{one['status']:<9}{one['details']}")
        if one['fix']:
            print(f"{'':<{width}}fix: {one['fix']}")
    return 0 if all(one['status'] == 'ok' for one in result['rows']) else 1


if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))
