#!/usr/bin/env python3
"""Tests of review.py and push_lib.sh.

Run: python3 -m unittest discover -s tests/python, from the repo root.
Every test works in a temp folder given as TODOS_DIR, and no script written here is ever run.
"""
import copy
import json
import os
import re
import subprocess
import sys
import tempfile
import unittest

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
TOOLS = os.path.join(ROOT, 'tools', 'review')
REVIEW = os.path.join(TOOLS, 'review.py')
STEPS_TS = os.path.join(ROOT, 'hooks', 'steps.ts')
MERGE = os.path.join(ROOT, 'tools', 'todos_merge.py')
sys.path.insert(0, TOOLS)
import review  # noqa: E402

CHECK = '#!/bin/bash\necho check\n'
SEND = '#!/bin/bash\nbash check.sh\n'
VECTOR = '17b813b5f42827f68d13439b8b09a8fd34f13fbcfec0ffb63a0206c082c576f6'
# A send script that keeps every rule: it stops on a failed check, and sends only through send lines.
HEAD = '#!/bin/bash\nset -euo pipefail\nbash check.sh\n'
SENDS = 'send "Upload the change" push.upload -- git push dev x\nsend "Open the pull request" push.pr -- gh pr create --fill\n'
UTC = '2026-11-19T12:00:00Z'
# A 1 by 1 PNG, for the Before and After proof every push needs.
PICTURE = bytes.fromhex('89504e470d0a1a0a0000000d4948445200000001000000010806000000'
                        '1f15c4890000000d4944415478da63f8ffff3f0005fe02fea7d6a4c50000000049454e44ae426082')
# Each line must count as a send, one per kind of pattern.
SEND_LINES = [
    'git push dev my-branch',
    'git -C "$WT" push --force-with-lease dev HEAD:x',
    'gh pr create --repo odoo/enterprise --base master',
    'gh pr edit 12 --body-file body.md',
    'gh pr comment 12 --body-file reply.md',
    'gh issue close 3',
    'gh api repos/o/r/pulls/1/comments -X POST',
    'gh api repos/o/r/issues/1 -f body=hello',
    'curl -sS --request PATCH https://example.org/x',
    'curl -sS https://example.org/x --data-binary @file',
    'python3 post.py https://www.odoo.com/xmlrpc/2/object',
    'gh pr new --fill',
    'gh issue new --title x',
    'gh api repos/o/r/issues/1 -X "DELETE"',
    'curl -sX POST https://example.org/x',
    'curl -sd @body.json https://example.org/x',
    'models.execute_kw(db, uid, key, "project.task", "message_post", [[1]], {})',
    'echo "Uploading" && git -C /x push dev HEAD',
    'printf "%s" "$BODY" | gh pr comment 123 --body-file -',
    'git -C "$WT" \\\n  push dev HEAD',
    'gh api repos/o/r/pulls/1/comments \\\n  -f body=@reply.md',
]
# A check script may hold none of these either: each could send through something the patterns cannot read.
NESTED_LINES = [
    'bash "$NOTES/task-1/push.sh"',
    'DRY=1 bash push_demo.sh',
    './push_demo.sh',
    'source "$TODOS_KIT/tools/review/push_lib.sh"',
    'send "Post the reply" push.reply -- python3 post_reply.py',
]
# None of these sends anything.
QUIET_LINES = [
    '# git push dev my-branch',
    'echo "next: git push dev my-branch"',
    'say "gh pr create comes later"',
    'git fetch dev',
    'git ls-remote dev my-branch',
    'gh pr view 12 --json state',
    'gh api repos/o/r/pulls/1',
    'curl -sS https://example.org/x',
    'git log --oneline -1 | grep pushed',
]


class Case(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.dir = self.tmp.name
        self.folder = os.path.join(self.dir, 'task-1')
        os.makedirs(self.folder)
        self.path = os.path.join(self.folder, 'review.json')
        self.check = self.file('check.sh', CHECK)
        self.send = self.file('send.sh', HEAD + SENDS)
        self.draft = self.file('DRAFT.md', 'Ready to test.\n')
        # The task worktrees live outside the notes folder, as in the workspace.
        self.trees = tempfile.TemporaryDirectory()
        self.worktrees = self.trees.name
        self.before = self.picture('before.png')
        self.after = self.picture('after.png')

    def picture(self, name):
        path = os.path.join(self.folder, name)
        with open(path, 'wb') as f:
            f.write(PICTURE)
        return path

    def tearDown(self):
        self.tmp.cleanup()
        self.trees.cleanup()

    def file(self, name, text):
        path = os.path.join(self.folder, name)
        with open(path, 'w', encoding='utf-8') as f:
            f.write(text)
        return path

    def data(self):
        """A version 2 file that passes with no warning once its practice run is recorded."""
        return {
            'task': '1', 'updated': UTC, 'summary': 'One line.',
            'decisions': [{
                'id': 'target', 'question': 'Upload it?',
                'options': [
                    {'id': 'yes', 'label': 'Yes', 'effect': 'It goes up.', 'then': 'go'},
                    {'id': 'no', 'label': 'No', 'effect': 'Claude reworks it.', 'then': 'work'},
                ],
                'answer': {'option': 'yes', 'text': '', 'at': UTC, 'taken': None},
            }],
            'proof': {'tests': [], 'replies': [], 'media': [
                {'title': 'Before: the error', 'image': self.before, 'caption': 'The pay run is blocked.'},
                {'title': 'After: paid', 'image': self.after, 'caption': 'The pay run is paid.'},
            ]},
            'next': [
                {'id': 'push', 'kind': 'run', 'label': 'Upload the fix', 'tail': 'run push', 'send': self.send, 'check': self.check,
                 'does': ['Uploads one change.'], 'practice': None,
                 'parts': [{'id': 'upload', 'label': 'Upload the change', 'done': None}, {'id': 'pr', 'label': 'Open the pull request', 'done': None}],
                 'done': None},
                {'id': 'tester', 'kind': 'send', 'label': 'Tell tester it is ready', 'to': 'tester', 'where': 'chat', 'draft': self.draft, 'done': None},
                {'id': 'green', 'kind': 'wait', 'label': 'Tests on the pull request', 'when': 'the tests to go green', 'done': None},
                {'id': 'rework', 'kind': 'claude', 'label': 'Claude reworks the fix', 'why': 'You asked for it.', 'done': None},
            ],
            'chat': {'next': [{'role': 'user', 'text': 'Why?', 'at': UTC}]},
        }

    def save(self, data):
        with open(self.path, 'w', encoding='utf-8') as f:
            json.dump(data, f)

    def read(self):
        with open(self.path, encoding='utf-8') as f:
            return json.load(f)

    def tool(self, *args):
        env = {**os.environ, 'TODOS_DIR': self.dir, 'REVIEW_WORKTREES': self.worktrees}
        return subprocess.run([sys.executable, REVIEW, *args], env=env, capture_output=True, text=True, check=False)

    def checked(self, data):
        self.save(data)
        return self.tool('check', self.path)

    def refused(self, change, words):
        """The file with this change fails the check, with these words in the output."""
        data = self.data()
        change(data)
        result = self.checked(data)
        self.assertEqual(result.returncode, 1, result.stdout)
        self.assertIn(words, result.stdout)

    def warned(self, change, words):
        """The file with this change passes, with a warning holding these words."""
        data = self.data()
        data['next'][0]['practice'] = {'at': UTC, 'ok': True, 'hash': self.hash()}
        change(data)
        result = self.checked(data)
        self.assertEqual(result.returncode, 0, result.stdout)
        self.assertRegex(result.stdout, r'warning: .*' + re.escape(words))

    def hash(self):
        with open(self.check, 'rb') as check, open(self.send, 'rb') as send:
            return review.practice_hash(check.read(), send.read())


class TestCheck(Case):
    def test_v2_file_passes_without_warning(self):
        self.save(self.data())
        self.assertEqual(self.tool('practice', '1', 'push', '--ok').returncode, 0)
        result = self.tool('check', self.path)
        self.assertEqual(result.returncode, 0, result.stdout)
        self.assertEqual(result.stdout.strip(), f'{self.path}: ok')

    def test_v1_file_still_passes(self):
        result = self.checked({
            'task': '1', 'updated': UTC, 'summary': 'One line.',
            'decisions': [{'id': 'a', 'question': 'Q?', 'options': [{'id': 'y', 'label': 'Y', 'effect': 'E'}, {'id': 'n', 'label': 'N', 'effect': 'E'}],
                           'answer': {'option': 'y', 'text': '', 'at': UTC}}],
            'proof': {'tests': [], 'media': [], 'replies': [{'where': 'x', 'file': self.draft, 'posted': False}], 'command': f'! bash {self.send}'},
            'chat': {'proof:command': [], 'verdict': [], 'proof:reply:0': []},
            'verdict': {'status': 'approved', 'note': '', 'at': UTC},
        })
        self.assertEqual(result.returncode, 0, result.stdout)
        self.assertNotIn('warning', result.stdout)

    def test_long_draft_warns(self):
        with open(self.draft, 'w', encoding='utf-8') as f:
            f.write('\n'.join('one two three four five six seven eight nine ten' for n in range(31)) + '\n')
        result = self.checked(self.data())
        self.assertIn('is 310 words long', result.stdout)

    def test_message_rules_warn(self):
        # A message to a person is a few plain sentences, never a list or a colon.
        for text, warning in (
            (' '.join(['word'] * 71) + '.\n', 'is 71 words long'),
            ('Two things.\n- First thing.\n- Second thing.\n', 'holds a list'),
            ('For testing: add it by hand.\n', 'holds a colon'),
        ):
            with open(self.draft, 'w', encoding='utf-8') as f:
                f.write(text)
            self.assertIn(warning, self.checked(self.data()).stdout)

    def test_message_rules_allow_times_links_and_short_text(self):
        with open(self.draft, 'w', encoding='utf-8') as f:
            f.write('hi there, the fix is up since 10:30, see https://github.com/odoo/odoo/pull/1. Ok for you?\n')
        out = self.checked(self.data()).stdout
        for warning in ('words long', 'holds a list', 'holds a colon'):
            self.assertNotIn(warning, out)

    def test_github_reply_rules_warn(self):
        # A GitHub reply has a lower word limit, and offers, commit numbers and file:line references are warned about.
        data = self.data()
        data['next'][1]['post'] = {'kind': 'github-reply', 'repo': 'odoo/odoo', 'pr': 1, 'reply_to': 2}
        for text, warning in (
            (' '.join(['word'] * 55) + '.\n', 'is 55 words long: a message is at most 50 words'),
            ('Fixed it, let me know if you want more.\n', 'offers something ("let me know")'),
            ('Moved in a1b2c3d4e5f6.\n', 'names a commit number'),
            ('See hr_payslip.py:123 for the reason.\n', 'names a file and line'),
        ):
            with open(self.draft, 'w', encoding='utf-8') as f:
                f.write(text)
            self.assertIn(warning, self.checked(data).stdout)

    def test_message_to_a_person_keeps_seventy_words(self):
        with open(self.draft, 'w', encoding='utf-8') as f:
            f.write(' '.join(['word'] * 55) + '.\n')
        self.assertNotIn('words long', self.checked(self.data()).stdout)

    def test_pr_body_keeps_its_shape(self):
        data = self.data()
        data['next'][1]['post'] = {'kind': 'github-pr-body', 'repo': 'odoo/odoo', 'pr': 1}
        with open(self.draft, 'w', encoding='utf-8') as f:
            f.write('Steps to reproduce:\n- Open a payslip.\n- See the error.\n\n' + ' '.join(['word'] * 120) + '.\n')
        out = self.checked(data).stdout
        for warning in ('words long', 'holds a list', 'holds a colon'):
            self.assertNotIn(warning, out)

    def test_optional_must_be_a_boolean(self):
        self.refused(lambda d: d['next'][2].update(optional='yes'), 'optional must be true or false')

    def test_long_why_warns(self):
        data = self.data()
        data['next'][2] = {'id': 'note', 'kind': 'claude', 'label': 'Write a note', 'why': 'One. Two. Three.', 'optional': True, 'done': None}
        result = self.checked(data)
        self.assertIn('the why is over 2 sentences or 240 characters', result.stdout)

    def test_unknown_kind(self):
        self.refused(lambda d: d['next'][2].update(kind='later'), "unknown kind 'later'")

    def test_id_twice(self):
        self.refused(lambda d: d['next'][1].update(id='push'), "id 'push' must be unique")

    def test_id_with_a_dot(self):
        self.refused(lambda d: d['next'][1].update(id='a.b'), "id 'a.b' must be unique")

    def test_label_missing(self):
        self.refused(lambda d: d['next'][2].pop('label'), 'next[2]: label is missing')

    def test_unknown_step_key(self):
        self.refused(lambda d: d['next'][2].update(draft=self.draft), "unknown key 'draft'")

    def test_then_wrong(self):
        self.refused(lambda d: d['decisions'][0]['options'][0].update(then='maybe'), 'must be "go" or "work"')

    def test_done_wrong(self):
        self.refused(lambda d: d['next'][1].update(done=True), 'next[1]: done must be null or')
        self.refused(lambda d: d['next'][1].update(done=False), 'next[1]: done must be null or')
        self.refused(lambda d: d['next'][1].update(done={'at': UTC, 'by': 'claude'}), 'next[1]: done must be null or')
        self.refused(lambda d: d['next'][0]['parts'][0].update(done={'at': 'today', 'by': 'script'}), 'parts[0]: done must be null or')

    def test_done_right(self):
        data = self.data()
        data['next'][1]['done'] = {'at': UTC, 'by': 'owner'}
        self.assertEqual(self.checked(data).returncode, 0)

    def test_run_step_without_a_script(self):
        self.refused(lambda d: d['next'][0].pop('check'), 'a run step needs "check"')
        self.refused(lambda d: d['next'][0].pop('send'), 'a run step needs "send"')

    def test_run_step_script_missing(self):
        self.refused(lambda d: d['next'][0].update(check=self.check + '.gone'), 'is not a file')
        self.refused(lambda d: d['next'][0].update(send=self.send + '.gone'), 'is not a file')

    def test_check_script_that_sends(self):
        for line in SEND_LINES:
            with self.subTest(line=line):
                self.file('check.sh', CHECK + f'  {line}\n')
                self.refused(lambda d: None, 'the check script holds a command that sends')

    def test_check_script_that_could_send_through_another_script(self):
        for line in NESTED_LINES:
            with self.subTest(line=line):
                self.file('check.sh', CHECK + f'{line}\n')
                self.refused(lambda d: None, 'the check script holds a command that sends')

    def test_send_script_that_would_send_after_a_failed_check(self):
        self.file('send.sh', '#!/bin/bash\nbash check.sh\n' + SENDS)
        self.refused(lambda d: None, 'needs "set -euo pipefail" before it runs check.sh')
        for line in ('bash check.sh || true', 'CHECK=check.sh', 'bash check.sh &'):
            with self.subTest(line=line):
                self.file('send.sh', f'#!/bin/bash\nset -euo pipefail\n{line}\n' + SENDS)
                self.refused(lambda d: None, 'the send script must run check.sh before its first send')

    def test_send_script_that_sends_outside_a_send_line(self):
        self.file('send.sh', HEAD + SENDS + 'gh pr comment 12 --body-file reply.md\n')
        self.refused(lambda d: None, 'sends outside a send line')
        self.file('send.sh', HEAD + SENDS + 'bash push_demo.sh\n')
        self.refused(lambda d: None, 'runs another script')

    def test_send_line_that_names_no_part(self):
        self.file('send.sh', HEAD + SENDS.replace('push.upload', 'push.commit'))
        self.refused(lambda d: None, 'names push.commit, which is not a part of this step (push.upload, push.pr)')
        self.file('send.sh', HEAD + SENDS + 'send "No command" push.pr\n')
        self.refused(lambda d: None, 'write a send line as')

    def test_warning_part_without_a_send_line(self):
        self.warned(lambda d: (self.file('send.sh', HEAD + SENDS.split('\n')[0] + '\n'), d['next'][0]['practice'].update(hash=self.hash())), "the part 'pr' has no send line")

    def test_warning_draft_with_a_heading(self):
        self.warned(lambda d: self.file('DRAFT.md', 'Draft for tester, task 1. Not sent.\n\nReady to test.\n'), 'must hold only the text to send')
        self.warned(lambda d: self.file('DRAFT.md', '> why this field?\nIt is needed for the report.\n'), 'holds a quoted line')

    def test_check_script_with_quiet_lines(self):
        self.file('check.sh', CHECK + '\n'.join(QUIET_LINES) + '\n')
        self.assertEqual(self.checked(self.data()).returncode, 0)

    def test_send_script_without_the_check(self):
        self.file('send.sh', '#!/bin/bash\ngit push dev x\n')
        self.refused(lambda d: None, 'the send script must run check.sh before its first send')

    def test_send_script_check_after_the_send(self):
        self.file('send.sh', '#!/bin/bash\nsend "Upload" push.upload -- fake\nbash check.sh\n')
        self.refused(lambda d: None, 'the send script must run check.sh before its first send')

    def test_send_script_check_only_in_a_comment(self):
        self.file('send.sh', '#!/bin/bash\n# bash check.sh\necho check.sh\ngit push dev x\n')
        self.refused(lambda d: None, 'the send script must run check.sh before its first send')

    def test_does_over_three_lines(self):
        self.refused(lambda d: d['next'][0].update(does=['a', 'b', 'c', 'd']), 'does: must be at most 3 lines')

    def test_practice_wrong(self):
        self.refused(lambda d: d['next'][0].update(practice={'at': UTC, 'ok': True}), 'practice: must be null or')
        self.refused(lambda d: d['next'][0].update(practice={'at': UTC, 'ok': 'yes', 'hash': VECTOR}), 'practice: must be null or')
        self.refused(lambda d: d['next'][0].update(practice={'at': 'now', 'ok': True, 'hash': VECTOR}), 'practice: must be null or')

    def test_part_id_twice(self):
        self.refused(lambda d: d['next'][0]['parts'][1].update(id='upload'), "id 'upload' must be")

    def test_send_step_incomplete(self):
        self.refused(lambda d: d['next'][1].pop('to'), 'a send step needs "to"')
        self.refused(lambda d: d['next'][1].pop('where'), 'a send step needs "where"')
        self.refused(lambda d: d['next'][1].update(draft=self.draft + '.gone'), 'next[1].draft')

    def test_claude_and_wait_need_their_line(self):
        self.refused(lambda d: d['next'][2].pop('when'), 'a wait step needs "when"')
        self.refused(lambda d: d['next'][3].pop('why'), 'a claude step needs "why"')

    def test_do_step_needs_how(self):
        rebuild = {'id': 'rebuild', 'kind': 'do', 'label': 'Rebuild the tests', 'how': 'Click Rebuild on the runbot page.', 'link': 'https://runbot.odoo.com', 'done': None}
        data = self.data()
        data['next'].insert(2, rebuild)
        self.assertEqual(self.checked(data).returncode, 0)
        self.refused(lambda d: d['next'].insert(2, {key: value for key, value in rebuild.items() if key != 'how'}), 'a do step needs "how"')
        self.refused(lambda d: d['next'].insert(2, {**rebuild, 'link': ''}), 'next[2]: link is empty or not text')

    def test_taken_wrong(self):
        self.refused(lambda d: d['decisions'][0]['answer'].update(taken='yes'), 'answer.taken must be null or a UTC time')

    def test_taken_right(self):
        data = self.data()
        data['decisions'][0]['answer']['taken'] = UTC
        self.assertEqual(self.checked(data).returncode, 0)

    def test_next_with_the_old_command(self):
        self.refused(lambda d: d['proof'].update(command=f'! bash {self.send}'), 'proof.command: a file with "next"')

    def test_next_not_a_list(self):
        self.refused(lambda d: d.update(next={}), 'next: not a list')

    def test_chat_page_unknown(self):
        self.refused(lambda d: d['chat'].update(later=[]), "'later' is not a page")

    def test_warning_practice_missing(self):
        result = self.checked(self.data())
        self.assertEqual(result.returncode, 0, result.stdout)
        self.assertIn('warning: next[0]: no practice run is on record', result.stdout)

    def test_warning_stale_practice(self):
        self.warned(lambda d: self.file('send.sh', HEAD + SENDS + '# A later change.\n'), 'stale practice run')

    def test_no_practice_warning_on_a_done_step(self):
        data = self.data()
        data['next'][0]['done'] = {'at': UTC, 'by': 'script'}
        self.assertNotIn('warning', self.checked(data).stdout)

    def test_option_without_then(self):
        self.refused(lambda d: d['decisions'][0]['options'][1].pop('then'), 'options[1]: no "then"')

    def test_warning_no_before_picture(self):
        png = os.path.join(self.folder, 'after.png')
        with open(png, 'wb') as f:
            f.write(review.PNG)
        self.warned(lambda d: d['proof'].update(media=[{'title': 'After: one box', 'image': png}]), 'no picture titled "Before')
        data = self.data()
        data['next'][0]['done'] = {'at': UTC, 'by': 'script'}
        data['proof']['media'] = [{'title': 'Before: two boxes', 'image': png}, {'title': 'After: one box', 'image': png}]
        self.assertNotIn('warning', self.checked(data).stdout)

    def test_warning_long_label_and_tail(self):
        self.warned(lambda d: d['next'][2].update(label='one two three four five six seven eight nine'), 'the label is over 8 words')
        self.warned(lambda d: d['next'][2].update(tail='one two three four'), 'the tail is over 3 words')


class TestPatterns(unittest.TestCase):
    def test_send_lines(self):
        for line in SEND_LINES:
            self.assertTrue(any(review.sends(one) for one in review.script_lines(line)), line)

    def test_quiet_lines(self):
        self.assertEqual([line for line in review.script_lines('\n'.join(QUIET_LINES)) if review.sends(line)], [])

    def test_hash_vector(self):
        self.assertEqual(review.practice_hash(CHECK.encode(), SEND.encode()), VECTOR)

    @unittest.skipUnless(os.path.isfile(STEPS_TS), 'the pane source is not next to the notes here')
    def test_same_patterns_as_the_pane(self):
        with open(STEPS_TS, encoding='utf-8') as f:
            source = f.read()
        block = source.split('SEND_PATTERNS', 1)[1].split('\n]\n', 1)[0]
        pane = re.findall(r"^\s*\['\w+', /(.+)/(i?)\],$", block, re.MULTILINE)
        mine = [(pattern.pattern, 'i' if pattern.flags & re.IGNORECASE else '') for pattern in review.SEND_PATTERNS]
        self.assertEqual(len(pane), 10)
        self.assertEqual(mine, pane)
        quiet = re.search(r'const QUIET = /\^(.+)/\n', source).group(1)
        self.assertEqual(review.QUIET.pattern, quiet)
        for name, mine in (('CHAINS', review.CHAINS), ('CHECK_ONLY', review.CHECK_ONLY)):
            self.assertEqual(mine.pattern, re.search(rf'const {name} = /(.+)/\n', source).group(1))

    def test_a_continued_line_is_read_as_one(self):
        self.assertEqual(review.script_lines('git -C "$WT" \\\n  push dev HEAD\necho done\n'), ['git -C "$WT"    push dev HEAD'])


class TestPractice(Case):
    def test_records_the_hash(self):
        before = self.data()
        self.save(before)
        result = self.tool('practice', '1', 'push', '--ok')
        self.assertEqual(result.returncode, 0, result.stderr)
        after = self.read()
        practice = after['next'][0].pop('practice')
        self.assertEqual((practice['ok'], practice['hash']), (True, review.practice_hash(CHECK.encode(), (HEAD + SENDS).encode())))
        self.assertTrue(review.is_utc(practice['at']))
        self.assertNotIn('output', practice)
        # Nothing else in the file moves, not even the time of the last write.
        before['next'][0].pop('practice')
        self.assertEqual(after, before)

    def test_fail_and_output(self):
        self.save(self.data())
        log = os.path.join(self.folder, 'practice.log')
        self.assertEqual(self.tool('practice', '1', 'push', '--fail', '--output', log).returncode, 0)
        practice = self.read()['next'][0]['practice']
        self.assertEqual((practice['ok'], practice['output']), (False, log))

    def test_step_missing(self):
        self.save(self.data())
        result = self.tool('practice', '1', 'nope', '--ok')
        self.assertEqual(result.returncode, 1)
        self.assertIn("has no step 'nope'", result.stderr)

    def test_not_a_run_step(self):
        self.save(self.data())
        result = self.tool('practice', '1', 'tester', '--ok')
        self.assertEqual(result.returncode, 1)
        self.assertIn('only a run step has a practice run', result.stderr)
        self.assertNotIn('practice', self.read()['next'][1])

    def test_script_unreadable(self):
        data = self.data()
        data['next'][0]['send'] = self.send + '.gone'
        self.save(data)
        result = self.tool('practice', '1', 'push', '--ok')
        self.assertEqual(result.returncode, 1)
        self.assertIn('Cannot read the send script', result.stderr)
        self.assertIsNone(self.read()['next'][0]['practice'])

    def test_check_script_that_sends_is_no_practice(self):
        self.file('check.sh', CHECK + 'git push dev x\n')
        self.save(self.data())
        result = self.tool('practice', '1', 'push', '--ok')
        self.assertEqual(result.returncode, 1)
        self.assertIn('holds a command that sends', result.stderr)
        self.assertIsNone(self.read()['next'][0]['practice'])

    def test_send_script_that_breaks_a_rule_is_no_practice(self):
        self.file('send.sh', '#!/bin/bash\nbash check.sh || true\n' + SENDS + 'gh pr comment 12 --body hello\n')
        self.save(self.data())
        result = self.tool('practice', '1', 'push', '--ok')
        self.assertEqual(result.returncode, 1)
        self.assertIn('must run check.sh before its first send', result.stderr)
        self.assertIsNone(self.read()['next'][0]['practice'])

    def test_needs_ok_or_fail(self):
        self.save(self.data())
        self.assertEqual(self.tool('practice', '1', 'push').returncode, 1)
        self.assertEqual(self.tool('practice', '1', 'push', '--maybe').returncode, 1)


class TestDoneAndState(Case):
    def test_step(self):
        self.save(self.data())
        self.assertEqual(self.tool('state', '1', 'tester').returncode, 1)
        result = self.tool('done', '1', 'tester', '--by', 'owner')
        self.assertEqual(result.returncode, 0, result.stderr)
        done = self.read()['next'][1]['done']
        self.assertEqual(done['by'], 'owner')
        self.assertTrue(review.is_utc(done['at']))
        state = self.tool('state', '1', 'tester')
        self.assertEqual((state.returncode, state.stdout.strip()), (0, 'done'))
        self.assertEqual(self.tool('check', self.path).returncode, 0)

    def test_parts_then_the_step(self):
        before = self.data()
        self.save(before)
        self.assertEqual(self.tool('done', '1', 'push.upload').returncode, 0)
        after = self.read()
        self.assertEqual(after['next'][0]['parts'][0]['done']['by'], 'script')
        self.assertIsNone(after['next'][0]['parts'][1]['done'])
        self.assertIsNone(after['next'][0]['done'])
        self.assertEqual(self.tool('state', '1', 'push.upload').returncode, 0)
        self.assertEqual(self.tool('state', '1', 'push.pr').returncode, 1)
        self.assertEqual(self.tool('state', '1', 'push').returncode, 1)
        self.assertEqual(self.tool('done', '1', 'push.pr').returncode, 0)
        after = self.read()
        self.assertEqual(after['next'][0]['done'], after['next'][0]['parts'][1]['done'])
        self.assertEqual(self.tool('state', '1', 'push').returncode, 0)
        # Only the done marks moved.
        for step in (before['next'][0], after['next'][0]):
            step['done'] = None
            for part in step['parts']:
                part['done'] = None
        self.assertEqual(after, before)

    def test_again_changes_nothing(self):
        self.save(self.data())
        self.tool('done', '1', 'tester', '--by', 'owner')
        with open(self.path, 'rb') as f:
            first = f.read()
        result = self.tool('done', '1', 'tester')
        self.assertEqual(result.returncode, 0)
        self.assertIn('already done', result.stdout)
        with open(self.path, 'rb') as f:
            self.assertEqual(f.read(), first)

    def test_unknown(self):
        self.save(self.data())
        for target in ('nope', 'push.nope', 'tester.upload'):
            with self.subTest(target=target):
                self.assertEqual(self.tool('done', '1', target).returncode, 1)
                state = self.tool('state', '1', target)
                self.assertEqual((state.returncode, state.stdout.strip()), (2, 'unknown'))
        self.assertEqual(self.tool('state', '2', 'push').returncode, 2)
        self.assertEqual(self.tool('done', '1', 'tester', '--by', 'claude').returncode, 1)

    def test_v1_file_has_no_step(self):
        self.save({'task': '1', 'updated': UTC, 'proof': {'command': f'! bash {self.send}'}})
        self.assertEqual(self.tool('state', '1', 'command').returncode, 2)

    def test_never_touches_the_todo_list(self):
        self.save(self.data())
        self.tool('done', '1', 'tester')
        self.tool('practice', '1', 'push', '--ok')
        self.assertEqual(sorted(os.listdir(self.dir)), ['task-1'])
        self.assertEqual(sorted(os.listdir(self.folder)), ['DRAFT.md', 'after.png', 'before.png', 'check.sh', 'review.json', 'send.sh'])


class TestPushRules(Case):
    """The two push rules: browser proof of this code, and short commit and pull request texts."""

    def code(self, name, text):
        """A task worktree on a branch with one uncommitted change to name, made now."""
        tree = os.path.join(self.worktrees, 'task-1', 'odoo')
        if not os.path.isdir(tree):
            os.makedirs(tree)
            for args in (['init', '-q', '-b', 'fix'], ['config', 'user.email', 't@t'], ['config', 'user.name', 't'],
                         ['commit', '-q', '--allow-empty', '-m', 'base']):
                subprocess.run(['git', '-C', tree, *args], check=True, capture_output=True)
        path = os.path.join(tree, name)
        os.makedirs(os.path.dirname(path), exist_ok=True)
        with open(path, 'w', encoding='utf-8') as f:
            f.write(text)
        return path

    def age(self, path, seconds):
        stamp = os.path.getmtime(path) - seconds
        os.utime(path, (stamp, stamp))

    def practice(self):
        result = self.tool('practice', '1', 'push', '--ok')
        return result.returncode, result.stderr.strip()

    def ready(self):
        result = self.tool('ready', '1', 'push')
        return result.returncode, (result.stdout + result.stderr).strip()

    def test_no_before_no_push(self):
        data = self.data()
        data['proof']['media'] = data['proof']['media'][1:]
        self.save(data)
        code, why = self.practice()
        self.assertEqual(code, 1)
        self.assertIn('no "Before" picture or video', why)
        self.assertIsNone(self.read()['next'][0]['practice'])
        data['next'][0]['practice'] = {'at': UTC, 'ok': True, 'hash': self.hash()}
        self.save(data)
        self.assertEqual(self.ready()[0], 1)
        self.assertRegex(self.checked(data).stdout, r'warning: .*no "Before" picture or video.*so the push will not run')

    def test_no_after_no_push(self):
        data = self.data()
        data['proof']['media'] = data['proof']['media'][:1]
        self.save(data)
        code, why = self.practice()
        self.assertEqual(code, 1)
        self.assertIn('no "After" picture or video of the spec steps', why)

    def test_after_older_than_the_code_is_no_proof(self):
        self.save(self.data())
        self.age(self.after, 60)
        self.code('addons/hr/models/hr_employee.py', 'fixed\n')
        code, why = self.practice()
        self.assertEqual(code, 1)
        self.assertIn('made after the last change of the code', why)
        # A new After picture, made after that change, is proof again.
        self.picture('after.png')
        self.assertEqual(self.practice(), (0, ''))
        self.assertEqual(self.ready(), (0, 'ready'))
        # A later change to the code makes the push stop until a new After picture.
        code_file = self.code('addons/hr/models/hr_employee.py', 'fixed again\n')
        later = os.path.getmtime(self.after) + 60
        os.utime(code_file, (later, later))
        code, why = self.ready()
        self.assertEqual(code, 1)
        self.assertIn('made after the last change of the code', why)

    def tree(self, where, branch):
        """A task worktree at this folder of task-1, on a branch, with origin/master at its first commit."""
        tree = os.path.join(self.worktrees, 'task-1', *where.split('/'))
        os.makedirs(tree)
        for args in (['init', '-q', '-b', branch], ['config', 'user.email', 't@t'], ['config', 'user.name', 't'],
                     ['commit', '-q', '--allow-empty', '-m', 'base'], ['update-ref', 'refs/remotes/origin/master', 'HEAD']):
            subprocess.run(['git', '-C', tree, *args], check=True, capture_output=True)
        return tree

    def test_a_worktree_one_folder_deeper_counts(self):
        # A task may keep its master checkouts in task-<id>/master/<repo>, and the gate reads those too.
        self.save(self.data())
        self.age(self.after, 60)
        tree = self.tree('master/enterprise', 'master-fix')
        with open(os.path.join(tree, 'payslip.py'), 'w', encoding='utf-8') as f:
            f.write('fixed\n')
        code, why = self.practice()
        self.assertEqual(code, 1)
        self.assertIn('made after the last change of the code', why)

    def test_a_committed_change_on_a_branch_without_upstream_counts(self):
        # A task branch has no upstream until it is pushed, so its commits are compared with origin/<target> named by the branch.
        self.save(self.data())
        self.age(self.after, 60)
        tree = self.tree('enterprise', 'master-fix')
        with open(os.path.join(tree, 'payslip.py'), 'w', encoding='utf-8') as f:
            f.write('fixed\n')
        for args in (['add', 'payslip.py'], ['commit', '-q', '-m', 'fix']):
            subprocess.run(['git', '-C', tree, *args], check=True, capture_output=True)
        code, why = self.practice()
        self.assertEqual(code, 1)
        self.assertIn('made after the last change of the code', why)

    def test_a_test_change_needs_no_new_picture(self):
        self.save(self.data())
        self.age(self.after, 60)
        self.code('addons/hr/tests/test_split.py', 'one more test\n')
        self.assertEqual(self.practice(), (0, ''))

    def test_a_move_onto_a_new_base_needs_no_new_picture(self):
        self.save(self.data())
        self.code('addons/hr/models/hr_employee.py', 'fixed\n')
        self.picture('after.png')
        self.assertEqual(self.practice(), (0, ''))
        # The same change, rewritten later as a move onto a newer base does, keeps its proof.
        code_file = self.code('addons/hr/models/hr_employee.py', 'fixed\n')
        later = os.path.getmtime(self.after) + 60
        os.utime(code_file, (later, later))
        self.assertEqual(self.practice(), (0, ''))
        # Another change of the code needs a new After picture.
        code_file = self.code('addons/hr/models/hr_employee.py', 'fixed again\n')
        os.utime(code_file, (later, later))
        code, why = self.practice()
        self.assertEqual(code, 1)
        self.assertIn('made after the last change of the code', why)

    def test_a_worktree_off_a_branch_does_not_count(self):
        self.save(self.data())
        self.age(self.after, 60)
        self.code('addons/hr/models/hr_employee.py', 'fixed\n')
        tree = os.path.join(self.worktrees, 'task-1', 'odoo')
        subprocess.run(['git', '-C', tree, 'checkout', '-q', '--detach'], check=True, capture_output=True)
        self.assertEqual(self.practice(), (0, ''))

    def test_long_texts_no_push(self):
        # 70 words pass, 71 do not.
        self.file('COMMIT_MSG_1.txt', '[FIX] hr: short\n\n' + 'word ' * 66 + '\n\ntask-1\n')
        self.file('PR_BODY_1.md', 'Short body.\n\ntask-1\n')
        self.file('send.sh', HEAD + SENDS + 'send "Save it" push.upload -- git commit -F "$NOTES/COMMIT_MSG_1.txt"\n'
                  '# body from PR_BODY_1.md\n')
        self.save(self.data())
        self.assertEqual(self.practice(), (0, ''))
        self.file('COMMIT_MSG_1.txt', '[FIX] hr: short\n\n' + 'word ' * 67 + '\n\ntask-1\n')
        code, why = self.practice()
        self.assertEqual(code, 1)
        self.assertIn('COMMIT_MSG_1.txt has 71 words', why)

    def test_page_must_show_the_texts_the_push_sends(self):
        self.file('COMMIT_MSG_1.txt', '[FIX] hr: short\n\nSteps, cause and fix.\n\ntask-1\n')
        self.file('send.sh', HEAD + SENDS + 'send "Save it" push.upload -- git commit -F "$NOTES/COMMIT_MSG_1.txt"\n')
        page = self.file('COMMIT_MSGS_1.txt', '# odoo/odoo\n\n[FIX] hr: short\n\nAn older, much longer text.\n\ntask-1\n')
        data = self.data()
        data['proof']['commit'] = page
        self.save(data)
        code, why = self.practice()
        self.assertEqual(code, 1)
        self.assertIn('the review page shows another text than COMMIT_MSG_1.txt', why)
        # The same words with other line breaks count as the same text.
        self.file('COMMIT_MSGS_1.txt', '# odoo/odoo\n\n[FIX] hr: short\n\nSteps, cause\nand fix.\n\ntask-1\n')
        self.assertEqual(self.practice(), (0, ''))

    def test_long_texts_name_the_file(self):
        self.file('COMMIT_MSG_1.txt', '[FIX] hr: short\n\n' + 'word ' * 120 + '\n\ntask-1\n')
        self.file('PR_BODY_1.md', 'Short body.\n\ntask-1\n')
        self.file('send.sh', HEAD + SENDS + 'send "Save it" push.upload -- git commit -F "$NOTES/COMMIT_MSG_1.txt"\n'
                  '# body from PR_BODY_1.md\n')
        self.save(self.data())
        code, why = self.practice()
        self.assertEqual(code, 1)
        self.assertIn('COMMIT_MSG_1.txt has 124 words', why)
        self.assertNotIn('PR_BODY_1.md', why)
        self.file('COMMIT_MSG_1.txt', '[FIX] hr: short\n\nSteps, cause and fix.\n\ntask-1\n')
        self.assertEqual(self.practice(), (0, ''))
        self.assertEqual(self.ready(), (0, 'ready'))

    def test_a_failed_practice_is_still_recorded(self):
        data = self.data()
        data['proof']['media'] = []
        self.save(data)
        self.assertEqual(self.tool('practice', '1', 'push', '--fail').returncode, 0)
        self.assertIs(self.read()['next'][0]['practice']['ok'], False)


class TestScanAndReady(Case):
    def test_scan(self):
        result = self.tool('scan', self.check)
        self.assertEqual((result.returncode, result.stdout.strip()), (0, f'{self.check}: ok'))
        for line in SEND_LINES + NESTED_LINES:
            with self.subTest(line=line):
                result = self.tool('scan', self.file('check.sh', CHECK + f'{line}\n'))
                self.assertEqual(result.returncode, 1, result.stdout)
                self.assertIn('DO NOT RUN', result.stdout)
        self.assertEqual(self.tool('scan', self.check + '.gone').returncode, 1)

    def ready(self, *more):
        result = self.tool('ready', '1', 'push', *more)
        return result.returncode, (result.stdout + result.stderr).strip()

    def test_ready(self):
        self.save(self.data())
        self.assertEqual(self.ready(), (1, 'no practice run is on record'))
        self.tool('practice', '1', 'push', '--fail')
        self.assertEqual(self.ready(), (1, 'the practice run failed'))
        self.tool('practice', '1', 'push', '--ok')
        self.assertEqual(self.ready(), (0, 'ready'))
        self.assertEqual(self.ready(self.send), (0, 'ready'))
        self.assertEqual(self.ready(self.check), (1, 'this script is not the send script of step push'))
        self.file('check.sh', CHECK + 'echo more\n')
        self.assertEqual(self.ready(), (1, 'a script changed after its practice run'))
        self.assertEqual(self.tool('ready', '1', 'tester').returncode, 1)
        self.assertEqual(self.tool('ready', '1', 'push.upload').returncode, 1)

    def test_ready_never_trusts_a_record_written_by_hand(self):
        self.file('check.sh', CHECK + 'git push dev x\n')
        data = self.data()
        data['next'][0]['practice'] = {'at': UTC, 'ok': True, 'hash': self.hash()}
        self.save(data)
        code, out = self.ready()
        self.assertEqual(code, 1)
        self.assertIn('the check script holds a command that sends', out)


    def test_ready_with_check_runs_the_check_script(self):
        # The check script stops when a file says master moved, as a real one stops on a fetch.
        flag = os.path.join(self.folder, 'moved')
        self.file('check.sh', CHECK + f'[ ! -e {flag} ] || {{ echo "STOP: master moved since the tests ran"; exit 1; }}\necho "ok: all checks passed"\n')
        self.save(self.data())
        self.tool('practice', '1', 'push', '--ok')
        self.assertEqual(self.ready('--check'), (0, 'ready'))
        with open(flag, 'w', encoding='utf-8') as f:
            f.write('yes\n')
        self.assertEqual(self.ready(), (0, 'ready'))
        self.assertEqual(self.ready('--check'), (1, 'STOP: master moved since the tests ran'))
        self.assertEqual(self.ready(self.send, '--check'), (1, 'STOP: master moved since the tests ran'))


class TestNew(Case):
    def test_skeleton_is_v2(self):
        result = self.tool('new', '7')
        self.assertEqual(result.returncode, 0, result.stderr)
        path = os.path.join(self.dir, 'task-7', 'review.json')
        with open(path, encoding='utf-8') as f:
            data = json.load(f)
        self.assertEqual(data['next'], [])
        self.assertNotIn('verdict', data)
        self.assertNotIn('command', data['proof'])
        data['summary'] = 'One line.'
        with open(path, 'w', encoding='utf-8') as f:
            json.dump(data, f)
        self.assertEqual(self.tool('check', path).returncode, 0)


@unittest.skipUnless(os.path.isfile(MERGE), 'todos_merge.py is not next to the tools here')
class TestMerge(Case):
    def test_a_refresh_keeps_the_mark_of_a_row_brought_back(self):
        item = {'id': 'a', 'rank': 1, 'tasks': ['1'], 'name': 'One', 'prs': [], 'action': 'Do it.'}
        with open(os.path.join(self.dir, 'todos.json'), 'w', encoding='utf-8') as f:
            json.dump({'items': [{**item, 'kept': True}]}, f)
        new = self.file('next.json', json.dumps({'items': [item]}))
        result = subprocess.run([sys.executable, MERGE, new], env={**os.environ, 'TODOS_DIR': self.dir}, capture_output=True, text=True, check=False)
        self.assertEqual(result.returncode, 0, result.stderr)
        with open(os.path.join(self.dir, 'todos.json'), encoding='utf-8') as f:
            self.assertIs(json.load(f)['items'][0].get('kept'), True)


    def test_a_sweep_that_leaves_out_3_open_rows_writes_nothing(self):
        rows = [{'id': name, 'rank': 1, 'tasks': ['1'], 'name': name, 'prs': [], 'action': 'Do it.'} for name in 'abcd']
        path = os.path.join(self.dir, 'todos.json')
        with open(path, 'w', encoding='utf-8') as f:
            json.dump({'items': [*rows, {**rows[0], 'id': 'e', 'done': True}]}, f)
        new = self.file('next.json', json.dumps({'items': rows[:1]}))

        def merge(*more):
            return subprocess.run([sys.executable, MERGE, new, *more], env={**os.environ, 'TODOS_DIR': self.dir}, capture_output=True, text=True, check=False)
        result = merge()
        self.assertEqual(result.returncode, 1)
        self.assertIn('leaves out 3 open rows (b, c, d)', result.stderr)
        with open(path, encoding='utf-8') as f:
            self.assertEqual(len(json.load(f)['items']), 5)
        # A done row and up to two open rows may leave, as a refresh drops finished work.
        new = self.file('next.json', json.dumps({'items': rows[:2]}))
        self.assertEqual(merge().returncode, 0)
        new = self.file('next.json', json.dumps({'items': []}))
        self.assertEqual(merge('--drop-open').returncode, 0)


class TestPushLib(unittest.TestCase):
    def test_bash_tests(self):
        result = subprocess.run(['bash', os.path.join(ROOT, 'tests', 'shell', 'test_push_lib.sh')], capture_output=True, text=True, check=False)
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertNotIn('FAIL', result.stdout)

    def test_lib_sends_nothing_itself(self):
        with open(os.path.join(TOOLS, 'push_lib.sh'), encoding='utf-8') as f:
            self.assertEqual([line for line in review.script_lines(f.read()) if review.sends(line)], [])


if __name__ == '__main__':
    unittest.main()
