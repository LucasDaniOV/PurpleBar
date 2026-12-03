import { expect, test } from 'claude-code/testing'

import { checkSends, countSends, currentOf, practiceHash, sendLine, stepsOf, tailOf } from '../hooks/steps'
import type { Review } from '../types'

const CHECK = '#!/bin/bash\necho check\n'
const SEND = '#!/bin/bash\nbash check.sh\n'
// What review.py practice computes for the two scripts above.
const HASH = '17b813b5f42827f68d13439b8b09a8fd34f13fbcfec0ffb63a0206c082c576f6'

const SCRIPT = [
  '#!/bin/bash',
  '# git push in a comment is no send.',
  'echo "would git push now"',
  'bash ~/src/notes/task-1/check_0105.sh',
  'send "Upload the fix" push.upload -- git -C $E push -q --force-with-lease="$B:$OLD" dev "$B"',
  'send "Open the pull request" push.pr -- gh pr create -R odoo/enterprise --base master --title "$TITLE" --body-file "$BODY"',
  'gh pr view "$PR" -R odoo/enterprise --json state',
  'gh pr comment "$PR" -R odoo/enterprise --body-file "$REPLY"',
  'gh api repos/odoo/enterprise/pulls/1/comments -X POST -f body=hello',
  'curl -s https://example.org/status',
].join('\n')

const V2: Review = {
  task: '1',
  updated: '2026-11-19T10:00:00Z',
  decisions: [
    {
      id: 'target',
      question: 'Push to 20.0?',
      options: [
        { id: 'yes', label: 'Yes, 20.0', then: 'go' },
        { id: 'no', label: 'No, change the fix', then: 'work' },
      ],
      answer: null,
    },
  ],
  next: [
    { id: 'push', kind: 'run', label: 'Upload the fix', send: '/n/send.sh', check: '/n/check.sh', practice: { at: '2026-11-19T10:41:00Z', ok: true, hash: HASH }, done: null },
    { id: 'tester', kind: 'send', label: 'Tell tester', to: 'tester', where: 'chat', draft: '/n/DRAFT.md', done: null },
    { id: 'green', kind: 'wait', label: 'Tests', when: 'the tests to go green', done: null },
  ],
}

const answered = (option: string, more: object = {}): Review => ({
  ...V2,
  decisions: (V2.decisions ?? []).map(one => ({ ...one, answer: { option, text: option === 'other' ? 'do it differently' : '', at: '2026-11-19T11:00:00Z', ...more } })),
})

test('the pane counts the sends of a script by line, and skips comments, prints and reads', () => {
  const counts = countSends(SCRIPT)
  expect(counts).toEqual({ uploads: 1, newPrs: 1, prEdits: 0, comments: 1, others: 1 })
  expect(sendLine(counts)).toBe('1 upload, 1 new pull request, 1 comment, 1 other send')
  expect(sendLine(countSends('bash check.sh\n'))).toBe('0 uploads, 0 new pull requests, 0 comments')
})

test('the practice hash is the one review.py computes', async () => {
  expect(await practiceHash(CHECK, SEND)).toBe(HASH)
  // Accents and a text of several blocks, then a text that fills its block to the last free byte.
  expect(await practiceHash('é€ payslip\n'.repeat(40), 'x'.repeat(55))).toBe('3be205e97fff5887012fa36e1e75c0b22fc2809d89917e06623e7b2f5e8c73e1')
  expect(await practiceHash('', 'a'.repeat(46))).toBe('f285b46b8d2c191d7c3c7eb418d813e292fbd275e24bace3c14a04508a84485f')
})

test('an open decision blocks, an answer that asks for work hands over to Claude, and a taken answer lets the steps through', () => {
  const proof = { hash: HASH, counts: null, error: '' }
  expect(currentOf(V2, proof)).toEqual({ kind: 'blocked', open: 1, first: 'target' })
  expect(currentOf(answered('no'), proof).kind).toBe('claude')
  expect(currentOf(answered('other'), proof).kind).toBe('claude')
  expect(currentOf(answered('no', { taken: '2026-11-19T11:30:00Z' }), proof).kind).toBe('run')
  expect(currentOf(answered('yes'), proof)).toMatchObject({ kind: 'run', isRunnable: true, why: '' })
})

test('a run step is offered only with a passed practice run and unchanged scripts', () => {
  const run = answered('yes')
  const step = (run.next ?? [])[0]
  const withPractice = (practice: object | null): Review => ({ ...run, next: [{ ...step, practice } as never] })
  expect(currentOf(run, { hash: 'other', counts: null, error: '' })).toMatchObject({ isRunnable: false, why: 'a script changed after the practice run' })
  expect(currentOf(run, { hash: '', counts: null, error: 'ENOENT' })).toMatchObject({ isRunnable: false, why: 'a script cannot be read' })
  expect(currentOf(withPractice(null), { hash: HASH, counts: null, error: '' })).toMatchObject({ isRunnable: false, why: 'no practice run is on record' })
  expect(currentOf(withPractice({ at: '', ok: false, hash: HASH }), { hash: HASH, counts: null, error: '' })).toMatchObject({ isRunnable: false, why: 'the practice run failed' })
  // A practice record is plain text anyone can write, so the check script is read again each time.
  expect(currentOf(run, { hash: HASH, counts: null, error: '', sends: 'git push dev x' })).toMatchObject({ isRunnable: false, why: 'the check script holds a command that sends' })
})

test('a send hidden behind a print, a broken line or another script is still found', () => {
  expect(countSends('echo "Uploading" && git -C /x push dev HEAD\n').uploads).toBe(1)
  expect(countSends('git -C "$WT" \\\n  push dev HEAD\n').uploads).toBe(1)
  expect(countSends('gh pr new --fill\ncurl -sX POST https://x\ncurl -sd @b https://x\ngh api x -X "DELETE"\npython3 post.py message_post\n')).toEqual({ uploads: 0, newPrs: 1, prEdits: 0, comments: 0, others: 4 })
  for (const line of [
    'git push dev x',
    'bash "$NOTES/task-1/push.sh"',
    'DRY=1 bash push_demo.sh',
    './push_demo.sh',
    'source "$TODOS_KIT/tools/review/push_lib.sh"',
    'send "Post the reply" push.reply -- python3 post_reply.py',
    'printf "%s" "$BODY" | gh pr comment 1 --body-file -',
  ]) {
    expect(checkSends(`#!/bin/bash\n${line}\n`)).toBe(line)
  }
  expect(checkSends('#!/bin/bash\ngit fetch dev\necho "next: git push"\ngh pr view 1 --json state\ncd "$(dirname "$0")"\n')).toBe('')
})

test('another answer saved with no text asks for nothing and breaks nothing', () => {
  const odd = answered('other', { text: undefined })
  expect(currentOf(odd, { hash: HASH, counts: null, error: '' }).kind).toBe('run')
})

test('the row tail names the step, green only when a run is all that is left for the owner', () => {
  const proof = { hash: HASH, counts: null, error: '' }
  const run = answered('yes')
  expect(tailOf(V2, currentOf(V2, proof))).toEqual({ kind: 'blocked', tint: 'red', text: '1 decision' })
  expect(tailOf(run, currentOf(run, proof))).toEqual({ kind: 'run', tint: 'yellow', text: 'run push' })
  const alone: Review = { ...run, next: (run.next ?? []).filter(one => one.kind !== 'send') }
  expect(tailOf(alone, currentOf(alone, proof))).toEqual({ kind: 'run', tint: 'green', text: 'run push' })
  const sent: Review = { ...run, next: (run.next ?? []).map(one => (one.kind === 'run' ? { ...one, done: { at: '2026-11-19T12:00:00Z', by: 'script' as const } } : one)) }
  expect(tailOf(sent, currentOf(sent, proof))).toEqual({ kind: 'send', tint: 'yellow', text: 'send tester' })
  // A row that waits says since when, so a later refresh can be told from an older one.
  const waits: Review = { ...run, next: (run.next ?? []).map(one => (one.kind === 'wait' ? one : { ...one, done: { at: one.kind === 'run' ? '2026-11-19T11:00:00Z' : '2026-11-19T12:00:00Z', by: 'script' as const } })) }
  expect(tailOf(waits, currentOf(waits, proof))).toEqual({ kind: 'wait', tint: '', text: 'waits for the tests to go g…', since: '2026-11-19T12:00:00Z' })
  const all: Review = { ...run, next: (run.next ?? []).map(one => ({ ...one, done: { at: '2026-11-19T12:00:00Z', by: 'owner' as const } })) }
  expect(tailOf(all, currentOf(all, proof))).toEqual({ kind: 'done', tint: '', text: 'all steps done', since: '2026-11-19T12:00:00Z' })
  // A step the owner does by hand is yellow like a message, and one still to come keeps a run yellow too.
  const rebuild = { id: 'rebuild', kind: 'do' as const, label: 'Rebuild the tests on runbot', how: 'Click Rebuild.', done: null }
  const before: Review = { ...alone, next: [...(alone.next ?? []).filter(one => one.kind === 'run'), rebuild] }
  expect(tailOf(before, currentOf(before, proof))).toEqual({ kind: 'run', tint: 'yellow', text: 'run push' })
  const doing: Review = { ...sent, next: [...(sent.next ?? []).filter(one => one.kind === 'run'), rebuild] }
  expect(tailOf(doing, currentOf(doing, proof))).toEqual({ kind: 'do', tint: 'yellow', text: 'Rebuild the tests on ru…' })
  const named: Review = { ...sent, next: [...(sent.next ?? []).filter(one => one.kind === 'run'), { ...rebuild, tail: 'rebuild tests' }] }
  expect(tailOf(named, currentOf(named, proof)).text).toBe('rebuild tests')
})

test('a version 1 file has no steps of its own: its decisions still block, and then nothing is offered from it', () => {
  const old: Review = {
    task: '1',
    updated: '2026-11-19T10:00:00Z',
    decisions: [{ id: 'fix', question: 'Fix the sentence?', options: [{ id: 'yes', label: 'Yes, fix the sentence' }, { id: 'no', label: 'No' }], answer: null }],
    proof: { replies: [{ where: 'new comment after you push', file: '/n/R0.md', posted: true }, { where: 'file.py:9', file: '/n/R1.md', posted: false }], command: '! bash ~/src/notes/task-1/push_0105.sh 20.0' },
  }
  expect(stepsOf(old)).toEqual([])
  expect(currentOf(old)).toEqual({ kind: 'blocked', open: 1, first: 'fix' })
  // No reply is offered before the upload it speaks of, and no answer lets an old script through.
  const answered: Review = { ...old, decisions: (old.decisions ?? []).map(one => ({ ...one, answer: { option: 'yes', text: '', at: '2026-11-19T11:00:00Z' } })) }
  expect(currentOf(answered)).toEqual({ kind: 'none' })
  expect(tailOf(answered, currentOf(answered))).toEqual({ kind: 'none', tint: '', text: '' })
  expect(currentOf({ task: '1', updated: '' })).toEqual({ kind: 'none' })
})
