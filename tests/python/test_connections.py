"""Tests of tools/connections.py, the five rows of the connections view.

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
    'git': '#!/bin/sh\nname=${2##*/}\necho "origin\tgit@github.com:odoo/$name.git (fetch)"\n'
           '[ -n "$FAKE_NO_DEV" ] || [ "$name" = upgrade ] || echo "dev\tgit@github.com:odoo-dev/$name.git (fetch)"\n',
    'google-chrome': '#!/bin/sh\necho "Google Chrome 131.0.6778.85"\n',
    'ffmpeg': '#!/bin/sh\necho "ffmpeg version 6.1.1 Copyright"\n',
    'node': '#!/bin/sh\necho "v${FAKE_NODE:-22.11.0}"\n',
    'agent-browser': '#!/bin/sh\nexit 0\n',
}


class ConnectionsTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.home = os.path.join(self.tmp.name, 'home')
        self.bin = os.path.join(self.tmp.name, 'bin')
        self.repos = os.path.join(self.home, 'src')
        os.makedirs(self.bin)
        os.makedirs(self.home)
        self.config = os.path.join(self.tmp.name, 'config.json')
        self.settings()

    def tearDown(self):
        self.tmp.cleanup()

    def settings(self, **values):
        with open(self.config, 'w', encoding='utf-8') as f:
            json.dump({'reposDir': self.repos, 'kit': '/kit', **values}, f)

    def machine(self):
        """Fake commands, a key file and the three checkouts with a venv: a machine where every row is ok."""
        for name, text in FAKES.items():
            path = os.path.join(self.bin, name)
            with open(path, 'w', encoding='utf-8') as f:
                f.write(text)
            os.chmod(path, 0o755)
        for repo, marker in (('odoo', 'odoo-bin'), ('enterprise', 'web_enterprise'), ('upgrade', 'migrations')):
            os.makedirs(os.path.join(self.repos, repo, '.git'))
            os.makedirs(os.path.join(self.repos, repo, marker))
        os.makedirs(os.path.join(self.repos, 'odoo-venv'))
        self.key({'url': 'https://example.invalid', 'db': 'odoo', 'login': 'jdoe@example.com', 'api_key': 'secret-value'})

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
        self.assertEqual(list(rows), ['odoo.com', 'GitHub', 'git remotes', 'repos folder', 'Chrome'])
        self.assertEqual({row['status'] for row in rows.values()}, {'missing'})
        self.assertIn('refresh_api_key.py --set - --login', rows['odoo.com']['fix'])
        self.assertIn('install the GitHub CLI', rows['GitHub']['fix'])
        self.assertIn('git clone git@github.com:odoo/odoo.git', rows['repos folder']['fix'])
        self.assertIn('install Google Chrome', rows['Chrome']['fix'])
        text = self.check()
        self.assertEqual(text.returncode, 1)
        self.assertEqual(text.stdout.count('fix: '), 5)

    def test_every_row_ok(self):
        self.machine()
        rows = self.rows()
        self.assertEqual({row['status'] for row in rows.values()}, {'ok'}, rows)
        self.assertIn('jdoe@example.com, database odoo', rows['odoo.com']['details'])
        self.assertIn('gh signed in as jdoe', rows['GitHub']['details'])
        self.assertIn('upgrade: origin', rows['git remotes']['details'])
        self.assertIn('node 22', rows['Chrome']['details'])
        self.assertEqual(self.check().returncode, 0)

    def test_a_key_file_others_can_read(self):
        self.machine()
        self.key({'db': 'odoo', 'login': 'jdoe@example.com', 'api_key': 'secret-value'}, mode=0o644)
        row = self.rows()['odoo.com']
        self.assertEqual(row['status'], 'failed')
        self.assertTrue(row['fix'].startswith('chmod 600 '), row)

    def test_the_key_from_the_environment(self):
        self.machine()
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
        row = self.rows(FAKE_NO_DEV='1')['git remotes']
        self.assertEqual(row['status'], 'missing')
        self.assertIn('/odoo remote add dev git@github.com:odoo-dev/odoo.git (same for enterprise)', row['fix'])

    def test_old_node(self):
        self.machine()
        row = self.rows(FAKE_NODE='18.20.0')['Chrome']
        self.assertEqual((row['status'], row['fix']), ('missing', 'install node 22 or newer'))

    def test_a_venv_setting_that_does_not_exist(self):
        self.machine()
        self.settings(venv=os.path.join(self.tmp.name, 'nope'))
        row = self.rows()['repos folder']
        self.assertEqual(row['status'], 'missing')
        self.assertTrue(row['fix'].startswith(f"python3 -m venv {os.path.join(self.tmp.name, 'nope')}, then install"), row['fix'])
        self.assertIn('or clear venv in ~/.config/todos-pane/settings.json', row['fix'])
        row = self.rows(XDG_CONFIG_HOME='/etc/xdg-test')['repos folder']
        self.assertIn('or clear venv in /etc/xdg-test/todos-pane/settings.json', row['fix'])

    def test_no_agent_browser(self):
        self.machine()
        os.remove(os.path.join(self.bin, 'agent-browser'))
        row = self.rows()['Chrome']
        self.assertEqual((row['status'], row['fix']), ('missing', 'npm install --prefix ~/.local/share/agent-browser agent-browser'))
        self.assertIn('no agent-browser', row['details'])

    def test_unknown_arguments_print_the_usage(self):
        result = self.check('--full')
        self.assertNotEqual(result.returncode, 0)
        self.assertIn('Usage:', result.stderr)


if __name__ == '__main__':
    unittest.main()
