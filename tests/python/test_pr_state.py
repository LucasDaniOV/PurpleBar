"""Tests of pr_state.py, without any network.

Run: python3 -m unittest discover -s tests/python, from the repo root.
The merge bot pages in fixtures/ are synthetic: they hold only what parse_mergebot reads.
"""
import copy
import os
import sys
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(os.path.dirname(os.path.dirname(HERE)), 'tools', 'review'))
import pr_state  # noqa: E402


def page(name):
    with open(os.path.join(HERE, 'fixtures', name), encoding='utf-8') as f:
        return pr_state.parse_mergebot(f.read())


def fake_pr(**values):
    """Return the GitHub data of an open PR with green checks, as the GraphQL query gives it."""
    pr = {
        'number': 1, 'title': 'T', 'state': 'OPEN', 'isDraft': False, 'createdAt': '2026-01-05T10:01:00Z',
        'merged': False, 'mergedAt': None, 'mergedBy': None, 'author': {'login': 'fw-bot'},
        'baseRefName': 'master', 'headRefName': 'b', 'headRefOid': 'a' * 40, 'headRepositoryOwner': {'login': 'odoo-dev'},
        'body': '', 'labels': {'nodes': []}, 'reviews': {'nodes': []}, 'reviewThreads': {'nodes': []},
        'commits': {'nodes': [{'commit': {'oid': 'a' * 40, 'committedDate': '2026-01-05T10:00:00Z',
                                          'author': {'name': 'x', 'user': {'login': 'owner1'}},
                                          'committer': {'name': 'fw-bot', 'user': {'login': 'fw-bot'}},
                                          'statusCheckRollup': {'state': 'SUCCESS', 'contexts': {'nodes': [
                                              {'context': 'ci/runbot', 'state': 'SUCCESS', 'description': ''}]}}}}]},
        'pushes': {'nodes': []}, 'closes': {'nodes': []}, 'recent': {'nodes': []},
    }
    pr.update(values)
    return pr


def facts(**values):
    """Return the facts of an open PR that waits on nothing, with the given changes."""
    base = {
        'viewer': 'me', 'author': 'me', 'draft': False, 'gh_state': 'OPEN', 'mb_read': True, 'mb_state': 'Blocked',
        'mb_head': 'a' * 40, 'gh_head': 'a' * 40, 'flags': [], 'detached_reason': None, 'human_push': None,
        'failed': [], 'running': [], 'mb_checks': True, 'mb_failed': [], 'mb_waiting': [], 'unresolved': 0,
        'outdated': 0, 'changes_requested': [], 'look_again': [], 'forward_port': False, 'source': None, 'source_author': None, 'closed_by': None,
        'merged': False, 'merged_how': None, 'open_forward_ports': [], 'linked_blocking': [], 'rollup': 'SUCCESS',
    }
    base.update(values)
    return base


class TestRefs(unittest.TestCase):
    def test_forms(self):
        self.assertEqual(pr_state.parse_ref('ent#900004'), ('odoo', 'enterprise', 900004))
        self.assertEqual(pr_state.parse_ref('odoo#900013'), ('odoo', 'odoo', 900013))
        self.assertEqual(pr_state.parse_ref('upgrade#90001'), ('odoo', 'upgrade', 90001))
        self.assertEqual(pr_state.parse_ref('odoo/enterprise#5'), ('odoo', 'enterprise', 5))
        self.assertEqual(pr_state.parse_ref('https://github.com/odoo/odoo/pull/900013/files'), ('odoo', 'odoo', 900013))
        self.assertEqual(pr_state.parse_ref('https://mergebot.odoo.com/odoo/enterprise/pull/900011'), ('odoo', 'enterprise', 900011))
        self.assertIsNone(pr_state.parse_ref('900004'))


class TestMergebotPage(unittest.TestCase):
    def test_forward_port_blocked_on_review_detached(self):
        mb = page('forward_port.html')
        self.assertEqual(mb['state'], 'Blocked')
        self.assertEqual(mb['created_by'], 'fw-bot')
        self.assertEqual([(t['name'], t['status']) for t in mb['todo']], [('Merge method', 'ok'), ('Review', 'failed'), ('CI', 'ok')])
        self.assertEqual(len(mb['todo'][2]['items']), 8)
        self.assertTrue(all(i['status'] == 'ok' for i in mb['todo'][2]['items']))
        self.assertEqual(mb['fields']['head'], 'f00df00df00df00df00df00df00df00df00df00d')
        rows = {(r['branch'], r['repo']): r for r in mb['batch']}
        source = rows['20.0', 'odoo/enterprise']
        self.assertEqual((source['number'], source['merged'], source['this']), (900003, True, False))
        this = rows['master', 'odoo/enterprise']
        self.assertEqual((this['number'], this['merged'], this['this'], this['detached']), (900004, False, True, True))
        self.assertEqual(this['flags'], ['missing r+'])
        self.assertTrue(this['detached_reason'].startswith('conflicts: CONFLICT'))
        self.assertIn('hr_employee_views.xml', this['detached_reason'])
        self.assertTrue(rows['master', 'odoo/upgrade']['closed'])
        self.assertEqual(mb['forward_port_of'], [900003])

    def test_missing_statuses_page(self):
        mb = page('missing_statuses.html')
        self.assertEqual(mb['state'], 'Blocked')
        ci = mb['todo'][2]
        self.assertEqual(ci['status'], 'running')
        self.assertEqual({i['status'] for i in ci['items']}, {'no status yet'})
        this = next(r for r in mb['batch'] if r['this'])
        self.assertEqual(this['number'], 900011)
        self.assertEqual(this['flags'], ['missing statuses', 'missing r+'])
        self.assertEqual(this['detached_reason'].count('CONFLICT'), 2)
        self.assertEqual([r['number'] for r in mb['batch'] if r['merged']], [900001, 900006, 900007, 900008, 900009, 900010])
        self.assertEqual(mb['forward_port_of'], [900007, 900001])

    def test_merged_page(self):
        mb = page('merged.html')
        self.assertEqual(mb['state'], 'Merged')
        self.assertEqual(mb['merged_sha'], 'deeddeeddeeddeeddeeddeeddeeddeeddeeddeed')
        self.assertEqual(mb['fields']['merged_by'], 'reviewer')
        self.assertEqual(len(mb['statuses']), 9)
        self.assertEqual(mb['statuses'][:2], ['legal/cla', 'ci/runbot'])
        self.assertEqual(mb['repos'], ['odoo/odoo', 'odoo/enterprise'])
        self.assertTrue(all(r['merged'] for r in mb['batch']))
        self.assertEqual([r['number'] for r in mb['batch'] if r['this']], [900002])

    def test_ready_page(self):
        mb = page('ready.html')
        self.assertTrue(mb['state'].startswith('Ready'))
        self.assertEqual(mb['todo'][1], {'name': 'Review', 'status': 'ok', 'items': []})
        this = next(r for r in mb['batch'] if r['this'])
        self.assertTrue(this['detached'])
        self.assertNotIn('missing r+', this['flags'])

    def test_blocked_review_running_checks(self):
        mb = page('blocked_review.html')
        checks = {i['name']: i['status'] for i in mb['todo'][2]['items']}
        self.assertEqual(checks['ci/runbot'], 'running')
        self.assertEqual(checks['ci/documentation'], 'no status yet')
        self.assertEqual(checks['legal/cla'], 'ok')
        self.assertEqual(len(mb['batch']), 1)

    def test_other_page(self):
        self.assertIsNone(pr_state.parse_mergebot('<html><body><h1>Error 404</h1></body></html>'))


class TestFacts(unittest.TestCase):
    def test_source_is_the_original_pr(self):
        mb = page('missing_statuses.html')
        pr = fake_pr(body='Task\n\nForward-Port-Of: odoo/enterprise#900007\nForward-Port-Of: odoo/enterprise#900001')
        self.assertEqual(pr_state.source_ref('odoo', 'enterprise', pr, mb), (('odoo', 'enterprise', 900001), None))

    def test_source_disagreeing_with_batch(self):
        mb = page('missing_statuses.html')
        pr = fake_pr(body='Forward-Port-Of: odoo/enterprise#900007')
        ref, note = pr_state.source_ref('odoo', 'enterprise', pr, mb)
        self.assertEqual(ref, ('odoo', 'enterprise', 900007))
        self.assertIn('#900001', note)

    def test_untouched_conflict_waits_on_source_author(self):
        mb = page('missing_statuses.html')
        pr = fake_pr(headRefOid='beefbeefbeefbeefbeefbeefbeefbeefbeefbeef')
        f = pr_state.build_facts(('odoo', 'enterprise', 900011), pr, mb, 'me', ('odoo', 'enterprise', 900001), {'author': {'login': 'me'}})
        self.assertIsNone(f['human_push'])
        line = pr_state.waiting_on(f)
        self.assertTrue(line.startswith('you (me) to fix the conflict and push'), line)
        self.assertIn('then the tests', line)
        self.assertIn('or from you (me), author of the source PR ent#900001', line)

    def test_fixed_conflict_waits_on_r_plus(self):
        mb = page('forward_port.html')
        pr = fake_pr(headRefOid='f00df00df00df00df00df00df00df00df00df00d', createdAt='2026-01-05T10:01:00Z',
                     pushes={'nodes': [{'createdAt': '2026-01-06T08:00:00Z', 'actor': {'login': 'reviewer1'}}]})
        f = pr_state.build_facts(('odoo', 'enterprise', 900004), pr, mb, 'me', ('odoo', 'enterprise', 900003), {'author': {'login': 'me'}})
        self.assertIn('reviewer1', f['human_push'])
        self.assertEqual(pr_state.waiting_on(f), 'an r+ from a reviewer, or from you (me), author of the source PR ent#900003')

    def test_merged_through_closes_commit(self):
        closer = {'createdAt': '2026-01-05T10:00:00Z', 'actor': {'login': 'robodoo'},
                  'closer': {'__typename': 'Commit', 'oid': 'b' * 40, 'messageHeadline': 'x', 'messageBody': 'text\n\ncloses odoo/enterprise#900002\n'}}
        pr = fake_pr(state='CLOSED', closes={'nodes': [closer]})
        f = pr_state.build_facts(('odoo', 'enterprise', 900002), pr, None, 'me', None, None)
        self.assertTrue(f['merged'])
        self.assertIn('closes odoo/enterprise#900002', f['merged_how'])
        other = copy.deepcopy(pr)
        other['closes']['nodes'][0]['closer']['messageBody'] = 'closes odoo/enterprise#9000020'
        self.assertFalse(pr_state.build_facts(('odoo', 'enterprise', 900002), other, None, 'me', None, None)['merged'])

    def test_merged_with_open_forward_port(self):
        mb = page('merged.html')
        mb['batch'][3].update(merged=False, title='opened, is not ready')
        f = pr_state.build_facts(('odoo', 'enterprise', 900002), fake_pr(state='CLOSED'), mb, 'me', None, None)
        self.assertEqual(f['open_forward_ports'], ['master ent#900005'])
        self.assertIn('master ent#900005 is still open', pr_state.waiting_on(f))

    def test_merged_names_the_r_plus(self):
        f = pr_state.build_facts(('odoo', 'enterprise', 900002), fake_pr(state='CLOSED'), page('merged.html'), 'me', None, None)
        self.assertIn('r+ by reviewer (merge bot page)', f['merged_how'])

    def linked_blocked(self, state):
        # Same batch as ent#900002, but before the merge, with odoo#900012 still waiting for its r+.
        mb = page('merged.html')
        mb['state'] = state
        mb['batch'][0].update(merged=False, title='validated, is not ready', flags=['missing r+'])
        mb['batch'][1].update(merged=False, title='ready', flags=['ready'])
        pr = fake_pr(headRefOid='cafecafecafecafecafecafecafecafecafecafe')
        return pr_state.waiting_on(pr_state.build_facts(('odoo', 'enterprise', 900002), pr, mb, 'me', None, None))

    def test_linked_pr_blocks_a_ready_pr(self):
        self.assertEqual(self.linked_blocked('Ready (waiting for staging)'),
                         'the linked PR odoo#900012 (missing r+), check with pr_state.py; then the robot (merge bot state Ready (waiting for staging))')

    def test_linked_pr_blocks_a_blocked_pr(self):
        self.assertEqual(self.linked_blocked('Blocked'), 'the linked PR odoo#900012 (missing r+), check with pr_state.py')

    def test_closed_linked_pr_blocks_nothing(self):
        f = pr_state.build_facts(('odoo', 'enterprise', 900004), fake_pr(headRefOid='f00df00df00df00df00df00df00df00df00df00d'),
                                 page('ready.html'), 'me', None, None)
        self.assertEqual(f['linked_blocking'], [])


class TestHumanPush(unittest.TestCase):
    def test_forced_push_by_bot_is_not_human(self):
        pr = fake_pr(pushes={'nodes': [{'createdAt': '2026-11-21T08:00:00Z', 'actor': {'login': 'fw-bot'}}]})
        self.assertIsNone(pr_state.human_push(pr, pr_state.checks_of(pr)[2]))

    def test_head_commit_by_a_person(self):
        pr = fake_pr()
        pr['commits']['nodes'][0]['commit'].update(committer={'name': 'Rev', 'user': {'login': 'rev'}}, committedDate='2026-11-21T08:00:00Z')
        self.assertEqual(pr_state.human_push(pr, pr_state.checks_of(pr)[2]), 'head commit committed by rev 11-21 08:00')


class TestReviewWait(unittest.TestCase):
    REQUEST = {'author': {'login': 'rev'}, 'state': 'CHANGES_REQUESTED', 'submittedAt': '2026-11-20T15:00:00Z'}

    def thread(self, last_by, outdated=False):
        return {'isResolved': False, 'isOutdated': outdated, 'path': 'a.py',
                'opener': {'nodes': [{'author': {'login': 'rev'}, 'body': 'Remove this', 'createdAt': '2026-11-20T14:00:00Z'}]},
                'latest': {'nodes': [{'author': {'login': last_by}, 'createdAt': '2026-11-20T14:00:00Z'}]}}

    def run_facts(self, **values):
        pr = fake_pr(author={'login': 'me'}, reviews={'nodes': [self.REQUEST]}, headRefOid='facefacefacefacefacefacefacefacefaceface', **values)
        return pr_state.build_facts(('odoo', 'odoo', 1), pr, page('blocked_review.html'), 'me', None, None)

    def test_author_pushed_after_request(self):
        f = self.run_facts(reviewThreads={'nodes': [self.thread('rev', outdated=True)]},
                           pushes={'nodes': [{'createdAt': '2026-11-23T10:00:00Z', 'actor': {'login': 'me'}}]})
        self.assertEqual(f['look_again'], [('rev', '2026-11-20T15:00:00Z', '2026-11-23T10:00:00Z')])
        self.assertEqual(f['changes_requested'], [])
        line = pr_state.waiting_on(f)
        self.assertTrue(line.startswith('you (me) to answer 1 open review thread (1 outdated); then rev to look again (you (me) acted 11-23 10:00'), line)

    def test_no_activity_after_request(self):
        f = self.run_facts()
        self.assertEqual((f['changes_requested'], f['look_again']), (['rev'], []))
        self.assertTrue(pr_state.waiting_on(f).startswith('you (me) to answer changes requested by rev'))

    def test_later_plain_comment_keeps_the_request(self):
        comment = {'author': {'login': 'rev'}, 'state': 'COMMENTED', 'submittedAt': '2026-11-21T10:00:00Z'}
        pr = fake_pr(reviews={'nodes': [self.REQUEST, comment]})
        self.assertEqual(pr_state.last_reviews(pr), {'rev': ('CHANGES_REQUESTED', '2026-11-20T15:00:00Z')})

    def test_thread_with_last_word_by_author(self):
        f = self.run_facts(reviewThreads={'nodes': [self.thread('me')]})
        self.assertEqual(f['unresolved'], 0)


class TestWaitingOn(unittest.TestCase):
    def test_merged(self):
        self.assertEqual(pr_state.waiting_on(facts(merged=True, gh_state='CLOSED')), 'nobody, it is merged')

    def test_closed(self):
        self.assertEqual(pr_state.waiting_on(facts(gh_state='CLOSED', closed_by='x')), 'nobody, closed without merge by x')
        self.assertTrue(pr_state.waiting_on(facts(gh_state='CLOSED', mb_read=False)).startswith('unclear'))

    def test_page_not_read(self):
        self.assertEqual(pr_state.waiting_on(facts(mb_read=False, flags=['missing r+'])), 'unclear: the merge bot page could not be read')

    def test_head_not_seen_yet(self):
        self.assertTrue(pr_state.waiting_on(facts(mb_head='b' * 40, flags=['missing r+'])).startswith('the robot'))

    def test_draft(self):
        self.assertTrue(pr_state.waiting_on(facts(draft=True, author='bob')).startswith('bob to mark it ready'))

    def test_conflict_with_unknown_source_author(self):
        line = pr_state.waiting_on(facts(detached_reason='conflicts: CONFLICT x', forward_port=True, source='ent#1'))
        self.assertTrue(line.startswith('unclear'), line)

    def test_detached_without_conflict(self):
        f = facts(detached_reason='updated by a person', author='bob', flags=['missing r+'])
        self.assertEqual(pr_state.waiting_on(f), "a reviewer's r+")

    def test_conflict_after_human_push_is_skipped(self):
        f = facts(detached_reason='conflicts: CONFLICT x', human_push='forced push by bob', flags=['missing r+'])
        self.assertEqual(pr_state.waiting_on(f), "a reviewer's r+")

    def test_red_check(self):
        f = facts(author='bob', mb_failed=['ci/runbot', 'ci/style (optional)'], flags=['missing r+'])
        self.assertEqual(pr_state.waiting_on(f), "bob to fix the red checks: ci/runbot, ci/style (optional); then a reviewer's r+")

    def test_red_check_the_merge_bot_does_not_need(self):
        self.assertEqual(pr_state.waiting_on(facts(failed=['ci/enterprise_install'], flags=['missing r+'])), "a reviewer's r+")

    def test_threads(self):
        line = pr_state.waiting_on(facts(unresolved=2, changes_requested=['rev'], flags=['missing r+']))
        self.assertEqual(line, "you (me) to answer 2 open review threads and changes requested by rev; then a reviewer's r+")

    def test_tests(self):
        f = facts(flags=['missing statuses'], mb_waiting=['ci/runbot'], running=['ci/template'])
        self.assertEqual(pr_state.waiting_on(f), 'the tests (ci/runbot)')

    def test_r_plus_forward_port(self):
        f = facts(flags=['missing r+'], forward_port=True, source='ent#9', source_author='me')
        self.assertEqual(pr_state.waiting_on(f), 'an r+ from a reviewer, or from you (me), author of the source PR ent#9')

    def test_ready(self):
        self.assertEqual(pr_state.waiting_on(facts(mb_state='Ready (waiting for staging)')), 'the robot (merge bot state Ready (waiting for staging))')

    def test_nothing_known(self):
        self.assertTrue(pr_state.waiting_on(facts(mb_state='Error')).startswith('unclear: merge bot state "Error"'))


class TestTimeline(unittest.TestCase):
    def test_r_plus_and_badge(self):
        pr = fake_pr(recent={'nodes': [
            {'__typename': 'IssueComment', 'createdAt': '2026-11-22T10:00:00Z', 'author': {'login': 'robodoo'},
             'body': '[![Pull request status dashboard](x)](y)'},
            {'__typename': 'IssueComment', 'createdAt': '2026-11-22T11:00:00Z', 'author': {'login': 'rev'}, 'body': '@robodoo r+'},
            {'__typename': 'HeadRefForcePushedEvent', 'createdAt': '2026-11-22T09:00:00Z', 'actor': {'login': 'rev'},
             'beforeCommit': {'abbreviatedOid': '1111111'}, 'afterCommit': {'abbreviatedOid': '2222222'}},
        ]})
        lines = pr_state.timeline_lines(pr, '2026-11-16T00:00:00Z')
        self.assertEqual(lines, ['  11-22 09:00 forced push by rev 1111111..2222222', '  11-22 11:00 comment by rev [r+]: "@robodoo r+"'])


if __name__ == '__main__':
    unittest.main()
