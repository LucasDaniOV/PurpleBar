import { expect, mock, test } from 'claude-code/testing'

import { timeOf, unwrapEdit, wrapForEdit } from '../hooks/review_next'
import { practiceHash } from '../hooks/steps'
import { HOME, NOTES, TODOS, fileOf, mount, shows, showsMd, start, toNextStep } from './kit'
import type { World } from './kit'

const DIR = `${NOTES}/task-9000008`
const PATH = `${DIR}/review.json`
const SEND_PATH = `${DIR}/send_0105.sh`
const CHECK_PATH = `${DIR}/check_0105.sh`
const DRAFT_PATH = `${DIR}/DRAFT_tester.md`
const LINE = `bash ${SEND_PATH}`
const NOW = '2026-11-19T12:00:00.000Z'
const PRACTICE_AT = '2026-11-19T10:41:00Z'

const CHECK = '#!/bin/bash\ngit -C "$E" fetch -q dev\necho "the change still applies"\n'
const SEND = [
  '#!/bin/bash',
  'set -euo pipefail',
  'source "$TODOS_KIT/tools/review/push_lib.sh"',
  `bash ${CHECK_PATH}`,
  'send "Upload the change" push.upload -- git -C "$E" push -q dev "$B"',
  'send "Open the pull request" push.pr -- gh pr create -R odoo/enterprise --base saas-19.4 --title "$TITLE" --body-file "$BODY"',
].join('\n')

const TODO = { id: 'a', rank: 1, effort: '5 min', tasks: ['9000008'], name: 'Export adds a footnote', prs: [], action: 'Upload the fix, then tell tester.', review: '~/src/notes/task-9000008/review.json' }

const DECISION = {
  id: 'target',
  question: 'Upload this fix as it is?',
  options: [
    { id: 'yes', label: 'Yes, upload it', effect: 'The fix goes to saas-19.4.', then: 'go' },
    { id: 'no', label: 'No, change the fix', effect: 'Claude reworks it first.', then: 'work' },
  ],
  recommended: 'yes',
  answer: null as object | null,
}

const steps = async () => [
  {
    id: 'push',
    kind: 'run',
    label: 'Upload the fix and open the pull request',
    send: SEND_PATH,
    check: CHECK_PATH,
    does: ['Uploads one change to your branch.', 'Opens one pull request on saas-19.4.'],
    practice: { at: PRACTICE_AT, ok: true, hash: await practiceHash(CHECK, SEND) },
    parts: [
      { id: 'upload', label: 'Upload the change', done: null },
      { id: 'pr', label: 'Open the pull request', done: null },
    ],
    done: null as object | null,
  },
  { id: 'tester', kind: 'send', label: 'Tell tester it is ready to test', to: 'tester', where: 'chat', draft: DRAFT_PATH, done: null as object | null },
  { id: 'green', kind: 'wait', label: 'Tests on the pull request', when: 'the tests to go green', done: null as object | null },
]

const SCRIPT_DONE = { at: '2026-11-19T11:50:00Z', by: 'script' }

const REBUILD = { id: 'rebuild', kind: 'do', label: 'Rebuild the tests on runbot', how: 'Open the runbot page and click Rebuild.', link: 'https://runbot.odoo.com/runbot/bundle/1', done: null as object | null }

// A version 2 review: one decision answered yes, then a run, a send and a wait step.
const review = async (change: object = {}) => ({
  task: '9000008',
  updated: '2026-11-19T10:45:00Z',
  summary: 'Sample fix.',
  decisions: [{ ...DECISION, answer: { option: 'yes', text: '', at: '2026-11-19T11:00:00Z' } }],
  proof: { tests: [{ name: 'hr_payroll on saas-19.4', result: '0 failed of 100' }], media: [], replies: [] },
  next: await steps(),
  chat: {},
  ...change,
})

// The review whose run step the script already marked done, so the send step is the current one.
const uploaded = async () => review({ next: (await steps()).map(one => (one.id === 'push' ? { ...one, done: SCRIPT_DONE } : one)) })

// The first todo carries the review, and m opens it with or without x first.
const open = async ($: any, on: any, data: object, more: Record<string, string> = {}) => {
  const world = await start($, on, {
    [TODOS]: { checked: '19 Nov 2026', items: [TODO] },
    [PATH]: data,
    [SEND_PATH]: SEND,
    [CHECK_PATH]: CHECK,
    [DRAFT_PATH]: 'The fix is up, can you test it again?\n',
    ...more,
  })
  const ui = await mount($)
  if (!(await ui.find({ key: 'key-m' }))) {
    await ui.press({ key: 'key-x' })
  }
  await ui.press({ key: 'key-m' })
  return { world, ui }
}

const itemOf = (world: World) => fileOf(world, TODOS).items[0]
const stepOf = (world: World, id: string) => fileOf(world, PATH).next.find((one: { id: string }) => one.id === id)
const labelOf = async (ui: any, key: string) => (await ui.find({ key }))?.props.label
const two = (count: number) => String(count).padStart(2, '0')
const clockOf = (at: string) => `${two(new Date(at).getHours())}:${two(new Date(at).getMinutes())}`

test('with nothing to decide the review opens wide on the next step, and b gives the list its width back', async ($, on) => {
  const { world, ui } = await open($, on, await review({ decisions: [] }))

  expect(await shows(ui, '^9000008 · Nothing to decide · Check · Next step$')).toBe(true)
  expect((await ui.find({ type: 'Text', text: /^Next step$/ }))?.props.bold).toBe(true)
  expect((await ui.find({ type: 'Text', text: /^Nothing to decide$/ }))?.props.bold).toBe(false)
  expect(world.opens.at(-1)).toEqual({ id: 'todos', columns: 400, focus: true })
  expect((await ui.find({ key: 'review-a' }))?.props.label).toBe('ask Claude about this page')
  await ui.press({ key: 'review-b' })
  expect(world.opens.at(-1)).toEqual({ id: 'todos', columns: 400, focus: true })
  expect(await shows(ui, '^Export adds a footnote$')).toBe(true)
  await ui.unmount()
})

test('a run step with a passed practice run shows what it sends, and g puts its line in the chat box without running it', async ($, on) => {
  const { world, ui } = await open($, on, await review())

  expect(await shows(ui, '^Upload the fix and open the pull request$')).toBe(true)
  expect(await shows(ui, '^- Uploads one change to your branch.$')).toBe(true)
  expect(await shows(ui, '^found in the script: 1 upload, 1 new pull request, 0 comments$')).toBe(true)
  expect((await ui.find({ type: 'Text', text: new RegExp(`^practice run passed ${clockOf(PRACTICE_AT)}, scripts unchanged since$`) }))?.props.color).toBe('success')
  // The lines above already say what goes out, so the parts show only once one of them was sent.
  expect(await shows(ui, '^○ Upload the change$')).toBe(false)
  expect(await shows(ui, `^${LINE.replace('!', '\\!')}$`)).toBe(true)
  expect(await shows(ui, '^then: Tell tester it is ready to test \\(you\\)$')).toBe(true)
  expect(await shows(ui, '^then: Tests on the pull request \\(waits\\)$')).toBe(true)
  expect(await shows(ui, '^tests: 1 run, all pass · 0 pictures$')).toBe(true)
  expect(await shows(ui, '^Upload this fix as it is\\? Yes, upload it: The fix goes to saas-19.4.$')).toBe(true)
  expect(await labelOf(ui, 'review-g')).toBe('copy the run line')

  // A filled line starting with ! reached the chat as a plain message, so g copies it and the owner types the ! himself.
  await ui.press({ key: 'review-g' })
  expect(world.fills).toEqual([])
  expect(world.copies).toEqual([LINE])
  expect(await shows(ui, '^Copied. In the chat box type ! first, then paste it and press Enter.$')).toBe(true)
  expect([world.runs, world.prompts]).toEqual([[], []])
  expect(await ui.find({ key: 'review-y' })).toBeUndefined()
  await ui.unmount()
})

test('g copies the run line and never touches the chat box, and says so when the copy fails', async ($, on) => {
  const { world, ui } = await open($, on, await review())

  world.box = 'half a question to Claude'
  await ui.press({ key: 'review-g' })
  expect([world.fills, world.box, world.copies]).toEqual([[], 'half a question to Claude', [LINE]])

  world.takesCopy = false
  await ui.press({ key: 'review-g' })
  expect(await shows(ui, '^Not copied: select the text with the mouse.$')).toBe(true)
  expect(world.runs).toEqual([])
  await ui.unmount()
})

test('a part the script already sent shows a tick, so a run that stopped halfway says what went out', async ($, on) => {
  const next = (await steps()).map(one => (one.id === 'push' ? { ...one, parts: [{ id: 'upload', label: 'Upload the change', done: SCRIPT_DONE }, { id: 'pr', label: 'Open the pull request', done: null }] } : one))
  const { ui } = await open($, on, await review({ next }))

  expect((await ui.find({ type: 'Text', text: /^✓ Upload the change$/ }))?.props.color).toBe('success')
  expect(await shows(ui, '^○ Open the pull request$')).toBe(true)
  await ui.unmount()
})

test('a script changed after the practice run is not offered: no line, no y, and g hands the step back to Claude', async ($, on) => {
  const { world, ui } = await open($, on, await review(), { [SEND_PATH]: `${SEND}\ngh pr comment 1 --body hello\n` })

  expect((await ui.find({ type: 'Text', text: /^Not ready to run: a script changed after the practice run.$/ }))?.props.color).toBe('error')
  expect(await shows(ui, '^bash ')).toBe(false)
  expect(await shows(ui, 'practice run passed')).toBe(false)
  expect((await ui.find({ type: 'Text', text: new RegExp(`^${SEND_PATH}$`) }))?.props.dimColor).toBe(true)
  expect(await ui.find({ key: 'review-y' })).toBeUndefined()
  expect(await labelOf(ui, 'review-g')).toBe('hand back to Claude')

  await ui.press({ key: 'review-g' })
  expect(world.prompts).toEqual([
    {
      text: [
        'From the todos pane: task 9000008 is not ready to run: a script changed after the practice run.',
        `Read ${PATH}. For the step "Upload the fix and open the pull request", write or fix the check script (it sends nothing) and the send script, run python3 ~/.local/share/todos-pane/kit/tools/review/review.py scan <check script> and go on only when it says ok, run only the check script, record it with python3 ~/.local/share/todos-pane/kit/tools/review/review.py practice 9000008 push --ok or --fail, then run review.py check.`,
        'Read the review file again right before you write it, and keep every answer, chat line and done mark you did not set.',
        "Put the task number in each agent's description.",
        'Nothing gets sent, posted or pushed, and the send script is never run: such steps stay drafts for me.',
        'When it ends, drop delegated on this item in /home/dev/src/notes/todos.json.',
        'Follow the todos:pane skill.',
      ].join('\n'),
      asUser: undefined,
    },
  ])
  expect([world.fills, world.copies, world.runs]).toEqual([[], [], []])
  expect(itemOf(world).delegated).toBe(true)
  expect(await shows(ui, '^Claude has it in the chat.$')).toBe(true)
  expect((await ui.find({ type: 'Text', text: /^In progress, an agent is on it.$/ }))?.props.color).toBe('merged')
  await ui.unmount()
})

for (const [what, change, why] of [
  ['without a practice run on record', { practice: null }, 'no practice run is on record'],
  ['whose practice run failed', { practice: { at: PRACTICE_AT, ok: false, hash: 'x' } }, 'the practice run failed'],
  ['without a check script', { check: undefined }, 'this older hand-over has no practice run'],
] as const) {
  test(`a run step ${what} is not offered either`, async ($, on) => {
    const { world, ui } = await open($, on, await review({ next: (await steps()).map(one => (one.id === 'push' ? { ...one, ...change } : one)) }))

    expect(await shows(ui, `^Not ready to run: ${why}.$`)).toBe(true)
    expect(await shows(ui, '^bash ')).toBe(false)
    expect(await ui.find({ key: 'review-y' })).toBeUndefined()
    expect(world.fills).toEqual([])
    await ui.unmount()
  })
}

// The kit stubs the clock, so the one test that needs the 15 s tick answers the pane's calls itself.
test('a script that changes while the page is open is drawn at the next tick', async ($, on) => {
  const files = new Map<string, string>([
    [TODOS, JSON.stringify({ checked: '19 Nov 2026', items: [TODO] })],
    [PATH, JSON.stringify(await review())],
    [SEND_PATH, SEND],
    [CHECK_PATH, CHECK],
  ])
  const clock = mock.clock(on, { now: Date.parse(NOW) })
  on('command.register', () => ({ value: { command: 'todos' } }))
  on('agent.register', () => ({ value: { agent: 'todos:review' } }))
  on('agent.list', () => ({ value: [] }))
  // review.py ready says ready, so only the scripts decide here.
  on('process.run', () => ({ value: { exitCode: 0, stdout: 'ready\n', stderr: '' } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('ui.focus', () => ({}))
  on('ui.scroll', () => ({}))
  on('fs.read', (_: unknown, e: { path: string }) => (files.has(e.path) ? { value: files.get(e.path) } : { deny: `ENOENT: ${e.path}` }))
  on('fs.exists', (_: unknown, e: { path: string }) => ({ value: files.has(e.path) }))
  // The pane reads the home folder once per session start, and every path of these tests sits under it.
  on('env.get', (_: unknown, e: { name: string }) => ({ value: e.name === 'HOME' ? HOME : undefined }))
  on('session.start', (_: unknown, e: { cwd: string }) => ({ cwd: e.cwd }))
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  const ui = await mount($)
  if (!(await ui.find({ key: 'key-m' }))) {
    await ui.press({ key: 'key-x' })
  }
  await ui.press({ key: 'key-m' })

  // The first tick settles what the pane last saw, so only the changed script can draw the page again.
  await clock.advance(15000)
  expect(await labelOf(ui, 'review-g')).toBe('copy the run line')
  files.set(CHECK_PATH, `${CHECK}echo more\n`)
  expect(await shows(ui, 'Not ready to run')).toBe(false)
  await clock.advance(15000)
  expect(await shows(ui, '^Not ready to run: a script changed after the practice run.$')).toBe(true)
  await ui.unmount()
})

test('g and y act on the step as it is now, never on a step that changed since it was drawn', async ($, on) => {
  const { world, ui } = await open($, on, await review())

  world.files.set(SEND_PATH, `${SEND}\ngh pr comment 1 --body hello\n`)
  const stale = await ui.find({ key: 'review-g' })
  expect(stale?.props.label).toBe('copy the run line')
  await ui.press({ key: 'review-g' })
  expect([world.fills, world.copies, world.prompts]).toEqual([[], [], []])
  expect(await shows(ui, '^Not ready to run: a script changed after the practice run.$')).toBe(true)
  expect(await shows(ui, '^This step changed since it was drawn: look again, then press the key.$')).toBe(true)
  await ui.unmount()
})

test('an answer that asks for more work hides the run line: Claude continues, and g sends Claude the answers', async ($, on) => {
  const { world, ui } = await open($, on, await review({ decisions: [DECISION] }))

  // The review opens on the open decision, and the next step says so until it is answered.
  expect(await shows(ui, '^9000008 · Decide 0 of 1 · Check · Next step$')).toBe(true)
  expect(await ui.find({ key: 'review-g' })).toBeUndefined()
  await toNextStep(ui)
  expect(await shows(ui, '^1 decision still open.$')).toBe(true)
  expect(await shows(ui, '^bash ')).toBe(false)
  await ui.press({ key: 'review-g' })
  expect(await shows(ui, '^Upload this fix as it is\\?$')).toBe(true)

  await ui.press({ key: 'review-2' })
  expect(fileOf(world, PATH).decisions[0].answer).toEqual({ option: 'no', text: '', at: NOW })
  await toNextStep(ui)
  expect(await shows(ui, '^Claude continues$')).toBe(true)
  expect(await shows(ui, '^Upload this fix as it is\\? You answered: No, change the fix$')).toBe(true)
  expect(await shows(ui, '^Upload this fix as it is\\? No, change the fix: Claude reworks it first.$')).toBe(true)
  expect(await shows(ui, '^bash ')).toBe(false)
  expect(await ui.find({ key: 'review-y' })).toBeUndefined()
  expect(await labelOf(ui, 'review-g')).toBe('send Claude my answers')

  await ui.press({ key: 'review-g' })
  expect(world.prompts.map(one => one.text)).toEqual([
    [
      'From the todos pane: continue task 9000008 with my answers in its review.',
      'Upload this fix as it is? You answered: No, change the fix',
      `Read ${PATH} (my decision answers and the chat on each page) and do the work these answers ask for.`,
      'When it ends, set "taken" to the UTC time on each answer you handled, rewrite the next steps in that review file (with a new practice run if a script or a text that gets sent changed), run review.py check on it and update the todo item.',
      'Read the review file again right before you write it, and keep every answer, chat line and done mark you did not set.',
      "Put the task number in each agent's description.",
      'Nothing gets sent, posted or pushed, and no send script is run: such steps stay drafts for me.',
      'When it ends, drop delegated on this item in /home/dev/src/notes/todos.json.',
      'Follow the todos:pane skill.',
    ].join('\n'),
  ])
  expect([world.fills, world.copies]).toEqual([[], []])
  expect(itemOf(world).delegated).toBe(true)

  // Once the agent marked the answer as taken and dropped its flag, the steps come back.
  expect(await ui.find({ key: 'review-g' })).toBeUndefined()
  world.files.set(TODOS, JSON.stringify({ checked: '19 Nov 2026', items: [TODO] }))
  const data = fileOf(world, PATH)
  world.files.set(PATH, JSON.stringify({ ...data, decisions: [{ ...data.decisions[0], answer: { ...data.decisions[0].answer, taken: NOW } }] }))
  await ui.press({ key: 'review-p' })
  await toNextStep(ui)
  expect(await labelOf(ui, 'review-g')).toBe('copy the run line')
  await ui.unmount()
})

test('a prompt the chat refuses says so and drops the purple flag again', async ($, on) => {
  const { world, ui } = await open($, on, await review({ decisions: [{ ...DECISION, answer: { option: 'other', text: 'Split it in two.', at: NOW } }] }))

  expect(await shows(ui, '^Upload this fix as it is\\? You answered: Split it in two.$')).toBe(true)
  world.refusal = 'a dialog is open'
  await ui.press({ key: 'review-g' })
  expect(world.prompts).toEqual([])
  expect(itemOf(world).delegated).toBe(false)
  expect(await shows(ui, '^Not handed to Claude: a dialog is open$')).toBe(true)
  await ui.unmount()
})

test('a send step shows who gets the text, y and g copy it, d marks it sent, and d again takes the mark back', async ($, on) => {
  const { world, ui } = await open($, on, await uploaded())

  expect((await ui.find({ type: 'Text', text: /^Send this to tester, chat$/ }))?.props.color).toBe('warning')
  expect(await shows(ui, '^The fix is up, can you test it again\\?')).toBe(true)
  expect(await shows(ui, '^then: Tests on the pull request \\(waits\\)$')).toBe(true)
  expect(await shows(ui, 'Upload this fix as it is')).toBe(false)
  expect(await labelOf(ui, 'review-g')).toBe('copy the text')
  await ui.press({ key: 'review-y' })
  expect(world.copies).toEqual(['The fix is up, can you test it again?\n'])
  expect(await shows(ui, '^Copied.$')).toBe(true)
  await ui.press({ key: 'review-g' })
  expect(world.copies).toHaveLength(2)
  world.takesCopy = false
  await ui.press({ key: 'review-y' })
  expect(await shows(ui, '^Not copied: select the text with the mouse.$')).toBe(true)

  // The mark lands on that step only, and the page moves on at once.
  expect(await labelOf(ui, 'review-d')).toBe('I sent it')
  await ui.press({ key: 'review-d' })
  expect(stepOf(world, 'tester').done).toEqual({ at: NOW, by: 'owner' })
  expect(stepOf(world, 'push').done).toEqual(SCRIPT_DONE)
  expect(stepOf(world, 'green').done).toBeNull()
  expect(await shows(ui, '^Nothing for you now: waits for the tests to go green.$')).toBe(true)
  expect(await shows(ui, '^✓ you marked as sent: Tell tester it is ready to test$')).toBe(true)
  expect(await ui.find({ key: 'review-g' })).toBeUndefined()

  expect(await labelOf(ui, 'review-d')).toBe('take the mark back')
  await ui.press({ key: 'review-d' })
  expect(stepOf(world, 'tester').done).toBeNull()
  expect(stepOf(world, 'push').done).toEqual(SCRIPT_DONE)
  expect(await shows(ui, '^Send this to tester, chat$')).toBe(true)
  expect([world.prompts, world.runs, world.fills]).toEqual([[], [], []])
  await ui.unmount()
})

test('d shows on the row at once: back on the list the tail names the step after the one marked sent', async ($, on) => {
  const { world, ui } = await open($, on, await uploaded())
  await ui.press({ key: 'review-d' })
  expect(stepOf(world, 'tester').done.by).toBe('owner')
  await ui.press({ key: 'review-b' })
  expect(await shows(ui, '^ · send tester$')).toBe(false)
  expect(await shows(ui, '^ · waits for the tests')).toBe(true)
  await ui.unmount()
})

test('a step the owner does by hand says what to do and where, d marks it done, and d again takes the mark back', async ($, on) => {
  // The do step comes after the message, so the page shows it once the message is marked sent.
  const next = (await uploaded()).next.flatMap((one: any) => (one.kind === 'send' ? [one, REBUILD] : [one]))
  const { world, ui } = await open($, on, await review({ next }))
  expect(await shows(ui, '^then: Rebuild the tests on runbot \\(you\\)$')).toBe(true)
  await ui.press({ key: 'review-d' })
  expect(stepOf(world, 'tester').done).toEqual({ at: NOW, by: 'owner' })

  expect((await ui.find({ type: 'Text', text: /^NEXT STEP$/ }))?.props.color).toBe('warning')
  expect((await ui.find({ type: 'Text', text: /^· yours$/ }))?.props.color).toBe('warning')
  expect((await ui.find({ type: 'Text', text: /^Rebuild the tests on runbot$/ }))?.props.bold).toBe(true)
  expect(await shows(ui, '^Open the runbot page and click Rebuild.$')).toBe(true)
  expect((await ui.find({ type: 'Text', text: /^https:\/\/runbot\.odoo\.com\/runbot\/bundle\/1$/ }))?.props.color).toBe('suggestion')
  // d belongs to this step now, so the mark on the message is not offered back here.
  expect(await labelOf(ui, 'review-d')).toBe('I did it')
  expect(await shows(ui, 'you marked as sent')).toBe(false)
  expect(await ui.find({ key: 'review-g' })).toBeUndefined()

  await ui.press({ key: 'review-d' })
  expect(stepOf(world, 'rebuild').done).toEqual({ at: NOW, by: 'owner' })
  expect(await shows(ui, '^Marked as done.$')).toBe(true)
  expect(await shows(ui, '^Nothing for you now: waits for the tests to go green.$')).toBe(true)
  expect(await shows(ui, '^✓ you marked as done: Rebuild the tests on runbot$')).toBe(true)

  await ui.press({ key: 'review-d' })
  expect(stepOf(world, 'rebuild').done).toBeNull()
  expect(stepOf(world, 'tester').done).toEqual({ at: NOW, by: 'owner' })
  expect(await labelOf(ui, 'review-d')).toBe('I did it')
  expect([world.prompts, world.runs, world.copies]).toEqual([[], [], []])
  await ui.unmount()
})

test('a question asked on the page of a step the owner does by hand tells Claude what that step is', async ($, on) => {
  const spawns: { prompt: string }[] = []
  on('agent.spawn', (_: unknown, e: { prompt: string }) => {
    spawns.push(e)
    return { model: 'sonnet' }
  })
  const next = (await uploaded()).next.map((one: any) => (one.kind === 'send' ? REBUILD : one))
  const { ui } = await open($, on, await review({ next }))
  await ui.input({ key: 'ask-0', text: 'Which button?' })
  expect(spawns[0]?.prompt).toContain(
    'Do step "Rebuild the tests on runbot": the owner does it by hand, then marks it done. How: Open the runbot page and click Rebuild.\nWhere: https://runbot.odoo.com/runbot/bundle/1',
  )
  await ui.unmount()
})

test('a step the script marked done offers no way to take the mark back', async ($, on) => {
  const next = (await steps()).map(one => (one.id === 'green' ? one : { ...one, done: SCRIPT_DONE }))
  const { ui } = await open($, on, await review({ next }))

  expect(await shows(ui, '^Nothing for you now: waits for the tests to go green.$')).toBe(true)
  expect(await ui.find({ key: 'review-d' })).toBeUndefined()
  expect(await shows(ui, 'The todo list says')).toBe(false)
  await ui.unmount()
})

test('a long one-line draft is wrapped in the edit field, and saving it as it is writes the same text back', () => {
  const reply = "You're right. another pull request (#900003, coming to master) already covers this, so I'll drop our change at the next rebase.\n"
  const shown = wrapForEdit(reply)
  expect(shown.split('\n').length).toBeGreaterThan(2)
  expect(shown.split('\n').every(line => line.length <= 47)).toBe(true)
  expect(unwrapEdit(shown)).toBe(reply)
  expect(unwrapEdit(wrapForEdit('- one\n- two\n'))).toBe('- one\n- two\n')
})

test('e on a send step opens its draft in the desktop text editor', async ($, on) => {
  const { world, ui } = await open($, on, await uploaded())

  expect(await labelOf(ui, 'review-w')).toBe('edit in the text editor')
  await ui.press({ key: 'review-w' })
  expect(world.runs.at(-1)).toEqual(['sh', '-c', 'xdg-open "$1" </dev/null >/dev/null 2>&1 &', 'sh', DRAFT_PATH])
  expect(await ui.find({ key: 'edit' })).toBeUndefined()
  expect(await ui.find({ key: 'review-d' })).toBeDefined()
  await ui.unmount()
})

test('c on any page hands a note to Claude with the page it was written on', async ($, on) => {
  const { world, ui } = await open($, on, await review())

  await ui.press({ key: 'review-p' })
  expect(await shows(ui, '^TESTS$')).toBe(true)
  expect(await labelOf(ui, 'review-c')).toBe('tell Claude what to change')
  expect(await ui.find({ key: 'change' })).toBeUndefined()
  await ui.press({ key: 'review-c' })
  await ui.input({ key: 'change', text: '   ' })
  expect(world.prompts).toEqual([])
  await ui.input({ key: 'change', text: 'Run the tests on 20.0 too.\n' })
  expect(world.prompts.map(one => one.text)).toEqual([
    [
      'From the todos pane: change something in task 9000008, noted on the review page "tests": Run the tests on 20.0 too.',
      `Read ${PATH} (my decision answers and the chat on each page) and do what the note asks.`,
      'When it ends, update that review file (with a new practice run if a script or a text that gets sent changed), run review.py check on it and update the todo item.',
      'Read the review file again right before you write it, and keep every answer, chat line and done mark you did not set.',
      "Put the task number in each agent's description.",
      'Nothing gets sent, posted or pushed, and no send script is run: such steps stay drafts for me.',
      'When it ends, drop delegated on this item in /home/dev/src/notes/todos.json.',
      'Follow the todos:pane skill.',
    ].join('\n'),
  ])
  expect(world.prompts[0]?.asUser).toBeUndefined()
  expect(itemOf(world).delegated).toBe(true)
  expect(await ui.find({ key: 'change' })).toBeUndefined()
  expect(await shows(ui, '^Claude has it in the chat.$')).toBe(true)

  // The same key is on the next step page.
  await toNextStep(ui)
  expect(await ui.find({ key: 'review-c' })).toBeDefined()
  await ui.unmount()
})

test('y on a reply page copies its text', async ($, on) => {
  const { world, ui } = await open($, on, await review({ proof: { replies: [{ where: 'hr_payslip.py:40', file: '~/src/notes/task-9000008/REPLY_1.md', posted: false }] } }), {
    [`${DIR}/REPLY_1.md`]: 'The warning replaces the extra payslip.\n',
  })

  await ui.press({ key: 'review-p' })
  expect(await shows(ui, '^REPLY TO POST$')).toBe(true)
  expect(await labelOf(ui, 'review-y')).toBe('copy the text')
  await ui.press({ key: 'review-y' })
  expect(world.copies).toEqual(['The warning replaces the extra payslip.\n'])
  expect(await shows(ui, '^Copied.$')).toBe(true)
  await ui.unmount()
})

test('a review without steps says so and shows the todo action', async ($, on) => {
  const none = await open($, on, await review({ next: [], proof: { tests: [{ name: 'a', result: '2 failed of 9' }, { name: 'b', result: '0 failed of 3' }], media: [{ title: 'After', image: '/x.png' }] } }))
  expect(await shows(none.ui, '^This review lists no next step.$')).toBe(true)
  expect(await shows(none.ui, '^Upload the fix, then tell tester.$')).toBe(true)
  expect(await shows(none.ui, '^tests: 1 of 2 runs need a look · 1 picture$')).toBe(true)
  expect(await none.ui.find({ key: 'review-g' })).toBeUndefined()
  await none.ui.unmount()
})

test('the review no longer reads a verdict, and holds no verdict or command page', async ($, on) => {
  const { world, ui } = await open($, on, await review({ verdict: { status: 'approved', note: '' } }))

  expect(await shows(ui, '^NEXT STEP$')).toBe(true)
  expect(await shows(ui, '^○○○●$')).toBe(true)
  expect(await ui.find({ key: 'review-good' })).toBeUndefined()
  expect(await ui.find({ key: 'review-back' })).toBeUndefined()
  expect(world.writes).toEqual([])
  await ui.unmount()
})

const ODD: [string, string, () => Promise<object>][] = [
  ['whose option says neither go nor work', 'decisions', async () => ({ decisions: [{ ...DECISION, options: [{ id: 'yes', label: 'Yes', then: 'maybe' }] }] })],
  ['whose answer has a taken that is no time', 'decisions', async () => ({ decisions: [{ ...DECISION, answer: { option: 'no', text: '', at: NOW, taken: true } }] })],
  ['whose practice run is given as a word', 'next', async () => ({ next: (await steps()).map(one => (one.id === 'push' ? { ...one, practice: 'passed' } : one)) })],
  ['whose do step does not say how', 'next', async () => ({ next: [...(await steps()), { ...REBUILD, how: undefined }] })],
]

for (const [what, field, change] of ODD) {
  test(`a review ${what} names the field ${field} and draws no step`, async ($, on) => {
    const { ui } = await open($, on, await review(await change()))
    expect(await shows(ui, `^Cannot show ${PATH}: the field ${field} is not in the review format`)).toBe(true)
    expect(await ui.find({ key: 'review-g' })).toBeUndefined()
    await ui.unmount()
  })
}

test('the practice time is the clock time today, and carries the day when older', () => {
  const now = Date.parse(NOW)
  expect(timeOf(PRACTICE_AT, now)).toBe(clockOf(PRACTICE_AT))
  expect(timeOf('2026-11-17T10:41:00Z', now)).toBe(`17 Nov ${clockOf(PRACTICE_AT)}`)
  expect(timeOf('soon', now)).toBe('soon')
})

// The kit's clock never moves, so a test that needs the 15 s tick brings a clock it advances.
const openTicking = async ($: any, on: any, data: object, more: Record<string, string> = {}) => {
  const clock = mock.clock(on, { now: Date.parse(NOW) })
  const pass = (name: string, ...rest: unknown[]) => (['clock.every', 'clock.now'].includes(name) ? undefined : on(name, ...rest))
  const world = await start($, pass, {
    [TODOS]: { checked: '19 Nov 2026', items: [TODO] },
    [PATH]: data,
    [SEND_PATH]: SEND,
    [CHECK_PATH]: CHECK,
    [DRAFT_PATH]: 'The fix is up, can you test it again?\n',
    ...more,
  })
  return { world, clock, ui: await mount($) }
}

// A row with every step done leaves the list by itself, so its review is reached after u brought the row back.
test('with every step done the row leaves the list, and after u its review says nothing is left and the row stays for good', async ($, on) => {
  const { world, clock, ui } = await openTicking($, on, await review({ next: (await steps()).map(one => ({ ...one, done: SCRIPT_DONE })) }))
  await clock.advance(15000)
  expect(itemOf(world).done).toBe(true)
  expect(world.toasts).toEqual(['9000008 (Export adds a footnote): every step is done, so it left the list. u brings it back.'])

  // The mark goes into the file, so a restart or another session does not settle the row again.
  await ui.press({ key: 'key-u' })
  expect([itemOf(world).done, itemOf(world).kept]).toEqual([false, true])
  await ui.press({ key: 'key-m' })
  expect(await shows(ui, '^Nothing left on this task.$')).toBe(true)
  expect(await ui.find({ key: 'review-g' })).toBeUndefined()
  expect(await ui.find({ key: 'review-d' })).toBeUndefined()

  // b goes back to the row, which stays on the list.
  await ui.press({ key: 'review-b' })
  expect(await ui.find({ key: 'key-m' })).toBeDefined()
  await clock.advance(15000)
  expect(itemOf(world).done).toBe(false)
  expect(world.toasts).toHaveLength(1)
  await ui.unmount()
})

test('h closes a wait step once what it waited for happened, d takes that back, and with nothing for the owner the row leaves at the next tick', async ($, on) => {
  const next = (await steps()).map(one => (one.id === 'green' ? one : { ...one, done: SCRIPT_DONE }))
  const { world, clock, ui } = await openTicking($, on, await review({ next }))
  await ui.press({ key: 'key-m' })

  expect(await shows(ui, '^Nothing for you now: waits for the tests to go green.$')).toBe(true)
  expect(await labelOf(ui, 'review-h')).toBe('it happened')
  await ui.press({ key: 'review-h' })
  expect(stepOf(world, 'green').done).toEqual({ at: NOW, by: 'owner' })
  expect(await shows(ui, '^Nothing left on this task.$')).toBe(true)
  expect(await shows(ui, '^Marked as happened.$')).toBe(true)
  expect(await shows(ui, '^✓ you marked as happened: Tests on the pull request$')).toBe(true)

  await ui.press({ key: 'review-d' })
  expect(stepOf(world, 'green').done).toBeNull()
  expect(await ui.find({ key: 'review-h' })).toBeDefined()
  // The wait is open again, which leaves nothing for the owner either.
  await clock.advance(15000)
  expect(itemOf(world).done).toBe(true)
  expect(world.toasts).toEqual(['9000008 (Export adds a footnote): nothing for you now, so it left the list. u brings it back.'])
  await ui.unmount()
})

test('while an agent is on the row the next step offers nothing to run, copy or mark', async ($, on) => {
  const busy = { [TODOS]: JSON.stringify({ checked: '19 Nov 2026', items: [{ ...TODO, delegated: true }] }) }
  const run = await open($, on, await review(), busy)
  expect((await run.ui.find({ type: 'Text', text: /^In progress, an agent is on it.$/ }))?.props.color).toBe('merged')
  expect(await shows(run.ui, '^Nothing can be run, copied or marked here until it ends.$')).toBe(true)
  expect(await shows(run.ui, '^then: Upload the fix and open the pull request \\(you\\)$')).toBe(true)
  expect(await shows(run.ui, '^bash ')).toBe(false)
  for (const key of ['review-g', 'review-y', 'review-d', 'review-h', 'review-w']) {
    expect(await run.ui.find({ key })).toBeUndefined()
  }
  expect(await run.ui.find({ key: 'review-c' })).toBeDefined()
  await run.ui.unmount()
})

test('a message is not offered while an agent is on the row either', async ($, on) => {
  const busy = { [TODOS]: JSON.stringify({ checked: '19 Nov 2026', items: [{ ...TODO, delegated: true }] }) }
  const { ui } = await open($, on, await uploaded(), busy)
  expect(await shows(ui, 'The fix is up')).toBe(false)
  for (const key of ['review-g', 'review-y', 'review-d']) {
    expect(await ui.find({ key })).toBeUndefined()
  }
  await ui.unmount()
})

test('g does nothing once an agent took the row after the page was drawn', async ($, on) => {
  const { world, ui } = await open($, on, await review())
  world.files.set(TODOS, JSON.stringify({ checked: '19 Nov 2026', items: [{ ...TODO, delegated: true }] }))
  await ui.press({ key: 'review-g' })
  expect([world.fills, world.copies, world.prompts]).toEqual([[], [], []])
  expect(await shows(ui, '^An agent is on this task now, so nothing was run or copied.$')).toBe(true)
  await ui.unmount()
})

test('g never fills a line the page did not show: another send script with its own practice run is drawn first', async ($, on) => {
  const { world, ui } = await open($, on, await review())
  const other = `${DIR}/send_1120.sh`
  const text = `${SEND}\nsend "Tell the reviewer" push.note -- gh pr comment 1 --body-file note.md\n`
  const data = fileOf(world, PATH)
  data.next[0].send = other
  data.next[0].practice.hash = await practiceHash(CHECK, text)
  world.files.set(other, text)
  world.files.set(PATH, JSON.stringify(data))

  await ui.press({ key: 'review-g' })
  expect([world.fills, world.copies]).toEqual([[], []])
  expect(await shows(ui, '^This step changed since it was drawn: look again, then press the key.$')).toBe(true)
  expect(await shows(ui, '^found in the script: 1 upload, 1 new pull request, 1 comment$')).toBe(true)
  await ui.press({ key: 'review-g' })
  expect(world.copies.at(-1)).toBe(`bash ${other}`)
  await ui.unmount()
})

test('g and y never copy a text the page did not show: a draft rewritten meanwhile is drawn first', async ($, on) => {
  const { world, ui } = await open($, on, await uploaded())
  world.files.set(DRAFT_PATH, 'Another text.\n')
  await ui.press({ key: 'review-g' })
  expect(world.copies).toEqual([])
  expect(await shows(ui, '^Another text.')).toBe(true)
  await ui.press({ key: 'review-y' })
  expect(world.copies).toEqual(['Another text.\n'])
  await ui.unmount()
})

test('a check script that could send is never offered, whatever the practice record says', async ($, on) => {
  const bad = `${CHECK}DRY=1 bash ~/src/notes/task-9000008/push_demo.sh\n`
  // The record matches the scripts as they are, as one written by hand could.
  const hash = await practiceHash(bad, SEND)
  const next = (await steps()).map(one => (one.id === 'push' ? { ...one, practice: { at: PRACTICE_AT, ok: true, hash } } : one))
  const { world, ui } = await open($, on, await review({ next }), { [CHECK_PATH]: bad })

  expect(await shows(ui, '^Not ready to run: the check script holds a command that sends.$')).toBe(true)
  expect(await shows(ui, '^bash ')).toBe(false)
  expect(await labelOf(ui, 'review-g')).toBe('hand back to Claude')
  expect(world.fills).toEqual([])
  await ui.unmount()
})

test('an older review with no step list offers no step of its own: g asks Claude to write the steps', async ($, on) => {
  const reply = `${DIR}/REPLY_1.md`
  const old = {
    task: '9000008',
    updated: '2026-11-19T10:45:00Z',
    decisions: [{ id: 'fix', question: 'Fix the sentence?', options: [{ id: 'yes', label: 'Yes, fix the sentence' }, { id: 'no', label: 'No' }], answer: { option: 'yes', text: '', at: NOW } }],
    proof: { replies: [{ where: 'new comment after you push', file: reply, posted: false }], command: `! bash ${DIR}/push_demo.sh` },
  }
  const { world, ui } = await open($, on, old, { [reply]: 'I resolved it and pushed.\n' })

  expect(await shows(ui, '^This older review lists no next steps, so nothing can be run from here.$')).toBe(true)
  expect(await shows(ui, '^Upload the fix, then tell tester.$')).toBe(true)
  // The reply says the fix is uploaded, so it is not offered before the upload, and the old script is never offered.
  expect(await shows(ui, 'Post this reply')).toBe(false)
  expect(await shows(ui, 'I resolved it')).toBe(false)
  expect(await shows(ui, 'push_demo')).toBe(false)
  for (const key of ['review-y', 'review-d']) {
    expect(await ui.find({ key })).toBeUndefined()
  }
  expect(await labelOf(ui, 'review-g')).toBe('ask Claude to write the next steps')

  await ui.press({ key: 'review-g' })
  expect(world.prompts.map(one => one.text)).toEqual([
    [
      `From the todos pane: task 9000008 has an older review that lists no next steps. Write them into ${PATH}, with one small agent and no change to the code of the task.`,
      'Read ~/.local/share/todos-pane/kit/docs/review_schema.md first. Keep every answer, the chat and every posted mark, and give each option "then": "go" or "work".',
      'An answer of mine that asks for a change is not handled yet: leave it without "taken", so the pane hands it to you next.',
      'List the next steps in the order they must happen: a text that says the fix is uploaded comes after the upload, and a text already posted is a step already done.',
      'Split the old push script into a check script that sends nothing and a send script, run python3 ~/.local/share/todos-pane/kit/tools/review/review.py scan <check script> and go on only when it says ok, run only the check script, record it with review.py practice, then run review.py check and review.py sync.',
      "Put the task number in each agent's description.",
      'Nothing gets sent, posted or pushed, and no push or send script is run, not even with DRY=1: such steps stay drafts for me.',
      'When it ends, drop delegated on this item in /home/dev/src/notes/todos.json.',
      'Follow the todos:pane skill.',
    ].join('\n'),
  ])
  expect(itemOf(world).delegated).toBe(true)
  expect(fileOf(world, PATH)).toEqual(old)
  await ui.unmount()
})

test('another answer saved with no text does not break the next step page', async ($, on) => {
  const { ui } = await open($, on, await review({ decisions: [{ ...DECISION, answer: { option: 'other', at: NOW } }] }))
  expect(await labelOf(ui, 'review-g')).toBe('copy the run line')
  expect(await ui.find({ key: 'review-b' })).toBeDefined()
  await ui.unmount()
})

test('each option says whether the scripts may go ahead or more work comes first', async ($, on) => {
  const { ui } = await open($, on, await review({ decisions: [DECISION] }))
  expect(await labelOf(ui, 'review-1')).toBe('Yes, upload it · recommended · go ahead')
  expect(await labelOf(ui, 'review-2')).toBe('No, change the fix · Claude starts on it by itself')
  await ui.unmount()
})

test('a test row with no clear pass is left to read, and is not counted as passing', async ($, on) => {
  const tests = [{ name: 'payroll', result: '0 failed of 100' }, { name: 'mutation', result: '8 fail, as they should' }]
  const { ui } = await open($, on, await review({ proof: { tests, media: [], replies: [] } }))
  expect(await shows(ui, '^tests: 2 runs: 1 pass, 1 to read · 0 pictures$')).toBe(true)
  await ui.unmount()
})

test('a note about a step goes once the page moves on to the next one', async ($, on) => {
  const { world, clock, ui } = await openTicking($, on, await review())
  await ui.press({ key: 'key-m' })
  await ui.press({ key: 'review-g' })
  expect(await shows(ui, '^Copied. In the chat box type ! first, then paste it and press Enter.$')).toBe(true)
  // Nothing changed since the page opened: the note stays over a tick.
  await clock.advance(15000)
  expect(await shows(ui, '^Copied. In the chat box type ! first, then paste it and press Enter.$')).toBe(true)

  // The script ran and recorded its sends: the page shows the message, without the note on the run line.
  world.files.set(PATH, JSON.stringify(await uploaded()))
  await clock.advance(15000)
  expect(await shows(ui, '^Send this to tester, chat$')).toBe(true)
  expect(await shows(ui, '^Copied')).toBe(false)
  await ui.unmount()
})

test('a Claude step of the list says whose it is, shows a short why, and g names the step instead of answers', async ($, on) => {
  const why = 'The lint job is red on lines this change never touched. Moving one method shifted 4 old warnings. Each warning has a rule id and a column nobody needs here.'
  const NOTE = { id: 'note', kind: 'claude', label: 'Draft a note for the reviewer', why, done: null }
  const OPTIONAL = { ...NOTE, id: 'extra', label: 'Tidy the old warnings', optional: true }
  const WAITING = { id: 'tests', kind: 'wait', label: 'Tests on the pull request', when: 'the tests to finish', done: null }
  const { world, ui } = await open($, on, await review({ decisions: [], next: [NOTE, OPTIONAL, WAITING] }))

  expect(await shows(ui, "^· Claude's: g starts it$")).toBe(true)
  expect(await shows(ui, '^Draft a note for the reviewer$')).toBe(true)
  expect(await shows(ui, '^The lint job is red on lines this change never touched. Moving one method shifted 4 old warnings.…$')).toBe(true)
  expect(await shows(ui, 'rule id and a column')).toBe(false)
  expect(await labelOf(ui, 'review-g')).toBe('let Claude do it')
  expect(await shows(ui, '^then: Tidy the old warnings \\(Claude, optional\\)$')).toBe(true)
  await ui.press({ key: 'review-g' })
  expect(world.prompts[0]?.text.split('\n')[0]).toBe('From the todos pane: do the next step of task 9000008: Draft a note for the reviewer.')
  expect(world.prompts[0]?.text).not.toContain('with my answers')
  await ui.unmount()
})

test('an optional step never becomes the next step, so a task whose other steps wait has nothing for the owner', async ($, on) => {
  const OPTIONAL = { id: 'extra', kind: 'claude', label: 'Draft a note for the reviewer', why: 'Only if the reviewer asks.', optional: true, done: null }
  const WAITING = { id: 'tests', kind: 'wait', label: 'Tests on the pull request', when: 'the tests to finish', done: null }
  const { ui } = await open($, on, await review({ decisions: [], next: [OPTIONAL, WAITING] }))

  expect(await shows(ui, '^· nothing for you$')).toBe(true)
  expect(await shows(ui, '^Nothing for you now: waits for the tests to finish.$')).toBe(true)
  expect(await shows(ui, '^then: Draft a note for the reviewer \\(Claude, optional\\)$')).toBe(true)
  await ui.unmount()
})

test('a message with questions shows the owner only the questions; f shows the rest, and y copies it all', async ($, on) => {
  const long = 'Hi tester, it is built.\n\n1. Does the field show on the form?\n   I followed the spec text. OK?\n\nWhat changes:\n\n- Form view: shows the field, from 01/03/2030. Then always.\n- Old records keep an empty value for now.\n'
  const steps = (await uploaded()).next.map((one: any) => (one.kind === 'send' ? { ...one, gist: 'Asks tester 1 question.' } : one))
  const { world, ui } = await open($, on, await review({ next: steps }), { [DRAFT_PATH]: long })

  expect((await ui.find({ type: 'Text', text: /^Does the field show on the form\?$/ }))?.props.bold).toBe(true)
  expect(await shows(ui, '^I followed the spec text. OK\\?$')).toBe(true)
  expect(await shows(ui, 'Hi tester')).toBe(false)
  expect(await shows(ui, 'Old records keep')).toBe(false)
  expect(await shows(ui, '^\\+ 4 more lines for tester, sent with it, nothing for you · f shows them$')).toBe(true)
  await ui.press({ key: 'review-f' })
  expect((await ui.find({ type: 'Text', text: /^Form view$/ }))?.props.bold).toBe(true)
  expect(await shows(ui, '^shows the field, from 01/03/2030.$')).toBe(true)
  expect(await shows(ui, '^Then always.$')).toBe(true)
  expect(await labelOf(ui, 'review-f')).toBe('only what I need')
  await ui.press({ key: 'review-y' })
  expect(world.copies).toEqual([long])
  await ui.unmount()
})

test('a message lists where the owner checks each claim, under the draft and never in what is copied', async ($, on) => {
  const steps = (await uploaded()).next.map((one: any) => (one.kind === 'send' ? { ...one, verify: ['Q1: the spec, L3 · Why says form or list.'] } : one))
  const { world, ui } = await open($, on, await review({ next: steps }))

  expect(await shows(ui, '^Check before you send \\(not sent\\):$')).toBe(true)
  expect((await ui.find({ type: 'Text', text: /^Q1$/ }))?.props.bold).toBe(true)
  expect(await shows(ui, '^the spec, L3 · Why says form or list.$')).toBe(true)
  await ui.press({ key: 'review-y' })
  expect(world.copies).toEqual(['The fix is up, can you test it again?\n'])
  await ui.unmount()
})

test('p posts a reply to its GitHub thread only on the second press, then marks the step sent', async ($, on) => {
  const steps = (await uploaded()).next.map((one: any) => (one.kind === 'send' ? { ...one, post: { kind: 'github-reply', repo: 'odoo/enterprise', pr: 900002, reply_to: 42 } } : one))
  const { world, ui } = await open($, on, await review({ next: steps }))

  expect(await labelOf(ui, 'review-post')).toBe('post it on GitHub')
  await ui.press({ key: 'review-post' })
  expect(world.runs).toEqual([])
  expect(await shows(ui, '^p again posts it to chat.$')).toBe(true)
  expect(await labelOf(ui, 'review-post')).toBe('p again: post it now')
  await ui.press({ key: 'review-post' })
  expect(world.runs).toEqual([['gh', 'api', '-X', 'POST', 'repos/odoo/enterprise/pulls/900002/comments/42/replies', '-F', `body=@${DRAFT_PATH}`]])
  expect(fileOf(world, PATH).next.find((one: any) => one.id === 'tester').done?.by).toBe('owner')
  expect(await shows(ui, '^✓ Posted: Tell tester it is ready to test$')).toBe(true)
  expect(await shows(ui, '^https://github.com/odoo/enterprise/pull/900002$')).toBe(true)
  expect(await shows(ui, 'take the mark back')).toBe(false)
  await ui.unmount()
})

test('a send step without a GitHub target offers no p', async ($, on) => {
  const { ui } = await open($, on, await uploaded())
  expect(await ui.find({ key: 'review-post' })).toBeUndefined()
  await ui.unmount()
})
