"""Tests of tools/waiting_sweep, the lists of open tasks and pull requests that wait on someone.

Run: python3 -m unittest discover -s tests/python, from the repo root.
Each test runs a script with a made-up HOME and a PATH of fake commands, so nothing reaches the network.
"""
import json
import os
import subprocess
import sys
import tempfile
import unittest

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
SWEEP = os.path.join(ROOT, 'tools', 'waiting_sweep')


class SweepTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.bin = os.path.join(self.tmp.name, 'bin')
        self.home = os.path.join(self.tmp.name, 'home')
        os.makedirs(self.bin)
        os.makedirs(self.home)
        self.log = os.path.join(self.tmp.name, 'gh.log')

    def tearDown(self):
        self.tmp.cleanup()

    def gh(self, text):
        path = os.path.join(self.bin, 'gh')
        with open(path, 'w', encoding='utf-8') as f:
            f.write(text)
        os.chmod(path, 0o755)

    def run_script(self, name, *args):
        env = {'HOME': self.home, 'PATH': self.bin, 'SWEEP_OUT': self.tmp.name, 'FAKE_GH_LOG': self.log}
        return subprocess.run([sys.executable, '-I', '-B', os.path.join(SWEEP, name), *args],
                              env=env, capture_output=True, text=True, check=False)

    def test_prs_without_gh_says_how_to_fix(self):
        done = self.run_script('prs.py')
        self.assertEqual(done.returncode, 1)
        self.assertEqual(done.stderr.strip(), 'gh is not installed; c in the todos pane shows the fix.')

    def test_prs_without_a_sign_in_asks_for_one(self):
        self.gh('#!/bin/sh\nexit 1\n')
        done = self.run_script('prs.py')
        self.assertEqual(done.returncode, 1)
        self.assertIn('gh is not signed in', done.stderr)
        self.assertFalse(os.path.exists(os.path.join(self.tmp.name, 'prs.json')))

    def test_prs_takes_the_login_gh_is_signed_in_with(self):
        self.gh('#!/bin/sh\necho "$*" >> "$FAKE_GH_LOG"\n[ "$1 $2" = "api user" ] && echo jdoe\nexit 0\n')
        done = self.run_script('prs.py')
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertTrue(done.stdout.startswith('0 open PRs:'))
        with open(self.log, encoding='utf-8') as f:
            calls = f.read()
        for qualifier in ('author:jdoe', 'review-requested:jdoe', 'assignee:jdoe', 'mentions:jdoe -author:jdoe'):
            self.assertIn(qualifier, calls)
        with open(os.path.join(self.tmp.name, 'prs.json'), encoding='utf-8') as f:
            self.assertEqual(json.load(f), [])

    def test_prs_keeps_a_login_given_as_argument(self):
        self.gh('#!/bin/sh\necho "$*" >> "$FAKE_GH_LOG"\nexit 0\n')
        done = self.run_script('prs.py', 'someone')
        self.assertEqual(done.returncode, 0, done.stderr)
        with open(self.log, encoding='utf-8') as f:
            calls = f.read()
        self.assertIn('author:someone', calls)
        self.assertNotIn('api user', calls)

    def test_tasks_without_a_key_names_what_is_missing(self):
        done = self.run_script('tasks.py')
        self.assertNotEqual(done.returncode, 0)
        self.assertIn('Missing credentials: db, login, api_key.', done.stdout + done.stderr)


if __name__ == '__main__':
    unittest.main()
