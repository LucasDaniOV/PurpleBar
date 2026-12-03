"""Tests of tools/todos_refresh.py and tools/todos_merge.py on a machine with no gh and no odoo.com key.

Run: python3 -m unittest discover -s tests/python, from the repo root.
PATH holds no gh and HOME holds no key, so nothing reaches GitHub or odoo.com.
"""
import json
import os
import subprocess
import sys
import tempfile
import unittest

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
REFRESH = os.path.join(ROOT, 'tools', 'todos_refresh.py')
MERGE = os.path.join(ROOT, 'tools', 'todos_merge.py')


class FreshRefreshTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.notes = os.path.join(self.tmp.name, 'src', 'notes')
        self.env = {'HOME': self.tmp.name, 'PATH': os.path.join(self.tmp.name, 'bin'), 'TODOS_CONFIG': os.path.join(self.tmp.name, 'none.json'),
                    'PYTHONDONTWRITEBYTECODE': '1'}

    def tearDown(self):
        self.tmp.cleanup()

    def test_refresh_then_merge_on_a_fresh_machine(self):
        result = subprocess.run([sys.executable, REFRESH], env=self.env, capture_output=True, text=True, check=False)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn('GitHub failed: gh is not installed; c in the pane shows the fix', result.stdout)
        self.assertIn('odoo.com failed: Missing credentials', result.stdout)
        self.assertIn('; c in the pane shows the fix', result.stdout.split('odoo.com failed:', 1)[1])
        self.assertIn('Open items: none', result.stdout)
        self.assertIn('Candidates no item covers (no PRs, since GitHub failed: c in the pane shows the fix, open tasks assigned to you):', result.stdout)
        self.assertNotIn('?', result.stdout.split('Candidates no item covers', 1)[1].split('\n', 1)[0])
        next_file = os.path.join(self.notes, 'todos_next.json')
        with open(next_file, encoding='utf-8') as f:
            self.assertEqual(json.load(f), {'items': []})
        self.assertIn(f'python3 {MERGE} {next_file}', result.stdout)
        merged = subprocess.run([sys.executable, MERGE, next_file], env=self.env, capture_output=True, text=True, check=False)
        self.assertEqual(merged.returncode, 0, merged.stderr)
        with open(os.path.join(self.notes, 'todos.json'), encoding='utf-8') as f:
            self.assertEqual(json.load(f)['items'], [])

    def test_notes_folder_from_the_settings(self):
        notes = os.path.join(self.tmp.name, 'elsewhere')
        with open(self.env['TODOS_CONFIG'], 'w', encoding='utf-8') as f:
            json.dump({'notesDir': notes}, f)
        subprocess.run([sys.executable, REFRESH], env=self.env, capture_output=True, text=True, check=True)
        self.assertTrue(os.path.exists(os.path.join(notes, 'todos_next.json')))
        self.assertTrue(os.path.exists(os.path.join(notes, 'todos_refresh_last.txt')))


if __name__ == '__main__':
    unittest.main()
