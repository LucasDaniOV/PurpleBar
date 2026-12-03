#!/usr/bin/env python3
"""Tell the true state of one or more pull requests before anyone advises the owner on them.

Usage: python3 "$TODOS_KIT/tools/review/pr_state.py" <ref> [<ref> ...] [--days N]

A ref is ent#N, odoo#N, upgrade#N, owner/repo#N, a GitHub PR URL or a merge bot PR URL.
It reads GitHub through one "gh api graphql" call, plus one more for the source of forward-ports.
It reads the public merge bot page of each PR with a plain GET.
It never writes anything anywhere.
Each block ends with "Waiting on:", the next one to act as far as the facts show.
The rules behind that line are in waiting_on().
"""
import concurrent.futures
import datetime
import html
import json
import re
import subprocess
import sys
import urllib.error
import urllib.request
from html.parser import HTMLParser

ALIASES = {'ent': 'enterprise'}
SHORT = {'odoo/enterprise': 'ent', 'odoo/odoo': 'odoo', 'odoo/upgrade': 'upgrade'}
BOTS = {'robodoo', 'fw-bot'}
MERGEBOT = 'https://mergebot.odoo.com/{owner}/{repo}/pull/{number}'
USER_AGENT = 'pr-state-check/1.0'
RED = {'FAILURE', 'ERROR', 'CANCELLED', 'TIMED_OUT', 'ACTION_REQUIRED', 'STARTUP_FAILURE'}
RUNNING = {'PENDING', 'EXPECTED', 'QUEUED', 'IN_PROGRESS', 'WAITING', 'REQUESTED'}
MB_STATUS = {'ok': 'ok', 'fail': 'failed', 'lazy': 'no status yet', '': 'running'}
FORWARD_PORT_OF = re.compile(r'Forward-Port-Of:\s*(?:([\w.-]+)/([\w.-]+))?#(\d+)')
TIMELINE_TYPES = ('PULL_REQUEST_COMMIT HEAD_REF_FORCE_PUSHED_EVENT ISSUE_COMMENT PULL_REQUEST_REVIEW LABELED_EVENT'
                  ' UNLABELED_EVENT CLOSED_EVENT REOPENED_EVENT MERGED_EVENT READY_FOR_REVIEW_EVENT'
                  ' CONVERT_TO_DRAFT_EVENT REVIEW_REQUESTED_EVENT').split()
FRAGMENT = '''
fragment P on PullRequest {
  number title url state isDraft createdAt closedAt merged mergedAt mergedBy { login }
  author { login } repository { nameWithOwner }
  baseRefName headRefName headRefOid headRepositoryOwner { login } body
  labels(first: 20) { nodes { name } }
  reviews(last: 100) { nodes { author { login } state submittedAt } }
  reviewThreads(first: 100) { nodes { isResolved isOutdated path opener: comments(first: 1) { nodes { author { login } body createdAt } }
    latest: comments(last: 1) { nodes { author { login } createdAt } } } }
  commits(last: 1) { nodes { commit { oid committedDate author { name user { login } } committer { name user { login } }
    statusCheckRollup { state contexts(first: 80) { nodes {
      ... on StatusContext { context state description }
      ... on CheckRun { name status conclusion } } } } } } }
  pushes: timelineItems(last: 30, itemTypes: [HEAD_REF_FORCE_PUSHED_EVENT]) { nodes {
    ... on HeadRefForcePushedEvent { createdAt actor { login } } } }
  closes: timelineItems(last: 1, itemTypes: [CLOSED_EVENT]) { nodes { ... on ClosedEvent { createdAt actor { login }
    closer { __typename ... on Commit { oid messageHeadline messageBody } ... on PullRequest { number } } } } }
  recent: timelineItems(since: $since, first: 100, itemTypes: [%s]) { pageInfo { hasNextPage } nodes { __typename
    ... on PullRequestCommit { commit { abbreviatedOid messageHeadline committedDate
      author { name user { login } } committer { name user { login } } } }
    ... on HeadRefForcePushedEvent { createdAt actor { login } beforeCommit { abbreviatedOid } afterCommit { abbreviatedOid } }
    ... on IssueComment { createdAt author { login } body }
    ... on PullRequestReview { createdAt submittedAt author { login } state body }
    ... on LabeledEvent { createdAt actor { login } label { name } }
    ... on UnlabeledEvent { createdAt actor { login } label { name } }
    ... on ClosedEvent { createdAt actor { login } }
    ... on ReopenedEvent { createdAt actor { login } }
    ... on MergedEvent { createdAt actor { login } }
    ... on ReadyForReviewEvent { createdAt actor { login } }
    ... on ConvertToDraftEvent { createdAt actor { login } }
    ... on ReviewRequestedEvent { createdAt actor { login } requestedReviewer { ... on User { login } ... on Team { name } } }
  } }
}''' % ', '.join(TIMELINE_TYPES)
SOURCE_FRAGMENT = 'fragment S on PullRequest { number state merged author { login } repository { nameWithOwner } }'


def parse_ref(text):
    """Return (owner, repo, number) for a ref, or None."""
    m = re.search(r'(?:github\.com|mergebot\.odoo\.com)/([\w.-]+)/([\w.-]+)/pull/(\d+)', text)
    if m:
        return m.group(1), m.group(2), int(m.group(3))
    m = re.fullmatch(r'(?:([\w.-]+)/)?([\w.-]+)#(\d+)', text.strip())
    if m:
        return m.group(1) or 'odoo', ALIASES.get(m.group(2), m.group(2)), int(m.group(3))
    return None


def short(name_with_owner, number):
    return f'{SHORT.get(name_with_owner, name_with_owner)}#{number}'


def clip(text, size=90):
    text = re.sub(r'\s+', ' ', html.unescape(re.sub(r'<[^>]+>', ' ', text or ''))).strip()
    return text if len(text) <= size else text[:size - 1] + '…'


def when(stamp):
    """Print a GitHub time stamp as MM-DD HH:MM, in UTC."""
    return stamp[5:16].replace('T', ' ') if stamp else '?'


def login_of(node, key='author'):
    return ((node or {}).get(key) or {}).get('login') or '?'


def is_bot(login):
    return not login or login in BOTS or login.endswith('[bot]')


# A small tree of the page, enough for the few elements the merge bot page has.
class Node:
    def __init__(self, tag, attrs):
        self.tag = tag
        self.attrs = dict(attrs)
        self.children = []

    @property
    def classes(self):
        return (self.attrs.get('class') or '').split()

    def text(self):
        return ''.join(c if isinstance(c, str) else c.text() for c in self.children)

    def own_text(self):
        return ''.join(c for c in self.children if isinstance(c, str))

    def elements(self):
        return [c for c in self.children if isinstance(c, Node)]

    def walk(self):
        for child in self.elements():
            yield child
            yield from child.walk()

    def find(self, tag, cls=None):
        return next(self.find_all(tag, cls), None)

    def find_all(self, tag, cls=None):
        return (n for n in self.walk() if n.tag == tag and (cls is None or cls in n.classes))


class TreeBuilder(HTMLParser):
    VOID = {'area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'source', 'track', 'wbr'}

    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.root = Node('root', {})
        self.stack = [self.root]

    def handle_starttag(self, tag, attrs):
        node = Node(tag, attrs)
        self.stack[-1].children.append(node)
        if tag not in self.VOID:
            self.stack.append(node)

    def handle_startendtag(self, tag, attrs):
        self.stack[-1].children.append(Node(tag, attrs))

    def handle_endtag(self, tag):
        for i in range(len(self.stack) - 1, 0, -1):
            if self.stack[i].tag == tag:
                del self.stack[i:]
                return

    def handle_data(self, data):
        self.stack[-1].children.append(data)


def squash(text):
    return re.sub(r'\s+', ' ', text or '').strip()


def parse_mergebot(page):
    """Read a merge bot PR page into plain data, without any network."""
    builder = TreeBuilder()
    builder.feed(page)
    root = builder.root
    out = {'state': None, 'todo': [], 'statuses': [], 'fields': {}, 'batch': [], 'repos': [], 'forward_port_of': []}
    nodes = list(root.walk())
    h1 = next((n for n in nodes if n.tag == 'h1'), None)
    if h1 is None or not (h1.find('a') and '#' in h1.find('a').text()):
        return None
    out['pr'] = squash(h1.text())
    created = next((n for n in nodes if n.tag == 'h6'), None)
    out['created_by'] = squash(created.text()).removeprefix('Created by ').strip() if created else None
    alert = next((n for n in nodes[nodes.index(h1):] if n.tag == 'div' and 'alert' in n.classes), None)
    if alert is not None:
        badge = next((p for p in alert.elements() if p.tag == 'p' and any(c.startswith('bg-') for c in p.classes)), None)
        if badge is not None:
            out['state'] = squash(badge.text())
        else:
            first = squash(alert.own_text().strip().split('\n')[0])
            out['state'] = first.removesuffix(' at').strip()
            sha = alert.find('a')
            if out['state'] == 'Merged' and sha is not None:
                out['merged_sha'] = squash(sha.text())
        todo = next((u for u in alert.elements() if u.tag == 'ul' and 'todo' in u.classes), None)
        for li in (todo.elements() if todo is not None else []):
            item = {'name': squash(li.own_text()), 'status': MB_STATUS.get(' '.join(li.classes), ' '.join(li.classes)), 'items': []}
            sub = li.find('ul', 'todo')
            for check in (sub.elements() if sub is not None else []):
                link = check.find('a')
                name = squash(link.text()) if link is not None else squash(check.text())
                note = squash(check.text())[len(name):].lstrip(': ').strip()
                status = ' '.join(check.classes)
                item['items'].append({'name': name, 'status': MB_STATUS.get(status, status), 'note': note})
            out['todo'].append(item)
        statuses = next((u for u in alert.elements() if u.tag == 'ul'), None) if todo is None else None
        if statuses is not None:
            out['statuses'] = [squash(li.find('a').text()) for li in statuses.elements() if li.find('a') is not None]
    fields = root.find('dl', 'runbot-merge-fields')
    if fields is not None:
        key = None
        for el in fields.elements():
            if el.tag == 'dt':
                key = squash(el.text())
            elif el.tag == 'dd' and key:
                if key == 'merged':
                    spans = list(el.find_all('span'))
                    out['fields']['merged_at'] = spans[0].attrs.get('title') if spans else None
                    out['fields']['merged_by'] = (spans[1].attrs.get('title') or '').lstrip('@') if len(spans) > 1 else None
                    out['fields']['merged_by_name'] = squash(spans[1].text()) if len(spans) > 1 else None
                else:
                    span = el.find('span')
                    out['fields'][key] = squash((span or el).text())
    table = root.find('table')
    if table is not None:
        head = table.find('thead')
        out['repos'] = [squash(th.text()) for th in head.find_all('th')][1:] if head is not None else []
        body = table.find('tbody')
        for tr in (body.find_all('tr') if body is not None else []):
            cells = [td for td in tr.elements() if td.tag == 'td']
            if not cells:
                continue
            branch = squash(cells[0].text())
            for repo, td in zip(out['repos'], cells[1:]):
                span = td.find('span')
                link = td.find('a')
                if span is None or link is None:
                    continue
                unlink = next((s for s in td.find_all('sup') if 'fa-unlink' in s.classes), None)
                reason = unlink.attrs.get('title') if unlink is not None else None
                title = span.attrs.get('title') or ''
                out['batch'].append({
                    'branch': branch,
                    'repo': repo,
                    'number': int(squash(link.text()).lstrip('#')),
                    'title': title,
                    'merged': 'table-success' in td.classes or title.startswith('merged'),
                    'closed': 'closed' in span.classes or title == 'closed',
                    'this': 'table-active' in td.classes,
                    'detached': 'detached' in td.classes or reason is not None,
                    'detached_reason': conflict_lines(reason),
                    'flags': [squash(s.text()) for s in td.find_all('sup') if squash(s.text())],
                })
    out['forward_port_of'] = [int(n) for _, _, n in FORWARD_PORT_OF.findall(root.text())]
    return out


def conflict_lines(reason):
    """Keep the CONFLICT lines of a detach reason, or its first line when there are none."""
    if not reason:
        return None
    lines = [squash(line) for line in reason.splitlines() if squash(line)]
    conflicts = [line for line in lines if line.startswith('CONFLICT')]
    head = lines[0].removeprefix('detached:').strip().rstrip(':') if lines else ''
    return f'{head}: ' + '; '.join(conflicts) if conflicts else head


def fetch_mergebot(owner, repo, number):
    url = MERGEBOT.format(owner=owner, repo=repo, number=number)
    request = urllib.request.Request(url, headers={'User-Agent': USER_AGENT})
    try:
        with urllib.request.urlopen(request, timeout=20) as response:
            return url, response.read().decode('utf-8', 'replace'), None
    except (urllib.error.URLError, TimeoutError) as e:
        return url, None, str(e)


def graphql(query, **variables):
    args = ['gh', 'api', 'graphql', '-f', f'query={query}']
    for key, value in variables.items():
        args += ['-f', f'{key}={value}']
    done = subprocess.run(args, capture_output=True, text=True, check=False)
    try:
        payload = json.loads(done.stdout or '{}')
    except ValueError:
        payload = {}
    errors = [clip(e.get('message'), 160) for e in payload.get('errors') or []]
    if not payload and done.returncode:
        errors.append(clip(done.stderr, 160))
    return payload.get('data') or {}, errors


def fetch_github(refs, since):
    parts = [f'p{i}: repository(owner: "{o}", name: "{r}") {{ pullRequest(number: {n}) {{ ...P }} }}' for i, (o, r, n) in enumerate(refs)]
    query = 'query($since: DateTime!) {\n viewer { login }\n' + '\n'.join(parts) + '\n}' + FRAGMENT
    data, errors = graphql(query, since=since)
    prs = [((data.get(f'p{i}') or {}).get('pullRequest')) for i in range(len(refs))]
    return (data.get('viewer') or {}).get('login'), prs, errors


def fetch_sources(refs):
    if not refs:
        return {}, []
    parts = [f's{i}: repository(owner: "{o}", name: "{r}") {{ pullRequest(number: {n}) {{ ...S }} }}' for i, (o, r, n) in enumerate(refs)]
    data, errors = graphql('query {\n' + '\n'.join(parts) + '\n}' + SOURCE_FRAGMENT)
    return {ref: (data.get(f's{i}') or {}).get('pullRequest') for i, ref in enumerate(refs)}, errors


def source_ref(owner, repo, pr, mb):
    """Return the original PR of a forward-port and a note when the page and the body disagree."""
    found = [(o or owner, r or repo, int(n)) for o, r, n in FORWARD_PORT_OF.findall((pr or {}).get('body') or '')]
    if not found and mb and mb['forward_port_of']:
        found = [(owner, repo, mb['forward_port_of'][-1])]
    if not found:
        return None, None
    ref = found[-1]
    note = None
    full = f'{owner}/{repo}'
    first = next((row for row in (mb or {}).get('batch', []) if row['repo'] == full), None)
    if first and (ref[0], ref[1]) == (owner, repo) and first['number'] != ref[2]:
        note = f'merge bot batch starts at #{first["number"]}, the PR body says #{ref[2]}'
    return ref, note


def checks_of(pr):
    commit = ((pr.get('commits') or {}).get('nodes') or [{}])[0].get('commit') or {}
    rollup = commit.get('statusCheckRollup') or {}
    out = []
    for c in (rollup.get('contexts') or {}).get('nodes') or []:
        if not c:
            continue
        name = c.get('context') or c.get('name') or '?'
        state = (c.get('state') or c.get('conclusion') or c.get('status') or '?').upper()
        optional = 'optional' in (c.get('description') or '').lower()
        out.append({'name': name, 'state': state, 'optional': optional})
    return rollup.get('state'), out, commit


def last_reviews(pr):
    """Return the last review state and time per reviewer, where a later plain comment does not hide an approval."""
    last = {}
    for review in (pr.get('reviews') or {}).get('nodes') or []:
        who = login_of(review)
        if review['state'] == 'COMMENTED' and last.get(who, ('COMMENTED',))[0] != 'COMMENTED':
            continue
        last[who] = (review['state'], review.get('submittedAt') or '')
    return last


def thread_comment(thread, key):
    return ((thread.get(key) or {}).get('nodes') or [{}])[-1] or {}


def last_action(pr, commit, who):
    """Return the time of the last push, commit, comment or review answer of one person, or an empty string."""
    if not who:
        return ''
    stamps = [e['createdAt'] for e in (pr.get('pushes') or {}).get('nodes') or [] if e and login_of(e, 'actor') == who]
    if ((commit.get('committer') or {}).get('user') or {}).get('login') == who:
        stamps.append(commit.get('committedDate') or '')
    for n in (pr.get('recent') or {}).get('nodes') or []:
        if n and n.get('__typename') in ('IssueComment', 'PullRequestReview') and login_of(n) == who:
            stamps.append(n.get('submittedAt') or n.get('createdAt') or '')
    for t in (pr.get('reviewThreads') or {}).get('nodes') or []:
        latest = thread_comment(t, 'latest')
        if login_of(latest) == who:
            stamps.append(latest.get('createdAt') or '')
    stamps += [at for reviewer, (_state, at) in last_reviews(pr).items() if reviewer == who]
    return max(stamps, default='')


def review_wait(pr, commit, responsible):
    """Split the open review work between the author and the reviewers.

    A thread waits on the author only when someone else wrote its last comment.
    A changes request waits on the reviewer again once the author pushed or answered after it.
    """
    threads = [t for t in (pr.get('reviewThreads') or {}).get('nodes') or [] if not t['isResolved']]
    to_answer = [t for t in threads if not responsible or login_of(thread_comment(t, 'latest')) != responsible]
    acted = last_action(pr, commit, responsible)
    requested, look_again = [], []
    for reviewer, (state, at) in sorted(last_reviews(pr).items()):
        if state != 'CHANGES_REQUESTED':
            continue
        if acted and acted > at:
            look_again.append((reviewer, at, acted))
        else:
            requested.append(reviewer)
    return to_answer, requested, look_again


def human_push(pr, commit):
    """Return who pushed by hand after the PR was opened, from forced pushes and the head commit."""
    created = pr.get('createdAt') or ''
    forced = [e for e in (pr.get('pushes') or {}).get('nodes') or [] if e and e.get('createdAt', '') > created
              and not is_bot(login_of(e, 'actor'))]
    if forced:
        return f'forced push by {login_of(forced[-1], "actor")} {when(forced[-1]["createdAt"])}'
    committer = ((commit.get('committer') or {}).get('user') or {}).get('login')
    if committer and not is_bot(committer) and (commit.get('committedDate') or '') > created:
        return f'head commit committed by {committer} {when(commit["committedDate"])}'
    return None


def build_facts(ref, pr, mb, viewer, source, source_pr):
    """Turn the GitHub data and the merge bot page into the plain facts waiting_on() reads."""
    owner, repo, number = ref
    name = f'{owner}/{repo}'
    rollup, checks, commit = checks_of(pr)
    closer = (((pr.get('closes') or {}).get('nodes') or [{}])[-1] or {})
    closer_commit = closer.get('closer') or {}
    closes_line = re.search(rf'closes {re.escape(name)}#{number}\b', closer_commit.get('messageBody') or '')
    this_row = next((row for row in (mb or {}).get('batch', []) if row['this']), None)
    mb_checks = [i for t in (mb or {}).get('todo', []) for i in t['items']]
    responsible = (login_of(source_pr) if source_pr else None) if source else login_of(pr)
    to_answer, requested, look_again = review_wait(pr, commit, responsible)
    facts = {
        'viewer': viewer,
        'author': login_of(pr),
        'draft': pr.get('isDraft'),
        'gh_state': pr.get('state'),
        'mb_read': mb is not None,
        'mb_state': (mb or {}).get('state'),
        'mb_head': (mb or {}).get('fields', {}).get('head'),
        'gh_head': pr.get('headRefOid'),
        'flags': (this_row or {}).get('flags', []),
        'detached_reason': (this_row or {}).get('detached_reason'),
        'human_push': human_push(pr, commit),
        'failed': [c['name'] + (' (optional)' if c['optional'] else '') for c in checks if c['state'] in RED],
        'running': [c['name'] for c in checks if c['state'] in RUNNING],
        'mb_checks': bool(mb_checks),
        'mb_failed': [i['name'] + (' (optional)' if 'optional' in i['note'].lower() else '') for i in mb_checks if i['status'] == 'failed'],
        'mb_waiting': [i['name'] for i in mb_checks if i['status'] in ('running', 'no status yet')],
        'unresolved': len(to_answer),
        'outdated': sum(1 for t in to_answer if t.get('isOutdated')),
        'changes_requested': requested,
        'look_again': look_again,
        'forward_port': source is not None,
        'source': short(f'{source[0]}/{source[1]}', source[2]) if source else None,
        'source_author': login_of(source_pr) if source_pr else None,
        'closed_by': login_of(closer, 'actor') if closer else None,
        'merged': bool(pr.get('merged') or (mb or {}).get('state') == 'Merged' or closes_line),
        'merged_how': None,
        'open_forward_ports': [],
        'linked_blocking': [],
        'rollup': rollup,
    }
    # The merge bot merges a batch only when every PR of it on the same branch is ready.
    for row in (mb or {}).get('batch', []) if this_row else []:
        if row['this'] or row['branch'] != this_row['branch'] or row['merged'] or row['closed']:
            continue
        if 'ready' in row['flags'] or row['title'].startswith(('ready', 'staged')):
            continue
        why = ', '.join(row['flags']) or row['title'] or 'not ready'
        facts['linked_blocking'].append(f'{short(row["repo"], row["number"])} ({why})')
    if pr.get('merged'):
        facts['merged_how'] = f'merged on GitHub by {login_of(pr, "mergedBy")} {when(pr.get("mergedAt"))}'
    elif (mb or {}).get('state') == 'Merged':
        fields = mb['fields']
        facts['merged_how'] = (f'merged by the merge bot at {(mb.get("merged_sha") or "?")[:10]} {fields.get("merged_at") or ""}'
                               f', r+ by {fields.get("merged_by") or "?"} (merge bot page); GitHub shows it closed by {facts["closed_by"]}').replace('  ', ' ')
    elif closes_line:
        facts['merged_how'] = f'closed by commit {closer_commit["oid"][:10]}, whose message says "closes {name}#{number}"'
    if facts['merged'] and mb:
        branches = list(dict.fromkeys(row['branch'] for row in mb['batch']))
        start = branches.index(this_row['branch']) if this_row else len(branches)
        for row in mb['batch']:
            if branches.index(row['branch']) > start and not row['merged'] and not row['closed']:
                facts['open_forward_ports'].append(f'{row["branch"]} {short(row["repo"], row["number"])}')
    return facts


def person(login, viewer):
    if not login or login == '?':
        return 'the author (unknown)'
    return f'you ({login})' if login == viewer else login


def waiting_on(f):
    """Name who acts next, from the facts only.

    The rules run in this order, and the first one that matches leads the line.
    1. Merged: nobody on this PR, unless a later forward-port in its batch is still open.
    2. Closed without merge: nobody.
    3. Merge bot page not read: unclear.
    4. The merge bot head differs from the GitHub head: the robot has not seen the last push yet.
    5. Draft: the author.
    6. Detached by a conflict, and nobody pushed by hand since the bot opened it: the author of the source PR fixes it and pushes.
    7. A check failed: the author fixes it.
    8. Unresolved review threads or changes requested: the author answers, or the reviewer looks again when the author acted after the request.
    9. Missing statuses or checks still running: the tests.
    10. Missing r+: a reviewer, or the author of the source PR on a forward-port.
    11. Another open PR of the batch on the same branch is not ready: that linked PR.
    12. Ready or Staged on the merge bot: the robot.
    13. Anything else: unclear, with the raw merge bot state.
    Rules 5 to 12 that also match are added after "then".
    """
    if f['merged']:
        if f['open_forward_ports']:
            return f'nobody on this PR, it is merged; the forward-port {", ".join(f["open_forward_ports"])} is still open, check it with pr_state.py'
        return 'nobody, it is merged'
    if f['gh_state'] == 'CLOSED':
        if not f['mb_read']:
            return 'unclear: closed on GitHub, the merge bot page could not be read and no "closes" commit was found'
        return f'nobody, closed without merge by {f["closed_by"] or "?"}'
    if not f['mb_read']:
        return 'unclear: the merge bot page could not be read'
    if f['mb_head'] and f['gh_head'] and f['mb_head'] != f['gh_head']:
        return f'the robot: the merge bot still shows head {f["mb_head"][:7]}, GitHub has {f["gh_head"][:7]}; check again in a few minutes'
    owner = f['source_author'] if f['forward_port'] else f['author']
    if f['forward_port'] and not f['source_author']:
        owner = None
    steps = []
    if f['draft']:
        steps.append(f'{person(f["author"], f["viewer"])} to mark it ready for review')
    reason = f['detached_reason'] or ''
    if reason.startswith('conflicts'):
        if f['human_push']:
            pass
        elif owner:
            steps.append(f'{person(owner, f["viewer"])} to fix the conflict and push ({reason})')
        else:
            return f'unclear: detached by a conflict, but the author of the source PR {f["source"]} is unknown'
    # The merge bot lists the checks it needs, so a red check it does not need blocks nothing.
    failed = f['mb_failed'] if f['mb_checks'] else f['failed']
    if failed:
        steps.append(f'{person(owner, f["viewer"])} to fix the red checks: {", ".join(failed)}')
    if f['unresolved'] or f['changes_requested']:
        bits = []
        if f['unresolved']:
            outdated = f' ({f["outdated"]} outdated)' if f['outdated'] else ''
            bits.append(f'{f["unresolved"]} open review thread' + ('s' if f['unresolved'] > 1 else '') + outdated)
        if f['changes_requested']:
            bits.append('changes requested by ' + ', '.join(f['changes_requested']))
        steps.append(f'{person(owner, f["viewer"])} to answer {" and ".join(bits)}')
    for reviewer, asked, acted in f['look_again']:
        steps.append(f'{person(reviewer, f["viewer"])} to look again ({person(owner, f["viewer"])} acted {when(acted)}, after the changes request of {when(asked)})')
    running = f['mb_waiting'] if f['mb_checks'] else f['running']
    if 'missing statuses' in f['flags'] or running:
        steps.append('the tests' + (f' ({", ".join(running)})' if running else ' (missing statuses)'))
    if 'missing r+' in f['flags']:
        if f['forward_port'] and f['source_author']:
            steps.append(f'an r+ from a reviewer, or from {person(f["source_author"], f["viewer"])}, author of the source PR {f["source"]}')
        else:
            steps.append("a reviewer's r+")
    if f['linked_blocking']:
        plural = 's' if len(f['linked_blocking']) > 1 else ''
        steps.append(f'the linked PR{plural} {", ".join(f["linked_blocking"])}, check with pr_state.py')
    if (f['mb_state'] or '').startswith(('Ready', 'Staged')):
        steps.append('the robot (merge bot state ' + f['mb_state'] + ')')
    if not steps:
        return f'unclear: merge bot state "{f["mb_state"]}" with no missing item the facts name'
    return steps[0] + ''.join(f'; then {s}' for s in steps[1:])


def timeline_lines(pr, since):
    nodes = [n for n in (pr.get('recent') or {}).get('nodes') or [] if n]
    rows = []
    for n in nodes:
        kind = n['__typename']
        if kind == 'PullRequestCommit':
            c = n['commit']
            author = ((c.get('author') or {}).get('user') or {}).get('login') or (c.get('author') or {}).get('name')
            committer = ((c.get('committer') or {}).get('user') or {}).get('login') or (c.get('committer') or {}).get('name')
            stamp = c.get('committedDate') or ''
            if stamp < since:
                continue
            extra = f', committed by {committer}' if committer and committer != author else ''
            rows.append((stamp, f'commit {c["abbreviatedOid"]} by {author}{extra}: {clip(c["messageHeadline"], 60)}'))
        elif kind == 'HeadRefForcePushedEvent':
            before = (n.get('beforeCommit') or {}).get('abbreviatedOid') or '?'
            after = (n.get('afterCommit') or {}).get('abbreviatedOid') or '?'
            rows.append((n['createdAt'], f'forced push by {login_of(n, "actor")} {before}..{after}'))
        elif kind == 'IssueComment':
            body = n.get('body') or ''
            if body.startswith('[![Pull request status dashboard]'):
                continue
            mark = ' [r+]' if re.search(r'robodoo\b[^\n]*\br\+', body) else ' [r-]' if re.search(r'robodoo\b[^\n]*\br-', body) else ''
            rows.append((n['createdAt'], f'comment by {login_of(n)}{mark}: "{clip(body, 80)}"'))
        elif kind == 'PullRequestReview':
            body = f': "{clip(n["body"], 60)}"' if n.get('body') else ''
            rows.append((n.get('submittedAt') or n['createdAt'], f'review {n["state"].lower()} by {login_of(n)}{body}'))
        elif kind in ('LabeledEvent', 'UnlabeledEvent'):
            verb = 'label added' if kind == 'LabeledEvent' else 'label removed'
            rows.append((n['createdAt'], f'{verb} "{(n.get("label") or {}).get("name")}" by {login_of(n, "actor")}'))
        elif kind == 'ReviewRequestedEvent':
            who = (n.get('requestedReviewer') or {})
            rows.append((n['createdAt'], f'review asked from {who.get("login") or who.get("name") or "?"} by {login_of(n, "actor")}'))
        else:
            verb = {'ClosedEvent': 'closed', 'ReopenedEvent': 'reopened', 'MergedEvent': 'merged',
                    'ReadyForReviewEvent': 'marked ready', 'ConvertToDraftEvent': 'turned into a draft'}.get(kind, kind)
            rows.append((n['createdAt'], f'{verb} by {login_of(n, "actor")}'))
    rows.sort(key=lambda row: row[0])
    lines = [f'  {when(stamp)} {text}' for stamp, text in rows]
    if ((pr.get('recent') or {}).get('pageInfo') or {}).get('hasNextPage'):
        lines.append('  (only the first 100 events of the window are shown, use a smaller --days)')
    return lines or ['  nothing']


def mergebot_lines(url, mb, error):
    if mb is None:
        return [f'merge bot: not read ({error or "no PR on the page"}) {url}']
    lines = [f'merge bot: {mb["state"] or "?"}' + (f' · created by {mb["created_by"]}' if mb.get('created_by') else '')]
    for item in mb['todo']:
        line = f'  {item["name"]}: {item["status"]}'
        if item['items']:
            groups = {}
            for check in item['items']:
                groups.setdefault(check['status'], []).append(check['name'])
            ok = len(groups.pop('ok', []))
            line += f' ({ok} ok' + ''.join(f'; {status}: {", ".join(names)}' for status, names in groups.items()) + ')'
        lines.append(line)
    if mb['statuses']:
        lines.append(f'  statuses when merged: {len(mb["statuses"])}')
    this_row = next((row for row in mb['batch'] if row['this']), None)
    if this_row:
        flags = list(this_row['flags'])
        if this_row['detached']:
            flags.append('detached by ' + (this_row['detached_reason'] or 'no reason given'))
        if flags:
            lines.append('  this PR: ' + ' · '.join(flags))
    if mb['batch']:
        lines.append('  forward-port batch:')
        for row in mb['batch']:
            state = 'merged' if row['merged'] else 'closed' if row['closed'] else 'open'
            title = f' ({row["title"]})' if row['title'] and not row['title'].startswith('merged') else ''
            stamp = f' {row["title"][10:26]}' if row['title'].startswith('merged at') else ''
            lines.append(f'    {row["branch"]:<10} {short(row["repo"], row["number"]):<14} {state}{stamp}{title}' + (' <- this PR' if row['this'] else ''))
    return lines


def block(ref, pr, mb_result, viewer, source, source_note, source_pr, days, since):
    owner, repo, number = ref
    key = short(f'{owner}/{repo}', number)
    url, page, error = mb_result
    mb = parse_mergebot(page) if page else None
    if pr is None:
        return [f'== {key}: not found on GitHub'] + mergebot_lines(url, mb, error) + ['Waiting on: unclear: GitHub did not return this PR']
    facts = build_facts(ref, pr, mb, viewer, source, source_pr)
    if facts['merged']:
        state = 'merged'
    elif pr['state'] == 'CLOSED':
        state = 'closed without merge'
    else:
        state = 'open' + (' draft' if pr['isDraft'] else '')
    lines = [f'== {key} {clip(pr["title"], 80)}', f'state: {state}' + (f' ({facts["merged_how"]})' if facts['merged_how'] else '')]
    head_owner = (pr.get('headRepositoryOwner') or {}).get('login') or '?'
    lines.append(f'base {pr["baseRefName"]} · head {head_owner}:{pr["headRefName"]} {pr["headRefOid"][:10]} · author {facts["author"]}')
    if source:
        lines.append(f'forward-port of {facts["source"]} by {facts["source_author"] or "?"}' + (f' (note: {source_note})' if source_note else ''))
    labels = [label['name'] for label in pr['labels']['nodes']]
    lines.append('labels: ' + (', '.join(labels) if labels else 'none'))
    rollup, checks, _ = checks_of(pr)
    if checks:
        red = [c['name'] + (' (optional)' if c['optional'] else '') for c in checks if c['state'] in RED]
        running = [c['name'] for c in checks if c['state'] in RUNNING]
        ok = [c['name'] for c in checks if c['state'] in ('SUCCESS', 'NEUTRAL', 'SKIPPED')]
        line = f'CI {(rollup or "?").lower()}: {len(ok)} ok'
        line += f'; red: {", ".join(red)}' if red else ''
        line += f'; running: {", ".join(running)}' if running else ''
        lines.append(line)
    else:
        lines.append('CI: no status on the head commit')
    reviews = last_reviews(pr)
    lines.append('reviews: ' + (', '.join(f'{w} {s.lower()} {when(at)}' for w, (s, at) in reviews.items()) if reviews else 'none on GitHub (r+ goes through robodoo)'))
    threads = [t for t in pr['reviewThreads']['nodes'] if not t['isResolved']]
    lines.append(f'unresolved threads: {len(threads)}')
    for t in threads:
        first = ((t.get('opener') or {}).get('nodes') or [{}])[0]
        latest = thread_comment(t, 'latest')
        lines.append(f'  {login_of(first)} on {t.get("path") or "?"}' + (' (outdated)' if t.get('isOutdated') else '')
                     + f': "{clip(first.get("body"), 70)}" · last word {login_of(latest)} {when(latest.get("createdAt"))}')
    lines.append(f'last {days} days (a plain push shows as its commits; GitHub does not say who pushed it):')
    lines += timeline_lines(pr, since)
    lines += mergebot_lines(url, mb, error)
    lines.append('Waiting on: ' + waiting_on(facts))
    return lines


def main(argv):
    days = 7
    refs = []
    args = iter(argv)
    for arg in args:
        if arg == '--days':
            days = int(next(args, '7'))
        elif arg.startswith('--days='):
            days = int(arg.split('=', 1)[1])
        else:
            ref = parse_ref(arg)
            if not ref:
                print(f'cannot read the ref "{arg}"', file=sys.stderr)
                return 2
            refs.append(ref)
    if not refs:
        print(__doc__.split('\n')[2], file=sys.stderr)
        return 2
    now = datetime.datetime.now(datetime.timezone.utc)
    since = (now - datetime.timedelta(days=days)).strftime('%Y-%m-%dT%H:%M:%SZ')
    with concurrent.futures.ThreadPoolExecutor(max_workers=len(refs) + 1) as pool:
        gh_job = pool.submit(fetch_github, refs, since)
        mb_jobs = [pool.submit(fetch_mergebot, *ref) for ref in refs]
        viewer, prs, errors = gh_job.result()
        pages = [job.result() for job in mb_jobs]
    found = []
    for ref, pr, (_url, page, _error) in zip(refs, prs, pages):
        mb = parse_mergebot(page) if page else None
        found.append(source_ref(ref[0], ref[1], pr, mb) if pr and (login_of(pr) in BOTS or 'Forward-Port-Of' in (pr.get('body') or '')) else (None, None))
    sources, more_errors = fetch_sources(sorted({s for s, _ in found if s}))
    print(f'PR state {now:%Y-%m-%d %H:%M} UTC, you are {viewer or "?"} on GitHub')
    for error in errors + more_errors:
        print(f'GitHub error: {error}')
    for ref, pr, page, (source, note) in zip(refs, prs, pages, found):
        print()
        print('\n'.join(block(ref, pr, page, viewer, source, note, sources.get(source), days, since)))
    return 0


if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))
