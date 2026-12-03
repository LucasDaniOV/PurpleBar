#!/usr/bin/env python3
"""Checks the connections the todos kit needs: odoo.com, GitHub, each Odoo checkout with its push remote, and Chrome, ffmpeg and agent-browser.

Each row says ok, missing or failed, where it found the thing, and one command or step that fixes it.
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
REPOS = ('odoo', 'enterprise', 'upgrade')
# The programs the kit runs that a plain Linux lacks: the row, the commands that stand for it, how to read its version, and its fix.
PROGRAMS = (
    ('Chrome', CHROMES, ('--version', r'(\d+)\.'), 'install Google Chrome; the video kit runs it headless, never in a window'),
    ('ffmpeg', ('ffmpeg',), ('-version', r'version n?(\d+\.\d+)'), 'install ffmpeg with the system package manager'),
    # odoo-browser takes agent-browser from PATH, else from the folder its install line fills.
    ('agent-browser', ('agent-browser', AGENT_BROWSER), None, 'npm install --prefix ~/.local/share/agent-browser agent-browser'),
)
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
            source = tilde(KEY_FILE)
        except (OSError, ValueError) as error:
            problems.append(('failed', key_fix))
            details.append(f'{tilde(KEY_FILE)} cannot be read: {error}')
        mode = stat.S_IMODE(os.stat(KEY_FILE).st_mode)
        if mode & 0o077:
            problems.append(('failed', f'chmod 600 {tilde(KEY_FILE)}'))
            details.append(f'key file mode {mode:o}, readable by others')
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
    details.insert(0, source)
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


def checkout(values, name):
    """One Odoo repo of the repos folder: its checkout, then the remote its branches are pushed to."""
    folder = os.path.join(values['reposDir'], name)
    if not os.path.exists(os.path.join(folder, '.git')):
        if name == 'upgrade':
            return row(name, [], [tilde(folder), 'no checkout (optional)'])
        return row(name, [('missing', f'git clone git@github.com:odoo/{name}.git {tilde(folder)}, or set the repos folder in /config')], [tilde(folder), 'no checkout'])
    code, out, _ = run(['git', '-C', folder, 'remote', '-v'])
    # Branches of odoo and enterprise go to the odoo-dev forks, and upgrade branches go to odoo/upgrade itself.
    owners = 'odoo-dev|odoo' if name == 'upgrade' else 'odoo-dev'
    hit = next((line.split() for line in out.splitlines() if re.search(rf'[:/]({owners})/{name}(\.git)?\s', line)), None) if code == 0 else None
    if not hit:
        remote, owner = ('origin', 'odoo') if name == 'upgrade' else ('dev', 'odoo-dev')
        fix = f'git -C {tilde(folder)} remote add {remote} git@github.com:{owner}/{name}.git'
        return row(name, [('missing', fix)], [tilde(folder), f"no remote on {owners.replace('|', ' or ')}"])
    return row(name, [], [tilde(folder), f"{hit[0]} → {re.search(rf'({owners})/{name}', hit[1]).group(0)}"])


def programs(full):
    """One row per program the kit runs that a plain Linux lacks: where which finds it, with its version where the check reads one."""
    rows = []
    for name, commands, version, fix in PROGRAMS:
        path = next(filter(None, (shutil.which(os.path.expanduser(one)) for one in commands)), '')
        if not path:
            rows.append(row(name, [('missing', fix)], ['not found']))
            continue
        problems, details = [], [tilde(path)]
        if version:
            flag, pattern = version
            found = re.search(pattern, run([path, flag])[1])
            details.append(f'version {found.group(1)}' if found else 'version unknown')
        if name == 'Chrome' and full:
            # A profile of its own keeps the check away from a Chrome the person has open.
            profile = tempfile.mkdtemp(prefix='todos-chrome-')
            try:
                code, out, err = run([path, '--headless=new', f'--user-data-dir={profile}', '--no-first-run', '--dump-dom', 'about:blank'], timeout=20)
            finally:
                shutil.rmtree(profile, ignore_errors=True)
            if code == 0 and '<html' in out:
                details.append('runs headless')
            else:
                problems.append(('failed', f'run {tilde(path)} --headless=new --dump-dom about:blank and read its error'))
                details.append(f"headless start failed: {(err.strip().splitlines() or ['no answer'])[-1][:120]}")
        rows.append(row(name, problems, details))
    return rows


def check(full):
    values = todos_config.load()
    return {
        'tested': time.strftime('%H:%M'),
        'full': full,
        'rows': [odoo_com(values, full), github(full), *(checkout(values, name) for name in REPOS), *programs(full)],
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
