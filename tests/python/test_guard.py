"""Tests of hooks/guard.py, the PreToolUse hook that keeps pushing and posting for the person.

Run: python3 -m unittest discover -s tests/python, from the repo root.
Every script written here is only read by the hook, never run.
"""
import json
import os
import subprocess
import sys
import tempfile
import unittest

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
GUARD = os.path.join(ROOT, 'hooks', 'guard.py')


class GuardTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.config = os.path.join(self.tmp.name, 'config.json')

    def tearDown(self):
        self.tmp.cleanup()

    def decide(self, command, tool='Bash', settings=None):
        """The reason of a deny, or None when the hook lets the call run."""
        if settings is not None:
            with open(self.config, 'w', encoding='utf-8') as f:
                json.dump(settings, f)
        payload = json.dumps({'tool_name': tool, 'tool_input': {'command': command}, 'cwd': self.tmp.name})
        env = {'HOME': self.tmp.name, 'PATH': '/usr/bin:/bin', 'TODOS_CONFIG': self.config, 'PYTHONDONTWRITEBYTECODE': '1'}
        result = subprocess.run([sys.executable, '-I', '-B', GUARD], input=payload, env=env, capture_output=True, text=True, check=False)
        self.assertEqual(result.returncode, 0, result.stderr)
        if not result.stdout.strip():
            return None
        output = json.loads(result.stdout)['hookSpecificOutput']
        self.assertEqual(output['permissionDecision'], 'deny')
        return output['permissionDecisionReason']

    def script(self, name, text):
        path = os.path.join(self.tmp.name, name)
        with open(path, 'w', encoding='utf-8') as f:
            f.write(text)
        return path

    def test_git_push_is_denied(self):
        self.assertIn('git push', self.decide('git -C ~/src/odoo push dev master-demo-fix'))
        self.assertIsNotNone(self.decide('git push', tool='Monitor'))
        self.assertIsNotNone(self.decide("bash -c 'git push dev x'"))

    def test_github_writes_are_denied(self):
        self.assertIsNotNone(self.decide('gh pr comment 1 --body hi'))
        self.assertIsNotNone(self.decide('gh api -X POST repos/o/r/issues/1/comments -f body=hi'))
        self.assertIsNotNone(self.decide("gh api graphql -f query='mutation { addComment }'"))

    def test_reads_run(self):
        self.assertIsNone(self.decide('git status && git log -1'))
        self.assertIsNone(self.decide("gh api graphql -f query='query { viewer { login } }'"))
        self.assertIsNone(self.decide('gh api repos/o/r/pulls/1'))
        self.assertIsNone(self.decide('gh pr view 1 --comments'))

    def test_push_script_needs_dry_and_its_guard(self):
        guarded = self.script('send_one.sh', '#!/bin/bash\nif [ -n "${DRY:-}" ]; then echo would push; exit 0; fi\ngit push dev x\n')
        unguarded = self.script('send_two.sh', '#!/bin/bash\ngit push dev x\n')
        self.assertIn('only a DRY=1 run', self.decide(f'bash {guarded}'))
        self.assertIsNone(self.decide(f'DRY=1 bash {guarded}'))
        self.assertIn('no DRY guard', self.decide(f'DRY=1 bash {unguarded}'))

    def test_a_script_that_only_reads_runs(self):
        reader = self.script('check.sh', '#!/bin/bash\ngit fetch origin\ngh pr view 1\n')
        self.assertIsNone(self.decide(f'bash {reader}'))
        self.assertIsNone(self.decide(f'cd {self.tmp.name} && ./check.sh'))

    def test_an_unreadable_push_script_is_denied_by_its_name(self):
        self.assertIn('cannot be read', self.decide(f'bash {self.tmp.name}/push_all.sh'))
        self.assertIsNone(self.decide(f'bash {self.tmp.name}/build.sh'))

    def test_guard_setting_off(self):
        self.assertIsNone(self.decide('git push dev x', settings={'guard': False}))
        self.assertIsNotNone(self.decide('git push dev x', settings={'guard': True}))

    def test_on_without_readable_settings(self):
        with open(self.config, 'w', encoding='utf-8') as f:
            f.write('{broken')
        self.assertIsNotNone(self.decide('git push dev x'))

    def test_bad_input_lets_the_call_run(self):
        env = {'HOME': self.tmp.name, 'TODOS_CONFIG': self.config}
        result = subprocess.run([sys.executable, '-I', '-B', GUARD], input='not json', env=env, capture_output=True, text=True, check=False)
        self.assertEqual((result.returncode, result.stdout), (0, ''))


if __name__ == '__main__':
    unittest.main()
