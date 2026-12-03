#!/usr/bin/env python3
"""Collect, in one read-only pass, what a refresh of the todo list needs.

Usage: python3 "$TODOS_KIT/tools/todos_refresh.py"

It asks GitHub (one GraphQL call) and odoo.com (the read-only task driver) about every PR and task the items name.
It also asks for open PRs that involve the user and open tasks assigned to the user.
It prints a short digest: news since the last refresh per item, then candidates no open item covers.
It copies todos.json to todos_next.json, the copy to edit before running todos_merge.py on it.
"""
import concurrent.futures
import datetime
import html
import json
import os
import re
import shutil
import subprocess
import sys

# The kit may be a plugin folder that sessions watch, so no bytecode is written next to its files.
sys.dont_write_bytecode = True
sys.path.insert(0, os.path.dirname(os.path.realpath(__file__)))
import todos_config  # noqa: E402

# TODOS_DIR names another notes folder, which the tests use.
NOTES = os.environ.get('TODOS_DIR') or todos_config.load()['notesDir']
FILE = os.path.join(NOTES, 'todos.json')
ARCHIVE = os.path.join(NOTES, 'todos_archive.json')
NEXT = os.path.join(NOTES, 'todos_next.json')
# The tags of every task the refresh read, so todos_merge.py can mark MVP rows.
TAGS = os.path.join(NOTES, 'todos_task_tags.json')
LAST = os.path.join(NOTES, 'todos_refresh_last.txt')
KIT = os.path.dirname(os.path.dirname(os.path.realpath(__file__)))
DRIVER = os.path.join(KIT, 'skills', 'odoo-com-tasks')
# A script the person keeps next to the notes, started at each refresh without waiting for it.
AFTER = os.path.join(NOTES, 'after_refresh')
ALIASES = {'ent': 'enterprise'}
SHORT = {'odoo/enterprise': 'ent', 'odoo/odoo': 'odoo', 'odoo/upgrade': 'upgrade'}
PR_REF = re.compile(r'(?:([\w-]+)/)?([\w-]+)#(\d+)')
FRAGMENT = '''
fragment P on PullRequest {
  number state isDraft updatedAt author { login } repository { nameWithOwner }
  labels(first: 10) { nodes { name } }
  reviewDecision
  reviewThreads(first: 50) { nodes { isResolved } }
  commits(last: 1) { nodes { commit { statusCheckRollup { state contexts(first: 40) { nodes {
    ... on StatusContext { context state createdAt } ... on CheckRun { name conclusion completedAt } } } } } } }
  comments(last: 3) { nodes { author { login } createdAt body } }
  timelineItems(last: 2, itemTypes: [HEAD_REF_FORCE_PUSHED_EVENT]) { nodes { ... on HeadRefForcePushedEvent { actor { login } createdAt } } }
}'''


def read(path):
    if not os.path.exists(path):
        return {'items': []}
    with open(path) as f:
        return json.load(f)


def refs_of(item):
    out = []
    for owner, repo, number in PR_REF.findall(' '.join(item.get('prs', []))):
        out.append((owner or 'odoo', ALIASES.get(repo, repo), int(number)))
    return out


def short(name_with_owner, number):
    return f'{SHORT.get(name_with_owner, name_with_owner)}#{number}'


def clip(text, size=150):
    text = re.sub(r'\s+', ' ', html.unescape(re.sub(r'<[^>]+>', ' ', text or ''))).strip()
    return text if len(text) <= size else text[:size - 1] + '…'


# One GraphQL call answers every PR the items name and the open ones that involve the user.
def github(refs):
    try:
        login = subprocess.run(['gh', 'api', 'user', '--jq', '.login'], capture_output=True, text=True, check=True).stdout.strip()
    except FileNotFoundError:
        raise RuntimeError('gh is not installed; c in the pane shows the fix') from None
    except subprocess.CalledProcessError:
        raise RuntimeError('gh is not signed in (gh auth login, then gh auth setup-git)') from None
    parts = [f'p{n}: repository(owner: "{owner}", name: "{repo}") {{ pullRequest(number: {number}) {{ ...P }} }}'
             for n, (owner, repo, number) in enumerate(refs)]
    parts.append(f's: search(query: "is:pr is:open involves:{login} org:odoo", type: ISSUE, first: 50) {{ nodes {{ ...P }} }}')
    query = 'query {\n' + '\n'.join(parts) + '\n}' + FRAGMENT
    done = subprocess.run(['gh', 'api', 'graphql', '-f', f'query={query}'], capture_output=True, text=True)
    data = json.loads(done.stdout or '{}').get('data') or {}
    prs = {}
    for n in range(len(refs)):
        pr = ((data.get(f'p{n}') or {}).get('pullRequest'))
        if pr:
            prs[short(pr['repository']['nameWithOwner'], pr['number'])] = pr
    found = [pr for pr in (data.get('s') or {}).get('nodes', []) if pr]
    for pr in found:
        prs[short(pr['repository']['nameWithOwner'], pr['number'])] = pr
    errors = [clip(e.get('message'), 120) for e in json.loads(done.stdout or '{}').get('errors', [])] if done.stdout else [clip(done.stderr)]
    return login, prs, {short(pr['repository']['nameWithOwner'], pr['number']) for pr in found}, errors


def odoo(task_ids, since):
    sys.path.insert(0, DRIVER)
    import driver
    client = driver.Client(driver.load_credentials(None))
    closed = client.values_for_labels('project.task', 'state', driver.DEFAULT_CLOSED_LABELS)
    labels = dict(client.selection('project.task', 'state'))
    fields = ['id', 'name', 'stage_id', 'state', 'write_date', 'tag_ids']
    assigned = client.execute('project.task', 'search_read', [('user_ids', 'in', [client.uid]), ('state', 'not in', closed)], fields=fields)
    named = client.execute('project.task', 'read', sorted(task_ids), fields) if task_ids else []
    tasks = {task['id']: task for task in named + assigned}
    tag_ids = sorted({tag for task in tasks.values() for tag in task['tag_ids']})
    tags = {tag['id']: tag['name'] for tag in client.execute('project.tags', 'read', tag_ids, ['name'])} if tag_ids else {}
    messages = client.execute('mail.message', 'search_read', [
        ('model', '=', 'project.task'), ('res_id', 'in', sorted(tasks)), ('date', '>', since),
    ], fields=['res_id'] + driver.LOG_FIELDS, order='date asc')
    for task in tasks.values():
        task['state_label'] = labels.get(task['state'], task['state'])
        task['tags'] = [tags.get(tag, str(tag)) for tag in task['tag_ids']]
        task['news'] = [m for m in messages if m['res_id'] == task['id']]
    return tasks, {task['id'] for task in assigned}


def pr_line(key, pr, since):
    if not pr:
        return f'{key}: not found'
    checks = (((pr['commits']['nodes'] or [{}])[0].get('commit') or {}).get('statusCheckRollup')) or {}
    failed = [c for c in checks.get('contexts', {}).get('nodes', [])
              if (c.get('state') or c.get('conclusion') or '').upper() in ('FAILURE', 'ERROR', 'CANCELLED', 'TIMED_OUT')]
    red = [c.get('context') or c.get('name') for c in failed]
    bits = [f'{key} {pr["state"]}' + (' draft' if pr['isDraft'] else ''), f'by {pr["author"]["login"] if pr["author"] else "?"}']
    labels = [label['name'] for label in pr['labels']['nodes']]
    if labels:
        bits.append('labels ' + ','.join(labels))
    if pr['reviewDecision']:
        bits.append(pr['reviewDecision'].lower())
    if checks:
        bits.append('CI ' + checks.get('state', '?').lower() + (f' ({", ".join(red)})' if red else ''))
    unresolved = sum(1 for thread in pr['reviewThreads']['nodes'] if not thread['isResolved'])
    if unresolved:
        bits.append(f'{unresolved} open threads')
    # A reviewer may rebase the PR himself, and only the upload event tells it.
    pushed = [e for e in (pr.get('timelineItems') or {}).get('nodes', []) if e and (not since or e['createdAt'] > since)]
    if pushed:
        bits.append(f'forced upload by {pushed[-1]["actor"]["login"] if pushed[-1]["actor"] else "?"} {pushed[-1]["createdAt"][5:16].replace("T", " ")}')
    # robodoo's status badge says nothing, so the last comment shown is the last real one.
    talk = [c for c in pr['comments']['nodes'] if not (c['body'] or '').startswith('[![Pull request status dashboard]')]
    last = talk[-1] if talk else None
    if last:
        bits.append(f'last {last["author"]["login"] if last["author"] else "?"} {last["createdAt"][5:16].replace("T", " ")}: "{clip(last["body"], 110)}"')
    # A CI result does not move the PR's updatedAt, so a check that failed since the last refresh is news of its own.
    news = not since or pr['updatedAt'] > since or any((c.get('createdAt') or c.get('completedAt') or '') > since for c in failed)
    return ' · '.join(bits) + (' *' if news else '')


def task_lines(task, since_odoo, named=False):
    if not task:
        return ['task: not found']
    head = f'task {task["id"]}' + (f' "{clip(task["name"], 60)}"' if named else '')
    head += f' {task["stage_id"][1] if task["stage_id"] else "?"} / {task["state_label"]} · upd {task["write_date"][5:16]}'
    if task['tags']:
        head += ' · tags ' + ','.join(task['tags'])
    lines = [head + (' *' if task['write_date'] > since_odoo or task['news'] else '')]
    for m in task['news'][-4:]:
        author = m['author_id'][1] if m['author_id'] else '?'
        lines.append(f'    {m["date"][5:16]} {author}: {clip(m["body"] or m["subject"], 140)}')
    return lines


def main():
    now = datetime.datetime.now(datetime.timezone.utc)
    os.makedirs(NOTES, exist_ok=True)
    if os.access(AFTER, os.X_OK):
        subprocess.Popen([AFTER], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, start_new_session=True)
    current = read(FILE)
    archive = read(ARCHIVE)
    # Without an earlier refresh, the last three days count as news.
    first = not current.get('checkedAt')
    since = current.get('checkedAt') or (now - datetime.timedelta(days=3)).strftime('%Y-%m-%dT%H:%M:%SZ')
    since_odoo = since.replace('T', ' ').rstrip('Z')

    items = current['items']
    open_items = sorted((i for i in items if not i.get('done') and not i.get('removed')), key=lambda i: i['rank'])
    removed = [i for i in items + archive['items'] if i.get('removed')]
    refs = sorted({ref for item in items for ref in refs_of(item)})
    task_ids = {int(t) for item in items for t in item.get('tasks', []) if str(t).isdigit()}

    with concurrent.futures.ThreadPoolExecutor() as pool:
        gh_job = pool.submit(github, refs)
        odoo_job = pool.submit(odoo, task_ids, since_odoo)
        out = [f'Refresh {now:%Y-%m-%d %H:%M} UTC; ' + ('first refresh: the last 3 days count as news' if first else f'last refresh {since}') + '; * = news since then']
        try:
            login, prs, involved, errors = gh_job.result()
            out += [f'GitHub error: {e}' for e in errors]
        except Exception as e:
            login, prs, involved = '', {}, set()
            out.append(f'GitHub failed: {clip(str(e))}')
        try:
            tasks, assigned = odoo_job.result()
        # The driver stops with a message when the key or the login is missing.
        # The whole message stays, since its end often names the cause.
        except (Exception, SystemExit) as e:
            tasks, assigned = {}, set()
            out.append(f'odoo.com failed: {" ".join(str(e).split())}' + ('; c in the pane shows the fix' if isinstance(e, SystemExit) else ''))

    def item_lines(item):
        lines = []
        for t in item.get('tasks', []):
            lines += task_lines(tasks.get(int(t)) if str(t).isdigit() else None, since_odoo)
        for owner, repo, number in refs_of(item):
            key = short(f'{owner}/{repo}', number)
            lines.append(pr_line(key, prs.get(key), since))
        return lines

    covered_prs, covered_tasks = set(), set()
    for item in items:
        covered_prs |= {short(f'{o}/{r}', n) for o, r, n in refs_of(item)}
        covered_tasks |= {int(t) for t in item.get('tasks', []) if str(t).isdigit()}
    removed_prs = {short(f'{o}/{r}', n) for item in removed for o, r, n in refs_of(item)}
    removed_tasks = {int(t) for item in removed for t in item.get('tasks', []) if str(t).isdigit()}
    # Tasks and PRs the note names were left out on purpose, so they only come back with news.
    note = current.get('note', '')
    quiet_prs = {short(f'{o or "odoo"}/{ALIASES.get(r, r)}', int(n)) for o, r, n in PR_REF.findall(note)}
    quiet_tasks = {int(n) for n in re.findall(r'\b\d{7}\b', note)}

    out.append('Open items:' if open_items else 'Open items: none')
    for item in open_items:
        lines = item_lines(item)
        flags = ' (agent on it)' if item.get('delegated') else ''
        if any(line.endswith(' *') for line in lines):
            out.append(f' #{item["rank"]} {item["id"]}: {item["name"]}{flags}')
            out += ['   ' + line for line in lines]
        else:
            out.append(f' #{item["rank"]} {item["id"]}: {item["name"]}{flags}: no news')
    done_news = [(item, lines) for item in items if item.get('done') for lines in [item_lines(item)] if any(l.endswith(' *') for l in lines)]
    if done_news:
        out.append('Done items with news:')
        for item, lines in done_news:
            out.append(f' {item["id"]}: {item["name"]}')
            out += ['   ' + line for line in lines]

    involving = f'open PRs involving {login}' if login else 'no PRs, since GitHub failed: c in the pane shows the fix'
    out.append(f'Candidates no item covers ({involving}, open tasks assigned to you):')
    count = 0
    for key in sorted(involved - covered_prs - removed_prs):
        line = pr_line(key, prs[key], since)
        if key in quiet_prs and not line.endswith(' *'):
            continue
        count += 1
        out.append('   ' + line + (' (quiet in the note)' if key in quiet_prs else ''))
    for task_id in sorted(assigned - covered_tasks - removed_tasks):
        lines = task_lines(tasks[task_id], since_odoo, named=True)
        if task_id in quiet_tasks and not lines[0].endswith(' *'):
            continue
        count += 1
        out += ['   ' + line for line in lines] + (['     (quiet in the note)'] if task_id in quiet_tasks else [])
    if not count:
        out.append('   none')
    skipped = sorted((involved & removed_prs) - covered_prs) + [f'task {t}' for t in sorted((assigned & removed_tasks) - covered_tasks)]
    if skipped:
        out.append('Left out, removed by you: ' + ', '.join(map(str, skipped)))

    text = '\n'.join(out)
    print(text)
    with open(LAST, 'w') as f:
        f.write(text + '\n')
    if os.path.exists(FILE):
        shutil.copy2(FILE, NEXT)
    else:
        with open(NEXT, 'w') as f:
            json.dump({'items': []}, f, indent=1)
    if tasks:
        known = read(TAGS) if os.path.exists(TAGS) else {}
        known.update({str(task_id): task['tags'] for task_id, task in tasks.items()})
        with open(TAGS, 'w') as f:
            json.dump(known, f, indent=1, ensure_ascii=False)
    merge = os.path.join(os.path.dirname(os.path.realpath(__file__)), 'todos_merge.py')
    print(f'\nEdit {NEXT}: it holds the whole list, so keep every row, rewrite the ones with news, add new ones, leave out only finished ones. Then: python3 {merge} {NEXT}')


if __name__ == '__main__':
    main()
