#!/usr/bin/env python3
"""Make, check and list the review files that the todo pane's review panel reads.

Usage:
  python3 "$TODOS_KIT/tools/review/review.py" new <task>
  python3 "$TODOS_KIT/tools/review/review.py" check <path> [<path> ...]
  python3 "$TODOS_KIT/tools/review/review.py" sync
  python3 "$TODOS_KIT/tools/review/review.py" scan <check script> [<check script> ...]
  python3 "$TODOS_KIT/tools/review/review.py" practice <task> <step> --ok|--fail [--output FILE]
  python3 "$TODOS_KIT/tools/review/review.py" done <task> <step>[.<part>] [--by script|owner]
  python3 "$TODOS_KIT/tools/review/review.py" state <task> <step>[.<part>]
  python3 "$TODOS_KIT/tools/review/review.py" ready <task> <step> [<running script>] [--check]

new writes a skeleton task-<task>/review.json in the notes folder, and never overwrites one.
check prints the problems of each file and exits with 1 when it found any; a line starting with "warning:" does not count.
sync sets "review" and "decisions" on the todo items whose task has a review file, through todos_merge.py.
scan reads a check script without running it, prints ok or the line that could send, and exits with 1 for such a line; run it before the first run of a check script.
practice records the result of a run of the check script on a run step, with the hash of both scripts as they are now; it refuses a script pair that breaks the rules of check.
done marks a step, or one part of a run step, as done; the send scripts call it right after each send.
state prints done or open and exits with 0 for done, 1 for open and 2 for a step it cannot find.
ready prints ready when the practice run of a run step passed and both scripts are the same as then, else the reason with exit 1; push_lib.sh asks it before the first send.
With --check, ready also runs the check script, as the send script does first, and prints its STOP line when it stops; the todo pane asks it so.
The format is in docs/review_schema.md of the kit.
"""
import datetime
import glob
import hashlib
import json
import os
import re
import subprocess
import sys
import tempfile

# The kit may be a plugin folder that sessions watch, so no bytecode is written next to its files.
sys.dont_write_bytecode = True
# python3 -I leaves the script's own folder off sys.path, and a link anywhere still finds the real one.
sys.path.insert(0, os.path.dirname(os.path.realpath(__file__)))
from send_patterns import CHAINS, CHECK_ONLY, QUIET, SEND_PATTERNS  # noqa: E402

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.realpath(__file__))))
import todos_config  # noqa: E402

CONFIG = todos_config.load()
# TODOS_DIR names another notes folder, which the tests use.
NOTES = os.environ.get('TODOS_DIR') or CONFIG['notesDir']
TODOS = os.path.join(NOTES, 'todos.json')
NEXT = os.path.join(NOTES, 'todos_next.json')
MERGE = os.path.join(os.path.dirname(os.path.dirname(os.path.realpath(__file__))), 'todos_merge.py')
# The pane hands a picture to the terminal as bytes, and the terminal takes at most 2 MiB.
MAX_PNG = 2 * 1024 * 1024
PNG = b'\x89PNG\r\n\x1a\n'
ID = re.compile(r'[A-Za-z0-9_-]+')
TOP = {'task', 'updated', 'summary', 'context', 'decisions', 'proof', 'next', 'chat', 'verdict'}
DECISION = {'id', 'question', 'context', 'media', 'options', 'recommended', 'answer'}
PROOF = {'tests', 'media', 'commit', 'pr_body', 'replies', 'command'}
MEDIA = {'title', 'frames', 'image', 'caption'}
# The pages proof:command and verdict are gone from the pane, and chat saved under them in older files stays valid.
PAGES = {'proof:summary', 'proof:media', 'proof:tests', 'proof:commit', 'proof:pr_body', 'proof:command', 'verdict', 'next'}
STEP = {'id', 'kind', 'label', 'tail', 'done', 'optional'}
KINDS = {
    'run': {'send', 'check', 'does', 'practice', 'parts', 'proof_code'},
    'send': {'to', 'where', 'draft', 'gist', 'verify', 'post'},
    'claude': {'why'},
    'wait': {'when'},
    'do': {'how', 'link'},
}
# A send line of a send script: send "label" step.part -- command.
SEND_LINE = re.compile(r'send\s+("[^"]*"|\'[^\']*\'|\S+)\s+(\S+)\s+--\s+\S')
# The top of a draft that says it is one, which would go out with the text.
DRAFT_HEAD = re.compile(r'\W*draft\b.*\bnot sent\b', re.IGNORECASE)


def now():
    return datetime.datetime.now(datetime.timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ')


def review_path(task):
    return os.path.join(NOTES, f'task-{task}', 'review.json')


# The pane polls the file, so it must never see one half written.
def write(path, data):
    fd, tmp = tempfile.mkstemp(dir=os.path.dirname(path), prefix='.review-', suffix='.json')
    with os.fdopen(fd, 'w', encoding='utf-8') as f:
        json.dump(data, f, indent=1, ensure_ascii=False)
        f.write('\n')
    os.chmod(tmp, 0o664)
    os.replace(tmp, path)


def is_utc(value):
    if not isinstance(value, str) or not value.endswith('Z'):
        return False
    try:
        datetime.datetime.fromisoformat(value)
    except ValueError:
        return False
    return True


def is_text(value):
    return isinstance(value, str) and value.strip() != ''


def script_lines(text):
    """The lines of a script that can do something: no blank line, no comment, no line that only prints.

    A line the shell continues with a backslash is joined to its next one first.
    """
    lines = (line.strip() for line in text.replace('\\\n', ' ').split('\n'))
    return [line for line in lines if line and not (QUIET.match(line) and (line.startswith('#') or not CHAINS.search(line)))]


def sends(line):
    return any(pattern.search(line) for pattern in SEND_PATTERNS)


def check_sends(text):
    """The first line of a check script that could send, or None."""
    return next((line for line in script_lines(text) if sends(line) or CHECK_ONLY.search(line)), None)


def pair_problems(step, check, send):
    """What breaks the rules of a run step's two scripts, as (key, problem) pairs, then the warnings.

    The practice run and the owner's run both rest on these rules, so check, practice and ready all apply them.
    """
    problems, warnings = [], []
    held = check_sends(check.decode('utf-8', 'replace'))
    if held:
        problems.append(('check', f'the check script holds a command that sends: {held}'))
    lines = script_lines(send.decode('utf-8', 'replace'))
    name = os.path.basename(os.path.expanduser(step['check']))
    runs = re.compile(r'bash\s+["\']?(\S*/)?' + re.escape(name) + r'["\']?')
    first_send = next((i for i, line in enumerate(lines) if sends(line) or line.startswith('send ')), len(lines))
    runs_check = next((i for i, line in enumerate(lines) if runs.fullmatch(line)), None)
    if runs_check is None or runs_check >= first_send:
        problems.append(('send', f'the send script must run {name} before its first send, on a line of its own: bash {name}'))
    elif not any(re.match(r'set\s+-[a-z]*e', line) for line in lines[:runs_check]):
        problems.append(('send', f'the send script needs "set -euo pipefail" before it runs {name}, or a failed check would not stop the sends'))
    step_id = step.get('id')
    parts = [part.get('id') for part in step.get('parts') or [] if isinstance(part, dict)]
    targets = []
    for i, line in enumerate(lines):
        if i == runs_check:
            continue
        found = SEND_LINE.match(line)
        if line.startswith('send ') and not found:
            problems.append(('send', f'write a send line as: send "label" {step_id}.<part> -- command: {line}'))
        elif found:
            targets.append(found.group(2))
            wanted = [f'{step_id}.{part}' for part in parts] or [step_id]
            if found.group(2) not in wanted:
                problems.append(('send', f'the send line names {found.group(2)}, which is not a part of this step ({", ".join(wanted)})'))
        elif sends(line):
            problems.append(('send', f'the send script sends outside a send line, so a second run would send it again: {line}'))
        elif re.search(r'\bDRY=', line) or (CHECK_ONLY.search(line) and 'push_lib.sh' not in line):
            problems.append(('send', f'the send script runs another script or has a practice mode: {line}'))
    for part in parts:
        if f'{step_id}.{part}' not in targets:
            warnings.append(f'the part {part!r} has no send line, so the step would never be done')
    return problems, warnings


def practice_hash(check, send):
    """The hash the pane computes again before it offers a run step, over both scripts as bytes."""
    return hashlib.sha256(check + b'\n--send--\n' + send).hexdigest()


# Two push rules: no task is ready without a browser check newer than its code, and commit and pull request texts stay short.
# The task worktrees, <worktrees>/task-<id>/<repo>, hold the code a review's After proof must be newer than.
WORKTREES = os.environ.get('REVIEW_WORKTREES') or CONFIG['worktrees']
# A commit or pull request text of 160 words is too long to read, and 70 is where a reader still takes it in.
TEXT_WORDS = 70
TEXT_FILE = re.compile(r'(?:COMMIT_MSG|PR_BODY|PR_TITLE)[\w.-]*\.(?:txt|md)')
TEST_PATH = re.compile(r'(?:^|/)tests?/')


# The longest the pane waits for a check script, which fetches from GitHub.
CHECK_SECONDS = 180


# A task branch starts with the version it targets (master-..., saas-19.4-..., 19.0-...), the base when it has no upstream.
TARGET = re.compile(r'^(master|saas-\d+\.\d+|\d+\.\d+)-')


def task_trees(task):
    """The git worktrees of a task: <worktrees>/task-<id>/<repo> and one folder deeper, such as task-<id>/master/<repo>."""
    found = []
    for pattern in ('*', os.path.join('*', '*')):
        for tree in sorted(glob.glob(os.path.join(WORKTREES, f'task-{task}', pattern, ''))):
            if os.path.exists(os.path.join(tree, '.git')):
                found.append(tree)
    return found


def branch_base(git):
    """What a task branch is compared with: its upstream, else origin/<target> named by the branch, else nothing."""
    if git('rev-parse', '--abbrev-ref', '@{upstream}').strip():
        return '@{upstream}'
    match = TARGET.match(git('rev-parse', '--abbrev-ref', 'HEAD').strip())
    if match and git('rev-parse', '--verify', '-q', f'origin/{match.group(1)}').strip():
        return f'origin/{match.group(1)}'
    return ''


def code_changed_at(task):
    """The newest change time of the task's code outside tests, in its worktrees that sit on a branch, or None."""
    newest = None
    for tree in task_trees(task):
        def git(*args, tree=tree):
            run = subprocess.run(['git', '-C', tree, *args], capture_output=True, text=True, check=False)
            return run.stdout if run.returncode == 0 else ''
        if git('rev-parse', '--abbrev-ref', 'HEAD').strip() in ('', 'HEAD'):
            continue
        names = {line[3:].split(' -> ')[-1] for line in git('status', '--porcelain', '--untracked-files=all').splitlines() if len(line) > 3}
        base = branch_base(git)
        if base:
            names |= set(git('diff', '--name-only', f'{base}...HEAD').split())
        for name in names:
            path = os.path.join(tree, name)
            if not TEST_PATH.search(name) and os.path.isfile(path):
                newest = max(newest or 0, os.path.getmtime(path))
    return newest


def code_fingerprint(task):
    """A hash of the lines the task's change adds or removes outside tests, the same after a move onto a newer base, or None."""
    digest = hashlib.sha256()
    found = False
    for tree in task_trees(task):
        def git(*args, tree=tree):
            run = subprocess.run(['git', '-C', tree, *args], capture_output=True, text=True, check=False)
            return run.stdout if run.returncode == 0 else ''
        if git('rev-parse', '--abbrev-ref', 'HEAD').strip() in ('', 'HEAD'):
            continue
        upstream = branch_base(git)
        base = (git('merge-base', upstream, 'HEAD').strip() if upstream else '') or 'HEAD'
        lines = []
        name = None
        for line in git('diff', '-U0', '--no-color', base).splitlines():
            if line.startswith('diff --git '):
                name = line.split(' b/', 1)[-1]
            elif line[:1] in '+-' and not line.startswith(('+++', '---')):
                lines.append((name, line))
        for name in git('ls-files', '--others', '--exclude-standard').splitlines():
            try:
                with open(os.path.join(tree, name), encoding='utf-8', errors='replace') as f:
                    lines += [(name, '+' + text) for text in f.read().splitlines()]
            except OSError:
                continue
        for name, line in lines:
            if name and not TEST_PATH.search(name):
                digest.update(f'{name}\0{line}\n'.encode())
                found = True
    return digest.hexdigest() if found else None


def media_at(item):
    """When a proof picture or video was made, from its image or its first frame, or None."""
    stamps = []
    for key, inner in (('image', ''), ('frames', 'frame-0001.png')):
        if is_text(item.get(key)):
            path = os.path.join(os.path.expanduser(item[key]), inner) if inner else os.path.expanduser(item[key])
            if os.path.isfile(path):
                stamps.append(os.path.getmtime(path))
    return max(stamps) if stamps else None


def push_problems(task, data, send):
    """What keeps a run step from going out under the owner's rules: browser proof of this code, and short texts."""
    problems = []
    folder = os.path.dirname(review_path(task))
    proof = data.get('proof') if isinstance(data.get('proof'), dict) else {}
    # The page shows proof.commit and proof.pr_body, so each text the push sends must appear there word for word.
    shown = {}
    for key in ('commit', 'pr_body'):
        try:
            with open(os.path.expanduser(proof[key]), encoding='utf-8', errors='replace') as f:
                shown[key] = ' '.join(f.read().split())
        except (KeyError, TypeError, OSError):
            shown[key] = None
    for name in sorted(set(TEXT_FILE.findall(send.decode('utf-8', 'replace')))):
        try:
            with open(os.path.join(folder, name), encoding='utf-8', errors='replace') as f:
                text = f.read()
        except OSError:
            continue
        words = len(text.split())
        if words > TEXT_WORDS:
            problems.append(f'{name} has {words} words: commit and pull request texts stay at {TEXT_WORDS} or less (steps, one fix sentence, task line)')
        key = 'commit' if name.startswith('COMMIT_MSG') else 'pr_body' if name.startswith('PR_BODY') else None
        if key and shown[key] is not None and ' '.join(text.split()) not in shown[key]:
            problems.append(f'the review page shows another text than {name}, which the push sends: rebuild proof.{key} from it')
    media = [item for item in proof.get('media') or [] if isinstance(item, dict) and is_text(item.get('title'))]
    befores = [item for item in media if item['title'].lower().startswith('before')]
    afters = [item for item in media if item['title'].lower().startswith('after')]
    changed = code_changed_at(task)
    fresh = [item for item in afters if (made := media_at(item)) and (changed is None or made >= changed)]
    # A move onto a newer base rewrites the files but not the change, so a passed practice of the same change keeps its proof.
    if afters and not fresh and (code := code_fingerprint(task)):
        if any(isinstance(step, dict) and step.get('proof_code') == code for step in data.get('next') or []):
            fresh = afters
    if not befores:
        problems.append('no browser proof: the review page has no "Before" picture or video of the spec steps on the base branch')
    if not fresh:
        problems.append('no browser proof of this code: no "After" picture or video was made after the last change of the code' if afters else
                        'no browser proof: the review page has no "After" picture or video of the spec steps with the change')
    return problems


def is_done(value):
    return isinstance(value, dict) and set(value) == {'at', 'by'} and is_utc(value['at']) and value['by'] in ('script', 'owner')



# A message to a person: at most this many words, no list line, no colon outside times and links.
MESSAGE_WORDS = 70
# A reply on GitHub has a lower limit, since a review thread reads best in short answers.
REPLY_WORDS = 50
# Offers, commit numbers and file:line references have no place in a message to a person.
OFFER = re.compile(r"\b(?:let me know|tell me if|happy to|feel free|if you prefer|i can (?:also )?(?:switch|change|do|try))\b", re.I)
SHA = re.compile(r'\b(?=[0-9a-f]*\d)(?=[0-9a-f]*[a-f])[0-9a-f]{7,40}\b')
FILE_LINE = re.compile(r'\b[\w./-]+\.(?:py|xml|js|ts|tsx|csv|scss):\d+')
LIST_LINE = re.compile(r'^\s*(?:[-*\u2022]|\d+[.)])\s')
COLON = re.compile(r'(?<![\d/:])(?<!https)(?<!http):(?![\d/])')

class Checker:
    def __init__(self):
        self.problems = []
        self.warnings = []
        self.has_next = False
        self.data = {}
        # Drafts that get posted on GitHub, whose limit is lower; filled from the steps before the replies are checked.
        self.github_drafts = set()

    def bad(self, where, what):
        self.problems.append(f'{where}: {what}')

    def warn(self, where, what):
        self.warnings.append(f'{where}: {what}')

    def keys(self, value, allowed, where):
        if not isinstance(value, dict):
            self.bad(where, 'not an object')
            return False
        for key in sorted(set(value) - allowed):
            self.bad(where, f'unknown key {key!r}')
        return True

    def path(self, value, where, kind):
        if not is_text(value) or not value.startswith(('/', '~/')):
            self.bad(where, f'{value!r} is not an absolute or ~/ path')
            return None
        real = os.path.expanduser(value)
        found = {'file': os.path.isfile, 'dir': os.path.isdir, 'any': os.path.exists}[kind](real)
        if not found:
            self.bad(where, f'{value} does not exist' if kind == 'any' else f'{value} is not a {kind}')
            return None
        return real

    def png(self, real, where):
        with open(real, 'rb') as f:
            if f.read(8) != PNG:
                self.bad(where, f'{real} is not a PNG')
        if os.path.getsize(real) > MAX_PNG:
            self.bad(where, f'{real} is over 2 MiB')

    def media(self, items, where):
        if not isinstance(items, list):
            self.bad(where, 'not a list')
            return
        for i, item in enumerate(items):
            at = f'{where}[{i}]'
            if not self.keys(item, MEDIA, at):
                continue
            if not is_text(item.get('title')):
                self.bad(at, 'title is missing')
            if 'caption' in item and not isinstance(item['caption'], str):
                self.bad(at, 'caption is not text')
            if 'frames' not in item and 'image' not in item:
                self.bad(at, 'needs frames or image')
            if 'image' in item and (real := self.path(item['image'], f'{at}.image', 'file')):
                self.png(real, f'{at}.image')
            if 'frames' in item and (real := self.path(item['frames'], f'{at}.frames', 'dir')):
                self.frames(real, f'{at}.frames')

    def frames(self, real, where):
        try:
            with open(os.path.join(real, 'frames.json'), encoding='utf-8') as f:
                info = json.load(f)
        except (OSError, ValueError) as e:
            self.bad(where, f'no readable frames.json ({e})')
            return
        if not isinstance(info, dict) or not all(isinstance(info.get(key), int) and info[key] > 0 for key in ('fps', 'width', 'height', 'count')):
            self.bad(where, 'frames.json needs fps, width, height and count as positive whole numbers')
            return
        for n in range(1, info['count'] + 1):
            frame = os.path.join(real, f'frame-{n:04d}.png')
            if not os.path.isfile(frame):
                self.bad(where, f'frame-{n:04d}.png is missing')
                return
            self.png(frame, where)

    def options(self, decision, where):
        options = decision.get('options')
        if not isinstance(options, list) or not 2 <= len(options) <= 4:
            self.bad(where, 'options must be a list of 2 to 4')
            return set()
        ids = set()
        for i, option in enumerate(options):
            at = f'{where}.options[{i}]'
            if not self.keys(option, {'id', 'label', 'effect', 'then'}, at):
                continue
            option_id = option.get('id')
            if not isinstance(option_id, str) or not ID.fullmatch(option_id) or option_id == 'other' or option_id in ids:
                self.bad(at, f'id {option_id!r} must be unique letters, digits, - or _, and not "other"')
            ids.add(option_id)
            if not is_text(option.get('label')):
                self.bad(at, 'label is missing')
            if not is_text(option.get('effect')):
                self.bad(at, 'effect is missing')
            if 'then' in option and option['then'] not in ('go', 'work'):
                self.bad(at, f'then {option["then"]!r} must be "go" or "work"')
            elif 'then' not in option and self.has_next:
                self.bad(at, 'no "then": say "go" or "work", since a missing one lets the scripts run')
        return ids

    def decisions(self, decisions):
        ids = set()
        if not isinstance(decisions, list):
            self.bad('decisions', 'not a list')
            return ids
        for i, decision in enumerate(decisions):
            at = f'decisions[{i}]'
            if not self.keys(decision, DECISION, at):
                continue
            decision_id = decision.get('id')
            if not isinstance(decision_id, str) or not ID.fullmatch(decision_id) or decision_id in ids:
                self.bad(at, f'id {decision_id!r} must be unique letters, digits, - or _')
            ids.add(decision_id)
            if not is_text(decision.get('question')):
                self.bad(at, 'question is missing')
            if 'context' in decision and not isinstance(decision['context'], str):
                self.bad(at, 'context is not text')
            if 'media' in decision:
                self.media(decision['media'], f'{at}.media')
            options = self.options(decision, at)
            if 'recommended' in decision and decision['recommended'] not in options:
                self.bad(at, f'recommended {decision["recommended"]!r} is not an option id')
            answer = decision.get('answer')
            if answer is not None:
                if not isinstance(answer, dict) or answer.get('option') not in options | {'other'}:
                    self.bad(at, 'answer.option is not an option id or "other"')
                elif not isinstance(answer.get('text', ''), str) or not is_utc(answer.get('at')):
                    self.bad(at, 'answer needs text and an "at" UTC time')
                elif answer.get('taken') is not None and not is_utc(answer['taken']):
                    self.bad(at, 'answer.taken must be null or a UTC time')
        return ids

    def proof(self, proof):
        if not self.keys(proof, PROOF, 'proof'):
            return 0
        tests = proof.get('tests', [])
        if not isinstance(tests, list):
            self.bad('proof.tests', 'not a list')
        else:
            for i, test in enumerate(tests):
                at = f'proof.tests[{i}]'
                if self.keys(test, {'name', 'result', 'note'}, at) and not (is_text(test.get('name')) and is_text(test.get('result'))):
                    self.bad(at, 'name and result are needed')
        if 'media' in proof:
            self.media(proof['media'], 'proof.media')
        for key in ('commit', 'pr_body'):
            if key in proof:
                self.path(proof[key], f'proof.{key}', 'file')
        replies = proof.get('replies', [])
        if not isinstance(replies, list):
            self.bad('proof.replies', 'not a list')
            replies = []
        for i, reply in enumerate(replies):
            at = f'proof.replies[{i}]'
            if not self.keys(reply, {'where', 'file', 'posted', 'gist'}, at):
                continue
            if not is_text(reply.get('where')):
                self.bad(at, 'where is missing')
            self.draft(self.path(reply.get('file'), f'{at}.file', 'file'), f'{at}.file', is_history=reply.get('posted') is True)
            if not isinstance(reply.get('posted'), bool):
                self.bad(at, 'posted must be true or false')
        if 'command' in proof:
            command = proof['command']
            script = re.match(r'!?\s*bash\s+(\S+)', command) if isinstance(command, str) else None
            if not is_text(command):
                self.bad('proof.command', 'not text')
            elif script:
                self.path(script.group(1), 'proof.command', 'file')
        return len(replies)

    def done(self, item, where):
        if item.get('done') is not None and not is_done(item['done']):
            self.bad(where, 'done must be null or { "at": UTC time, "by": "script" or "owner" }')

    def draft(self, real, where, is_pr_body=False, is_github=False, is_history=False):
        """The owner copies a draft whole, so a heading or a quoted line would go out with the text."""
        # A draft already posted or sent cannot change any more, so it is not checked again.
        if is_history:
            return
        try:
            with open(real, encoding='utf-8') as f:
                lines = [line for line in f.read().split('\n') if line.strip()]
        except (OSError, ValueError, TypeError):
            return
        if lines and DRAFT_HEAD.match(lines[0]):
            self.warn(where, f'starts with a heading ({lines[0].strip()[:40]}): the file must hold only the text to send')
        elif any(line.startswith('> ') for line in lines):
            self.warn(where, 'holds a quoted line (> ...): the file must hold only the text to send')
        words = sum(len(line.split()) for line in lines)
        if is_pr_body:
            if words > 300:
                self.warn(where, f'is {words} words long: say it shorter')
            return
        # A message to a person is a few short sentences, with no list and no colon.
        limit = REPLY_WORDS if is_github or (real and os.path.realpath(real) in self.github_drafts) else MESSAGE_WORDS
        if words > limit:
            self.warn(where, f'is {words} words long: a message is at most {limit} words, details go in the PR or the task')
        text = ' '.join(lines)
        offer = OFFER.search(text)
        if offer:
            self.warn(where, f'offers something ("{offer.group(0)}"): say the decision instead of offering options')
        if SHA.search(text):
            self.warn(where, 'names a commit number: say what changed instead')
        if FILE_LINE.search(text):
            self.warn(where, 'names a file and line: say what happens instead')
        if any(LIST_LINE.match(line) for line in lines):
            self.warn(where, 'holds a list: a message is a few plain sentences, no list')
        if COLON.search(' '.join(lines)):
            self.warn(where, 'holds a colon: split the sentence instead')

    def script(self, step, key, where):
        """The text of one script of a run step, or None with the problem noted."""
        if key not in step:
            self.bad(where, f'a run step needs "{key}", the path of its {key} script')
            return None
        real = self.path(step[key], f'{where}.{key}', 'file')
        if not real:
            return None
        try:
            with open(real, 'rb') as f:
                return f.read()
        except OSError as e:
            self.bad(f'{where}.{key}', f'cannot read: {e}')
            return None

    def run_step(self, step, where):
        check, send = self.script(step, 'check', where), self.script(step, 'send', where)
        if check is not None and send is not None:
            problems, warnings = pair_problems(step, check, send)
            for key, problem in problems:
                self.bad(f'{where}.{key}', problem)
            for warning in warnings:
                self.warn(where, warning)
        elif check is not None and (held := check_sends(check.decode('utf-8', 'replace'))):
            self.bad(f'{where}.check', f'the check script holds a command that sends: {held}')
        does = step.get('does', [])
        if not isinstance(does, list) or len(does) > 3 or not all(is_text(line) for line in does):
            self.bad(f'{where}.does', 'must be at most 3 lines of text')
        practice = step.get('practice')
        if practice is None and step.get('done'):
            pass
        elif practice is None:
            self.warn(where, 'no practice run is on record, so the pane will not offer this step')
        elif not (self.keys(practice, {'at', 'ok', 'hash', 'output'}, f'{where}.practice') and is_utc(practice.get('at'))
                  and isinstance(practice.get('ok'), bool) and isinstance(practice.get('hash'), str)
                  and re.fullmatch(r'[0-9a-f]{64}', practice['hash']) and isinstance(practice.get('output', ''), str)):
            self.bad(f'{where}.practice', 'must be null or { "at": UTC time, "ok": true or false, "hash": sha256 hex }')
        elif check is not None and send is not None and not step.get('done') and practice['hash'] != practice_hash(check, send):
            self.warn(where, 'stale practice run: a script changed after it, so the pane will not offer this step')
        task = self.data.get('task')
        if send is not None and not step.get('done') and is_text(task):
            for problem in push_problems(task, self.data, send):
                self.warn(where, f'{problem}, so the push will not run')
        parts = step.get('parts', [])
        if not isinstance(parts, list):
            self.bad(f'{where}.parts', 'not a list')
            return
        ids = set()
        for i, part in enumerate(parts):
            at = f'{where}.parts[{i}]'
            if not self.keys(part, {'id', 'label', 'done'}, at):
                continue
            part_id = part.get('id')
            if not isinstance(part_id, str) or not ID.fullmatch(part_id) or part_id in ids:
                self.bad(at, f'id {part_id!r} must be letters, digits, - or _, and unique in the step')
            ids.add(part_id)
            if not is_text(part.get('label')):
                self.bad(at, 'label is missing')
            self.done(part, at)

    def steps(self, steps):
        if not isinstance(steps, list):
            self.bad('next', 'not a list')
            return
        ids = set()
        for i, step in enumerate(steps):
            at = f'next[{i}]'
            if not isinstance(step, dict):
                self.bad(at, 'not an object')
                continue
            kind = step.get('kind')
            if kind not in KINDS:
                self.bad(at, f'unknown kind {kind!r}: use run, send, do, claude or wait')
                continue
            self.keys(step, STEP | KINDS[kind], at)
            step_id = step.get('id')
            if not isinstance(step_id, str) or not ID.fullmatch(step_id) or step_id in ids:
                self.bad(at, f'id {step_id!r} must be unique letters, digits, - or _')
            ids.add(step_id)
            if not is_text(step.get('label')):
                self.bad(at, 'label is missing')
            elif len(step['label'].split()) > 8:
                self.warn(at, 'the label is over 8 words')
            if 'optional' in step and not isinstance(step['optional'], bool):
                self.bad(at, 'optional must be true or false')
            if 'tail' in step and not is_text(step['tail']):
                self.bad(at, 'tail is empty or not text')
            elif len(step.get('tail', '').split()) > 3:
                self.warn(at, 'the tail is over 3 words')
            self.done(step, at)
            if kind == 'run':
                self.run_step(step, at)
            elif kind == 'send':
                for key in ('to', 'where'):
                    if not is_text(step.get(key)):
                        self.bad(at, f'a send step needs "{key}"')
                post = step.get('post')
                is_pr_body = isinstance(post, dict) and post.get('kind') == 'github-pr-body'
                is_github = isinstance(post, dict) and post.get('kind') in ('github-reply', 'github-comment')
                self.draft(self.path(step.get('draft'), f'{at}.draft', 'file'), f'{at}.draft', is_pr_body, is_github, bool(step.get('done')))
                if post is not None and not (
                    isinstance(post, dict)
                    and post.get('kind') in ('github-reply', 'github-comment', 'github-pr-body')
                    and isinstance(post.get('repo'), str) and re.fullmatch(r'odoo/(odoo|enterprise|upgrade)', post['repo'])
                    and isinstance(post.get('pr'), int)
                    and (post['kind'] != 'github-reply' or isinstance(post.get('reply_to'), int))
                ):
                    self.bad(at, 'post must be {kind: github-reply or github-comment, repo: odoo/<repo>, pr: <number>, reply_to: <review comment id> for a reply}')
                verify = step.get('verify', [])
                if not isinstance(verify, list) or not all(is_text(line) for line in verify):
                    self.bad(at, 'verify must be a list of lines')
            elif kind == 'do':
                if not is_text(step.get('how')):
                    self.bad(at, 'a do step needs "how"')
                if 'link' in step and not is_text(step['link']):
                    self.bad(at, 'link is empty or not text')
            else:
                key = 'why' if kind == 'claude' else 'when'
                if not is_text(step.get(key)):
                    self.bad(at, f'a {kind} step needs "{key}"')
                elif len(step[key]) > 240 or len(re.findall(r'[.!?](\s|$)', step[key])) > 2:
                    # The page shows two sentences at most, so a longer text hides what follows.
                    self.warn(at, f'the {key} is over 2 sentences or 240 characters: say it in the shortest direct way')

    def chat(self, chat, decision_ids, reply_count):
        if not isinstance(chat, dict):
            self.bad('chat', 'not an object')
            return
        for page, messages in chat.items():
            reply = re.fullmatch(r'proof:reply:(\d+)', page)
            known = page in PAGES or (page.startswith('decision:') and page[9:] in decision_ids) or (reply and int(reply.group(1)) < reply_count)
            if not known:
                self.bad('chat', f'{page!r} is not a page of this file')
            if not isinstance(messages, list):
                self.bad(f'chat[{page!r}]', 'not a list')
                continue
            for i, message in enumerate(messages):
                if not isinstance(message, dict) or message.get('role') not in ('user', 'claude') or not isinstance(message.get('text'), str) or not is_utc(message.get('at')):
                    self.bad(f'chat[{page!r}][{i}]', 'needs role user or claude, text and an "at" UTC time')

    def run(self, path):
        try:
            with open(path, encoding='utf-8') as f:
                data = json.load(f)
        except (OSError, ValueError) as e:
            return [f'cannot read: {e}']
        if not self.keys(data, TOP, 'file'):
            return self.problems
        self.has_next = 'next' in data
        self.data = data
        task = data.get('task')
        folder = re.search(r'task-(\d+)', os.path.abspath(path))
        if not isinstance(task, str) or not task.isdigit():
            self.bad('task', 'must be the task number as text')
        elif folder and folder.group(1) != task:
            self.bad('task', f'{task} is not the task of the folder task-{folder.group(1)}')
        if not is_utc(data.get('updated')):
            self.bad('updated', 'must be a UTC time like 2026-11-19T09:30:00Z')
        if 'summary' in data and not is_text(data['summary']):
            self.bad('summary', 'empty or not text')
        context = data.get('context', [])
        if not isinstance(context, list):
            self.bad('context', 'not a list')
        else:
            for i, value in enumerate(context):
                self.path(value, f'context[{i}]', 'any')
        decision_ids = self.decisions(data.get('decisions', []))
        for step in data.get('next') if isinstance(data.get('next'), list) else []:
            post = step.get('post') if isinstance(step, dict) else None
            if isinstance(post, dict) and post.get('kind') in ('github-reply', 'github-comment') and isinstance(step.get('draft'), str):
                self.github_drafts.add(os.path.realpath(os.path.expanduser(step['draft'])))
        reply_count = self.proof(data['proof']) if 'proof' in data else 0
        if self.has_next:
            self.steps(data['next'])
            if isinstance(data.get('proof'), dict) and 'command' in data['proof']:
                self.bad('proof.command', 'a file with "next" names its script in a run step, not here')
        media = data['proof'].get('media') if isinstance(data.get('proof'), dict) else None
        titles = [item.get('title') for item in media if isinstance(item, dict)] if isinstance(media, list) else []
        if titles and not any(isinstance(title, str) and title.lower().startswith('before') for title in titles):
            self.warn('proof.media', 'no picture titled "Before ...", so the owner cannot compare')
        self.chat(data.get('chat', {}), decision_ids, reply_count)
        verdict = data.get('verdict')
        if verdict is not None and (not isinstance(verdict, dict) or verdict.get('status') not in ('approved', 'changes') or not is_utc(verdict.get('at'))):
            self.bad('verdict', 'must be null or have status approved or changes and an "at" UTC time')
        return self.problems


def new(task):
    if not task.isdigit():
        sys.exit('The task is its odoo.com number, like 1234567.')
    path = review_path(task)
    if os.path.exists(path):
        sys.exit(f'{path} exists: edit it, it may hold the owner\'s answers and chat.')
    os.makedirs(os.path.dirname(path), exist_ok=True)
    handoffs = sorted(glob.glob(os.path.join(os.path.dirname(path), 'HANDOFF*.md')), key=os.path.getmtime)
    write(path, {
        'task': task, 'updated': now(), 'summary': '', 'context': handoffs[-1:], 'decisions': [],
        'proof': {'tests': [], 'media': [], 'replies': []}, 'next': [], 'chat': {},
    })
    print(path)


def check(paths):
    failed = False
    for path in paths:
        checker = Checker()
        problems = checker.run(path)
        failed = failed or bool(problems)
        print(f'{path}: ' + ('ok' if not problems else f'{len(problems)} problems'))
        for problem in problems:
            print(f'  {problem}')
        for warning in checker.warnings:
            print(f'  warning: {warning}')
    sys.exit(1 if failed else 0)


def load(task):
    path = review_path(task)
    try:
        with open(path, encoding='utf-8') as f:
            return path, json.load(f)
    except (OSError, ValueError) as e:
        sys.exit(f'Cannot read {path}: {e}')


def find(data, target):
    """The step and the part a target like push or push.upload names, each None when the file has none."""
    step_id, _, part_id = target.partition('.')
    steps = data.get('next') if isinstance(data, dict) else None
    step = next((one for one in steps if isinstance(one, dict) and one.get('id') == step_id), None) if isinstance(steps, list) else None
    parts = step.get('parts') if step and isinstance(step.get('parts'), list) else []
    part = next((one for one in parts if isinstance(one, dict) and one.get('id') == part_id), None) if part_id else None
    return step, part


def practice(task, target, ok, output):
    path, data = load(task)
    step, _ = find(data, target)
    if not step or '.' in target:
        sys.exit(f'{path} has no step {target!r}.')
    if step.get('kind') != 'run':
        sys.exit(f'Step {target!r} is a {step.get("kind")} step: only a run step has a practice run.')
    texts = {}
    for key in ('check', 'send'):
        if not is_text(step.get(key)):
            sys.exit(f'Step {target!r} has no "{key}" script.')
        try:
            with open(os.path.expanduser(step[key]), 'rb') as f:
                texts[key] = f.read()
        except OSError as e:
            sys.exit(f'Cannot read the {key} script of step {target!r}: {e}')
    problems, _ = pair_problems(step, texts['check'], texts['send'])
    if problems:
        sys.exit(f'No practice run is recorded for step {target!r}, since its scripts break a rule: ' + '; '.join(problem for _, problem in problems))
    held = push_problems(task, data, texts['send']) if ok else []
    if held:
        sys.exit(f'No passed practice run is recorded for step {target!r}: ' + '; '.join(held))
    record = {'at': now(), 'ok': ok, 'hash': practice_hash(texts['check'], texts['send'])}
    if output:
        record['output'] = os.path.abspath(os.path.expanduser(output))
    # The pane may have written an answer meanwhile, so the change goes into the file as it is now.
    path, data = load(task)
    step, _ = find(data, target)
    if not step:
        sys.exit(f'{path} has no step {target!r} any more.')
    step['practice'] = record
    if ok and (code := code_fingerprint(task)):
        step['proof_code'] = code
    write(path, data)
    print(f'{target}: practice run {"passed" if ok else "failed"}, recorded with hash {record["hash"][:12]}')


def done(task, target, by):
    path, data = load(task)
    step, part = find(data, target)
    if not step or ('.' in target and not part):
        sys.exit(f'{path} has no step {target!r}.')
    item = part or step
    if item.get('done'):
        print(f'{target}: already done')
        return
    item['done'] = {'at': now(), 'by': by}
    # A step is done once its last part is.
    if part and all(one.get('done') for one in step['parts'] if isinstance(one, dict)) and not step.get('done'):
        step['done'] = dict(item['done'])
    write(path, data)
    print(f'{target}: done')


def state(task, target):
    try:
        with open(review_path(task), encoding='utf-8') as f:
            step, part = find(json.load(f), target)
    except (OSError, ValueError):
        step, part = None, None
    if not step or ('.' in target and not part):
        print('unknown')
        sys.exit(2)
    is_done_now = bool((part or step).get('done'))
    print('done' if is_done_now else 'open')
    sys.exit(0 if is_done_now else 1)


def scan(paths):
    failed = False
    for path in paths:
        try:
            with open(os.path.expanduser(path), encoding='utf-8', errors='replace') as f:
                held = check_sends(f.read())
        except OSError as e:
            held = f'cannot read: {e}'
        failed = failed or bool(held)
        print(f'{path}: ' + (f'DO NOT RUN, this line could send: {held}' if held else 'ok'))
    sys.exit(1 if failed else 0)


def ready(task, target, running, run_check=False):
    """Says whether the owner's run of a send script may send: asked by push_lib.sh before the first send."""
    path, data = load(task)
    step, _ = find(data, target)
    if not step or '.' in target or step.get('kind') != 'run':
        sys.exit(f'the review file of task {task} has no run step {target}')
    texts = {}
    for key in ('check', 'send'):
        try:
            with open(os.path.expanduser(step.get(key) or ''), 'rb') as f:
                texts[key] = f.read()
        except OSError:
            sys.exit(f'the {key} script of step {target} cannot be read')
    if running and os.path.realpath(running) != os.path.realpath(os.path.expanduser(step['send'])):
        sys.exit(f'this script is not the send script of step {target}')
    practice = step.get('practice')
    if not isinstance(practice, dict):
        sys.exit('no practice run is on record')
    if practice.get('ok') is not True:
        sys.exit('the practice run failed')
    if practice.get('hash') != practice_hash(texts['check'], texts['send']):
        sys.exit('a script changed after its practice run')
    problems, _ = pair_problems(step, texts['check'], texts['send'])
    if problems:
        sys.exit(problems[0][1])
    held = push_problems(task, data, texts['send'])
    if held:
        sys.exit(held[0])
    # The practice run proved the check script as it was then; master or GitHub may have moved since.
    # The script holds no send (scan, practice and the hash above), so running it here sends nothing.
    if run_check:
        script = os.path.expanduser(step['check'])
        try:
            result = subprocess.run(['bash', script], cwd=os.path.dirname(script), capture_output=True, text=True, timeout=CHECK_SECONDS, check=False)
        except subprocess.TimeoutExpired:
            sys.exit(f'the check script ran over {CHECK_SECONDS} seconds')
        if result.returncode != 0:
            lines = [line for line in (result.stdout + result.stderr).splitlines() if line.strip()]
            stops = [line for line in lines if line.startswith('STOP')]
            sys.exit((stops or lines or [f'the check script ended with {result.returncode}'])[-1])
    print('ready')


def sync():
    # A refresh copies todos.json to todos_next.json and then edits the copy, which a sync must not overwrite.
    if os.path.exists(NEXT) and os.path.getmtime(NEXT) > os.path.getmtime(TODOS):
        sys.exit(f'{NEXT} is newer than {TODOS}, so a refresh is under way: sync again after its merge.')
    with open(TODOS, encoding='utf-8') as f:
        todos = json.load(f)
    changes = []
    for item in todos['items']:
        path = next((review_path(task) for task in item.get('tasks', []) if os.path.isfile(review_path(task))), None)
        if path:
            try:
                with open(path, encoding='utf-8') as f:
                    decisions = json.load(f).get('decisions') or []
            except (OSError, ValueError) as e:
                print(f'{path}: cannot read ({e}), {item["id"]} left as it is')
                continue
            want = {'review': path, 'decisions': sum(1 for d in decisions if isinstance(d, dict) and not d.get('answer'))}
        elif item.get('review'):
            # todos_merge.py keeps a key the new item lacks, so a review that is gone becomes null.
            want = {'review': None, 'decisions': 0}
        else:
            continue
        if any(key not in item or item[key] != value for key, value in want.items()):
            item.update(want)
            changes.append(f'{item["id"]}: review {"set" if want["review"] else "gone"}, {want["decisions"]} open decisions')
    if not changes:
        print('Nothing to change.')
        return
    with open(NEXT, 'w', encoding='utf-8') as f:
        json.dump(todos, f, indent=1, ensure_ascii=False)
        f.write('\n')
    subprocess.run([sys.executable, MERGE, NEXT, '--keep-checked'], check=True)
    print('\n'.join(changes))


if __name__ == '__main__':
    command, args = (sys.argv[1], sys.argv[2:]) if len(sys.argv) > 1 else ('', [])
    if command == 'new' and len(args) == 1:
        new(args[0])
    elif command == 'check' and args:
        check(args)
    elif command == 'sync' and not args:
        sync()
    elif command == 'practice' and len(args) in (3, 5) and args[2] in ('--ok', '--fail') and args[3:4] in ([], ['--output']):
        practice(args[0], args[1], args[2] == '--ok', args[4] if len(args) == 5 else '')
    elif command == 'done' and (len(args) == 2 or (len(args) == 4 and args[2] == '--by' and args[3] in ('script', 'owner'))):
        done(args[0], args[1], args[3] if len(args) == 4 else 'script')
    elif command == 'state' and len(args) == 2:
        state(args[0], args[1])
    elif command == 'scan' and args:
        scan(args)
    elif command == 'ready' and len([arg for arg in args if arg != '--check']) in (2, 3):
        plain = [arg for arg in args if arg != '--check']
        ready(plain[0], plain[1], plain[2] if len(plain) == 3 else '', '--check' in args)
    else:
        sys.exit(__doc__)
