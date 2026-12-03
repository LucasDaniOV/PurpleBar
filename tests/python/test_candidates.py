"""Tests of tools/candidates_refresh.py, the "possibly to do" list of the pane.

Run: python3 -m unittest discover -s tests/python, from the repo root.
No test reaches odoo.com: they run without a project, with --local, or without a key.
"""
import json
import os
import subprocess
import sys
import tempfile
import unittest

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
SCRIPT = os.path.join(ROOT, 'tools', 'candidates_refresh.py')
sys.path.insert(0, os.path.join(ROOT, 'skills', 'estimate-task'))
import task_db  # noqa: E402


class CandidatesTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.notes = os.path.join(self.tmp.name, 'notes')
        self.out = os.path.join(self.notes, 'candidates.json')
        self.config = os.path.join(self.tmp.name, 'config.json')
        self.store = os.path.join(self.tmp.name, 'task_estimates.db')

    def tearDown(self):
        self.tmp.cleanup()

    def run_script(self, *args, **settings):
        with open(self.config, 'w', encoding='utf-8') as f:
            json.dump({'estimateStore': self.store, **settings}, f)
        env = {'HOME': self.tmp.name, 'TODOS_CONFIG': self.config, 'TODOS_DIR': self.notes, 'PYTHONDONTWRITEBYTECODE': '1'}
        return subprocess.run([sys.executable, SCRIPT, *args], env=env, capture_output=True, text=True, check=False)

    def read(self):
        with open(self.out, encoding='utf-8') as f:
            return json.load(f)

    def test_without_a_project_it_says_what_is_missing(self):
        result = self.run_script()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(result.stdout.strip(), 'Set your odoo.com project id in /config to list the tasks nobody took yet.')
        data = self.read()
        self.assertEqual((data['missing'], data['items']), ('project', []))

    def test_local_run_joins_the_estimates(self):
        os.makedirs(self.notes)
        with open(self.out, 'w', encoding='utf-8') as f:
            json.dump({'checked': '01 Dec 2026 09:00', 'items': [
                {'id': '9000001', 'name': 'Demo task', 'rank': 1, 'created': '2026-11-30'},
                {'id': '9000002', 'name': 'Other task', 'rank': 2, 'created': '2026-11-29', 'removed': True},
            ]}, f)
        conn = task_db.connect(self.store)
        task_db.upsert_records(conn, [{'task_id': 9000001, 'difficulty': 'S', 'summary': 'Small change', 'analyzed_at': '2026-12-01T10:00:00Z'}])
        conn.commit()
        conn.close()
        result = self.run_script('--local', project=123)
        self.assertEqual(result.stdout.strip(), '1 possibly to do, 1 estimated, 0 newbie-tagged left out.')
        data = self.read()
        self.assertNotIn('missing', data)
        self.assertEqual([item['id'] for item in data['items']], ['9000002', '9000001'])
        self.assertEqual((data['items'][1]['difficulty'], data['items'][1]['estimate']), ('S', 'Small change'))
        self.assertEqual(data['removedIds'], ['9000002'])
        self.assertEqual(data['checked'], '01 Dec 2026 09:00')

    def test_without_a_key_it_points_at_the_pane(self):
        result = self.run_script(project=123)
        self.assertEqual(result.returncode, 1)
        self.assertEqual(result.stderr.strip(), 'No odoo.com key yet: c in the todos pane shows the fix.')
        self.assertFalse(os.path.exists(self.out))


if __name__ == '__main__':
    unittest.main()
