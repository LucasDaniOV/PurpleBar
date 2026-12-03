"""Tests of tools/todos_refresh.py and tools/todos_merge.py on a machine with no odoo.com key.

Run: python3 -m unittest discover -s tests/python, from the repo root.
PATH holds no gh, or a fake one that answers from the test, and HOME holds no key, so nothing reaches GitHub or odoo.com.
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

    def test_a_check_that_failed_since_the_last_refresh_is_news_on_a_done_row(self):
        # A CI result does not move the PR's updatedAt, so the two PRs differ only by the time their check failed.
        def pr(number, failed_at):
            return {'pullRequest': {
                'number': number, 'state': 'OPEN', 'isDraft': False, 'updatedAt': '2026-11-19T10:00:00Z', 'author': {'login': 'jdoe'},
                'repository': {'nameWithOwner': 'odoo/odoo'}, 'labels': {'nodes': []}, 'reviewDecision': None, 'reviewThreads': {'nodes': []},
                'commits': {'nodes': [{'commit': {'statusCheckRollup': {'state': 'FAILURE', 'contexts': {'nodes': [
                    {'context': 'ci/runbot', 'state': 'FAILURE', 'createdAt': failed_at}]}}}}]},
                'comments': {'nodes': []}, 'timelineItems': {'nodes': []},
            }}
        answer = {'data': {'p0': pr(900001, '2026-11-19T12:00:00Z'), 'p1': pr(900002, '2026-11-19T11:00:00Z'), 's': {'nodes': []}}}
        gh = os.path.join(self.tmp.name, 'bin', 'gh')
        os.makedirs(os.path.dirname(gh))
        with open(gh, 'w', encoding='utf-8') as f:
            f.write(f'#!{sys.executable}\nimport sys\nprint("jdoe" if sys.argv[1:3] == ["api", "user"] else {json.dumps(answer)!r})\n')
        os.chmod(gh, 0o755)
        os.makedirs(self.notes)
        with open(os.path.join(self.notes, 'todos.json'), 'w', encoding='utf-8') as f:
            json.dump({'checkedAt': '2026-11-19T11:30:00Z', 'items': [
                {'id': 'a', 'name': 'Red after the refresh', 'prs': ['odoo#900001'], 'done': True},
                {'id': 'b', 'name': 'Red before the refresh', 'prs': ['odoo#900002'], 'done': True},
            ]}, f)
        result = subprocess.run([sys.executable, REFRESH], env=self.env, capture_output=True, text=True, check=False)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn('Done items with news:\n a: Red after the refresh\n   odoo#900001 OPEN · by jdoe · CI failure (ci/runbot) *\n', result.stdout)
        self.assertNotIn('Red before the refresh', result.stdout)


if __name__ == '__main__':
    unittest.main()
