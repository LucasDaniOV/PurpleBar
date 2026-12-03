"""Tests of tools/todos_config.py, the one reader of the pane settings for every script.

Run: python3 -m unittest discover -s tests/python, from the repo root.
Each test runs the script with a made-up HOME and no settings file of the machine.
"""
import json
import os
import subprocess
import sys
import tempfile
import unittest

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
SCRIPT = os.path.join(ROOT, 'tools', 'todos_config.py')
DEFAULTS = os.path.join(ROOT, 'tests', 'config_defaults.ts')
sys.path.insert(0, os.path.join(ROOT, 'tools'))
import todos_config  # noqa: E402


def mod_defaults():
    """The mirror the mod writes for HOME /home/dev with no option set, as the mod tests hold it."""
    with open(DEFAULTS, encoding='utf-8') as f:
        return json.loads(f.read().split('\nexport default ', 1)[1])


class ConfigTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.config = os.path.join(self.tmp.name, 'config.json')

    def tearDown(self):
        self.tmp.cleanup()

    def run_script(self, *args, home='/home/dev', **env):
        base = {'HOME': home, 'PATH': os.environ.get('PATH', '/usr/bin:/bin'), 'TODOS_CONFIG': self.config, 'PYTHONDONTWRITEBYTECODE': '1'}
        return subprocess.run([sys.executable, SCRIPT, *args], env={**base, **env}, capture_output=True, text=True, check=False)

    def values(self, **env):
        result = self.run_script('--json', **env)
        self.assertEqual(result.returncode, 0, result.stderr)
        return json.loads(result.stdout)

    def test_defaults_match_the_mod(self):
        values = self.values()
        expected = mod_defaults()
        self.assertEqual({key: values[key] for key in expected}, expected)
        self.assertTrue(values['configMissing'])
        self.assertEqual(values['scratchRoot'], f'/tmp/claude-{os.getuid()}')

    def test_written_settings_win(self):
        with open(self.config, 'w', encoding='utf-8') as f:
            json.dump({'login': 'jdoe', 'prefix': 'jdoe_', 'notesDir': '/home/dev/notes', 'project': 42}, f)
        values = self.values()
        self.assertFalse(values['configMissing'])
        self.assertEqual((values['login'], values['prefix'], values['notesDir'], values['project']), ('jdoe', 'jdoe_', '/home/dev/notes', 42))
        self.assertEqual(values['ports'], '8781-8789')

    def test_a_broken_file_counts_as_missing(self):
        with open(self.config, 'w', encoding='utf-8') as f:
            f.write('[1, 2')
        self.assertTrue(self.values()['configMissing'])

    def test_get_and_shell(self):
        with open(self.config, 'w', encoding='utf-8') as f:
            json.dump({'login': "o'brien", 'guard': False}, f)
        self.assertEqual(self.run_script('get', 'login').stdout, "o'brien\n")
        self.assertEqual(self.run_script('get', 'guard').stdout, 'false\n')
        shell = self.run_script('--shell').stdout
        echoed = subprocess.run(['bash', '-c', shell + '\nprintf "%s|%s|%s" "$TODOS_LOGIN" "$TODOS_GUARD" "$TODOS_CONFIG_MISSING"'], capture_output=True, text=True, check=True)
        self.assertEqual(echoed.stdout, "o'brien|false|false")

    def test_unknown_arguments_print_the_usage(self):
        result = self.run_script('get', 'nothing')
        self.assertNotEqual(result.returncode, 0)
        self.assertIn('Usage:', result.stderr)

    def test_handover_ports(self):
        with open(self.config, 'w', encoding='utf-8') as f:
            json.dump({'ports': '8781,8790-8792,8795-8797'}, f)
        args = json.loads(self.run_script('handover-args').stdout)
        self.assertEqual((args['leadPorts'], args['testPorts'], args['browserPorts']), ('8781,8790', '8791,8792,8795', '8796-8797'))
        self.assertEqual(args['notes'], '/home/dev/src/notes')

    def test_xdg_folders(self):
        values = self.values(XDG_DATA_HOME='/data', XDG_CONFIG_HOME='relative/is/ignored')
        self.assertEqual(values['kit'], '/data/todos-pane/kit')

    def test_default_path_of_the_settings(self):
        result = subprocess.run([sys.executable, SCRIPT, 'get', 'configPath'], env={'HOME': '/home/dev', 'XDG_CONFIG_HOME': '/cfg'},
                                capture_output=True, text=True, check=False)
        self.assertEqual(result.stdout, '/cfg/todos-pane/config.json\n')


class DefaultsTest(unittest.TestCase):
    def test_prefix(self):
        self.assertEqual(todos_config.prefix_of('J.Doe', 'unix'), 'j_doe_')
        self.assertEqual(todos_config.prefix_of('', 'unix'), 'unix_')
        self.assertEqual(todos_config.prefix_of('', ''), 'todos_')

    def test_mixes(self):
        mixes = todos_config.parse_mixes(['Small | small: Sonnet only.', 'no line here', 'Big | big: Opus lead. | Ask first.'] + ['N | n'] * 12)
        self.assertEqual(mixes[0], {'label': 'Small', 'line': 'small: Sonnet only.', 'note': ''})
        self.assertEqual(mixes[1], {'label': 'Big', 'line': 'big: Opus lead.', 'note': 'Ask first.'})
        self.assertEqual(len(mixes), todos_config.MOST_MIXES)

    def test_transcript_folders_once_each(self):
        with tempfile.TemporaryDirectory() as home:
            old = dict(os.environ)
            try:
                os.environ.update(HOME=home)
                os.environ.pop('CLAUDE_CONFIG_DIR', None)
                folders = todos_config.defaults({'transcriptDirs': ['~/other/projects', '~/.claude/projects', '~/.claude/projects/']})['transcriptDirs']
            finally:
                os.environ.clear()
                os.environ.update(old)
        self.assertEqual(folders, [f'{home}/other/projects', f'{home}/.claude/projects'])

    def test_need_stops_without_settings(self):
        with self.assertRaises(SystemExit) as stop:
            todos_config.need({'configMissing': True})
        self.assertEqual(stop.exception.code, todos_config.MISSING)
        self.assertEqual(todos_config.need({'configMissing': False}), {'configMissing': False})


if __name__ == '__main__':
    unittest.main()
