"""Tests of tools/connections.py, the rows of the connections view.

Run: python3 -m unittest discover -s tests/python, from the repo root.
Each test runs the local check with a made-up HOME and a PATH of fake commands, so nothing reaches the network.
"""
import json
import os
import subprocess
import sys
import tempfile
import unittest

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
SCRIPT = os.path.join(ROOT, 'tools', 'connections.py')
FAKES = {
    'gh': '#!/bin/sh\nif [ "$1 $2" = "config get" ]; then echo "$FAKE_GH_USER"; exit 0; fi\nexit 1\n',
    'git': '#!/bin/sh\nname=${2##*/}\n[ "$name" = "$FAKE_NO_REMOTE" ] && exit 0\necho "origin\tgit@github.com:odoo/$name.git (fetch)"\n'
           '[ -n "$FAKE_NO_DEV" ] || [ "$name" = upgrade ] || echo "dev\tgit@github.com:odoo-dev/$name.git (fetch)"\n',
    'google-chrome': '#!/bin/sh\necho "Google Chrome 131.0.6778.85"\n',
    'ffmpeg': '#!/bin/sh\necho "ffmpeg version 6.1.1 Copyright"\n',
    'agent-browser': '#!/bin/sh\nexit 0\n',
}
ROWS = ['odoo.com', 'GitHub', 'odoo', 'enterprise', 'upgrade', 'Chrome', 'ffmpeg', 'agent-browser']


class ConnectionsTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.home = os.path.join(self.tmp.name, 'home')
        # The fake commands sit in the home folder, so the rows name them with ~.
        self.bin = os.path.join(self.home, 'bin')
        self.repos = os.path.join(self.home, 'src')
        os.makedirs(self.bin)
        self.config = os.path.join(self.tmp.name, 'config.json')
        self.settings()

    def tearDown(self):
        self.tmp.cleanup()

    def settings(self, **values):
        with open(self.config, 'w', encoding='utf-8') as f:
            json.dump({'reposDir': self.repos, 'kit': '/kit', **values}, f)

    def machine(self):
        """Fake commands, a key file and the three checkouts: a machine where every row is ok."""
        for name, text in FAKES.items():
            self.command(os.path.join(self.bin, name), text)
        for repo, marker in (('odoo', 'odoo-bin'), ('enterprise', 'web_enterprise'), ('upgrade', 'migrations')):
            os.makedirs(os.path.join(self.repos, repo, '.git'))
            os.makedirs(os.path.join(self.repos, repo, marker))
        self.key({'url': 'https://example.invalid', 'db': 'odoo', 'login': 'jdoe@example.com', 'api_key': 'secret-value'})

    def command(self, path, text):
        os.makedirs(os.path.dirname(path), exist_ok=True)
        with open(path, 'w', encoding='utf-8') as f:
            f.write(text)
        os.chmod(path, 0o755)

    def key(self, data, mode=0o600):
        path = os.path.join(self.home, '.config', 'odoo-tasks', 'credentials.json')
        os.makedirs(os.path.dirname(path), exist_ok=True)
        with open(path, 'w', encoding='utf-8') as f:
            json.dump(data, f)
        os.chmod(path, mode)

    def check(self, *args, **env):
        base = {'HOME': self.home, 'PATH': self.bin, 'TODOS_CONFIG': self.config, 'FAKE_GH_USER': 'jdoe', 'PYTHONDONTWRITEBYTECODE': '1'}
        return subprocess.run([sys.executable, SCRIPT, '--local', *args], env={**base, **env}, capture_output=True, text=True, check=False)

    def rows(self, **env):
        result = self.check('--json', **env)
        self.assertEqual(result.returncode, 0, result.stderr)
        data = json.loads(result.stdout)
        self.assertFalse(data['full'])
        self.assertNotIn('secret-value', result.stdout)
        return {row['name']: row for row in data['rows']}

    def test_a_fresh_machine_names_a_fix_for_each_row(self):
        rows = self.rows()
        self.assertEqual(list(rows), ROWS)
        # upgrade is optional, so only that row is ok.
        self.assertEqual({name: row['status'] for name, row in rows.items()}, {name: 'ok' if name == 'upgrade' else 'missing' for name in ROWS})
        self.assertEqual(rows['odoo.com']['fix'], 'make a key at https://www.odoo.com/my/security and write it into ~/.config/odoo-tasks/credentials.json (mode 600), as the README says')
        self.assertIn('install the GitHub CLI', rows['GitHub']['fix'])
        self.assertEqual((rows['odoo']['details'], rows['odoo']['fix']), ('~/src/odoo · no checkout', 'git clone git@github.com:odoo/odoo.git ~/src/odoo, or set the repos folder in /config'))
        self.assertEqual(rows['upgrade']['details'], '~/src/upgrade · no checkout (optional)')
        self.assertIn('install Google Chrome', rows['Chrome']['fix'])
        text = self.check()
        self.assertEqual(text.returncode, 1)
        self.assertEqual(text.stdout.count('fix: '), len(ROWS) - 1)

    def test_every_row_ok(self):
        self.machine()
        rows = self.rows()
        self.assertEqual({row['status'] for row in rows.values()}, {'ok'}, rows)
        self.assertEqual(rows['odoo.com']['details'], '~/.config/odoo-tasks/credentials.json')
        self.assertIn('gh signed in as jdoe', rows['GitHub']['details'])
        self.assertEqual(rows['odoo']['details'], '~/src/odoo · dev → odoo-dev/odoo')
        self.assertEqual(rows['upgrade']['details'], '~/src/upgrade · origin → odoo/upgrade')
        self.assertEqual(rows['Chrome']['details'], '~/bin/google-chrome · version 131')
        self.assertEqual(rows['ffmpeg']['details'], '~/bin/ffmpeg · version 6.1')
        self.assertEqual(self.check().returncode, 0)

    def test_a_key_file_others_can_read(self):
        self.machine()
        self.key({'db': 'odoo', 'login': 'jdoe@example.com', 'api_key': 'secret-value'}, mode=0o644)
        row = self.rows()['odoo.com']
        self.assertEqual(row['status'], 'failed')
        self.assertTrue(row['fix'].startswith('chmod 600 '), row)

    def test_the_key_from_the_environment(self):
        self.machine()
        self.assertEqual(self.rows(ODOO_API_KEY='secret-value')['odoo.com']['details'], 'ODOO_API_KEY')
        os.remove(os.path.join(self.home, '.config', 'odoo-tasks', 'credentials.json'))
        row = self.rows(ODOO_API_KEY='secret-value', ODOO_LOGIN='jdoe@example.com', ODOO_DB='odoo')['odoo.com']
        self.assertEqual(row['status'], 'ok')
        self.assertIn('ODOO_API_KEY', row['details'])

    def test_gh_not_signed_in(self):
        self.machine()
        row = self.rows(FAKE_GH_USER='')['GitHub']
        self.assertEqual((row['status'], row['fix']), ('missing', 'gh auth login, then gh auth setup-git'))

    def test_no_remote_on_the_forks(self):
        self.machine()
        rows = self.rows(FAKE_NO_DEV='1', FAKE_NO_REMOTE='upgrade')
        self.assertEqual([rows[name]['status'] for name in ('odoo', 'enterprise', 'upgrade')], ['missing', 'missing', 'missing'])
        self.assertEqual(rows['odoo']['details'], '~/src/odoo · no remote on odoo-dev')
        self.assertEqual(rows['enterprise']['fix'], 'git -C ~/src/enterprise remote add dev git@github.com:odoo-dev/enterprise.git')
        self.assertEqual(rows['upgrade']['fix'], 'git -C ~/src/upgrade remote add origin git@github.com:odoo/upgrade.git')

    def test_agent_browser_from_path_or_from_the_folder_of_its_install_line(self):
        self.machine()
        os.remove(os.path.join(self.bin, 'agent-browser'))
        row = self.rows()['agent-browser']
        self.assertEqual((row['status'], row['details'], row['fix']), ('missing', 'not found', 'npm install --prefix ~/.local/share/agent-browser agent-browser'))
        self.command(os.path.join(self.home, '.local/share/agent-browser/node_modules/.bin/agent-browser'), FAKES['agent-browser'])
        row = self.rows()['agent-browser']
        self.assertEqual((row['status'], row['details']), ('ok', '~/.local/share/agent-browser/node_modules/.bin/agent-browser'))

    def test_unknown_arguments_print_the_usage(self):
        result = self.check('--full')
        self.assertNotEqual(result.returncode, 0)
        self.assertIn('Usage:', result.stderr)


if __name__ == '__main__':
    unittest.main()
